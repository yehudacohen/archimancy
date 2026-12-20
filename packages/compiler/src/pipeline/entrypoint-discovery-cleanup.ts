import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const discoveryDirectories = new AsyncLocalStorage<string>();

export function discoveryTemporaryRoot(): string {
  return discoveryDirectories.getStore() ?? join(process.cwd(), '.archimancy-tmp');
}

/** Existing explicit supplier scope, never a new read-root grant. */
export function discoveryTemporaryRootOverride(): string | undefined {
  return discoveryDirectories.getStore();
}

export function withDiscoveryTemporaryRoot<T>(directory: string, action: () => Promise<T>): Promise<T> {
  return discoveryDirectories.run(directory, action);
}

const deferredTemporaryDirectoryCleanups = new Set<string>();
let temporaryDirectoryCleanupRegistered = false;

export function flushDeferredTemporaryDirectoryCleanups(): void {
  for (const cleanupDirectory of deferredTemporaryDirectoryCleanups) {
    rmSync(cleanupDirectory, { recursive: true, force: true });
  }
  deferredTemporaryDirectoryCleanups.clear();
}

/** For scratch a later step still reads (footprint capture); removed by the owning process before it replies or exits. */
export function deferTemporaryDirectoryCleanup(directory: string): void {
  // @environment user ARCHIMANCY_KEEP_TMP
  if (process.env.ARCHIMANCY_KEEP_TMP === '1') return;
  deferredTemporaryDirectoryCleanups.add(directory);
  if (temporaryDirectoryCleanupRegistered) return;
  temporaryDirectoryCleanupRegistered = true;
  process.once('exit', flushDeferredTemporaryDirectoryCleanups);
}

/** Removes one run's scratch directory; ARCHIMANCY_KEEP_TMP=1 keeps it for debugging. */
export async function removeDiscoveryScratch(directory: string): Promise<void> {
  if (process.env.ARCHIMANCY_KEEP_TMP === '1') return;
  await rm(directory, { recursive: true, force: true });
}

const ownerMarkerName = '.archimancy-owner';
/** Scratch older than this, with no live owner, is removed at start-up. */
export const staleScratchAgeMs = 2 * 60 * 60 * 1000;
const scratchPrefixes = ['discovery-', 'isolated-discovery-'];

function processStartTime(pid: number): string | undefined {
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
  } catch { return undefined; }
}

let ownProcessStart: string | undefined;
function ownerMarker(): string {
  ownProcessStart ??= processStartTime(process.pid) ?? '';
  return JSON.stringify({ pid: process.pid, started: ownProcessStart });
}

/** An owner is live when its pid exists and still started at the recorded time (pid reuse is not ownership). */
function ownerIsLive(marker: string): boolean {
  try {
    const parsed: unknown = JSON.parse(marker);
    if (typeof parsed !== 'object' || parsed === null) return false;
    const pid: unknown = Reflect.get(parsed, 'pid');
    const started: unknown = Reflect.get(parsed, 'started');
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 1 || typeof started !== 'string') return false;
    const actual = processStartTime(pid);
    return actual !== undefined && actual === started;
  } catch { return false; }
}

/** Removes stale scratch directories directly under one scratch root. Never touches other entries. */
export function pruneStaleDiscoveryScratch(root: string, now = Date.now()): number {
  let removed = 0;
  let names: string[];
  try { names = readdirSync(root); } catch { return 0; }
  for (const name of names) {
    if (!scratchPrefixes.some(prefix => name.startsWith(prefix))) continue;
    const directory = join(root, name);
    try {
      const info = statSync(directory);
      if (!info.isDirectory() || now - info.mtimeMs < staleScratchAgeMs) continue;
      let marker: string | undefined;
      try { marker = readFileSync(join(directory, ownerMarkerName), 'utf8'); } catch { /* unmarked legacy scratch */ }
      if (marker !== undefined && ownerIsLive(marker)) continue;
      rmSync(directory, { recursive: true, force: true });
      removed += 1;
    } catch { /* A concurrent owner or prune won the race. */ }
  }
  return removed;
}

const prunedRoots = new Set<string>();

/** Creates a scratch directory owned by this process. The default root is pruned once per process. */
export async function createDiscoveryScratchDirectory(root: string, prefix: string): Promise<string> {
  await mkdir(root, { recursive: true });
  if (discoveryTemporaryRootOverride() === undefined && !prunedRoots.has(root)) {
    prunedRoots.add(root);
    pruneStaleDiscoveryScratch(root);
  }
  const directory = await mkdtemp(join(root, prefix));
  await writeFile(join(directory, ownerMarkerName), ownerMarker());
  return directory;
}
