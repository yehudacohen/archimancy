import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { BuildContext, Metafile } from 'esbuild';
import { canonicalJsonV1String } from '@archimancy/core';
import { context as esbuildContext } from '../bundling/compiler-esbuild-api.js';
import { decodeInstalledCompilerExecutionPublication } from '../bundling/compiler-installed-execution-publication.js';
import { decodeCompilerPortableExecutionFiles } from '../bundling/compiler-portable-execution-files.js';
import { compilerExecutionToolchainContentFiles } from '../bundling/compiler-execution-toolchain-assets.js';
import { type ApplicationDiscoveryInput, applicationDiscoveryInputsCurrent, readApplicationDiscoveryInputBytes } from './application-discovery-inputs.js';
import { observeCompilationPhase } from './compilation-observation.js';
import { assertOwnedCompilerDiscoverySourceCurrent } from './entrypoint-discovery.js';
import { compilerDiscoveryBuildOptions } from './entrypoint-discovery-build.js';
import { createDiscoveryScratchDirectory, discoveryTemporaryRoot, withDiscoveryTemporaryRoot } from './entrypoint-discovery-cleanup.js';
import { currentOriginalRuntimeDiscoveryWriter } from './local-runtime-discovery-scope.js';

/** Opaque owner of one remembered isolated discovery reply. A host creates one
 * per long-lived issuer; it carries no graph, path or authority of its own. */
export interface ApplicationDiscoveryReuse { readonly kind: 'application-discovery-reuse' }

interface RememberedDiscovery<T> {
  readonly key: string;
  readonly entrypoint: string;
  readonly reply: T;
  readonly sourceBundleDigest: string;
  readonly inputs: readonly ApplicationDiscoveryInput[];
}
interface ReuseState { entry?: RememberedDiscovery<unknown>; reproof?: KeptReproof; queue: Promise<unknown>; closed: boolean }
const remembered = new WeakMap<ApplicationDiscoveryReuse, ReuseState>();

export function createApplicationDiscoveryReuse(): ApplicationDiscoveryReuse {
  const owner: ApplicationDiscoveryReuse = Object.freeze({ kind: 'application-discovery-reuse' });
  remembered.set(owner, { queue: Promise.resolve(), closed: false });
  return owner;
}

/** Forget the remembered reply and release the kept reproof (its esbuild
 * context and reserved directory). Later calls neither remember nor reuse. */
export async function closeApplicationDiscoveryReuse(owner: ApplicationDiscoveryReuse): Promise<void> {
  const state = remembered.get(owner);
  if (!state) return;
  state.closed = true;
  delete state.entry;
  await serialized(state, () => forgetReproof(state));
}

/** Everything the Worker's evaluation can see besides module bytes: request
 * coordinates, the configuration snapshot, the working directory and the
 * inherited process environment (as a digest only). */
export function applicationDiscoveryReuseKey(request: Readonly<Record<string, unknown>>): string | undefined {
  try {
    const environment = Object.entries(process.env).filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return canonicalJsonV1String({
      apiVersion: 'archimancy.applicationDiscoveryReuseKey/v1alpha1', request, cwd: process.cwd(),
      environment: `sha256:${createHash('sha256').update(JSON.stringify(environment)).digest('hex')}`,
    });
  } catch { return undefined; }
}

export function rememberApplicationDiscovery<T extends { readonly sourceBundleDigest?: string }>(owner: ApplicationDiscoveryReuse,
  key: string, entrypoint: string, reply: T, inputs: readonly ApplicationDiscoveryInput[]): void {
  const state = remembered.get(owner);
  if (!state || state.closed) return;
  delete state.entry;
  // A kept reproof proves bytes for the entry it was opened for only.
  void serialized(state, () => forgetReproof(state)).catch(() => {});
  const sourceBundleDigest = reply.sourceBundleDigest;
  if (typeof sourceBundleDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(sourceBundleDigest)) return;
  state.entry = Object.freeze({ key, entrypoint: resolve(entrypoint), reply: structuredClone(reply), sourceBundleDigest, inputs });
}

/** The same owned worker input set used for discovery reuse. The lookup key
 * carries input bytes and import coordinates relative to the source checkout. */
export async function localCompileDiscoveryWitness(owner: ApplicationDiscoveryReuse, entrypoint: string,
  workspace: string, sourceBundleDigest: string) {
  const state = remembered.get(owner), entry = state?.entry;
  if (!state || !entry || state.closed || entry.entrypoint !== resolve(entrypoint) || entry.sourceBundleDigest !== sourceBundleDigest) return;
  const selection = await compilationWorkspaceIdentity(workspace);
  if (!selection || state.entry !== entry) return;
  const supplier = await localCompilerSupplierContentIdentity();
  if (!supplier) return;
  const digest = `sha256:${createHash('sha256').update(canonicalJsonV1String({
    sourceBundleDigest,
    supplier,
    selection,
    runtime: [process.platform, process.arch, process.versions.node, process.versions.modules, process.versions.v8],
    files: entry.inputs.map(({ path, digest }) => [relative(workspace, path), digest]),
  })).digest('hex')}`;
  return {
    digest,
    async assertCurrent() {
      const current = state.entry === entry && await compilationWorkspaceIdentity(workspace) === selection
        && await localCompilerSupplierContentIdentity() === supplier
        && await serialized(state, () => reproveBundle(state, entry))
        && await applicationDiscoveryInputsCurrent(entry.inputs);
      return current && state.entry === entry;
    },
  };
}

/** @internal Content identity shared by retained Local build outputs. */
export async function localCompilerSupplierContentIdentity() {
  const compilerRoot = dirname(fileURLToPath(import.meta.resolve('@archimancy/compiler')));
  return compilerOutputIdentity(compilerRoot, compilerExecutionToolchainContentFiles());
}

/** The nearest lock and application metadata are source-owned coordinates.
 * Search again on reproof so a newly introduced closer lock invalidates a hit. */
async function compilationWorkspaceIdentity(workspace: string): Promise<string | undefined> {
  const manifest = await readApplicationDiscoveryInputBytes(join(workspace, 'package.json'), 1024 ** 2);
  if (!manifest) return;
  for (let directory = workspace; dirname(directory) !== directory; directory = dirname(directory)) {
    const path = join(directory, 'bun.lock');
    const lock = await readApplicationDiscoveryInputBytes(path, 16 * 1024 ** 2).catch((cause: unknown) => {
      if (cause && typeof cause === 'object' && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'ENOENT') return null;
      throw cause;
    });
    if (lock === null) continue;
    if (lock) return createHash('sha256').update(JSON.stringify([
      relative(workspace, path), createHash('sha256').update(manifest).digest('hex'), createHash('sha256').update(lock).digest('hex'),
    ])).digest('hex');
    return;
  }
  return undefined;
}

/** Select compiler-family member locations from the existing package
 * publication. A workspace uses the publishable packages' emitted contents.
 * The paths are proof coordinates only. The key contains logical names and
 * bytes, so replacing an installation with identical contents keeps the key. */
async function compilerOutputIdentity(directory: string, toolchain: ReturnType<typeof compilerExecutionToolchainContentFiles>): Promise<string | undefined> {
  const compilerPackage = dirname(directory), packageParent = dirname(compilerPackage);
  const packages = new Map<string, string>([['@archimancy/compiler', compilerPackage]]);
  if (basename(packageParent) === 'packages') {
    for (const entry of await readdir(packageParent, { withFileTypes: true })) {
      if (entry.isDirectory()) packages.set(`@archimancy/${entry.name}`, join(packageParent, entry.name));
    }
  } else {
    const bytes = await readApplicationDiscoveryInputBytes(join(directory, 'compiler-execution-unit-portable.json'), 4 * 1024 ** 2);
    if (!bytes) return;
    const raw: unknown = JSON.parse(bytes.toString('utf8'));
    const publication = raw && typeof raw === 'object' && Reflect.get(raw, 'schema') === 'compiler-portable-execution-files/v2'
      ? decodeInstalledCompilerExecutionPublication(raw) : decodeCompilerPortableExecutionFiles(raw);
    const importer = pathToFileURL(join(compilerPackage, 'package.json'));
    for (const member of publication.packages) {
      if (!member.name.startsWith('@archimancy/') || packages.has(member.name)) continue;
      const resolved = findPackageJSON(member.name, importer);
      if (!resolved) return;
      packages.set(member.name, dirname(resolved));
    }
  }
  if (packages.size > 256) return;
  const files = [...toolchain.files, toolchain.executable].map((path, position) => ({ path, coordinate: `esbuild:${position}` }));
  for (const [name, root] of packages) {
    const dist = join(root, 'dist');
    const entries = await readdir(dist, { recursive: true, withFileTypes: true }).catch((cause: unknown) => {
      if (basename(packageParent) === 'packages' && name !== '@archimancy/compiler' && cause && typeof cause === 'object'
        && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'ENOENT') return [];
      throw cause;
    });
    if (!entries.length) continue;
    files.push({ path: join(root, 'package.json'), coordinate: `${name}:package.json` });
    for (const entry of entries) {
      if (!/\.(?:[cm]?[jt]s|json|wasm)$/u.test(entry.name) || entry.name.endsWith('.d.ts') || entry.name === 'compiler-execution-unit.json') continue;
      if (!entry.isFile() || files.length >= 16_384) return;
      const path = join(entry.parentPath, entry.name);
      files.push({ path, coordinate: `${name}:dist/${relative(dist, path)}` });
    }
  }
  files.sort((a, b) => a.coordinate < b.coordinate ? -1 : a.coordinate > b.coordinate ? 1 : 0);
  let seen = 0;
  const hash = createHash('sha256');
  for (const { path, coordinate } of files) {
    const bytes = await readApplicationDiscoveryInputBytes(path, Math.min(128 * 1024 ** 2 - seen, 64 * 1024 ** 2));
    if (!bytes) return;
    seen += bytes.byteLength;
    if (seen > 128 * 1024 ** 2) return;
    hash.update(canonicalJsonV1String([coordinate, createHash('sha256').update(bytes).digest('hex')]));
  }
  return hash.digest('hex');
}

/** A fresh copy of the remembered reply, only when the request key is equal,
 * every witnessed module file has its exact bytes, and the byte-only reproof
 * rebuilds the exact discovery bundle (without evaluating it). Any mismatch
 * forgets the entry and returns undefined, so the caller discovers afresh. */
export async function reuseApplicationDiscovery<T>(owner: ApplicationDiscoveryReuse, key: string, entrypoint: string): Promise<T | undefined> {
  const state = remembered.get(owner), entry = state?.entry;
  if (!state || !entry || state.closed) return;
  const current = entry.key === key && entry.entrypoint === resolve(entrypoint)
    && await applicationDiscoveryInputsCurrent(entry.inputs)
    && await observeCompilationPhase('discovery-reuse-reproof', () => serialized(state, () => reproveBundle(state, entry)));
  if (!current || state.entry !== entry) {
    if (state.entry === entry) delete state.entry;
    await observeCompilationPhase('discovery-reuse-changed', async () => {});
    return;
  }
  await observeCompilationPhase('discovery-reuse-applied', async () => {});
  // typecast: the entry was remembered from this same caller's reply type.
  return structuredClone(entry.reply) as T;
}

function serialized<T>(state: ReuseState, use: () => Promise<T>): Promise<T> {
  const next = state.queue.then(use, use);
  state.queue = next.catch(() => {});
  return next;
}

/** The kept esbuild context first, then a fresh context. Either way the
 * verdict compares the exact bundle bytes with the remembered digest. */
async function reproveBundle(state: ReuseState, entry: RememberedDiscovery<unknown>): Promise<boolean> {
  const kept = state.reproof;
  if (kept && kept.entrypoint === entry.entrypoint) {
    const verdict = await kept.reprove(entry.sourceBundleDigest);
    if (verdict === 'current' && kept.reusable) return true;
    await forgetReproof(state);
    if (verdict !== 'unproved') return verdict === 'current';
  } else if (kept) await forgetReproof(state);
  const opened = await openKeptReproof(entry.entrypoint);
  if (!opened) return reproveBundleOnce(entry.entrypoint, entry.sourceBundleDigest);
  const verdict = await opened.reprove(entry.sourceBundleDigest);
  if (verdict === 'current' && opened.reusable && !state.closed && state.entry === entry) state.reproof = opened;
  else await opened.dispose();
  return verdict === 'current';
}

async function forgetReproof(state: ReuseState): Promise<void> {
  const kept = state.reproof;
  delete state.reproof;
  await kept?.dispose();
}

/** Rebuild the bundle at the Worker's own directory depth: esbuild renders
 * absolute external paths relative to the output file. */
async function reproveBundleOnce(entrypoint: string, sourceBundleDigest: string): Promise<boolean> {
  const root = discoveryTemporaryRoot();
  const directory = await createDiscoveryScratchDirectory(root, 'isolated-discovery-');
  try {
    await withDiscoveryTemporaryRoot(directory, () => assertOwnedCompilerDiscoverySourceCurrent(entrypoint, sourceBundleDigest));
    return true;
  } catch { return false; }
  // @environment user ARCHIMANCY_KEEP_TMP: Set to `1` to keep the compiler's temporary discovery directories for
  //   debugging.
  finally { if (process.env.ARCHIMANCY_KEEP_TMP !== '1') await rm(directory, { recursive: true, force: true }); }
}
/** A byte-only discovery reproof that keeps its esbuild context between calls.
 * esbuild's rebuild reuses a cached file's contents while the file keeps its
 * (inode, size, mtime), so it can miss a same-size edit that restores mtime.
 * Each rebuild therefore also proves that every file it read, and every
 * package.json/tsconfig.json/jsconfig.json beside an input, keeps its full stat
 * identity (including ctime, which no write can restore) since a fresh read
 * that began after the file's last change. Anything else is 'unproved', and
 * the caller reproves with a fresh context. */
interface KeptReproof {
  readonly entrypoint: string;
  /** True while the context's caches are proved to hold current bytes. */
  readonly reusable: boolean;
  reprove(expectedDigest: string): Promise<'current' | 'changed' | 'unproved'>;
  dispose(): Promise<void>;
}

/** esbuild's own modification-key safety gap: a change within this window of
 * a read is not trusted to be visible in timestamps yet. */
const quietWindowNs = 3_000_000_000n;
const maximumWitnessedFiles = 65_536;
const configurationNames = ['package.json', 'tsconfig.json', 'jsconfig.json'];

async function openKeptReproof(entrypoint: string): Promise<KeptReproof | undefined> {
  // The Local compiler child reproves through its issued writer instead.
  if (await currentOriginalRuntimeDiscoveryWriter()) return undefined;
  const root = discoveryTemporaryRoot();
  const directory = await createDiscoveryScratchDirectory(root, 'isolated-discovery-');
  const removeDirectory = () => process.env.ARCHIMANCY_KEEP_TMP === '1' ? Promise.resolve() : rm(directory, { recursive: true, force: true });
  const workingDirectory = process.cwd();
  let context: BuildContext<{ write: false; metafile: true }> | undefined;
  try {
    const reproofDirectory = await mkdtemp(join(directory, 'discovery-reproof-'));
    const outfile = join(reproofDirectory, 'entrypoint.mjs');
    context = await withDiscoveryTemporaryRoot(directory, () =>
      esbuildContext({ ...compilerDiscoveryBuildOptions(entrypoint, outfile), write: false as const, metafile: true as const }));
  } catch { await removeDirectory(); return undefined; }
  const held = context;
  let witnessed: ReadonlyMap<string, string> | undefined, disposed: Promise<void> | undefined;
  return {
    entrypoint,
    get reusable() { return witnessed !== undefined && !disposed; },
    async reprove(expectedDigest) {
      if (disposed || process.cwd() !== workingDirectory) return 'unproved';
      const kept = witnessed;
      witnessed = undefined;
      const startedNs = BigInt(Date.now()) * 1_000_000n;
      let bytes: Uint8Array | undefined, metafile: Metafile | undefined;
      try {
        const result = await withDiscoveryTemporaryRoot(directory, () => observeCompilationPhase('bundling', () => held.rebuild()));
        if (result.errors.length === 0 && result.outputFiles?.length === 1) {
          bytes = result.outputFiles[0]?.contents; metafile = result.metafile;
        }
      } catch { /* Refused below. */ }
      if (!bytes) return kept ? 'unproved' : 'changed';
      const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
      const identities = metafile ? await witnessReproofFiles(metafile, workingDirectory) : undefined;
      if (kept) {
        // Cached contents are trusted only for exactly the same, unchanged files.
        if (!identities || !sameIdentities(kept, identities.identities)) return 'unproved';
        if (digest !== expectedDigest) return 'changed';
        witnessed = kept;
        return 'current';
      }
      // A fresh context read every file, so its verdict is exact for this call.
      // Keep its caches only when nothing it read changed close to that read.
      if (digest !== expectedDigest) return 'changed';
      if (identities && identities.latestChangeNs < startedNs - quietWindowNs) witnessed = identities.identities;
      return 'current';
    },
    dispose() {
      disposed ??= (async () => { witnessed = undefined; try { await held.dispose(); } finally { await removeDirectory(); } })();
      return disposed;
    },
  };
}

function sameIdentities(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
  if (left.size !== right.size) return false;
  for (const [path, identity] of left) if (right.get(path) !== identity) return false;
  return true;
}

/** Full stat identity of every file the build read (metafile inputs) and of
 * each resolver configuration file in their directories and those of the
 * absolute externals, or undefined when an input is not a plain file. */
async function witnessReproofFiles(metafile: Metafile, workingDirectory: string)
  : Promise<{ readonly identities: ReadonlyMap<string, string>; readonly latestChangeNs: bigint } | undefined> {
  const files = new Set<string>(), directories = new Set<string>();
  const addDirectories = (path: string) => {
    for (let directory = dirname(path); !directories.has(directory); directory = dirname(directory)) {
      directories.add(directory);
      if (dirname(directory) === directory) break;
    }
  };
  for (const path of Object.keys(metafile.inputs)) {
    if (/^[a-z][a-z0-9+.-]*:/iu.test(path) || path.includes('\0')) return undefined;
    const file = resolve(workingDirectory, path);
    files.add(file); addDirectories(file);
  }
  for (const output of Object.values(metafile.outputs)) {
    for (const edge of output.imports) {
      if (!edge.external) continue;
      if (edge.path.startsWith('file:')) {
        try { addDirectories(fileURLToPath(edge.path)); } catch { return undefined; }
      } else if (isAbsolute(edge.path)) addDirectories(edge.path);
    }
  }
  for (const directory of directories) for (const name of configurationNames) files.add(join(directory, name));
  if (files.size > maximumWitnessedFiles) return undefined;
  const identities = new Map<string, string>();
  let latestChangeNs = 0n;
  const paths = [...files];
  for (let offset = 0; offset < paths.length; offset += 256) {
    await Promise.all(paths.slice(offset, offset + 256).map(async path => {
      try {
        const metadata = await stat(path, { bigint: true });
        identities.set(path, `${metadata.dev}:${metadata.ino}:${metadata.mode}:${metadata.size}:${metadata.mtimeNs}:${metadata.ctimeNs}`);
        if (metadata.mtimeNs > latestChangeNs) latestChangeNs = metadata.mtimeNs;
        if (metadata.ctimeNs > latestChangeNs) latestChangeNs = metadata.ctimeNs;
      } catch (cause) {
        // Absent configuration is part of the identity; a later file is new.
        identities.set(path, cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT' ? 'absent' : 'unreadable');
      }
    }));
  }
  if ([...identities.values()].includes('unreadable')) return undefined;
  return { identities, latestChangeNs };
}
