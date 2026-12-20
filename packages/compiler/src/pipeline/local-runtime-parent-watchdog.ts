import { Socket } from 'node:net';
import { isProxy } from 'node:util/types';
import { preflightBatchParentPipeDescriptor, preflightBatchWatchdogPollMs } from './local-runtime-preflight-batch-limits.js';

export interface OwnCompilerParentWatchdogData { readonly processId: number; readonly timeBudgetMs: number; }
const maximumBudgetMs = 2147483647;
function invalid(): never { throw new Error('LOCAL_RUNTIME_PARENT_WATCHDOG_INVALID'); }
/** Fixed supplier Worker data only; neither a parent PID nor a descriptor is an
 * input. The preflight adapter retains its narrower ten-minute host policy. */
export function snapshotOwnCompilerParentWatchdogData(value: unknown, maximumTimeBudgetMs: number): OwnCompilerParentWatchdogData {
  if (!Number.isSafeInteger(maximumTimeBudgetMs) || maximumTimeBudgetMs < 1 || maximumTimeBudgetMs > maximumBudgetMs
    || !value || typeof value !== 'object' || isProxy(value) || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || keys.some(key => typeof key !== 'string' || !['processId', 'timeBudgetMs'].includes(key))) invalid();
  const pid = Object.getOwnPropertyDescriptor(value, 'processId'), time = Object.getOwnPropertyDescriptor(value, 'timeBudgetMs');
  if (!pid?.enumerable || !Object.hasOwn(pid, 'value') || !time?.enumerable || !Object.hasOwn(time, 'value')) invalid();
  const processId: unknown = pid.value, timeBudgetMs: unknown = time.value;
  if (typeof processId !== 'number' || !Number.isSafeInteger(processId) || processId !== process.pid || processId <= 1
    || typeof timeBudgetMs !== 'number' || !Number.isSafeInteger(timeBudgetMs) || timeBudgetMs < 1 || timeBudgetMs > maximumTimeBudgetMs) invalid();
  return Object.freeze({ processId, timeBudgetMs });
}
export function ownCompilerParentWatchdogExpired(timeBudgetMs: number, monotonicElapsedMs: number, wallElapsedMs: number): boolean {
  return !Number.isSafeInteger(timeBudgetMs) || timeBudgetMs < 1 || timeBudgetMs > maximumBudgetMs
    || !Number.isFinite(monotonicElapsedMs) || monotonicElapsedMs < 0 || !Number.isFinite(wallElapsedMs) || wallElapsedMs < 0
    || monotonicElapsedMs >= timeBudgetMs || wallElapsedMs >= timeBudgetMs;
}
/** Shared maintained EOF/dual-clock loop. Called only by fixed supplier Worker
 * entries. Socket fd4 is the parent's spawn-created no-data pipe. Group signalling
 * is always this still-live process's group, never a decoded outside PID. */
export function monitorOwnCompilerParent(input: OwnCompilerParentWatchdogData): void {
  const bound = snapshotOwnCompilerParentWatchdogData(input, maximumBudgetMs), monotonicStarted = performance.now(), wallStarted = Date.now();
  let parentGone = false;
  const retireOwnGroup = () => {
    if (process.pid !== bound.processId) return;
    try { process.kill(-bound.processId, 'SIGKILL'); }
    catch { /* No absence inferred. Keep retrying own group; no foreign fallback. */ }
  };
  // Node22 process.ppid is fixed and cannot prove reparenting. A separate Worker
  // observes EOF even while the compiler/parser JavaScript event loop is blocked.
  const parent = new Socket({ fd: preflightBatchParentPipeDescriptor, readable: true, writable: false });
  const lost = () => { parentGone = true; retireOwnGroup(); };
  parent.once('end', lost); parent.once('close', lost); parent.once('error', lost);
  parent.on('data', lost); parent.resume();
  setInterval(() => {
    if (parentGone || ownCompilerParentWatchdogExpired(bound.timeBudgetMs, performance.now() - monotonicStarted, Date.now() - wallStarted)) retireOwnGroup();
  }, preflightBatchWatchdogPollMs);
}
