import { lstat, opendir, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Retention for the per-user handler instrumentation cache. It follows the
 * preflight proof store's model: one directory per producer version (here the
 * instrumentation transform fingerprint), the newest few versions kept, and
 * each version's entries bounded oldest-first. Entries are content-addressed
 * and disposable: any removed entry is a miss that instruments again.
 *
 * Bounds (measured Dec 10): one checkout's full framework instrumentation set
 * is 528 entries and 14.3 MiB. 256 MiB and 16,384 entries per version hold that
 * set for about 18 checkouts plus application edits; a scan at the entry bound
 * takes about 0.3 s, asynchronously and at most once an hour. Four versions
 * bound the whole cache near 1 GiB (it reached 22 GB with neither bound).
 */
export interface HandlerInstrumentationCacheRetentionPolicy {
  /** Transform versions kept; older ones are removed whole. */
  readonly maximumVersions: number;
  /** Entries per version, newest use first. */
  readonly maximumEntries: number;
  /** Bytes per version, newest use first. */
  readonly maximumBytes: number;
  /** Entries unused for longer than this are removed. */
  readonly maximumAgeMs: number;
}

export const handlerInstrumentationCacheRetention: HandlerInstrumentationCacheRetentionPolicy = Object.freeze({
  maximumVersions: 4,
  maximumEntries: 16_384,
  maximumBytes: 256 * 1024 * 1024,
  maximumAgeMs: 14 * 24 * 60 * 60 * 1000,
});

/** A version is pruned at most this often, by the first process to finish a discovery build after it. */
export const handlerInstrumentationCachePruneIntervalMs = 60 * 60 * 1000;
/** A hit refreshes its entry's recency only when it is older than this, so most hits write nothing. */
export const handlerInstrumentationCacheRecencyRefreshMs = 24 * 60 * 60 * 1000;

const versionPattern = /^[a-f0-9]{64}$/u;
const bucketPattern = /^[a-f0-9]{2}$/u;
const entryPattern = /^[a-f0-9]{64}\.json$/u;
const temporaryPattern = /^[a-f0-9]{64}\.json\.\d+\.[a-f0-9]{12}\.tmp$/u;
const pruneMarker = '.pruned';
const owner = () => process.geteuid?.() ?? process.getuid?.();

const refreshed = new Set<string>();
const written = new Set<string>();

/** @internal A hit on an entry last used before the refresh window. */
export function noteHandlerInstrumentationCacheUse(entry: string, lastUsedMs: number, now = Date.now()): void {
  if (now - lastUsedMs > handlerInstrumentationCacheRecencyRefreshMs) refreshed.add(entry);
}

/** @internal A version directory this process wrote to. */
export function noteHandlerInstrumentationCacheWrite(versionDirectory: string): void {
  written.add(versionDirectory);
}

/**
 * @internal Called when a discovery build ends, never on a module read: refresh
 * the recency of reused entries and prune each version this process wrote to,
 * at most once per interval. Failures leave the cache as it was.
 */
export async function settleHandlerInstrumentationCache(now = Date.now()): Promise<void> {
  const touches = [...refreshed];
  refreshed.clear();
  const time = new Date(now);
  await Promise.all(touches.map(entry => utimes(entry, time, time).catch(() => {})));
  const versions = [...written];
  written.clear();
  for (const version of versions) {
    try {
      const marker = join(version, pruneMarker);
      const last = await lstat(marker).then(info => info.mtimeMs, () => 0);
      if (now - last < handlerInstrumentationCachePruneIntervalMs) continue;
      await writeFile(marker, '', { mode: 0o600 });
      await pruneHandlerInstrumentationCache(version, now);
    } catch { /* A disposable cache: the next settle retries. */ }
  }
}

interface Row { readonly path: string; readonly bytes: number; readonly usedMs: number }

/**
 * @internal Bound one version's entries and remove older versions beside it.
 * Only owned regular files with the cache's own names are considered; other
 * members of the directory are left alone.
 */
export async function pruneHandlerInstrumentationCache(
  versionDirectory: string,
  now = Date.now(),
  policy: HandlerInstrumentationCacheRetentionPolicy = handlerInstrumentationCacheRetention,
): Promise<{ readonly removedEntries: number; readonly removedVersions: number }> {
  const rows: Row[] = [];
  const removals: string[] = [];
  for (const bucket of await names(versionDirectory)) {
    if (!bucketPattern.test(bucket)) continue;
    const bucketPath = join(versionDirectory, bucket);
    for (const name of await names(bucketPath)) {
      const path = join(bucketPath, name);
      const info = await lstat(path).catch(() => undefined);
      if (!info?.isFile() || info.uid !== owner()) continue;
      if (temporaryPattern.test(name)) {
        // A writer that died between write and rename. Live writers rename within milliseconds.
        if (now - info.mtimeMs > handlerInstrumentationCachePruneIntervalMs) removals.push(path);
        continue;
      }
      if (!entryPattern.test(name)) continue;
      if (now - info.mtimeMs > policy.maximumAgeMs) removals.push(path);
      else rows.push({ path, bytes: info.size, usedMs: info.mtimeMs });
    }
  }
  rows.sort((a, b) => b.usedMs - a.usedMs || a.path.localeCompare(b.path));
  let entries = 0;
  let bytes = 0;
  for (const row of rows) {
    if (entries + 1 > policy.maximumEntries || bytes + row.bytes > policy.maximumBytes) {
      removals.push(row.path);
      continue;
    }
    entries += 1;
    bytes += row.bytes;
  }
  await Promise.all(removals.map(path => rm(path, { force: true })));

  const root = dirname(versionDirectory);
  const versions: { readonly path: string; readonly usedMs: number }[] = [];
  for (const name of await names(root)) {
    if (!versionPattern.test(name)) continue;
    const path = join(root, name);
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isDirectory() || info.isSymbolicLink() || info.uid !== owner()) continue;
    const marker = await lstat(join(path, pruneMarker)).catch(() => undefined);
    versions.push({ path, usedMs: Math.max(info.mtimeMs, marker?.mtimeMs ?? 0) });
  }
  versions.sort((a, b) => Number(b.path === versionDirectory) - Number(a.path === versionDirectory)
    || b.usedMs - a.usedMs || a.path.localeCompare(b.path));
  const retired = versions.slice(policy.maximumVersions);
  await Promise.all(retired.map(({ path }) => rm(path, { recursive: true, force: true })));
  return { removedEntries: removals.length, removedVersions: retired.length };
}

async function names(directory: string): Promise<readonly string[]> {
  const found: string[] = [];
  try {
    for await (const entry of await opendir(directory)) found.push(entry.name);
  } catch { /* Missing or unreadable: nothing to retain. */ }
  return found;
}
