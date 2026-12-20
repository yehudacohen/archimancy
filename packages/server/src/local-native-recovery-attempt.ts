import { performance } from 'node:perf_hooks';

/** Privileged Local host policy; never application, HTTP or environment input. */
export interface LocalNativeRecoveryHostPolicy {
  readonly attemptTimeoutMs: number;
  /** A member whose recovery restart did not become ready is retried after this delay, doubling per failed
   * attempt up to `memberRetryMaximumDelayMs`. Defaults: 15 s and 5 min. */
  readonly memberRetryInitialDelayMs?: number;
  readonly memberRetryMaximumDelayMs?: number;
}
// Operational owner policy: a half-hour recovery ceiling, independent of any
// application's size. This bounds execution intent, not provider retirement.
const defaultTimeoutMs = 30 * 60 * 1000;
const defaultMemberRetryInitialDelayMs = 15_000, defaultMemberRetryMaximumDelayMs = 5 * 60 * 1000;
const optionalPolicyKeys = ['memberRetryInitialDelayMs', 'memberRetryMaximumDelayMs'] as const;
export function resolveLocalNativeRecoveryHostPolicy(input?: LocalNativeRecoveryHostPolicy): LocalNativeRecoveryHostPolicy {
  if (input === undefined) return Object.freeze({ attemptTimeoutMs: defaultTimeoutMs });
  const captured = (key: string): number | undefined => {
    const descriptor = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, key) : undefined;
    if (!descriptor) return undefined;
    const value: unknown = descriptor.value;
    if (!descriptor.enumerable || typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) {
      throw new Error('LOCAL_NATIVE_RECOVERY_HOST_POLICY_INVALID');
    }
    return value;
  };
  const keys = input && typeof input === 'object' ? Reflect.ownKeys(input) : [];
  const attemptTimeoutMs = captured('attemptTimeoutMs');
  if (attemptTimeoutMs === undefined
    || keys.some(key => key !== 'attemptTimeoutMs' && !optionalPolicyKeys.some(name => name === key))) {
    throw new Error('LOCAL_NATIVE_RECOVERY_HOST_POLICY_INVALID');
  }
  const initial = captured('memberRetryInitialDelayMs'), maximum = captured('memberRetryMaximumDelayMs');
  if (initial !== undefined && maximum !== undefined && maximum < initial) throw new Error('LOCAL_NATIVE_RECOVERY_HOST_POLICY_INVALID');
  return Object.freeze({ attemptTimeoutMs, ...(initial === undefined ? {} : { memberRetryInitialDelayMs: initial }),
    ...(maximum === undefined ? {} : { memberRetryMaximumDelayMs: maximum }) });
}

/** The back-off before retrying a member after `failures` recovery restarts that did not become ready. */
export function localNativeMemberRetryDelayMs(policy: LocalNativeRecoveryHostPolicy, failures: number): number {
  const initial = policy.memberRetryInitialDelayMs ?? defaultMemberRetryInitialDelayMs;
  const maximum = Math.max(initial, policy.memberRetryMaximumDelayMs ?? defaultMemberRetryMaximumDelayMs);
  const doublings = Math.max(0, Math.min(30, Math.floor(failures) - 1));
  return Math.min(maximum, initial * 2 ** doublings);
}

// A recovery restart starts one host on a machine whose other processes keep running. Its startup readiness budget
// is the host's startup ceiling scaled by the measured run-queue pressure (one-minute load per core, at most four
// times) and by the attempt (each retry doubles it, at most four times), within the startup policy's hard limit.
const maximumRecoveryStartupTimeoutMs = 600_000;
/** @internal The startup readiness budget of a member's recovery restart. */
export function localNativeMemberRestartStartupTimeoutMs(input: {
  readonly maximumStartupTimeoutMs: number; readonly attempt: number; readonly load1: number; readonly cores: number;
}): number {
  const base = Number.isSafeInteger(input.maximumStartupTimeoutMs) && input.maximumStartupTimeoutMs > 0 ? input.maximumStartupTimeoutMs : 120_000;
  const pressure = Number.isFinite(input.load1) && input.load1 > 0 && Number.isFinite(input.cores) && input.cores > 0
    ? Math.min(4, Math.max(1, input.load1 / input.cores)) : 1;
  const retry = Math.min(4, 2 ** Math.max(0, Math.min(2, Math.floor(input.attempt) - 1)));
  return Math.min(maximumRecoveryStartupTimeoutMs, Math.max(base, Math.ceil(base * pressure * retry)));
}
export interface LocalNativeRecoveryAttemptObservation {
  readonly state: 'running' | 'cancelled' | 'joined';
  readonly reason?: 'deadline' | 'close' | 'authority-lost' | 'clock-unavailable';
  readonly elapsedMs: number;
  readonly budgetMs: number;
}
/** @internal Restrictive execution intent only. Cancellation never replaces a
 * borrowed lease, joins a provider, releases custody or authorizes retirement. */
export function createLocalNativeRecoveryAttempt(input: {
  readonly policy: LocalNativeRecoveryHostPolicy;
  readonly assertCurrent: () => Promise<void>;
  readonly authorityLost?: AbortSignal;
  /** A host restart's startup readiness budget (localNativeMemberRestartStartupTimeoutMs). */
  readonly startupTimeoutMs?: number;
}, clock = { monotonic: () => performance.now(), wall: () => Date.now() }) {
  const { attemptTimeoutMs } = resolveLocalNativeRecoveryHostPolicy(input.policy);
  const assertLeaseCurrent = input.assertCurrent, authorityLost = input.authorityLost;
  const monotonic = clock.monotonic, wall = clock.wall;
  const began = monotonic(), wallBegan = wall(), cancellation = new AbortController();
  let state: LocalNativeRecoveryAttemptObservation['state'] = 'running';
  const joinFinalizers = new Set<() => void>();
  let finishedElapsed: number | undefined;
  let reason: LocalNativeRecoveryAttemptObservation['reason'];
  const elapsed = () => finishedElapsed ?? Math.max(0, monotonic() - began, wall() - wallBegan);
  const cancel = (why: NonNullable<typeof reason>, cause?: unknown) => {
    if (state !== 'running') return;
    state = 'cancelled'; reason = why;
    cancellation.abort(cause ?? new Error(why === 'deadline' ? 'LOCAL_NATIVE_RECOVERY_ATTEMPT_DEADLINE_EXCEEDED'
      : why === 'close' ? 'LOCAL_NATIVE_RECOVERY_ATTEMPT_CANCELLED_ON_CLOSE'
      : why === 'authority-lost' ? 'LOCAL_NATIVE_RECOVERY_ATTEMPT_AUTHORITY_LOST' : 'LOCAL_NATIVE_RECOVERY_ATTEMPT_CLOCK_UNAVAILABLE'));
  };
  const checkTime = () => {
    const age = elapsed();
    if (!Number.isFinite(age)) cancel('clock-unavailable');
    else if (age >= attemptTimeoutMs) cancel('deadline');
    cancellation.signal.throwIfAborted();
    if (state === 'joined') throw new Error('LOCAL_NATIVE_RECOVERY_ATTEMPT_RETIRED');
  };
  const onLoss = () => cancel('authority-lost', authorityLost?.reason);
  authorityLost?.addEventListener('abort', onLoss, { once: true });
  if (authorityLost?.aborted) onLoss();
  const timer = setTimeout(() => cancel('deadline'), attemptTimeoutMs);
  const startupTimeoutMs = input.startupTimeoutMs;
  return Object.freeze({
    signal: cancellation.signal,
    ...(startupTimeoutMs === undefined ? {} : { startupTimeoutMs }),
    async assertCurrent(): Promise<void> {
      // Re-prove the original epoch first after every await/resume. An expired
      // or superseded lease must never be revived by a still-live deadline.
      try { await assertLeaseCurrent(); }
      catch (cause) { cancel('authority-lost', cause); throw cause; }
      checkTime();
      try { await assertLeaseCurrent(); }
      catch (cause) { cancel('authority-lost', cause); throw cause; }
      checkTime();
    },
    cancelForClose() { cancel('close'); },
    observation(): LocalNativeRecoveryAttemptObservation {
      const age = elapsed();
      return Object.freeze({ state, ...(reason ? { reason } : {}), budgetMs: attemptTimeoutMs,
        elapsedMs: Number.isFinite(age) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(age))) : 0 });
    },
    onJoined(finalizer: () => void) { if (state === 'joined') finalizer(); else joinFinalizers.add(finalizer); },
    joined() {
      if (state === 'joined') return;
      finishedElapsed = elapsed();
      clearTimeout(timer); authorityLost?.removeEventListener('abort', onLoss);
      // Joined is an owning caller fact, not a timer result. Preserve the
      // cancellation reason for the retained failure observation.
      state = 'joined';
      for (const finalizer of joinFinalizers) finalizer();
      joinFinalizers.clear();
    },
  });
}
