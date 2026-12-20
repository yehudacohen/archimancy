import * as Redacted from 'effect/Redacted';
import { afterEach, expect, it, vi } from 'vitest';
import { applicationLocalPostgresRuntimeBindingCapability } from '../src/local-postgres-connection.js';
import { collectApplicationLocalPostgresStartupWaitSnapshot } from '../src/local-postgres-startup-wait-snapshot.js';

const driver = vi.hoisted(() => ({ create: vi.fn(), query: vi.fn(), begin: vi.fn(), end: vi.fn() }));
vi.mock('postgres', () => ({ default: (...args: unknown[]) => {
  driver.create(...args); return { begin: driver.begin, end: driver.end };
} }));
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });
function members(count: number) {
  return Array.from({ length: count }, (_value, memberOrdinal) => ({ memberOrdinal,
    binding: applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime', hostname: '127.0.0.1', port: 23451 + memberOrdinal,
      connection: Redacted.make(`postgresql://archimancy_runtime:private-fixture@127.0.0.1:${23451 + memberOrdinal}/archimancy`) }) }));
}
function prepare() {
  vi.useFakeTimers();
  driver.begin.mockImplementation(async (_mode, work) => work({ unsafe: driver.query }));
  driver.query.mockResolvedValue([]);
  driver.end.mockResolvedValue(undefined);
}
it('bounds the whole snapshot while a custody read stalls and fences its late completion before SQL', async () => {
  prepare();
  let release: (() => void) | undefined;
  const custody = new Promise<void>(resolve => { release = resolve; });
  let signal: AbortSignal | undefined;
  const current = vi.fn(async (value: AbortSignal) => { signal = value; await custody; });
  const pending = collectApplicationLocalPostgresStartupWaitSnapshot(members(3), current);
  await vi.advanceTimersByTimeAsync(4999);
  expect(driver.create).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  const snapshot = await pending;
  expect(snapshot).toMatchObject({ members: [], budgetMs: 5000, elapsedMs: 5000, deadlineExceeded: true, membersTruncated: false });
  expect(signal?.aborted).toBe(true);
  release?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(current).toHaveBeenCalledTimes(1);
  expect(driver.create).not.toHaveBeenCalled();
  expect(snapshot.members).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});
it('preserves the completed prefix and never starts later members after the aggregate deadline', async () => {
  prepare();
  const current = vi.fn().mockResolvedValue(undefined);
  current.mockImplementationOnce(async () => {}).mockImplementationOnce(async () => {})
    .mockImplementationOnce(async () => {}).mockImplementationOnce(async () => {})
    .mockImplementationOnce(async () => {}).mockImplementationOnce(async () => {})
    .mockImplementationOnce(() => new Promise<void>(() => {}));
  const pending = collectApplicationLocalPostgresStartupWaitSnapshot(members(4), current);
  await vi.advanceTimersByTimeAsync(5000);
  const snapshot = await pending;
  expect(snapshot.deadlineExceeded).toBe(true);
  expect(snapshot.members).toHaveLength(1);
  expect(snapshot.members[0]).toMatchObject({ memberOrdinal: 0, state: 'observed' });
  expect(driver.create).toHaveBeenCalledTimes(1);
  expect(Object.isFrozen(snapshot.members)).toBe(true);
  expect(current).toHaveBeenCalledTimes(7);
});
it('closes only the diagnostic SQL connection on deadline and fences the next query on late return', async () => {
  prepare();
  let release: ((value: readonly object[]) => void) | undefined;
  driver.query.mockImplementationOnce(() => new Promise<readonly object[]>(resolve => { release = resolve; }));
  const current = vi.fn().mockResolvedValue(undefined);
  const pending = collectApplicationLocalPostgresStartupWaitSnapshot(members(2), current);
  await vi.advanceTimersByTimeAsync(5000);
  expect(await pending).toMatchObject({ deadlineExceeded: true, members: [] });
  expect(driver.query).toHaveBeenCalledTimes(1);
  expect(driver.end).toHaveBeenCalledWith({ timeout: 0 });
  release?.([]);
  await vi.advanceTimersByTimeAsync(0);
  expect(driver.query).toHaveBeenCalledTimes(1);
  expect(driver.create).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(await pending)).not.toContain('private-fixture');
});
it('returns completed bounded members immediately and cancels the unused timer', async () => {
  prepare();
  const snapshot = await collectApplicationLocalPostgresStartupWaitSnapshot(members(9), async () => {});
  expect(snapshot).toMatchObject({ budgetMs: 5000, elapsedMs: 0, deadlineExceeded: false, membersTruncated: true });
  expect(snapshot.members).toHaveLength(8);
  expect(driver.create).toHaveBeenCalledTimes(8);
  expect(driver.query).toHaveBeenCalledTimes(16);
  expect(driver.end.mock.calls.every(([options]) => options.timeout === 1)).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('settles the deadline even if the optional diagnostic close throws synchronously', async () => {
  prepare();
  driver.query.mockImplementationOnce(() => new Promise<readonly object[]>(() => {}));
  driver.end.mockImplementation(() => { throw new Error('private-close-error'); });
  const pending = collectApplicationLocalPostgresStartupWaitSnapshot(members(1), async () => {});
  await vi.advanceTimersByTimeAsync(5000);
  expect(await pending).toMatchObject({ deadlineExceeded: true, members: [] });
  expect(driver.end).toHaveBeenCalledExactlyOnceWith({ timeout: 0 });
  expect(JSON.stringify(await pending)).not.toContain('private-close-error');
});
