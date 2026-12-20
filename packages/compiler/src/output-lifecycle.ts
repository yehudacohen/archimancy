import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { boundedCompilerOutputRoot, completeBoundedCompilerOutputRun, validateCompletedCompilerRunLimit } from './bounded-output-retention.js';
export { DEFAULT_COMPLETED_COMPILER_RUNS, pruneCompletedCompilerOutputRuns } from './bounded-output-retention.js';

export type CompilerOutputRetention = 'ephemeral' | 'retained';

export interface CompilerOutputRunOptions {
  readonly root: string;
  readonly runId?: string;
  readonly retention: CompilerOutputRetention;
  readonly maxCompletedRuns?: number;
}

export interface CompilerOutputRun {
  readonly runId: string;
  readonly path: string;
  readonly retention: CompilerOutputRetention;
  readonly lockPath: string;
}

/** Runs compiler work in an exclusively owned directory and cleans ephemeral output. */
export async function withCompilerOutputRun<T>(options: CompilerOutputRunOptions, execute: (run: CompilerOutputRun) => Promise<T>): Promise<T> {
  const run = await createCompilerOutputRun(options);
  let outcome: { ok: true; value: T } | { ok: false; cause: unknown };
  try { outcome = { ok: true, value: await execute(run) }; }
  catch (cause) { outcome = { ok: false, cause }; }
  try {
    if (run.retention === 'ephemeral') await cleanupCompilerOutputRun(run);
    else await completeBoundedCompilerOutputRun(run, options.maxCompletedRuns);
  } catch (cause) {
    if (!outcome.ok) throw new AggregateError([outcome.cause, cause], 'Compiler execution and output retirement failed.', { cause: outcome.cause });
    throw cause;
  }
  if (!outcome.ok) throw outcome.cause;
  return outcome.value;
}

/** Prospective automatic retention for new, explicitly disposable run paths.
 * Existing/unowned directories and stable Vite output roots are never adopted.
 */
export async function withBoundedCompilerOutputRetention<T>(path: string, execute: () => Promise<T>,
  maxCompletedRuns?: number): Promise<T> {
  if (maxCompletedRuns !== undefined && (!Number.isSafeInteger(maxCompletedRuns) || maxCompletedRuns < 1 || maxCompletedRuns > 50)) {
    throw new Error('Compiler completed-run limit must be an integer in 1..50.');
  }
  path = resolve(path);
  if (!boundedCompilerOutputRoot(dirname(path))) return execute();
  try {
    await lstat(path);
    try { await lstat(join(path, '.archimancy-output-lock.json')); }
    catch (cause) { if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT') return execute(); throw cause; }
    throw new Error('Compiler output run is already owned; choose a new disposable run directory.');
  }
  catch (cause) { if (!(cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT')) throw cause; }
  return withCompilerOutputRun({ root: dirname(path), runId: basename(path), retention: 'retained',
    ...(maxCompletedRuns === undefined ? {} : { maxCompletedRuns }) }, execute);
}

export async function createCompilerOutputRun(options: CompilerOutputRunOptions): Promise<CompilerOutputRun> {
  if (!isAbsolute(options.root)) throw new Error('Compiler output root must be absolute.');
  if (options.retention !== 'ephemeral' && options.retention !== 'retained') throw new Error(`Unsupported compiler output retention ${String(options.retention)}; use ephemeral or retained.`);
  if (options.retention === 'retained' && boundedCompilerOutputRoot(options.root)) {
    validateCompletedCompilerRunLimit(options.maxCompletedRuns);
  }
  const runId = options.runId ?? randomUUID();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(runId)) throw new Error('Compiler output run ID is invalid.');
  const root = resolve(options.root);
  const path = join(root, runId);
  const lockPath = join(path, '.archimancy-output-lock.json');
  await mkdir(root, { recursive: true });
  await mkdir(path, { recursive: false });
  try {
    await writeFile(lockPath, `${JSON.stringify({ runId, retention: options.retention, path }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  } catch (cause) {
    await rm(path, { recursive: true, force: true });
    throw new Error(`Compiler output run ${runId} could not acquire its ownership lock.`, { cause });
  }
  return Object.freeze({ runId, path, retention: options.retention, lockPath });
}

// typecast-boundary: the JSON ownership marker is validated against every trusted run field below.
export async function cleanupCompilerOutputRun(run: CompilerOutputRun): Promise<void> {
  const marker = JSON.parse(await readFile(run.lockPath, 'utf8')) as { readonly runId?: string; readonly path?: string; readonly retention?: string };
  if (marker.runId !== run.runId || marker.path !== run.path || marker.retention !== run.retention) throw new Error('Compiler output ownership marker does not match the requested run.');
  // The ownership marker above proves this call owns run.path and nothing else,
  // so removal below is scoped to directories this run created. force only
  // suppresses ENOENT for paths the run's own tree lost during teardown; it
  // never reaches outside run.path. macOS returns ENOTEMPTY when a recursive
  // walk meets a concurrently appearing entry, so bounded retries make cleanup
  // of a fully settled run deterministic instead of nondeterministically fatal.
  await rm(run.path, { recursive: true, force: true, maxRetries: 8, retryDelay: 20 });
}
