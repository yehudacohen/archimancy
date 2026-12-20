import { Worker } from 'node:worker_threads';
import type { ApplicationAtomicLeaseClaim } from '@archimancy/deployment-alchemy/atomic-lease-store';

export interface LocalNativeClaimKeeperStats {
  readonly lastAttemptAtUnixMs?: number;
  readonly lastRenewAtUnixMs?: number;
  readonly lastRenewDurationMs?: number;
  readonly timerLatenessMs?: number;
  readonly parentProgressAgeMs?: number;
  readonly renewRetries?: number;
}
export interface LocalNativeClaimKeeper {
  activate(claim: ApplicationAtomicLeaseClaim, ttlMs: number, failed: (cause: unknown) => void): Promise<void>;
  heartbeat(): Promise<void>;
  stop(): Promise<void>;
  stats(): LocalNativeClaimKeeperStats;
}

/** @internal Privileged keeper construction policy, never an HTTP/app/plan/env field. */
export interface LocalNativeClaimKeeperHostPolicy { readonly maximumParentStallMs: number; }
// Finite host policy with headroom for measured long synchronous compiler phases.
const defaultMaximumParentStallMs = 1_200_000;
function captureParentStallPolicy(input: LocalNativeClaimKeeperHostPolicy | undefined): number {
  if (input === undefined) return defaultMaximumParentStallMs;
  if (!input || typeof input !== 'object') throw new Error('LOCAL_NATIVE_OPERATION_KEEPER_POLICY_INVALID');
  const fields = Object.getOwnPropertyDescriptors(input);
  const keys = Reflect.ownKeys(fields), field = fields.maximumParentStallMs;
  if (keys.length !== 1 || keys[0] !== 'maximumParentStallMs' || !field || !field.enumerable || !('value' in field)
    || typeof field.value !== 'number' || !Number.isSafeInteger(field.value) || field.value < 100 || field.value > 1_200_000) {
    throw new Error('LOCAL_NATIVE_OPERATION_KEEPER_POLICY_INVALID');
  }
  return field.value;
}

/** @internal Prewarm before claim acquisition; no lease authority is acquired here. */
export async function createLocalNativeClaimKeeper(root: string, policy?: LocalNativeClaimKeeperHostPolicy): Promise<LocalNativeClaimKeeper> {
  const maximumParentStallMs = captureParentStallPolicy(policy);
  const parentProgress = new BigInt64Array(new SharedArrayBuffer(BigInt64Array.BYTES_PER_ELEMENT));
  let progressTimer: ReturnType<typeof setInterval> | undefined;
  const worker = new Worker(new URL('./local-native-claim-keeper-worker.js', import.meta.resolve('@archimancy/server')),
    { workerData: { root, parentProgress: parentProgress.buffer, maximumParentStallMs }, execArgv: [], stdout: true, stderr: true });
  // Worker/driver text may contain paths or details. Only the closed protocol
  // below is delivered; neither stream enters application/shared logs.
  worker.stdout?.resume(); worker.stderr?.resume();
  let sequence = 0, stopped = false, activated = false;
  let exitCode: number | undefined;
  let activatedAtUnixMs = 0, epoch = 0, leaseTtlMs = 0;
  let failed: ((cause: unknown) => void) | undefined;
  let failure: Error | undefined;
  let stats: LocalNativeClaimKeeperStats = Object.freeze({});
  const pending = new Map<number, { resolve(): void; reject(cause: unknown): void; timer: ReturnType<typeof setTimeout> | undefined }>();
  let readyResolve!: () => void, readyReject!: (cause: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  let exitResolve!: (code: number) => void;
  const exited = new Promise<number>(resolve => { exitResolve = resolve; });
  const fail = (reason: 'worker-error' | 'worker-exit' | 'worker-timeout' | 'renew-refused' | 'renew-exception' | 'parent-progress-stalled') => {
    if (progressTimer) clearInterval(progressTimer);
    const now = Date.now();
    const check = reason === 'parent-progress-stalled' ? 'parent-progress' : 'heartbeat';
    const code = epoch ? 'LOCAL_NATIVE_OPERATION_CLAIM_LOST' : 'LOCAL_NATIVE_OPERATION_KEEPER_UNAVAILABLE';
    const ageMs = activatedAtUnixMs ? Math.max(0, now - activatedAtUnixMs) : 0;
    const lastRenewAgeMs = activatedAtUnixMs ? Math.max(0, now - (stats.lastRenewAtUnixMs || activatedAtUnixMs)) : 0;
    failure ??= Object.assign(new Error(`${code} check=${check} reason=${reason} ageMs=${ageMs} lastRenewAgeMs=${lastRenewAgeMs} epoch=${epoch}`),
      { code, check, reason, ageMs, lastRenewAgeMs, epoch, ...stats });
    readyReject(failure);
    for (const value of pending.values()) { if (value.timer) clearTimeout(value.timer); value.reject(failure); }
    pending.clear();
    try { failed?.(failure); } catch { /* Reporting cannot replace the claim failure. */ }
  };
  worker.on('message', value => {
    if (!value || typeof value !== 'object') return;
    if (value.stats && typeof value.stats === 'object') {
      const next: Record<string, number> = {};
      for (const key of ['lastAttemptAtUnixMs', 'lastRenewAtUnixMs', 'lastRenewDurationMs', 'timerLatenessMs', 'parentProgressAgeMs', 'renewRetries']) {
        const number: unknown = Reflect.get(value.stats, key);
        if (typeof number === 'number' && Number.isSafeInteger(number) && number >= 0) next[key] = number;
      }
      stats = Object.freeze(next);
    }
    if (value.kind === 'ready') { readyResolve(); return; }
    if (value.kind === 'failure') { fail(value.reason === 'parent-progress-stalled' ? 'parent-progress-stalled' : value.reason === 'renew-refused' ? 'renew-refused' : 'renew-exception'); return; }
    if (value.kind === 'reply' && typeof value.id === 'number') {
      const request = pending.get(value.id); pending.delete(value.id);
      if (request?.timer) clearTimeout(request.timer);
      if (value.ok === true) request?.resolve();
      else { fail(value.reason === 'parent-progress-stalled' ? 'parent-progress-stalled' : value.reason === 'renew-refused' ? 'renew-refused' : 'renew-exception'); request?.reject(failure); }
    }
  });
  worker.on('error', () => fail('worker-error'));
  worker.on('exit', code => {
    exitCode = code; exitResolve(code);
    if (!stopped) fail('worker-exit');
    else {
      for (const value of pending.values()) {
        if (value.timer) clearTimeout(value.timer);
        value.reject(failure ?? new Error('LOCAL_NATIVE_OPERATION_KEEPER_STOP_FAILED'));
      }
      pending.clear();
    }
  });
  const request = (kind: 'activate' | 'heartbeat' | 'stop', extra: object = {}): Promise<void> => {
    if (exitCode !== undefined) return Promise.reject(failure ?? new Error('LOCAL_NATIVE_OPERATION_KEEPER_EXITED'));
    if (failure && kind !== 'stop') return Promise.reject(failure);
    const id = ++sequence;
    return new Promise<void>((resolve, reject) => {
      // A heartbeat waits while the worker retries a failed renewal within the unexpired lease, so a slow reply is
      // not a lost claim until the lease itself could have lapsed. Activation keeps its short bound.
      const timer = kind === 'stop' ? undefined
        : setTimeout(() => fail('worker-timeout'), kind === 'heartbeat' ? Math.max(5_000, leaseTtlMs) : 5_000);
      pending.set(id, { resolve, reject, timer });
      try { worker.postMessage({ kind, id, ...extra }); } catch { fail('worker-exit'); }
    });
  };
  const startupTimer = setTimeout(() => fail('worker-error'), 30_000);
  try { await ready; } catch (cause) { stopped = true; await worker.terminate(); throw cause; }
  finally { clearTimeout(startupTimer); }
  let stop: Promise<void> | undefined;
  return Object.freeze({
    async activate(claim: ApplicationAtomicLeaseClaim, ttlMs: number, onFailure: (cause: unknown) => void) {
      if (activated || stopped || failure || exitCode !== undefined) throw failure ?? new Error('LOCAL_NATIVE_OPERATION_KEEPER_ACTIVATION_INVALID');
      activated = true;
      failed = onFailure; activatedAtUnixMs = Date.now(); epoch = claim.epoch; leaseTtlMs = ttlMs;
      Atomics.store(parentProgress, 0, process.hrtime.bigint());
      progressTimer = setInterval(() => { Atomics.store(parentProgress, 0, process.hrtime.bigint()); }, Math.max(10, Math.min(1_000, Math.floor(maximumParentStallMs / 4))));
      await request('activate', { claim, ttlMs });
    },
    heartbeat: () => request('heartbeat'),
    stop() {
      stop ??= (async () => {
        stopped = true; if (progressTimer) clearInterval(progressTimer);
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          if (exitCode !== undefined) { await exited; return; }
          const graceful = (async () => {
            await Promise.race([request('stop'), exited.then(() => { throw new Error('LOCAL_NATIVE_OPERATION_KEEPER_STOP_FAILED'); })]);
            const code = await exited; if (code !== 0) throw new Error('LOCAL_NATIVE_OPERATION_KEEPER_STOP_FAILED');
          })();
          await Promise.race([graceful, new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(new Error('LOCAL_NATIVE_OPERATION_KEEPER_STOP_TIMEOUT')), 5_000);
          })]);
        }
        finally {
          if (deadline) clearTimeout(deadline);
          // Join termination before the main store can release the epoch. A
          // forced shutdown remains a failure, never a successful stop receipt.
          // An observed exit already joins this exact thread. Bun's terminate
          // promise can remain pending when called on an exited Worker.
          if (exitCode === undefined) await worker.terminate();
          else await exited;
        }
      })();
      return stop;
    },
    stats: () => stats,
  });
}
