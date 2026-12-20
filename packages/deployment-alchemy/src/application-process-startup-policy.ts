import { availableParallelism } from 'node:os';

/** Privileged native-host execution policy; never graph, HTTP or environment input. */
export interface ApplicationProcessStartupHostPolicy {
  readonly maximumConcurrentStarts: number;
  readonly maximumStartupTimeoutMs: number;
  readonly maximumQueueWaitMs: number;
  /** One running process's readiness confirmation after apply, update, restart
   * or a passive monitor sample: the probe repeats (bounded) until this deadline.
   * Optional on input; the resolved policy always carries it. */
  readonly recoveryReadinessTimeoutMs?: number;
}
export type ResolvedApplicationProcessStartupHostPolicy = ApplicationProcessStartupHostPolicy & { readonly recoveryReadinessTimeoutMs: number };
// Conservative per-API-root host defaults: reserve CPU for running services and
// keep diagnostic development starts finite. Operators may select other bounds.
// A generated host's own readiness answer may fan out to its remote dependencies
// (each bounded at 1000 ms) before it replies, so one sample can take more than a
// second on a loaded host. The confirmation deadline leaves room for retries.
export const defaultApplicationProcessRecoveryReadinessTimeoutMs = 10_000;
export const defaultApplicationProcessStartupHostPolicy: ResolvedApplicationProcessStartupHostPolicy = Object.freeze({
  maximumConcurrentStarts: Math.max(1, Math.min(4, availableParallelism())),
  maximumStartupTimeoutMs: 120_000, maximumQueueWaitMs: 300_000,
  recoveryReadinessTimeoutMs: defaultApplicationProcessRecoveryReadinessTimeoutMs,
});
export function resolveApplicationProcessStartupHostPolicy(
  input?: ApplicationProcessStartupHostPolicy,
): ResolvedApplicationProcessStartupHostPolicy {
  if (input === undefined) return defaultApplicationProcessStartupHostPolicy;
  if (!input || typeof input !== 'object') throw new Error('LOCAL_APPLICATION_STARTUP_HOST_POLICY_INVALID');
  const fields = Object.getOwnPropertyDescriptors(input);
  const names = ['maximumConcurrentStarts', 'maximumStartupTimeoutMs', 'maximumQueueWaitMs'];
  const optional = ['recoveryReadinessTimeoutMs'];
  const keys = Reflect.ownKeys(fields);
  if (!names.every(name => keys.includes(name)) || keys.some(key => typeof key !== 'string' || (!names.includes(key) && !optional.includes(key)))) {
    throw new Error('LOCAL_APPLICATION_STARTUP_HOST_POLICY_INVALID');
  }
  const captured = (name: string, maximum: number): number => {
    const field = fields[name];
    const value: unknown = field && Object.hasOwn(field, 'value') ? field.value : undefined;
    if (!field?.enumerable || typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
      throw new Error('LOCAL_APPLICATION_STARTUP_HOST_POLICY_INVALID');
    }
    return value;
  };
  return Object.freeze({ maximumConcurrentStarts: captured('maximumConcurrentStarts', 256),
    maximumStartupTimeoutMs: captured('maximumStartupTimeoutMs', 600_000), maximumQueueWaitMs: captured('maximumQueueWaitMs', 600_000),
    recoveryReadinessTimeoutMs: keys.includes('recoveryReadinessTimeoutMs') ? captured('recoveryReadinessTimeoutMs', 600_000)
      : defaultApplicationProcessRecoveryReadinessTimeoutMs });
}
/** Source-owned workload cardinality sets the batch factor; no caller count enters the native API. */
export function applicationProcessStartupBounds(baseTimeoutMs: number, workloadCount: number,
  policy: ApplicationProcessStartupHostPolicy) {
  if (!Number.isSafeInteger(baseTimeoutMs) || baseTimeoutMs < 1 || !Number.isSafeInteger(workloadCount) || workloadCount < 1) {
    throw new Error('LOCAL_APPLICATION_STARTUP_CARDINALITY_INVALID');
  }
  const batches = Math.max(1, Math.ceil(workloadCount / policy.maximumConcurrentStarts));
  // Saturating multiplication avoids arithmetic overflow without an unbounded fallback.
  const scaled = (maximum: number) => batches > maximum / baseTimeoutMs ? maximum : Math.min(maximum, baseTimeoutMs * batches);
  return Object.freeze({ workloadCount, startupBatchCount: batches, maximumConcurrentStarts: policy.maximumConcurrentStarts,
    configuredStartupTimeoutMs: baseTimeoutMs, startupTimeoutMs: scaled(policy.maximumStartupTimeoutMs),
    startupQueueTimeoutMs: scaled(policy.maximumQueueWaitMs) });
}
