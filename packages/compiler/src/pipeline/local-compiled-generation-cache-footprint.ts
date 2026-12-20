import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compilerExecutionUnitDigestForApi } from '../bundling/compiler-execution-unit.js';
import { visitArtifactCacheWire } from '../bundling/artifact-cache-wire.js';
import { localDevRuntimeFootprintRoots } from './local-dev-runtime-footprint-roots.js';
import { type LocalRuntimeCompilerEmissionResult, snapshotLocalRuntimeCompilerEmissionResult, snapshotLocalRuntimeCompilerJson } from './local-runtime-compiler-process.js';

export type CachedToolchainApiReference = Readonly<{
  readonly apiURL: string;
  readonly apiDigest: string;
  readonly currentnessDigest: string;
}>;

export interface CachedCompilerResultContext {
  readonly outDir: string;
  readonly captureRuntimeFootprint: boolean;
  readonly entrypoint: string;
  readonly discoveryRootDirectory?: string;
  readonly ownedToolchain: boolean;
  readonly toolchainApi?: CachedToolchainApiReference;
}

const generationPrefix = '<generation>/';
const discoveryRootPlaceholder = '<discovery-root>';
const discoveryBundlePlaceholder = '<discovery-bundle-url>';
const sourceDiscoveryBundlePlaceholder = '<source-discovery-bundle-url>';
const maximumExternalFileBytes = 16 * 1024 * 1024;
const maximumExternalTotalBytes = 128 * 1024 * 1024;

function corrupt(): never {
  throw new Error('LOCAL_COMPILE_CACHE_ENTRY_CORRUPT');
}

function sourceChanged(): never {
  throw new Error('LOCAL_COMPILE_CACHE_SOURCE_CHANGED');
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function sameStatIdentity(a: Pick<Stats, 'dev' | 'ino' | 'mode' | 'uid' | 'gid' | 'nlink' | 'size' | 'mtimeMs' | 'ctimeMs'>, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid
    && a.gid === b.gid && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function statIdentity(info: Stats) {
  return Object.freeze({
    dev: info.dev, ino: info.ino, mode: info.mode, uid: info.uid, gid: info.gid,
    nlink: info.nlink, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs,
  });
}

function relocateGenerationPaths(value: unknown, root: string, action: 'store' | 'restore'): unknown {
  const map = (entry: unknown): unknown => {
    if (typeof entry === 'string') {
      if (action === 'restore' && entry.startsWith(generationPrefix)) {
        const path = entry.slice(generationPrefix.length);
        if (isAbsolute(path) || path.split('/').some(segment => !segment || segment === '.' || segment === '..')) corrupt();
        return join(root, path);
      }
      if (action === 'store' && (entry === root || entry.startsWith(root + sep))) {
        return entry === root ? '<generation>' : generationPrefix + relative(root, entry);
      }
      if (action === 'restore' && entry === '<generation>') return root;
      return entry;
    }
    if (Array.isArray(entry)) return entry.map(map);
    if (entry && typeof entry === 'object') return Object.fromEntries(Object.entries(entry).map(([key, item]) => [key, map(item)]));
    return entry;
  };
  return map(value);
}

function containsSessionPath(value: unknown, forbidden: readonly string[]): boolean {
  if (!forbidden.length) return false;
  if (typeof value === 'string') return forbidden.some(prefix => value.includes(prefix));
  if (Array.isArray(value)) return value.some(item => containsSessionPath(item, forbidden));
  if (value && typeof value === 'object') return Object.values(value).some(item => containsSessionPath(item, forbidden));
  return false;
}

async function reverifyExternalFileRow(row: {
  readonly path: string;
  readonly realPath: string;
  readonly before: {
    readonly dev: number; readonly ino: number; readonly mode: number; readonly uid: number; readonly gid: number;
    readonly nlink: number; readonly size: number; readonly mtimeMs: number; readonly ctimeMs: number;
  };
  readonly digest: string;
}, allowedRoots: readonly string[], remainingBytes: number) {
  if (!allowedRoots.some(root => inside(root, row.path))) sourceChanged();
  let canonical: string;
  let named: Stats;
  let target: Stats;
  try {
    canonical = await realpath(row.path);
    if (!allowedRoots.some(root => inside(root, canonical))) sourceChanged();
    named = await stat(row.path);
    target = await lstat(canonical);
  } catch {
    sourceChanged();
  }
  if (!named.isFile() || !target.isFile() || target.isSymbolicLink()) sourceChanged();
  if (!Number.isSafeInteger(named.size) || named.size < 0 || named.size > maximumExternalFileBytes || named.size > remainingBytes) sourceChanged();
  if (canonical === row.realPath && sameStatIdentity(row.before, named)) {
    return { row, bytes: named.size };
  }
  // Metadata changed (for example touch or identical reinstall). Re-hash exact
  // bytes before accepting the updated stat snapshot; any content drift misses.
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    sourceChanged();
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameStatIdentity(named, opened)) sourceChanged();
    const hash = createHash('sha256');
    await visitArtifactCacheWire(opened.size, maximumExternalFileBytes,
      async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead,
      chunk => { hash.update(chunk); });
    if (!sameStatIdentity(opened, await handle.stat()) || !sameStatIdentity(opened, await stat(row.path))
      || await realpath(row.path) !== canonical) sourceChanged();
    if (hash.digest('hex') !== row.digest) sourceChanged();
    return { row: Object.freeze({ path: row.path, realPath: canonical, before: statIdentity(opened), digest: row.digest }), bytes: opened.size };
  } catch (cause) {
    if (cause instanceof Error && cause.message === 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED') throw cause;
    sourceChanged();
  } finally {
    await handle.close();
  }
}

/** Relocate a verified cold compiler result into a root- and lease-independent
 * cache payload. Returns undefined when a warm-tier result lacks a complete,
 * session-independent runtime footprint. */
export async function prepareCachedCompilerResultForStore(
  compiled: LocalRuntimeCompilerEmissionResult,
  context: CachedCompilerResultContext,
): Promise<unknown> {
  const snapshot = snapshotLocalRuntimeCompilerJson(compiled);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return undefined;
  const baseEntries = Object.entries(snapshot)
    .filter(([key]) => key !== 'runtimeFootprint' && key !== 'workflowQualification' && key !== 'compilerUnitSealDigest');
  const relocatedBase = relocateGenerationPaths(Object.fromEntries(baseEntries), context.outDir, 'store');
  if (!context.captureRuntimeFootprint) return relocatedBase;
  const footprint = compiled.runtimeFootprint;
  if (!footprint) return undefined;
  if (footprint.state === 'unavailable') {
    if (footprint.check !== 'unsupported') return undefined;
    if (!relocatedBase || typeof relocatedBase !== 'object' || Array.isArray(relocatedBase)) return undefined;
    return { ...relocatedBase, runtimeFootprint: footprint };
  }
  const forbidden = [
    context.outDir,
    ...(context.discoveryRootDirectory ? [context.discoveryRootDirectory] : []),
    ...(context.toolchainApi ? [context.toolchainApi.apiURL] : []),
  ];
  if (containsSessionPath(footprint.baseline, forbidden) || containsSessionPath(footprint.resolutions, forbidden)) return undefined;
  let bundlePath: string;
  try { bundlePath = fileURLToPath(footprint.bundleURL); } catch { return undefined; }
  let storedBundleURL: string;
  if (context.discoveryRootDirectory) {
    if (!inside(context.discoveryRootDirectory, bundlePath)) return undefined;
    storedBundleURL = discoveryBundlePlaceholder;
  } else {
    const sourceRoot = await realpath(dirname(context.entrypoint)).catch(() => undefined);
    if (!sourceRoot || !inside(sourceRoot, bundlePath)) return undefined;
    storedBundleURL = sourceDiscoveryBundlePlaceholder;
  }
  let sawDiscoveryRoot = false;
  const storedRoots: string[] = [];
  for (const root of footprint.roots) {
    if (context.discoveryRootDirectory && root === context.discoveryRootDirectory) {
      sawDiscoveryRoot = true;
      storedRoots.push(discoveryRootPlaceholder);
      continue;
    }
    if (root === context.outDir || inside(context.outDir, root)
      || (context.discoveryRootDirectory && inside(context.discoveryRootDirectory, root))) return undefined;
    storedRoots.push(root);
  }
  if (Boolean(context.discoveryRootDirectory) !== sawDiscoveryRoot) return undefined;
  storedRoots.sort();
  let storedCompilerUnit = footprint.compilerUnit;
  let cachedCompilerUnitApiDigest: string | undefined;
  if (context.ownedToolchain && footprint.compilerUnit) {
    const sealDigest = compiled.compilerUnitSealDigest;
    const api = context.toolchainApi;
    if (!sealDigest || !api) return undefined;
    if (compilerExecutionUnitDigestForApi(footprint.compilerUnit, sealDigest, api) !== footprint.compilerUnit.digest) return undefined;
    storedCompilerUnit = {
      ...footprint.compilerUnit,
      digest: compilerExecutionUnitDigestForApi(footprint.compilerUnit, sealDigest),
    };
    cachedCompilerUnitApiDigest = api.apiDigest;
  }
  const storedFootprint = {
    ...footprint,
    bundleURL: storedBundleURL,
    roots: storedRoots,
    ...(storedCompilerUnit ? { compilerUnit: storedCompilerUnit } : {}),
  };
  if (!relocatedBase || typeof relocatedBase !== 'object' || Array.isArray(relocatedBase)) return undefined;
  return {
    ...relocatedBase,
    runtimeFootprint: storedFootprint,
    ...(compiled.compilerUnitSealDigest ? { compilerUnitSealDigest: compiled.compilerUnitSealDigest } : {}),
    ...(cachedCompilerUnitApiDigest ? { cachedCompilerUnitApiDigest } : {}),
  };
}

/** Restore a cached compiler result into a fresh generation directory and
 * rebind warm-tier discovery root, owned toolchain lease and external file stats. */
export async function restoreCachedCompilerResult(
  raw: unknown,
  context: CachedCompilerResultContext,
): Promise<LocalRuntimeCompilerEmissionResult> {
  const snapshot = snapshotLocalRuntimeCompilerJson(raw);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) corrupt();
  const cachedApiDigest = Reflect.get(snapshot, 'cachedCompilerUnitApiDigest');
  const rawWithoutMeta = Object.fromEntries(
    Object.entries(snapshot).filter(([key]) => key !== 'cachedCompilerUnitApiDigest'),
  );
  if (!context.captureRuntimeFootprint) {
    if (cachedApiDigest !== undefined || Object.hasOwn(rawWithoutMeta, 'runtimeFootprint')
      || Object.hasOwn(rawWithoutMeta, 'compilerUnitSealDigest')) corrupt();
    return snapshotLocalRuntimeCompilerEmissionResult(relocateGenerationPaths(rawWithoutMeta, context.outDir, 'restore'));
  }
  const rawFootprint = Reflect.get(rawWithoutMeta, 'runtimeFootprint');
  if (!rawFootprint || typeof rawFootprint !== 'object' || Array.isArray(rawFootprint)) corrupt();
  if (Reflect.get(rawFootprint, 'state') === 'unavailable') {
    if (cachedApiDigest !== undefined || Object.hasOwn(rawWithoutMeta, 'compilerUnitSealDigest')) corrupt();
    const relocatedBase = relocateGenerationPaths(
      Object.fromEntries(Object.entries(rawWithoutMeta).filter(([key]) => key !== 'runtimeFootprint')),
      context.outDir,
      'restore',
    );
    if (!relocatedBase || typeof relocatedBase !== 'object' || Array.isArray(relocatedBase)) corrupt();
    const restored = snapshotLocalRuntimeCompilerEmissionResult({ ...relocatedBase, runtimeFootprint: rawFootprint });
    if (restored.runtimeFootprint?.state !== 'unavailable' || restored.runtimeFootprint.check !== 'unsupported') corrupt();
    return restored;
  }
  if (Reflect.get(rawFootprint, 'state') !== 'complete') corrupt();
  const rawRoots = Reflect.get(rawFootprint, 'roots');
  if (!Array.isArray(rawRoots)) corrupt();
  let sawDiscoveryPlaceholder = false;
  const restoredRoots: string[] = [];
  for (const item of rawRoots) {
    if (typeof item !== 'string') corrupt();
    if (item === discoveryRootPlaceholder) {
      if (!context.discoveryRootDirectory || sawDiscoveryPlaceholder) corrupt();
      sawDiscoveryPlaceholder = true;
      restoredRoots.push(context.discoveryRootDirectory);
    } else restoredRoots.push(item);
  }
  if (Boolean(context.discoveryRootDirectory) !== sawDiscoveryPlaceholder) corrupt();
  const sortedRoots = [...new Set(restoredRoots)].sort();
  const expectedRoots = [...new Set([
    ...(await localDevRuntimeFootprintRoots(dirname(context.entrypoint))),
    ...(context.discoveryRootDirectory ? [context.discoveryRootDirectory] : []),
  ])].sort();
  if (JSON.stringify(sortedRoots) !== JSON.stringify(expectedRoots)) sourceChanged();
  const rawBundleURL = Reflect.get(rawFootprint, 'bundleURL');
  let restoredBundleURL: string;
  if (rawBundleURL === discoveryBundlePlaceholder) {
    if (!context.discoveryRootDirectory) corrupt();
    restoredBundleURL = pathToFileURL(join(context.discoveryRootDirectory, 'discovery', 'entrypoint.mjs')).href;
  } else if (rawBundleURL === sourceDiscoveryBundlePlaceholder) {
    if (context.discoveryRootDirectory) corrupt();
    restoredBundleURL = pathToFileURL(join(await realpath(dirname(context.entrypoint)), '.archimancy-tmp-discovery', 'entrypoint.mjs')).href;
  } else corrupt();
  let restoredCompilerUnit = Reflect.get(rawFootprint, 'compilerUnit');
  const sealDigest = Reflect.get(rawWithoutMeta, 'compilerUnitSealDigest');
  if (context.ownedToolchain && restoredCompilerUnit !== undefined) {
    if (typeof sealDigest !== 'string' || typeof cachedApiDigest !== 'string'
      || !restoredCompilerUnit || typeof restoredCompilerUnit !== 'object' || Array.isArray(restoredCompilerUnit)) corrupt();
    const api = context.toolchainApi;
    if (!api || api.apiDigest !== cachedApiDigest) sourceChanged();
    const manifestDigest = Reflect.get(restoredCompilerUnit, 'manifestDigest');
    const layoutDigest = Reflect.get(restoredCompilerUnit, 'layoutDigest');
    const tupleDigest = Reflect.get(restoredCompilerUnit, 'tupleDigest');
    const digest = Reflect.get(restoredCompilerUnit, 'digest');
    if (typeof manifestDigest !== 'string' || typeof layoutDigest !== 'string'
      || typeof tupleDigest !== 'string' || typeof digest !== 'string') corrupt();
    if (compilerExecutionUnitDigestForApi({ manifestDigest, layoutDigest, tupleDigest }, sealDigest) !== digest) corrupt();
    restoredCompilerUnit = {
      ...restoredCompilerUnit,
      digest: compilerExecutionUnitDigestForApi({ manifestDigest, layoutDigest, tupleDigest }, sealDigest, api),
    };
  } else if (cachedApiDigest !== undefined) {
    corrupt();
  }
  const relocatedBase = relocateGenerationPaths(
    Object.fromEntries(Object.entries(rawWithoutMeta).filter(([key]) => key !== 'runtimeFootprint')),
    context.outDir,
    'restore',
  );
  if (!relocatedBase || typeof relocatedBase !== 'object' || Array.isArray(relocatedBase)) corrupt();
  const preliminary = snapshotLocalRuntimeCompilerEmissionResult({
    ...relocatedBase,
    runtimeFootprint: {
      ...rawFootprint,
      bundleURL: restoredBundleURL,
      roots: sortedRoots,
      ...(restoredCompilerUnit !== undefined ? { compilerUnit: restoredCompilerUnit } : {}),
    },
  });
  if (preliminary.runtimeFootprint?.state !== 'complete') corrupt();
  let remaining = maximumExternalTotalBytes;
  const verifiedFiles = [];
  for (const row of preliminary.runtimeFootprint.baseline.files) {
    const verified = await reverifyExternalFileRow(row, sortedRoots, remaining);
    remaining -= verified.bytes;
    verifiedFiles.push(verified.row);
  }
  return snapshotLocalRuntimeCompilerEmissionResult({
    ...preliminary,
    runtimeFootprint: {
      ...preliminary.runtimeFootprint,
      baseline: {
        ...preliminary.runtimeFootprint.baseline,
        files: verifiedFiles,
      },
    },
  });
}
