// Shared watchdog loop with inert Socket, timers and process.kill only. No
// Worker, real pipe, process probe/signal or blocked-loop lifecycle is executed.
import type { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { monitorOwnCompilerParent, ownCompilerParentWatchdogExpired, snapshotOwnCompilerParentWatchdogData } from '../src/pipeline/local-runtime-parent-watchdog.js';

interface SocketFacade extends EventEmitter { resumed: boolean; }
const facade = vi.hoisted(() => ({ sockets: [] as SocketFacade[], options: [] as unknown[], monotonic: 0 })); // typecast: Inert socket instances only.
vi.mock('node:net', async () => {
  // static-import-exception: loaded inside this test's isolated scope.
  const { EventEmitter } = await import('node:events');
  return { Socket: class extends EventEmitter {
    resumed = false;
    constructor(options: unknown) { super(); facade.sockets.push(this); facade.options.push(options); }
    resume() { this.resumed = true; }
  } };
});
beforeEach(() => {
  facade.sockets.length = 0; facade.options.length = 0; facade.monotonic = 0;
  vi.useFakeTimers(); vi.setSystemTime(0); vi.spyOn(performance, 'now').mockImplementation(() => facade.monotonic);
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid !== -process.pid || signal !== 'SIGKILL') throw new Error('NEUTRAL_FOREIGN_SIGNAL');
    return true;
  });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

it('copies only this process and a bounded immutable lifetime, without a PID/pipe selector', () => {
  const data = { processId: process.pid, timeBudgetMs: 1000 }, copy = snapshotOwnCompilerParentWatchdogData(data, 2147483647);
  data.timeBudgetMs = 1; expect(copy).toEqual({ processId: process.pid, timeBudgetMs: 1000 }); expect(Object.isFrozen(copy)).toBe(true);
  expect(facade.sockets).toHaveLength(0); expect(process.kill).not.toHaveBeenCalled();
});
it('rejects invalid bounds, foreign PIDs and hooks before constructing any pipe or signalling', () => {
  let reads = 0;
  const base = { processId: process.pid, timeBudgetMs: 1000 };
  for (const value of [{ ...base, processId: process.pid + 1 }, { ...base, timeBudgetMs: 2147483648 }, { ...base, timeBudgetMs: NaN },
    { ...base, timeBudgetMs: 0 }, { ...base, timeBudgetMs: 0.5 }, { ...base, parentFd: 9 }, { ...base, parentProcessId: process.pid },
    { ...base, get timeBudgetMs() { reads++; return 1000; } }, new Proxy(base, { ownKeys() { reads++; throw new Error('NEUTRAL_PROXY'); } })]) {
    expect(() => monitorOwnCompilerParent(value)).toThrow('LOCAL_RUNTIME_PARENT_WATCHDOG_INVALID');
  }
  expect(() => snapshotOwnCompilerParentWatchdogData(base, 0)).toThrow();
  expect(() => snapshotOwnCompilerParentWatchdogData(base, 2147483648)).toThrow();
  expect(reads).toBe(0); expect(facade.sockets).toHaveLength(0); expect(process.kill).not.toHaveBeenCalled();
});
it.each(['end', 'close', 'error', 'data'])('observes parent %s using only the fixed no-data fd4 pipe, with its own monotonic clock stalled', async event => {
  monitorOwnCompilerParent({ processId: process.pid, timeBudgetMs: 1000 });
  expect(facade.options).toEqual([{ fd: 4, readable: true, writable: false }]); expect(facade.sockets[0]?.resumed).toBe(true);
  facade.sockets[0]?.emit(event, new Error('NEUTRAL_PARENT_GONE'));
  expect(process.kill).toHaveBeenCalledWith(-process.pid, 'SIGKILL'); expect(facade.monotonic).toBe(0);
  await vi.advanceTimersByTimeAsync(50); expect(process.kill).toHaveBeenCalledTimes(2);
});
it('does not interpret a denied own-group signal as absence and retries only that group', async () => {
  vi.mocked(process.kill).mockImplementationOnce(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
  monitorOwnCompilerParent({ processId: process.pid, timeBudgetMs: 1000 });
  facade.sockets[0]?.emit('end'); await vi.advanceTimersByTimeAsync(50);
  expect(process.kill).toHaveBeenCalledTimes(2);
  expect(vi.mocked(process.kill).mock.calls).toEqual([[-process.pid, 'SIGKILL'], [-process.pid, 'SIGKILL']]);
});
it('enforces elapsed wall time after suspension even when the main monotonic sample has not moved', async () => {
  monitorOwnCompilerParent({ processId: process.pid, timeBudgetMs: 1000 });
  await vi.advanceTimersByTimeAsync(999); expect(process.kill).not.toHaveBeenCalled();
  vi.setSystemTime(10_000); await vi.advanceTimersByTimeAsync(50);
  expect(facade.monotonic).toBe(0); expect(process.kill).toHaveBeenCalledWith(-process.pid, 'SIGKILL');
});
it('also refuses elapsed monotonic time and invalid clocks while wall time remains within budget', async () => {
  monitorOwnCompilerParent({ processId: process.pid, timeBudgetMs: 1000 });
  facade.monotonic = 1000; await vi.advanceTimersByTimeAsync(50);
  expect(process.kill).toHaveBeenCalledWith(-process.pid, 'SIGKILL');
  expect(ownCompilerParentWatchdogExpired(1000, 999, 999)).toBe(false);
  expect(ownCompilerParentWatchdogExpired(1000, 1000, 1)).toBe(true);
  expect(ownCompilerParentWatchdogExpired(1000, 1, 1000)).toBe(true);
  for (const bad of [-1, NaN, Infinity]) {
    expect(ownCompilerParentWatchdogExpired(1000, bad, 0)).toBe(true);
    expect(ownCompilerParentWatchdogExpired(1000, 0, bad)).toBe(true);
  }
});
