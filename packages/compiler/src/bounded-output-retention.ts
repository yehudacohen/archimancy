import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { CompilerOutputRun } from './output-lifecycle.js';

const categories = new Set(['check', 'generated', 'web-artifacts']);
const protectedNames = new Set(['state', 'local', 'runtime', 'deploy']);
const completedMarker = '.archimancy-output-completed.json';
export const DEFAULT_COMPLETED_COMPILER_RUNS = 3;

export function validateCompletedCompilerRunLimit(value: number | undefined): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > 50)) {
    throw new Error('Compiler completed-run limit must be an integer in 1..50.');
  }
}

/** Only immediate run children of the three disposable .archimancy categories. */
export function boundedCompilerOutputRoot(path: string): boolean {
  const root = resolve(path);
  return categories.has(basename(root)) && basename(dirname(root)) === '.archimancy'
    && !root.split(sep).some(segment => protectedNames.has(segment));
}

/** @internal Called after an exclusively owned compiler run has settled. */
export async function completeBoundedCompilerOutputRun(run: CompilerOutputRun, keep = DEFAULT_COMPLETED_COMPILER_RUNS): Promise<void> {
  if (!boundedCompilerOutputRoot(dirname(run.path))) return;
  if (!Number.isSafeInteger(keep) || keep < 1 || keep > 50) throw new Error('Compiler completed-run limit must be an integer in 1..50.');
  const marker = await smallJson(run.lockPath);
  if (!marker || marker.runId !== run.runId || marker.path !== run.path || marker.retention !== 'retained') {
    throw new Error('Compiler output ownership marker does not match the completed run.');
  }
  const info = await lstat(run.path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Compiler output run is not an owned directory.');
  await writeFile(join(run.path, completedMarker), JSON.stringify({ version: 1, runId: run.runId,
    path: run.path, dev: info.dev, ino: info.ino, completedAt: Date.now() }), { flag: 'wx' });
  await pruneCompletedCompilerOutputRuns(dirname(run.path), keep, run.path);
}

/** Never scans .archimancy/state, local, runtime or deploy, nor unknown output roots. */
export async function pruneCompletedCompilerOutputRuns(root: string, keep = DEFAULT_COMPLETED_COMPILER_RUNS,
  currentPath?: string): Promise<readonly string[]> {
  root = resolve(root);
  if (!boundedCompilerOutputRoot(root)) return [];
  if (!Number.isSafeInteger(keep) || keep < 1 || keep > 50) throw new Error('Compiler completed-run limit must be an integer in 1..50.');
  const rootInfo = await lstat(root);
  const parentInfo = await lstat(dirname(root));
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || parentInfo.isSymbolicLink()
    || await realpath(root) !== root) return [];
  const candidates: { path: string; time: number; dev: number; ino: number }[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || protectedNames.has(entry.name)) continue;
    const path = join(root, entry.name);
    const candidate = await completedCandidate(path);
    if (candidate) candidates.push(candidate);
  }
  candidates.sort((a, b) => Number(b.path === currentPath) - Number(a.path === currentPath)
    || b.time - a.time || b.path.localeCompare(a.path));
  const preserved = new Set(candidates.slice(0, keep).map(value => value.path));
  if (currentPath) preserved.add(resolve(currentPath));
  const removed: string[] = [];
  for (const candidate of candidates) {
    if (preserved.has(candidate.path)) continue;
    const current = await completedCandidate(candidate.path);
    if (!current || current.dev !== candidate.dev || current.ino !== candidate.ino || current.time !== candidate.time) continue;
    const quarantine = join(root, `.archimancy-retired-${randomUUID()}`);
    try { await rename(candidate.path, quarantine); }
    catch (cause) { if (errorCode(cause) === 'ENOENT') continue; throw cause; }
    const moved = await lstat(quarantine);
    // An identity race is not permission to delete the replacement. Preserve
    // the quarantined tree for explicit diagnosis instead of guessing ownership.
    if (moved.dev !== candidate.dev || moved.ino !== candidate.ino || !await disposableTree(quarantine)) continue;
    // The awaited scan is not an identity lease. Recheck after it, including
    // ownership/completion markers, before considering the deletion sink.
    const lock = await smallJson(join(quarantine, '.archimancy-output-lock.json'));
    const marker = await smallJson(join(quarantine, completedMarker));
    try { await lstat(join(quarantine, '.archimancy-output-pin')); continue; }
    catch (cause) { if (errorCode(cause) !== 'ENOENT') throw cause; }
    const afterScan = await lstat(quarantine);
    if (afterScan.isSymbolicLink() || afterScan.dev !== candidate.dev || afterScan.ino !== candidate.ino
      || lock?.path !== candidate.path || lock.retention !== 'retained' || lock.runId !== basename(candidate.path)
      || marker?.version !== 1 || marker.path !== candidate.path || marker.dev !== candidate.dev || marker.ino !== candidate.ino
      || marker.completedAt !== candidate.time || marker.runId !== lock.runId) continue;
    // This detects replacement across our asynchronous observations. It does
    // not claim kernel-atomic isolation against an arbitrary later same-UID
    // writer. Ambiguous quarantines are preserved, never broadly recovered.
    await rm(quarantine, { recursive: true, force: false });
    removed.push(candidate.path);
  }
  return removed;
}

async function completedCandidate(path: string) {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) return undefined;
    try { await lstat(join(path, '.archimancy-output-pin')); return undefined; }
    catch (cause) { if (errorCode(cause) !== 'ENOENT') throw cause; }
    const lock = await smallJson(join(path, '.archimancy-output-lock.json'));
    const marker = await smallJson(join(path, completedMarker));
    if (!lock || !marker || marker.version !== 1 || lock.retention !== 'retained'
      || lock.path !== path || marker.path !== path || lock.runId !== basename(path) || marker.runId !== lock.runId
      || marker.dev !== info.dev || marker.ino !== info.ino || !Number.isSafeInteger(marker.completedAt)
      || Number(marker.completedAt) < 0
      || !await disposableTree(path)) return undefined;
    return { path, time: Number(marker.completedAt), dev: info.dev, ino: info.ino };
  } catch (cause) {
    if (errorCode(cause) === 'ENOENT') return undefined;
    throw cause;
  }
}

async function smallJson(path: string): Promise<Record<string, unknown> | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > 4096) return undefined;
    const value: unknown = JSON.parse(await handle.readFile('utf8'));
    // typecast: a parsed non-array object supplies only individually checked marker fields.
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch (cause) { if (cause instanceof SyntaxError || errorCode(cause) === 'ELOOP' || errorCode(cause) === 'ENOENT') return undefined; throw cause; }
  finally { await handle?.close(); }
}

async function disposableTree(path: string): Promise<boolean> {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || protectedNames.has(entry.name) || entry.name === '.archimancy-output-pin') return false;
    if (entry.isDirectory()) { if (!await disposableTree(join(path, entry.name))) return false; }
    else if (!entry.isFile()) return false;
  }
  return true;
}
function errorCode(cause: unknown): unknown {
  return cause && typeof cause === 'object' ? Reflect.get(cause, 'code') : undefined;
}
