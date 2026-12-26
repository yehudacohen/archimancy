import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { openApplicationAtomicLeaseStore, type ApplicationAtomicLeaseClaim } from '@archimancy/deployment-alchemy/atomic-lease-store';

const MAXIMUM_RENEWAL_EXPIRY_MARGIN_MS = 2_000;
const MAXIMUM_INITIAL_RETRY_DELAY_MS = 100;
const MINIMUM_INITIAL_RETRY_DELAY_MS = 10;

/**
 * Computes how long before lease expiry the claim keeper stops retrying failed
 * renewals so a lease never lapses unnoticed. Preserves `2_000ms` for standard
 * leases (`ttlMs >= 8_000`) while scaling down to `ttlMs / 4` for short leases
 * so transient `SQLITE_BUSY` errors remain retryable.
 */
export function localNativeRenewalExpiryMarginMs(ttlMs: number): number {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return 0;
  return Math.max(0, Math.min(MAXIMUM_RENEWAL_EXPIRY_MARGIN_MS, Math.floor(ttlMs / 4)));
}

/**
 * Computes the initial retry backoff delay after a failed renewal attempt.
 * Preserves `100ms` for `ttlMs >= 600` while scaling down for shorter test
 * leases (floored at `10ms`).
 */
export function localNativeInitialRenewalRetryDelayMs(ttlMs: number): number {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return MINIMUM_INITIAL_RETRY_DELAY_MS;
  return Math.min(MAXIMUM_INITIAL_RETRY_DELAY_MS, Math.max(MINIMUM_INITIAL_RETRY_DELAY_MS, Math.floor(ttlMs / 6)));
}

/**
 * Returns `true` when another renewal retry can still finish before the lease
 * enters its terminal expiry margin.
 */
export function canRetryLocalNativeRenewal(
  nowUnixMs: number,
  delayMs: number,
  leaseExpiresAtUnixMs: number,
  ttlMs: number,
): boolean {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return false;
  return nowUnixMs + delayMs + localNativeRenewalExpiryMarginMs(ttlMs) < leaseExpiresAtUnixMs;
}

async function runClaimKeeperWorker(port: MessagePort): Promise<void> {
  if (!workerData || typeof workerData.root !== 'string'
    || !(workerData.parentProgress instanceof SharedArrayBuffer) || workerData.parentProgress.byteLength !== BigInt64Array.BYTES_PER_ELEMENT
    || !Number.isSafeInteger(workerData.maximumParentStallMs) || workerData.maximumParentStallMs < 100 || workerData.maximumParentStallMs > 1_200_000) {
    throw new Error('LOCAL_NATIVE_KEEPER_CONTEXT_INVALID');
  }
  const parentProgress = new BigInt64Array(workerData.parentProgress);
  const maximumParentStallMs: number = workerData.maximumParentStallMs;
  let parentProgressAgeMs = 0;
  const store = await openApplicationAtomicLeaseStore(workerData.root);
  let claim: ApplicationAtomicLeaseClaim | undefined;
  let ttlMs = 0, retiring = false;
  let failure: 'renew-refused' | 'renew-exception' | 'parent-progress-stalled' | undefined;
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let progressWatch: ReturnType<typeof setInterval> | undefined;
  let nextTimerAt = 0;
  let lastAttemptAtUnixMs = 0, lastRenewAtUnixMs = 0, lastRenewDurationMs = 0, timerLatenessMs = 0, renewRetries = 0;
  // The latest expiry this worker wrote (or, before the first renewal, a conservative bound on the acquired one).
  let leaseExpiresAtUnixMs = 0;
  const stats = () => ({ lastAttemptAtUnixMs, lastRenewAtUnixMs, lastRenewDurationMs, timerLatenessMs, parentProgressAgeMs, renewRetries });
  const fail = (reason: 'renew-refused' | 'renew-exception' | 'parent-progress-stalled') => {
    failure ??= reason; if (timer) clearInterval(timer); if (progressWatch) clearInterval(progressWatch);
    port.postMessage({ kind: 'failure', reason: failure, stats: stats() });
  };
  const assertParentProgress = () => {
    if (failure) throw new Error('LOCAL_NATIVE_KEEPER_UNAVAILABLE');
    const age = (process.hrtime.bigint() - Atomics.load(parentProgress, 0)) / 1_000_000n;
    parentProgressAgeMs = Math.max(0, Number(age));
    if (parentProgressAgeMs >= maximumParentStallMs) {
      fail('parent-progress-stalled'); throw new Error('LOCAL_NATIVE_KEEPER_PARENT_STALLED');
    }
  };
  const renew = (): Promise<void> => {
    if (pending) return pending;
    if (failure || retiring || !claim) return Promise.reject(new Error('LOCAL_NATIVE_KEEPER_UNAVAILABLE'));
    const current = claim;
    pending = (async () => {
      assertParentProgress();
      let renewed = false;
      // A renewal that throws (for example SQLite busy under heavy host I/O) is retried while this claim's lease is
      // still unexpired: the row cannot have changed owner, so the claim is not lost. Only a refused renewal (the row
      // no longer holds this owner, token and epoch, or the lease has expired) or running out of lease time is terminal.
      for (let delayMs = localNativeInitialRenewalRetryDelayMs(ttlMs); ; delayMs = Math.min(2_000, delayMs * 2)) {
        lastAttemptAtUnixMs = Date.now();
        try {
          renewed = await store.renew(current, lastAttemptAtUnixMs, ttlMs);
          if (renewed) renewed = await store.isCurrent(current, Date.now());
          break;
        } catch {
          if (failure || retiring || !canRetryLocalNativeRenewal(Date.now(), delayMs, leaseExpiresAtUnixMs, ttlMs)) {
            fail('renew-exception'); throw new Error('LOCAL_NATIVE_KEEPER_RENEWAL_FAILED');
          }
          renewRetries += 1;
          port.postMessage({ kind: 'renewal-retried', stats: stats() });
          await new Promise(resolve => setTimeout(resolve, delayMs));
          assertParentProgress();
        }
      }
      if (renewed) leaseExpiresAtUnixMs = lastAttemptAtUnixMs + ttlMs;
      lastRenewDurationMs = Math.max(0, Date.now() - lastAttemptAtUnixMs);
      if (!renewed) { fail('renew-refused'); throw new Error('LOCAL_NATIVE_KEEPER_RENEWAL_REFUSED'); }
      if (failure) throw new Error('LOCAL_NATIVE_KEEPER_UNAVAILABLE');
      if (!retiring) assertParentProgress();
      lastRenewAtUnixMs = Date.now();
      port.postMessage({ kind: 'renewed', stats: stats() });
    })().finally(() => { pending = undefined; });
    return pending;
  };
  port.on('message', async value => {
    if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.id)) return;
    const id = value.id;
    if (value.kind === 'stop') {
      retiring = true; if (timer) clearInterval(timer); if (progressWatch) clearInterval(progressWatch);
      await pending?.catch(() => {});
      store.close(); port.postMessage({ kind: 'reply', id, ok: true, stats: stats() }); port.close();
      // Stop owns this thread only. Bun can keep a closed parentPort worker alive;
      // exit after pending renewal/store close and the acknowledged stop, never
      // use parent-side forced termination as a successful cleanup receipt.
      process.exit(0);
    }
    try {
      if (value.kind === 'activate') {
        if (claim || retiring || !Number.isSafeInteger(value.ttlMs) || value.ttlMs < 30) throw new Error('LOCAL_NATIVE_KEEPER_ACTIVATION_INVALID');
        // typecast: private main-to-worker protocol; store.renew validates every
        // claim field and the actual row before any update can occur.
        // typecast: the worker message was validated by its closed decoder.
        claim = value.claim as ApplicationAtomicLeaseClaim; ttlMs = value.ttlMs;
        // The claim was acquired moments ago with this TTL; half of it is a safe lower bound on its remaining life.
        leaseExpiresAtUnixMs = Date.now() + Math.floor(ttlMs / 2);
        const watchInterval = Math.max(10, Math.min(1_000, Math.floor(maximumParentStallMs / 4)));
        progressWatch = setInterval(() => { try { assertParentProgress(); } catch { /* First failure is terminal. */ } }, watchInterval);
        await renew();
        if (retiring) throw new Error('LOCAL_NATIVE_KEEPER_RETIRING');
        const interval = Math.max(10, Math.floor(ttlMs / 3)); nextTimerAt = Date.now() + interval;
        timer = setInterval(() => {
          const now = Date.now(); timerLatenessMs = Math.max(0, now - nextTimerAt); nextTimerAt = now + interval;
          void renew().catch(() => {});
        }, interval);
      } else if (value.kind === 'heartbeat') await renew();
      else return;
      port.postMessage({ kind: 'reply', id, ok: true, stats: stats() });
    } catch { port.postMessage({ kind: 'reply', id, ok: false, reason: failure ?? 'renew-exception', stats: stats() }); }
  });
  port.postMessage({ kind: 'ready' });
}

if (parentPort) {
  await runClaimKeeperWorker(parentPort);
}
