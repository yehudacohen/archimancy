import { isProxy } from 'node:util/types';

/** Supplier host limits for isolated Local parsing; not application graph data. */
export interface LocalRuntimePreflightHostPolicy {
  readonly heapMiB: number;
  readonly timeoutMs: number;
  /** Host core budget for parallel parser lanes, counting every lane's own
   * threads. Unset means the host's available parallelism minus two. */
  readonly maxParallelism?: number;
}

/** V8 old-space limit only; native allocations and total RSS are not bounded. */
export const DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY: LocalRuntimePreflightHostPolicy = Object.freeze({
  heapMiB: 2048,
  timeoutMs: 60_000,
});

function invalidPolicy(): never {
  throw Object.assign(new Error('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID'), { code: 'LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID' });
}

/** Capture only plain own data without invoking accessors or Proxy traps. */
export function resolveLocalRuntimePreflightHostPolicy(value: unknown = undefined): LocalRuntimePreflightHostPolicy {
  if (value === undefined) return DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY;
  if (value === null || typeof value !== 'object' || isProxy(value) || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) return invalidPolicy();
  const keys = Reflect.ownKeys(value);
  if (keys.length < 2 || keys.length > 3 || keys.some(key => key !== 'heapMiB' && key !== 'timeoutMs' && key !== 'maxParallelism')) return invalidPolicy();
  const heap = Object.getOwnPropertyDescriptor(value, 'heapMiB');
  const timeout = Object.getOwnPropertyDescriptor(value, 'timeoutMs');
  if (!heap?.enumerable || !timeout?.enumerable || !Object.hasOwn(heap, 'value') || !Object.hasOwn(timeout, 'value')) return invalidPolicy();
  const heapMiB: unknown = heap.value;
  const timeoutMs: unknown = timeout.value;
  if (typeof heapMiB !== 'number' || !Number.isSafeInteger(heapMiB) || heapMiB < 8 || heapMiB > 16_384
    || typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) return invalidPolicy();
  if (!keys.includes('maxParallelism')) return Object.freeze({ heapMiB, timeoutMs });
  const parallelism = Object.getOwnPropertyDescriptor(value, 'maxParallelism');
  const maxParallelism: unknown = parallelism?.enumerable && Object.hasOwn(parallelism, 'value') ? parallelism.value : undefined;
  if (typeof maxParallelism !== 'number' || !Number.isSafeInteger(maxParallelism) || maxParallelism < 1 || maxParallelism > 1024) return invalidPolicy();
  return Object.freeze({ heapMiB, timeoutMs, maxParallelism });
}

/** The neutral host setting for the Local core budget, read only when a host
 * passes no `maxParallelism` of its own. */
export const LOCAL_RUNTIME_MAX_PARALLELISM_ENVIRONMENT = 'ARCHIMANCY_MAX_PARALLELISM';

/** Decimal cores only, then the same bounded own-data policy the API admits. */
export function parseLocalRuntimeMaxParallelism(value: string): number {
  if (!/^[0-9]{1,4}$/u.test(value)) return invalidPolicy();
  const cores = Number(value);
  resolveLocalRuntimePreflightHostPolicy({ heapMiB: 8, timeoutMs: 1, maxParallelism: cores });
  return cores;
}

/** A resolved policy with no budget takes ARCHIMANCY_MAX_PARALLELISM when it is
 * set (a bad value is refused); otherwise it stays unset, which means the
 * available cores minus two. An explicit budget is never replaced. */
export function withLocalRuntimeHostCoreBudget(policy: LocalRuntimePreflightHostPolicy,
  environment: Readonly<Record<string, string | undefined>> = process.env): LocalRuntimePreflightHostPolicy {
  if (policy.maxParallelism !== undefined) return policy;
  const setting = environment[LOCAL_RUNTIME_MAX_PARALLELISM_ENVIRONMENT];
  if (setting === undefined) return policy;
  return Object.freeze({ heapMiB: policy.heapMiB, timeoutMs: policy.timeoutMs, maxParallelism: parseLocalRuntimeMaxParallelism(setting) });
}
