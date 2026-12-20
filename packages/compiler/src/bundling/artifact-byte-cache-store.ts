// typecast-file-boundary: the private cache codec checks parsed JSON field
// types, bounds and output bytes before restoring its internal byte-only DTO.
import { constants, type Stats } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, opendir, realpath, rename, link, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isArtifactWitnessMiss } from './artifact-build-witnesses.js';
import type { ArtifactBuildOutput, ArtifactByteCacheEntry, ArtifactByteCacheStore } from './artifact-build-cache.js';
import { readArtifactCacheWire } from './artifact-cache-wire.js';
import { removeOwnArtifactCacheStage } from './artifact-cache-stage.js';
import { visitArtifactCacheDirectory } from './artifact-cache-directory.js';

export interface ArtifactByteCacheStoragePolicy {
  readonly maximumEntryBytes: number;
  readonly maximumStoredBytes: number;
  readonly maximumEntries: number;
}
const defaultPolicy: ArtifactByteCacheStoragePolicy = Object.freeze({ maximumEntryBytes: 256 * 1024 * 1024, maximumStoredBytes: 512 * 1024 * 1024, maximumEntries: 32 });
const legacyVersion = 'archimancy.artifactByteCache/v2alpha1';
const fileVersion = 'archimancy.artifactByteCache/v3alpha1';
const maximumOutputs = 32;
const digestPattern = /^[a-f0-9]{64}$/u;
const pendingWrites = new Map<string, Promise<void>>();
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const ownUid = () => process.geteuid?.() ?? process.getuid?.();
function invalid(): Error { return new Error('Artifact byte cache custody or encoding is invalid.'); }
const missing = (cause: unknown) => cause instanceof Error && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'ENOENT';
const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid;
const ownedFile = (info: Stats) => info.isFile() && !info.isSymbolicLink() && info.uid === ownUid()
  && info.nlink === 1 && (info.mode & 0o777) === 0o600 && Number.isSafeInteger(info.size) && info.size >= 0;
const stableFile = (a: Stats, b: Stats) => ownedFile(b) && sameFile(a, b)
  && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

/** @internal Read a disposable cache member through a bounded private descriptor. */
export async function readOwnedArtifactCacheFile(path: string, maximumBytes: number, expectedBytes?: number): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    if (!ownedFile(before) || before.size > maximumBytes || (expectedBytes !== undefined && before.size !== expectedBytes)) throw invalid();
    const bytes = await readArtifactCacheWire(before.size, maximumBytes,
      async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead);
    if (!stableFile(before, await handle.stat()) || !stableFile(before, await lstat(path))) throw invalid();
    return bytes;
  } finally { await handle.close(); }
}

/** @internal Keep the cache quota and commit in one cross-process writer.
 * A later owner preserves an abandoned or replacement lock. */
export async function withPrivateArtifactCacheWriter<T>(root: string, write: () => Promise<T>, retain?: () => boolean): Promise<T> {
  const path = join(root, '.write-lock');
  const lock = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    return await write();
  } finally {
    try {
      const info = await lock.stat(), named = await lstat(path);
      if (!retain?.() && info.dev === named.dev && info.ino === named.ino && !named.isSymbolicLink()) await unlink(path);
    } catch { /* Never remove a replacement lock or hide the primary failure. */ }
    finally { await lock.close(); }
  }
}

/** API-host-owned private storage, independent of application inputs. This is
 * a byte cache, never retained provider state. Full quota => clean build miss;
 * no pruning, stale-lock recovery or foreign file deletion is performed.
 * Build manifests and digest-addressed file bodies are persisted separately. */
export function createPrivateArtifactByteCacheStore(root: string, suppliedPolicy: ArtifactByteCacheStoragePolicy = defaultPolicy): ArtifactByteCacheStore & {
  cloneVerifiedOutput(output: ArtifactBuildOutput): Promise<boolean>;
} {
  const policy = Object.freeze({ ...suppliedPolicy });
  const checkedKey = (key: string) => { if (!digestPattern.test(key)) throw invalid(); return key; };
  const directory = async () => {
    if (!isAbsolute(root) || !Object.values(policy).every(value => Number.isSafeInteger(value) && value >= 0) || ownUid() === undefined) throw invalid();
    await mkdir(root, { recursive: true, mode: 0o700 });
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== ownUid() || (info.mode & 0o777) !== 0o700) throw invalid();
    return info;
  };
  const assertRoot = async (before: Stats) => {
    const after = await lstat(root);
    if (!after.isDirectory() || after.isSymbolicLink() || !sameFile(before, after) || (after.mode & 0o777) !== 0o700) throw invalid();
  };
  const blobPath = (digest: string) => join(root, `${checkedKey(digest)}.blob`);
  const readBlob = async (digest: string, bytes: number) => {
    const body = await readOwnedArtifactCacheFile(blobPath(digest), policy.maximumEntryBytes, bytes);
    if (hash(body) !== digest) throw invalid();
    return body;
  };
  const read = async (key: string): Promise<ArtifactByteCacheEntry | undefined> => {
    const beforeRoot = await directory(), path = join(root, `${checkedKey(key)}.json`);
    let wire: Buffer;
    try { wire = await readOwnedArtifactCacheFile(path, policy.maximumEntryBytes); }
    catch (cause) { if (missing(cause)) return undefined; throw cause; }
    const raw = wire.toString('utf8');
    if (Buffer.byteLength(raw) !== wire.byteLength) throw invalid();
    const envelope: unknown = JSON.parse(raw);
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw invalid();
    const body = Reflect.get(envelope,'body'), checksum = Reflect.get(envelope,'checksum');
    if (typeof body !== 'string' || checksum !== hash(body)) throw invalid();
    const entry: unknown = JSON.parse(body);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid();
    const version: unknown = Reflect.get(entry, 'apiVersion');
    if (version !== legacyVersion && version !== fileVersion) throw invalid();
    const identity = Reflect.get(entry,'identity'), witness = Reflect.get(entry,'witness'), outputs = Reflect.get(entry,'outputs');
    if (!identity || typeof identity !== 'object' || !['supplierDigest','optionsDigest','generatedInputsDigest'].every(field => /^[a-f0-9]{64}$/u.test(String(Reflect.get(identity,field))))
      || hash(JSON.stringify([Reflect.get(identity,'supplierDigest'),Reflect.get(identity,'optionsDigest'),Reflect.get(identity,'generatedInputsDigest')])) !== key
      || !witness || typeof witness !== 'object' || !Array.isArray(outputs) || outputs.length < 1 || outputs.length > maximumOutputs) throw invalid();
    const snapshot = Reflect.get(witness,'snapshot');
    if (!snapshot || typeof snapshot !== 'object' || !['configurationClosed','resolutionsClosed','pluginLoadsClosed'].every(field => typeof Reflect.get(witness,field) === 'boolean')
      || !['files','probes','links','virtual','resolutions','ineligible'].every(field => Array.isArray(Reflect.get(snapshot,field)) && Reflect.get(snapshot,field).length <= 16384)) throw invalid();
    if (!Reflect.get(snapshot,'ineligible').every(isArtifactWitnessMiss)) throw invalid();
    // The cache lookup checks fresh witnesses and reads again. This codec
    // only restores bounded strings/data; callbacks and proofs never parse.
    for (const field of ['files','probes','links','virtual','resolutions']) {
      for (const row of Reflect.get(snapshot,field)) {
        if (!row || typeof row !== 'object' || Array.isArray(row) || Object.entries(row).some(([key, value]) => typeof value !== 'string' && typeof value !== 'boolean'
          && !(field === 'files' && key === 'bytes' && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 256 * 1024 * 1024))) throw invalid();
      }
    }
    if (Reflect.get(snapshot,'files').some((row: Record<string, unknown>) => !Number.isSafeInteger(row.bytes) || typeof row.bytes !== 'number' || row.bytes < 0)) throw invalid();
    const restored: ArtifactByteCacheEntry['outputs'][number][] = [];
    const paths = new Set<string>();
    const outputBudget = policy.maximumEntryBytes - (version === fileVersion ? wire.byteLength : 0);
    let total = 0;
    for (const row of outputs) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid();
      const path: unknown = Reflect.get(row, 'path'), mode: unknown = Reflect.get(row, 'mode'), digest: unknown = Reflect.get(row, 'digest');
      if (typeof path !== 'string' || !path || paths.has(path) || typeof mode !== 'number' || ![0o600, 0o644, 0o755].includes(mode)
        || typeof digest !== 'string' || !digestPattern.test(digest)) throw invalid();
      paths.add(path);
      let contents: Buffer;
      if (version === legacyVersion) {
        const encoded: unknown = Reflect.get(row, 'base64');
        if (typeof encoded !== 'string') throw invalid();
        contents = Buffer.from(encoded, 'base64');
        if (contents.toString('base64') !== encoded || hash(contents) !== digest) throw invalid();
        total += contents.byteLength;
      } else {
        const bytes: unknown = Reflect.get(row, 'bytes');
        if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > outputBudget - total) throw invalid();
        total += bytes;
        contents = await readBlob(digest, bytes);
      }
      if (total > outputBudget) throw invalid();
      restored.push({ path, mode, digest, contents });
    }
    await assertRoot(beforeRoot);
    return { identity, witness, outputs: restored } as ArtifactByteCacheEntry;
  };

  async function commitFile(path: string, bytes: string | Uint8Array, beforeRoot: Stats, existing?: Stats) {
    await assertRoot(beforeRoot);
    const stage = await mkdtemp(join(root, '.stage-')), stageIdentity = await lstat(stage);
    const staged = join(stage, 'entry');
    let identity: Stats | undefined;
    try {
      const file = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      let written: Stats;
      try {
        identity = await file.stat();
        await file.writeFile(bytes);
        await file.sync();
        written = await file.stat();
      } finally { await file.close(); }
      await assertRoot(beforeRoot);
      const namedStage = await lstat(stage);
      if (!ownedFile(written) || !sameFile(identity, written) || !stableFile(written, await lstat(staged))
        || !sameFile(stageIdentity, namedStage) || !namedStage.isDirectory() || namedStage.isSymbolicLink()
        || (namedStage.mode & 0o777) !== 0o700) throw invalid();
      if (existing) {
        if (!stableFile(existing, await lstat(path))) throw invalid();
        await rename(staged, path);
      } else {
        await link(staged, path);
        await unlink(staged);
      }
    } finally {
      try { await removeOwnArtifactCacheStage(stage, stageIdentity, identity); }
      catch { /* Preserve uncertain stage contents and the primary result. */ }
    }
  }

  // Copy-on-write keeps the private blob independent of the runtime file.
  // A filesystem without clone support leaves placement to the byte caller.
  async function cloneVerifiedOutput(output: ArtifactBuildOutput): Promise<boolean> {
    const { path, mode, contents } = output;
    if (!isAbsolute(path) || resolve(path) !== path || mode !== 0o644
      || mode !== (0o666 & ~process.umask()) || contents.byteLength > policy.maximumEntryBytes) return false;
    const parent = dirname(path), digest = hash(contents);
    let stage: string | undefined, stageIdentity: Stats | undefined, entryIdentity: Stats | undefined;
    let placed = false;
    try {
      const rootIdentity = await directory(), parentIdentity = await lstat(parent);
      if (!parentIdentity.isDirectory() || parentIdentity.uid !== ownUid()
        || (parentIdentity.mode & 0o022) !== 0 || await realpath(parent) !== parent) return false;
      const source = blobPath(digest), sourceIdentity = await lstat(source);
      if (!ownedFile(sourceIdentity) || sourceIdentity.size !== contents.byteLength) return false;
      stage = await mkdtemp(join(parent, '.artifact-clone-'));
      stageIdentity = await lstat(stage);
      const member = join(stage, 'entry');
      await copyFile(source, member, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
      entryIdentity = await lstat(member);
      // A replacement blob or a changed descriptor cannot furnish a placement.
      if (hash(await readOwnedArtifactCacheFile(member, policy.maximumEntryBytes, contents.byteLength)) !== digest
        || !stableFile(sourceIdentity, await lstat(source)) || !stableFile(entryIdentity, await lstat(member))) return false;
      await assertRoot(rootIdentity);
      const current = await lstat(parent);
      if (!sameFile(current, parentIdentity) || current.mode !== parentIdentity.mode || await realpath(parent) !== parent) return false;

      const file = await open(member, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        if (!stableFile(entryIdentity, await file.stat())) return false;
        // This is an exclusive publication of our independent clone inode.
        await link(member, path);
        placed = true;
        await unlink(member);
        await file.chmod(mode);
      } finally { await file.close(); }
      return true;
    } catch (cause) {
      if (placed) throw cause;
      return false;
    } finally {
      if (stage && stageIdentity) {
        try { await removeOwnArtifactCacheStage(stage, stageIdentity, entryIdentity); }
        catch { /* Ambiguous staged files must remain private. */ }
      }
    }
  }

  const write = async (key: string, entry: ArtifactByteCacheEntry) => {
    const beforeRoot = await directory();
    const manifest = join(root, `${checkedKey(key)}.json`);
    if (!entry.outputs.length || entry.outputs.length > maximumOutputs) throw invalid();
    const unique = new Map<string, Uint8Array>();
    const paths = new Set<string>();
    let payloadBytes = 0;
    const outputs = entry.outputs.map(row => {
      const { path, mode, digest } = row;
      if (typeof path !== 'string' || !path || paths.has(path) || ![0o600, 0o644, 0o755].includes(mode)
        || !digestPattern.test(digest) || !(row.contents instanceof Uint8Array)
        || row.contents.byteLength > policy.maximumEntryBytes - payloadBytes) throw invalid();
      paths.add(path);
      payloadBytes += row.contents.byteLength;
      const contents = new Uint8Array(row.contents);
      if (hash(contents) !== digest) throw invalid();
      if (!unique.has(digest)) unique.set(digest, contents);
      return { path, mode, digest, bytes: contents.byteLength };
    });
    const body = JSON.stringify({ apiVersion: fileVersion, identity: entry.identity, witness: entry.witness, outputs });
    const wire = JSON.stringify({ body, checksum: hash(body) }), metadataBytes = Buffer.byteLength(wire);
    if (metadataBytes > policy.maximumEntryBytes - payloadBytes) throw invalid();

    await withPrivateArtifactCacheWriter(root, async () => {
      let total = 0, count = 0, existingEntry: Stats | undefined;
      const existingBlobs = new Set<string>();
      const stream = await opendir(root, { bufferSize: 1 });
      try {
        await visitArtifactCacheDirectory(policy.maximumEntries, async () => (await stream.read())?.name, async name => {
          const info = await lstat(join(root, name));
          if (!ownedFile(info)) throw invalid();
          total += info.size;
          if (!Number.isSafeInteger(total)) throw invalid();
          if (name.endsWith('.blob')) existingBlobs.add(name.slice(0, -5));
          else {
            count++;
            if (name === `${key}.json`) existingEntry = info;
          }
        });
      } finally { await stream.close(); }
      if (existingEntry && !await read(key)) throw invalid(); // Preserve invalid/foreign entries.
      const pending = [...unique].filter(([digest]) => !existingBlobs.has(digest));
      const additional = pending.reduce((sum, [, contents]) => sum + contents.byteLength, 0);
      const reserved = total - (existingEntry?.size ?? 0) + metadataBytes + additional;
      if (!Number.isSafeInteger(reserved) || reserved > policy.maximumStoredBytes
        || count + (existingEntry ? 0 : 1) > policy.maximumEntries
        || existingBlobs.size + pending.length > policy.maximumEntries * maximumOutputs) throw invalid();
      for (const [digest, contents] of unique) {
        if (existingBlobs.has(digest)) await readBlob(digest, contents.byteLength);
      }
      for (const [digest, contents] of pending) await commitFile(blobPath(digest), contents, beforeRoot);
      // The manifest is the only visible cache entry. An interrupted write
      // may leave verified orphan blobs, which are counted and never evicted.
      await commitFile(manifest, wire, beforeRoot, existingEntry);
    });
  };
  return {
    read, cloneVerifiedOutput,
    async write(key, entry) {
      // A full compile can finish multiple artifacts together. Join writers
      // from this process before taking the unchanged cross-process lock.
      const queued = (pendingWrites.get(root) ?? Promise.resolve()).catch(() => {}).then(() => write(key, entry));
      pendingWrites.set(root, queued);
      try { await queued; }
      finally { if (pendingWrites.get(root) === queued) pendingWrites.delete(root); }
    },
  };
}
