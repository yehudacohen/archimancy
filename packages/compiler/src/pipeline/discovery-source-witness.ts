import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Result } from '@archimancy/core';
import { build, withCompilerBuildPurpose } from '../bundling/observed-esbuild.js';
import type { Metafile } from 'esbuild';
import { createDiscoveryScratchDirectory, removeDiscoveryScratch, discoveryTemporaryRoot } from './entrypoint-discovery-cleanup.js';
import { currentOriginalRuntimeDiscoveryWriter } from './local-runtime-discovery-scope.js';
import { compilerDiscoveryBuildOptions } from './entrypoint-discovery-build.js';
import { failLocalRuntimeSourceReproof } from './local-runtime-source-reproof.js';
import { type EntrypointExports } from './entrypoint-contracts.js';


interface DiscoverySourceFileWitness {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly sha256?: string;
}
interface DiscoverySourceDirectoryWitness {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}
type DiscoverySourceConfigWitness =
  | Readonly<{ path: string; absent: true }>
  | Readonly<{ path: string; dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }>;
interface DiscoverySourceWitness {
  readonly workingDirectory: string;
  readonly files: readonly DiscoverySourceFileWitness[];
  readonly directories: readonly DiscoverySourceDirectoryWitness[];
  readonly ancestorConfigs: readonly DiscoverySourceConfigWitness[];
}

interface OwnedDiscoverySnapshot {
  readonly entrypoint: string;
  digest: string | undefined;
  result?: Promise<Result<EntrypointExports>>;
  bundleMismatch?: true;
  closed: boolean;
  inputDirectories?: readonly string[];
  workingDirectory?: string;
  sourceWitness?: DiscoverySourceWitness;
  materialized?: ReadonlyMap<string, unknown>;
}
export const ownedDiscoverySnapshot = new AsyncLocalStorage<OwnedDiscoverySnapshot>();
/** @internal Same-process cache of materialized graph/profile selection owned by this discovery snapshot. */
export function rememberOwnedDiscoveryMaterialization(entrypoint: string, key: string, value: unknown): void {
  const scope = ownedDiscoverySnapshot.getStore();
  if (!scope || scope.closed || scope.bundleMismatch || scope.entrypoint !== entrypoint) return;
  const current = scope.materialized instanceof Map ? scope.materialized : new Map<string, unknown>();
  if (current.size < 8) {
    current.set(key, value);
    scope.materialized = current;
  }
}
/** @internal Read a same-process materialized graph/profile selection owned by this discovery snapshot. */
export function currentOwnedDiscoveryMaterialization(entrypoint: string, key: string): unknown {
  const scope = ownedDiscoverySnapshot.getStore();
  if (!scope || scope.closed || scope.bundleMismatch || scope.entrypoint !== entrypoint) return undefined;
  return scope.materialized?.get(key);
}
/** Directory candidates from this child's actual joined, matching discovery.
 * A later target must still prove its own file and configuration coverage. */
export function currentOwnedDiscoveryInputDirectories(entrypoint: string): readonly string[] | undefined {
  const scope = ownedDiscoverySnapshot.getStore();
  if (!scope || scope.closed || scope.bundleMismatch || scope.entrypoint !== entrypoint
    || process.cwd() !== scope.workingDirectory) return undefined;
  return scope.inputDirectories;
}

export function collectDiscoveryInputDirectories(metafile: Metafile | undefined, cwd: string): readonly string[] | undefined {
  if (!metafile || !isAbsolute(cwd) || resolve(cwd) !== cwd) return;
  const directories = new Set<string>();
  let seen = 0;
  const observe = (path: string) => {
    if (++seen > 16384 || path.length > 4096 || /[\0\r\n]/u.test(path)) return false;
    if (!path || path.startsWith('<')) return false;
    let lexical: string;
    if (path.startsWith('file:')) {
      const url = new URL(path);
      if (url.hash || url.search) return false;
      lexical = fileURLToPath(url);
    } else {
      if (/^[a-z][a-z0-9+.-]*:/iu.test(path) && !isAbsolute(path)) return false;
      lexical = resolve(cwd, path);
    }
    directories.add(dirname(lexical));
    return directories.size <= 256;
  };
  try {
    for (const path in metafile.inputs) {
      if (Object.hasOwn(metafile.inputs, path) && !observe(path)) return;
    }
    for (const name in metafile.outputs) {
      if (!Object.hasOwn(metafile.outputs, name)) continue;
      for (const edge of metafile.outputs[name]?.imports ?? []) {
        if (!edge.external || !(edge.path.startsWith('file:') || isAbsolute(edge.path))) continue;
        if (!observe(edge.path)) return;
      }
    }
    return directories.size ? Object.freeze([...directories].sort()) : undefined;
  } catch {
    return undefined;
  }
}

const discoveryWitnessAbsent = (cause: unknown) =>
  !!cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT';

function resolveDiscoveryInputPath(rawPath: string, cwd: string): string | undefined {
  if (!rawPath || rawPath.startsWith('<') || rawPath.length > 4096 || /[\0\r\n]/u.test(rawPath)) return undefined;
  if (rawPath.startsWith('file:')) {
    const url = new URL(rawPath);
    if (url.hash || url.search) return undefined;
    return fileURLToPath(url);
  }
  if (/^[a-z][a-z0-9+.-]*:/iu.test(rawPath) && !isAbsolute(rawPath)) return undefined;
  return resolve(cwd, rawPath);
}

const discoveryWitnessConcurrency = 32;

async function mapDiscoveryWitnessBounded<TItem, TResult>(
  items: readonly TItem[],
  visit: (item: TItem) => Promise<TResult | undefined>,
): Promise<readonly TResult[] | undefined> {
  if (!items.length) return [];
  const results = new Array<TResult>(items.length);
  let nextIndex = 0;
  let failed = false;
  const workerCount = Math.min(discoveryWitnessConcurrency, items.length);
  const worker = async () => {
    while (!failed) {
      const index = nextIndex++;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) { failed = true; return; }
      const value = await visit(item);
      if (value === undefined) { failed = true; return; }
      results[index] = value;
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return failed ? undefined : results;
}

/** Captures a strict same-process input witness for a completed discovery bundle.
 * Any uncertainty (virtual input, symlink leaf, or file/directory modified at or
 * after bundle start) withholds the witness so reproof runs full esbuild. */
export async function captureDiscoverySourceWitness(
  metafile: Metafile | undefined,
  cwd: string,
  entrypoint: string,
  bundleStartedNs: bigint,
): Promise<DiscoverySourceWitness | undefined> {
  if (!metafile || !isAbsolute(cwd) || resolve(cwd) !== cwd) return undefined;
  const inputPaths = new Set<string>();
  const dirPaths = new Set<string>([dirname(entrypoint)]);
  try {
    for (const key in metafile.inputs) {
      if (!Object.hasOwn(metafile.inputs, key)) continue;
      const lexical = resolveDiscoveryInputPath(key, cwd);
      if (!lexical) return undefined;
      inputPaths.add(lexical);
      dirPaths.add(dirname(lexical));
      if (inputPaths.size > 16384 || dirPaths.size > 4096) return undefined;
    }
    if (!inputPaths.size) return undefined;
    const files = await mapDiscoveryWitnessBounded([...inputPaths], async (path): Promise<DiscoverySourceFileWitness | undefined> => {
      const before = await lstat(path, { bigint: true });
      if (!before.isFile() || before.isSymbolicLink() || before.mtimeNs >= bundleStartedNs || before.ctimeNs >= bundleStartedNs) {
        return undefined;
      }
      if (!path.includes('/node_modules/')) {
        const bytes = await readFile(path);
        const after = await lstat(path, { bigint: true });
        if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size
          || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
          return undefined;
        }
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        return Object.freeze({ path, dev: before.dev, ino: before.ino, size: before.size, mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs, sha256 });
      }
      return Object.freeze({ path, dev: before.dev, ino: before.ino, size: before.size, mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs });
    });
    if (!files) return undefined;
    const directories = await mapDiscoveryWitnessBounded([...dirPaths], async (dir): Promise<DiscoverySourceDirectoryWitness | undefined> => {
      const stat = await lstat(dir, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mtimeNs >= bundleStartedNs || stat.ctimeNs >= bundleStartedNs) {
        return undefined;
      }
      return Object.freeze({ path: dir, dev: stat.dev, ino: stat.ino, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs });
    });
    if (!directories) return undefined;
    const ancestorConfigs: DiscoverySourceConfigWitness[] = [];
    const seenAncestors = new Set<string>();
    for (let current = dirname(entrypoint), depth = 0; depth < 64 && !seenAncestors.has(current); depth++) {
      seenAncestors.add(current);
      for (const name of ['package.json', 'tsconfig.json', 'jsconfig.json']) {
        const configPath = join(current, name);
        try {
          const stat = await lstat(configPath, { bigint: true });
          if (!stat.isFile() || stat.isSymbolicLink() || stat.mtimeNs >= bundleStartedNs || stat.ctimeNs >= bundleStartedNs) {
            return undefined;
          }
          ancestorConfigs.push(Object.freeze({ path: configPath, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs }));
        } catch (cause) {
          if (!discoveryWitnessAbsent(cause)) return undefined;
          ancestorConfigs.push(Object.freeze({ path: configPath, absent: true }));
        }
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return Object.freeze({
      workingDirectory: cwd,
      files: Object.freeze(files),
      directories: Object.freeze(directories),
      ancestorConfigs: Object.freeze(ancestorConfigs),
    });
  } catch {
    return undefined;
  }
}

async function verifyDiscoverySourceWitness(witness: DiscoverySourceWitness): Promise<boolean> {
  if (process.cwd() !== witness.workingDirectory) return false;
  try {
    const dirsOk = await mapDiscoveryWitnessBounded(witness.directories, async (dir) => {
      const stat = await lstat(dir.path, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== dir.dev || stat.ino !== dir.ino
        || stat.mtimeNs !== dir.mtimeNs || stat.ctimeNs !== dir.ctimeNs) {
        return undefined;
      }
      return true;
    });
    if (!dirsOk) return false;
    for (const config of witness.ancestorConfigs) {
      try {
        const stat = await lstat(config.path, { bigint: true });
        if ('absent' in config || !stat.isFile() || stat.isSymbolicLink() || stat.dev !== config.dev
          || stat.ino !== config.ino || stat.size !== config.size || stat.mtimeNs !== config.mtimeNs || stat.ctimeNs !== config.ctimeNs) {
          return false;
        }
      } catch (cause) {
        if ('absent' in config && discoveryWitnessAbsent(cause)) continue;
        return false;
      }
    }
    const filesOk = await mapDiscoveryWitnessBounded(witness.files, async (file) => {
      const stat = await lstat(file.path, { bigint: true });
      if (!stat.isFile() || stat.isSymbolicLink() || stat.dev !== file.dev || stat.ino !== file.ino
        || stat.size !== file.size || stat.mtimeNs !== file.mtimeNs || stat.ctimeNs !== file.ctimeNs) {
        return undefined;
      }
      if (file.sha256 !== undefined) {
        const digest = createHash('sha256').update(await readFile(file.path)).digest('hex');
        if (digest !== file.sha256) return undefined;
      }
      return true;
    });
    return filesOk !== undefined;
  } catch {
    return false;
  }
}

/** @internal One child-owned evaluation. A planning child that has not yet
 * received an emission request captures the first owned bundle digest. */
export async function withOwnedCompilerDiscoverySnapshot<T>(entrypoint: string, digest: string | undefined, use: () => Promise<T>): Promise<T> {
  const snapshot: OwnedDiscoverySnapshot = { entrypoint, digest, closed: false };
  try { return await ownedDiscoverySnapshot.run(snapshot, use); }
  finally { snapshot.closed = true; await snapshot.result?.catch(()=>{}); delete snapshot.result; delete snapshot.materialized; }
}

/** @internal A prepared child still owns the original module objects. Reprove
 * its bundle and resolver before handing them to the existing emitter. */
export async function assertPreparedCompilerDiscoveryCurrent(entrypoint: string, digest: string): Promise<void> {
  const snapshot = ownedDiscoverySnapshot.getStore();
  if (!snapshot || snapshot.closed || snapshot.entrypoint !== entrypoint || snapshot.digest !== digest
    || snapshot.bundleMismatch || !(await snapshot.result)?.ok) {
    failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH');
  }
  await assertOwnedCompilerDiscoverySourceCurrent(entrypoint, digest);
  if (snapshot.closed) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH');
}

export function bundleEntrypointDiscovery(entrypoint: string, discoveryBundle: string, footprint=false) {
  return build({...compilerDiscoveryBuildOptions(entrypoint,discoveryBundle),...(footprint?{metafile:true}:{})});
}
/** @internal Byte-only final source reproof. Rebuilds the deterministic discovery
 * bundle without evaluating it; emission cannot cache changed imported bytes
 * under the earlier discovery identity. */
export async function assertOwnedCompilerDiscoverySourceCurrent(entrypoint: string, expectedDigest: string): Promise<void> {
  const writer = await currentOriginalRuntimeDiscoveryWriter();
  const snapshot = ownedDiscoverySnapshot.getStore();
  if (snapshot && !snapshot.closed && !snapshot.bundleMismatch
    && snapshot.entrypoint === entrypoint && snapshot.digest === expectedDigest
    && snapshot.sourceWitness && await verifyDiscoverySourceWitness(snapshot.sourceWitness)) {
    return;
  }
  if (writer) {
    const bytes = await withCompilerBuildPurpose('source-reproof', () =>
      writer.reprove(file => build({ ...compilerDiscoveryBuildOptions(entrypoint,file), write:false })));
    if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== expectedDigest) {
      failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_FINAL_BUNDLE_MISMATCH');
    }
    return;
  }
  const temporaryRoot = discoveryTemporaryRoot();
  const root = await createDiscoveryScratchDirectory(temporaryRoot, 'discovery-reproof-');
  try {
    const source = join(root, 'entrypoint.mjs');
    await withCompilerBuildPurpose('source-reproof', () => bundleEntrypointDiscovery(entrypoint, source));
    if ('sha256:' + createHash('sha256').update(await readFile(source)).digest('hex') !== expectedDigest) {
      failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_FINAL_BUNDLE_MISMATCH');
    }
  } finally { await removeDiscoveryScratch(root); }
}
