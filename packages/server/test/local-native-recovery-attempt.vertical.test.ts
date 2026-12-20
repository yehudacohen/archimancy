import { afterEach, expect, it, vi } from 'vitest';
import { createLocalNativeRecoveryAttempt, localNativeMemberRestartStartupTimeoutMs, localNativeMemberRetryDelayMs, resolveLocalNativeRecoveryHostPolicy } from '../src/local-native-recovery-attempt.js';
const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); vi.restoreAllMocks(); });
function fixture(budget = 1000) {
  let monotonic = 0, wall = 0; const loss = new AbortController();
  const lease = vi.fn(async () => { loss.signal.throwIfAborted(); });
  const attempt = createLocalNativeRecoveryAttempt({ policy: { attemptTimeoutMs: budget }, assertCurrent: lease, authorityLost: loss.signal },
    { monotonic: () => monotonic, wall: () => wall });
  cleanup.push(attempt.joined);
  return { attempt, lease, loss, advance(m: number, w = m) { monotonic += m; wall += w; } };
}
it('captures only an own enumerable finite host policy field before any opening', () => {
  expect(resolveLocalNativeRecoveryHostPolicy()).toEqual({ attemptTimeoutMs: 1800000 });
  const supplied = { attemptTimeoutMs: 3000 }, captured = resolveLocalNativeRecoveryHostPolicy(supplied); supplied.attemptTimeoutMs = 1;
  expect(captured.attemptTimeoutMs).toBe(3000); expect(Object.isFrozen(captured)).toBe(true);
  const getter = vi.fn(() => 3000);
  expect(() => resolveLocalNativeRecoveryHostPolicy(Object.defineProperty({ attemptTimeoutMs: 0 }, 'attemptTimeoutMs', { enumerable: true, get: getter })))
    .toThrow('RECOVERY_HOST_POLICY_INVALID'); expect(getter).not.toHaveBeenCalled();
});
it.each([0, -1, 0.5, NaN, Infinity, 2147483648])('refuses invalid native recovery budget %s', attemptTimeoutMs => {
  expect(() => resolveLocalNativeRecoveryHostPolicy({ attemptTimeoutMs })).toThrow('RECOVERY_HOST_POLICY_INVALID');
});
it('checks elapsed time at the exact effect frontier even before a delayed timer is delivered', async () => {
  const f = fixture(); await f.attempt.assertCurrent(); f.advance(1000);
  await expect(f.attempt.assertCurrent()).rejects.toThrow('RECOVERY_ATTEMPT_DEADLINE_EXCEEDED');
  expect(f.attempt.signal.aborted).toBe(true);
  expect(f.attempt.observation()).toMatchObject({ state: 'cancelled', reason: 'deadline', elapsedMs: 1000, budgetMs: 1000 });
});
it('counts wall time across a suspension even if the monotonic clock did not advance', async () => {
  const f = fixture(); f.advance(0, 1001);
  await expect(f.attempt.assertCurrent()).rejects.toThrow('RECOVERY_ATTEMPT_DEADLINE_EXCEEDED');
  expect(f.lease).toHaveBeenCalledOnce();
});
it('re-proves the original epoch before any resumed execution and never revives a lost claim', async () => {
  const f = fixture(); const cause = new Error('NEUTRAL_ORIGINAL_EPOCH_EXPIRED'); f.advance(0, 1001); f.loss.abort(cause);
  await expect(f.attempt.assertCurrent()).rejects.toBe(cause);
  expect(f.lease).toHaveBeenCalledOnce(); expect(f.attempt.signal.reason).toBe(cause);
  f.lease.mockResolvedValue(); await expect(f.attempt.assertCurrent()).rejects.toBe(cause);
  expect(f.attempt.observation()).toMatchObject({ reason: 'authority-lost' });
});
it('rechecks expiry after an awaited original lease proof without granting late execution', async () => {
  const f = fixture(); f.lease.mockImplementationOnce(async () => { f.advance(1000); });
  await expect(f.attempt.assertCurrent()).rejects.toThrow('DEADLINE_EXCEEDED');
});
it('notifies a held cooperative request synchronously on close, without pretending the request joined', async () => {
  const f = fixture(); let settle = () => {}, joined = false;
  const held = new Promise<void>(resolve => { settle = resolve; }).then(() => { joined = true; });
  const notified = vi.fn(); f.attempt.signal.addEventListener('abort', notified);
  f.attempt.cancelForClose(); expect(notified).toHaveBeenCalledOnce(); expect(joined).toBe(false);
  expect(f.attempt.observation()).toMatchObject({ state: 'cancelled', reason: 'close' });
  await expect(f.attempt.assertCurrent()).rejects.toThrow('CANCELLED_ON_CLOSE');
  settle(); await held; f.attempt.joined(); expect(f.attempt.observation().state).toBe('joined');
});
it('a real timer only cancels intent; its callback does not acquire or release the lease', async () => {
  const f = fixture(10); await new Promise<void>(resolve => f.attempt.signal.addEventListener('abort', () => resolve(), { once: true }));
  expect(f.lease).not.toHaveBeenCalled(); expect(f.attempt.observation()).toMatchObject({ state: 'cancelled', reason: 'deadline' });
});
it('a retained restrictive callback cannot retarget the original epoch checker', async () => {
  let checks = 0; const input = { policy: { attemptTimeoutMs: 1000 }, assertCurrent: async () => { checks++; } };
  const attempt = createLocalNativeRecoveryAttempt(input); cleanup.push(attempt.joined); input.assertCurrent = async () => { throw Error('RETARGETED'); };
  await attempt.assertCurrent(); expect(checks).toBe(2);
  attempt.joined(); await expect(attempt.assertCurrent()).rejects.toThrow('ATTEMPT_RETIRED');
});


it('does not disclose success when the second asynchronous epoch check returns after the deadline', async () => {
  const f = fixture(); let count = 0;
  f.lease.mockImplementation(async () => { if (++count === 2) f.advance(1000); });
  await expect(f.attempt.assertCurrent()).rejects.toThrow('DEADLINE_EXCEEDED');
});
it('keeps the final elapsed snapshot fixed and releases execution-only listeners at the owning join', () => {
  const f = fixture(); const finished = vi.fn(); f.attempt.onJoined(finished); f.advance(25); f.attempt.joined(); f.advance(1000);
  expect(finished).toHaveBeenCalledOnce(); expect(f.attempt.observation()).toMatchObject({ state: 'joined', elapsedMs: 25 });
  f.attempt.joined(); expect(finished).toHaveBeenCalledOnce();
});

it('captures the optional member retry back-off and refuses a maximum below its initial delay', () => {
  expect(resolveLocalNativeRecoveryHostPolicy({ attemptTimeoutMs: 5000, memberRetryInitialDelayMs: 100, memberRetryMaximumDelayMs: 400 }))
    .toEqual({ attemptTimeoutMs: 5000, memberRetryInitialDelayMs: 100, memberRetryMaximumDelayMs: 400 });
  expect(() => resolveLocalNativeRecoveryHostPolicy({ attemptTimeoutMs: 5000, memberRetryInitialDelayMs: 400, memberRetryMaximumDelayMs: 100 }))
    .toThrow('RECOVERY_HOST_POLICY_INVALID');
  // typecast: an unknown key from an untyped caller is refused, not ignored.
  expect(() => resolveLocalNativeRecoveryHostPolicy({ attemptTimeoutMs: 5000, unknown: 1 } as never)).toThrow('RECOVERY_HOST_POLICY_INVALID');
});
it('backs a degraded member off exponentially up to its ceiling', () => {
  const policy = { attemptTimeoutMs: 5000, memberRetryInitialDelayMs: 100, memberRetryMaximumDelayMs: 350 };
  expect([1, 2, 3, 4, 50].map(failures => localNativeMemberRetryDelayMs(policy, failures))).toEqual([100, 200, 350, 350, 350]);
  expect(localNativeMemberRetryDelayMs({ attemptTimeoutMs: 5000 }, 1)).toBe(15_000);
  expect(localNativeMemberRetryDelayMs({ attemptTimeoutMs: 5000 }, 99)).toBe(300_000);
});
it('scales a recovery restart startup budget by run-queue pressure and attempt, within the hard limit', () => {
  const budget = (load1: number, attempt: number) => localNativeMemberRestartStartupTimeoutMs({ maximumStartupTimeoutMs: 120_000, attempt, load1, cores: 16 });
  expect(budget(4, 1)).toBe(120_000); // an idle host keeps the startup ceiling
  expect(budget(48, 1)).toBe(360_000); // load 48 on 16 cores: three times
  expect(budget(4, 2)).toBe(240_000); // a retry doubles it
  expect(budget(1000, 9)).toBe(600_000); // never past the startup policy's hard limit
  expect(localNativeMemberRestartStartupTimeoutMs({ maximumStartupTimeoutMs: 120_000, attempt: 1, load1: Number.NaN, cores: 0 })).toBe(120_000);
});
