import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { maximumPreflightBatchProcessingMs } from './local-runtime-preflight-batch-limits.js';
import { monitorOwnCompilerParent, ownCompilerParentWatchdogExpired, snapshotOwnCompilerParentWatchdogData,
  type OwnCompilerParentWatchdogData } from './local-runtime-parent-watchdog.js';

export interface PreflightBatchWatchdogData extends OwnCompilerParentWatchdogData {}
function invalid(): never { throw new Error('LOCAL_RUNTIME_PREFLIGHT_WATCHDOG_INVALID'); }
/** Existing preflight interface/policy retained; the loop is shared with the
 * separate warm compiler entry rather than copying its process-control policy. */
export function snapshotPreflightBatchWatchdogData(value: unknown): PreflightBatchWatchdogData {
  try { return snapshotOwnCompilerParentWatchdogData(value, maximumPreflightBatchProcessingMs); } catch { return invalid(); }
}
/** Fail closed on lost clocks; wall time also catches host suspension. */
export function preflightBatchWatchdogExpired(timeBudgetMs: number, monotonicElapsedMs: number, wallElapsedMs: number): boolean {
  return timeBudgetMs > maximumPreflightBatchProcessingMs || ownCompilerParentWatchdogExpired(timeBudgetMs, monotonicElapsedMs, wallElapsedMs);
}
if (!isMainThread) {
  monitorOwnCompilerParent(snapshotPreflightBatchWatchdogData(workerData));
  parentPort?.postMessage({ kind: 'ready' });
}
