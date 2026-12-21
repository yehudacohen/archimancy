import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { localOutputMetafile } from './local-output-paths.js';
import { replaceRetainedGeneratedFile } from '../retained-generated-file.js';

export interface RetainedDebugMember {
  readonly path: string;
  readonly packedPath: string;
  readonly bytes: number;
  readonly digest: string;
  readonly packedBytes: number;
  readonly packedDigest: string;
}

export interface RetainedDebugCapsule {
  readonly apiVersion: 'archimancy.retainedDebugCapsule/v1alpha1';
  readonly encoding: 'gzip-9';
  readonly members: readonly RetainedDebugMember[];
}

const capsuleName = 'retained-debug-capsule.json';
const hash = (bytes: Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const runtimeRoots = ['agents', 'http', 'jobs', 'lakehouse-publishers', 'managed-models', 'mcp', 'processors', 'reactive', 'satellite-hubs', 'workflows'] as const;
type RuntimeRoot = typeof runtimeRoots[number];

/**
 * Losslessly retain build/debug custody without treating diagnostics as absent.
 * Runtime entrypoints and OCI Docker contexts are deliberately not rewritten
 * here; only their recoverable source, map and build metadata are encoded.
 */
export async function packRetainedDebugCapsule(outputRoot: string): Promise<RetainedDebugCapsule> {
  return createRetainedDebugCapsuleWriter(outputRoot).finish();
}

/** @internal One retained emission can pack finished families before starting the
 * next one. Its final pass still walks every runtime family. */
export function createRetainedDebugCapsuleWriter(outputRoot: string, options: { readonly localSourceMaps?: boolean } = {}) {
  const members = new Map<string, RetainedDebugMember>();
  const pack = async (root: string, family: RuntimeRoot, select: (name: string) => boolean, originals: string[]): Promise<void> => {
    const directory = join(root, family);
    try { if (!(await lstat(directory)).isDirectory()) throw new Error('RETAINED_CAPSULE_INVALID_ROOT'); }
    // typecast: Node filesystem errors carry an errno code.
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    await visit(root, directory, select, originals);
  };
  async function visit(root: string, directory: string, select: (name: string) => boolean, originals: string[]): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('RETAINED_CAPSULE_SYMLINK_REJECTED');
      if (entry.isDirectory()) {
        await visit(root, path, select, originals);
        continue;
      }
      if (!entry.isFile()) throw new Error('RETAINED_CAPSULE_SPECIAL_FILE_REJECTED');
      if (!select(entry.name)) continue;
      // An explicitly runtime-included map must stay in its OCI context. The
      // generated Dockerfile names the exact map, never a wildcard.
      if (entry.name.endsWith('.map')) {
        const dockerfile = await readFile(join(directory, 'Dockerfile'), 'utf8').catch(() => '');
        if (dockerfile.includes(`COPY --chown=1000:1000 ${entry.name} `)) continue;
      }
      const file = await lstat(path);
      if (!file.isFile() || await realpath(path) !== path) throw new Error('RETAINED_CAPSULE_REPLACED_MEMBER');
      let raw = await readFile(path);
      if (options.localSourceMaps !== undefined && entry.name.endsWith('esbuild-meta.json')) {
        raw = Buffer.from(`${JSON.stringify(localOutputMetafile(root, JSON.parse(raw.toString('utf8')), options.localSourceMaps), null, 2)}\n`);
      }
      const packed = gzipSync(raw, { level: 9 });
      // Normalize gzip header OS byte to Unix (0x03) so macOS and Linux emit identical bytes.
      if (packed.byteLength >= 10) packed[9] = 0x03;
      const packedPath = `${path}.gz`;
      await replaceRetainedGeneratedFile(packedPath, packed);
      const memberPath = relative(root, path).replaceAll('\\', '/');
      members.set(memberPath, { path: memberPath, packedPath: relative(root, packedPath).replaceAll('\\', '/'),
        bytes: raw.byteLength, digest: hash(raw), packedBytes: packed.byteLength, packedDigest: hash(packed) });
      originals.push(path);
    }
  }
  async function publish(root: string): Promise<RetainedDebugCapsule> {
    const ordered = [...members.values()].sort((a, b) => a.path.localeCompare(b.path));
    const capsule: RetainedDebugCapsule = { apiVersion: 'archimancy.retainedDebugCapsule/v1alpha1', encoding: 'gzip-9', members: ordered };
    await replaceRetainedGeneratedFile(join(root, capsuleName), `${JSON.stringify(capsule, null, 2)}\n`, 0o600);
    return capsule;
  }
  async function publishAndRemoveOriginals(root: string, originals: readonly string[]): Promise<RetainedDebugCapsule> {
    // Make the lossless diagnostic reachable before removing any source bytes.
    const capsule = await publish(root);
    for (const path of originals) await unlink(path);
    return capsule;
  }
  return {
    async packFamilyMetafiles(family: RuntimeRoot | 'application-host'): Promise<void> {
      if (family === 'application-host') return;
      // An empty emitter can complete before TypeKro creates its output root.
      // Do not create output or suppress a malformed root in that case.
      let root: string;
      try { root = await ownedRoot(outputRoot); }
      catch (cause) {
        // typecast: Node filesystem errors carry an errno code.
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw cause;
      }
      const originals: string[] = [];
      await pack(root, family, name => name.endsWith('esbuild-meta.json'), originals);
      if (originals.length === 0) return;
      await publishAndRemoveOriginals(root, originals);
    },
    async finish(): Promise<RetainedDebugCapsule> {
      const root = await ownedRoot(outputRoot);
      const originals: string[] = [];
      for (const family of runtimeRoots) await pack(root, family, eligible, originals);
      return publishAndRemoveOriginals(root, originals);
    },
  };
}

/** Read one exact original diagnostic member, bounded and verified, without hydration side effects. */
export async function recoverRetainedDebugMember(outputRoot: string, memberPath: string): Promise<Buffer> {
  const root = await ownedRoot(outputRoot);
  // typecast: the capsule is this compiler's own JSON record, read back for its known fields.
  const source = JSON.parse(await readFile(join(root, capsuleName), 'utf8')) as RetainedDebugCapsule;
  if (source.apiVersion !== 'archimancy.retainedDebugCapsule/v1alpha1' || source.encoding !== 'gzip-9' || !Array.isArray(source.members)) {
    throw new Error('RETAINED_CAPSULE_INVALID_INDEX');
  }
  const member = source.members.find(entry => entry.path === memberPath);
  if (!member || member.packedPath !== `${memberPath}.gz` || !Number.isSafeInteger(member.bytes) || member.bytes < 0
    || !Number.isSafeInteger(member.packedBytes) || member.packedBytes < 1
    || !/^sha256:[0-9a-f]{64}$/.test(member.digest) || !/^sha256:[0-9a-f]{64}$/.test(member.packedDigest)) {
    throw new Error('RETAINED_CAPSULE_INVALID_MEMBER');
  }
  const path = resolve(root, member.packedPath);
  if (!isContained(root, path)) throw new Error('RETAINED_CAPSULE_PATH_ESCAPE');
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(path) !== path) throw new Error('RETAINED_CAPSULE_INVALID_MEMBER');
  const packed = await readFile(path);
  if (packed.byteLength !== member.packedBytes || hash(packed) !== member.packedDigest) throw new Error('RETAINED_CAPSULE_DIGEST_MISMATCH');
  const raw = gunzipSync(packed, { maxOutputLength: member.bytes });
  if (raw.byteLength !== member.bytes || hash(raw) !== member.digest) throw new Error('RETAINED_CAPSULE_DIGEST_MISMATCH');
  return raw;
}

function eligible(name: string): boolean {
  return name.endsWith('.mjs.map') || name.endsWith('.generated.ts') || name.endsWith('esbuild-meta.json');
}

async function ownedRoot(path: string): Promise<string> {
  const lexical = resolve(path);
  const info = await lstat(lexical);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('RETAINED_CAPSULE_INVALID_ROOT');
  return realpath(lexical);
}

function isContained(root: string, path: string): boolean {
  const part = relative(root, path);
  return part !== '' && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}
