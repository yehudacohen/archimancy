import { expect, it, vi } from 'vitest';
import { preflightBatchWatchdogExpired, snapshotPreflightBatchWatchdogData } from '../src/pipeline/local-runtime-preflight-batch-watchdog.js';
import { maximumPreflightBatchProcessingMs, preflightBatchParentPipeDescriptor } from '../src/pipeline/local-runtime-preflight-batch-limits.js';

// Main-thread import executes no Worker/socket/timer. Only pure data/clock gates.
it('binds a watchdog to this process only, captures immutable policy and fixes the private pipe', () => {
  const data = { processId: process.pid, timeBudgetMs: 1000 }, copied = snapshotPreflightBatchWatchdogData(data);
  data.timeBudgetMs = 2; expect(copied).toEqual({ processId: process.pid, timeBudgetMs: 1000 });
  expect(Object.isFrozen(copied)).toBe(true); expect(preflightBatchParentPipeDescriptor).toBe(4);
});
it.each([0, -1, 1.5, NaN, Infinity, maximumPreflightBatchProcessingMs + 1])('rejects invalid watchdog budget %s before any effect', timeBudgetMs => {
  expect(() => snapshotPreflightBatchWatchdogData({ processId: process.pid, timeBudgetMs })).toThrow('LOCAL_RUNTIME_PREFLIGHT_WATCHDOG_INVALID');
});
it.each([0, 1, -1, process.pid + 1, NaN, Infinity])('rejects any unowned process id %s', processId => {
  expect(() => snapshotPreflightBatchWatchdogData({ processId, timeBudgetMs: 1000 })).toThrow('LOCAL_RUNTIME_PREFLIGHT_WATCHDOG_INVALID');
});
it('rejects accessors/proxies/extra data without reading traps and never selects an outside PID', () => {
  const trap = vi.fn(), base = { processId: process.pid, timeBudgetMs: 1000 };
  for (const data of [Object.defineProperty({ processId: process.pid }, 'timeBudgetMs', { enumerable: true, get: trap }),
    new Proxy(base, { getPrototypeOf: trap }), { ...base, parentProcessId: process.pid + 1 }, { ...base, parentFd: 0 }]) {
    expect(() => snapshotPreflightBatchWatchdogData(data)).toThrow('LOCAL_RUNTIME_PREFLIGHT_WATCHDOG_INVALID');
  }
  expect(trap).not.toHaveBeenCalled();
});
it('checks both monotonic and wall elapsed so suspension cannot extend the deadline', () => {
  expect(preflightBatchWatchdogExpired(1000, 999, 999)).toBe(false);
  expect(preflightBatchWatchdogExpired(1000, 1000, 1)).toBe(true);
  expect(preflightBatchWatchdogExpired(1000, 1, 1000)).toBe(true);
  expect(preflightBatchWatchdogExpired(maximumPreflightBatchProcessingMs, maximumPreflightBatchProcessingMs, 1)).toBe(true);
  for (const bad of [-1, NaN, Infinity]) {
    expect(preflightBatchWatchdogExpired(1000, bad, 1)).toBe(true);
    expect(preflightBatchWatchdogExpired(1000, 1, bad)).toBe(true);
  }
});
