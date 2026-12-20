import { createHash } from 'node:crypto';
import { canonicalJsonV1String } from '@archimancy/core';
import { applicationPublicInvocationOriginalKeyV2 } from '@archimancy/core/admission';
import type { PublicInvocationBudget } from './public-invocation-policy-contract.js';

/** Private retained counter DATA, not a reservation/clock/SQL/permission token.
 * Canonical integration MUST read/charge BOTH application and operation under
 * the SAME owning application transaction lock before any business effect. */
export interface PublicInvocationCapacityState {
  readonly apiVersion: 'archimancy.public-invocation-capacity/v2';
  readonly application: string;
  readonly operationId: string | null;
  readonly retentionHorizonMs: 86400000;
  readonly lastObservedUnixMs: number;
  /** Ascending millisecond buckets. Equal timestamps aggregate, never reset. */
  readonly buckets: readonly (readonly [number, number])[];
}
export const publicInvocationCapacityStateLimits = Object.freeze({ maximumBytes: 262144, maximumBuckets: 16384,
  retentionHorizonMs: 86400000, maximumRequests: 1000000, maximumConcurrent: 1024 });
const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_CAPACITY_UNAVAILABLE'); };
function identity(application: string, operationId: string | null): void {
  applicationPublicInvocationOriginalKeyV2(application, operationId ?? 'archimancy://http/capacity/operations/application', 'capacity-validation');
}
function unsigned(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maximum) return unavailable();
  return value;
}
/** Stable coordinate: NEVER include policy/catalog/manifest/receipt/window or
 * wire-format version. Future state migrations must retain the same rows. */
export function publicInvocationCapacityKey(application: string, operationId: string | null): string {
  identity(application, operationId);
  return `sha256:${createHash('sha256').update(canonicalJsonV1String({ application, operationId })).digest('hex')}`;
}
/** Initial DATA only. The deployment writer may initialize this ONLY for a
 * proved fresh public-policy namespace; missing live state is NOT zero. */
export function initialPublicInvocationCapacityState(application: string, operationId: string | null): PublicInvocationCapacityState {
  identity(application, operationId);
  return Object.freeze({ apiVersion: 'archimancy.public-invocation-capacity/v2', application, operationId,
    retentionHorizonMs: 86400000, lastObservedUnixMs: 0, buckets: Object.freeze([]) });
}
export function decodePublicInvocationCapacityState(encoded: string, application: string, operationId: string | null): PublicInvocationCapacityState {
  identity(application, operationId);
  if (typeof encoded !== 'string' || encoded.length > publicInvocationCapacityStateLimits.maximumBytes
    || new TextEncoder().encode(encoded).byteLength > publicInvocationCapacityStateLimits.maximumBytes) return unavailable();
  let value: unknown; try { value = JSON.parse(encoded); } catch { return unavailable(); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return unavailable();
  const row = Object.fromEntries(Object.entries(value));
  const fields = ['apiVersion', 'application', 'operationId', 'retentionHorizonMs', 'lastObservedUnixMs', 'buckets'];
  if (fields.some(key => !Object.hasOwn(row, key)) || Object.keys(row).some(key => !fields.includes(key))
    || row.apiVersion !== 'archimancy.public-invocation-capacity/v2' || row.application !== application || row.operationId !== operationId
    || row.retentionHorizonMs !== publicInvocationCapacityStateLimits.retentionHorizonMs
    || !Array.isArray(row.buckets) || row.buckets.length > publicInvocationCapacityStateLimits.maximumBuckets) return unavailable();
  const lastObservedUnixMs = unsigned(row.lastObservedUnixMs), buckets: (readonly [number, number])[] = [];
  let previous = -1;
  for (const entry of row.buckets) {
    if (!Array.isArray(entry) || entry.length !== 2) return unavailable();
    const at = unsigned(entry[0]), count = unsigned(entry[1], publicInvocationCapacityStateLimits.maximumRequests);
    if (at <= previous || at > lastObservedUnixMs || count === 0
      || lastObservedUnixMs - at >= publicInvocationCapacityStateLimits.retentionHorizonMs) return unavailable();
    previous = at; const pair: readonly [number, number] = [at, count]; buckets.push(Object.freeze(pair));
  }
  if ((buckets.length === 0 && lastObservedUnixMs !== 0)
    || (buckets.length > 0 && buckets[buckets.length - 1]?.[0] !== lastObservedUnixMs)) return unavailable();
  return Object.freeze({ apiVersion: 'archimancy.public-invocation-capacity/v2', application, operationId,
    retentionHorizonMs: 86400000, lastObservedUnixMs, buckets: Object.freeze(buckets) });
}

/** Pure proposed charge DATA, NOT permission or a persisted reservation.
 * It has no policy/version namespace to reset, no active-work expiry, and never
 * touches original/terminal/tombstone records. The complete largest supported
 * 24h window is retained even when the current declared window is shorter.
 * Storage exhaustion refuses; no live bucket is evicted to make room.
 *
 * Canonical caller supplies the decoded current policy + SQL clock and owns
 * serialization, original insert, both row writes and real commit/rollback.
 * Failed outer commit does not spend a durable charge. Declared terminal
 * rejection must be journaled/committed by the real owner if it is to count.
 * Ingress/failed-attempt abuse protection remains a separate runtime contract. */
export function chargePublicInvocationCapacity(
  state: PublicInvocationCapacityState, budget: PublicInvocationBudget, nowUnixMs: number,
): { readonly state: PublicInvocationCapacityState; readonly encoded: string } {
  const now = unsigned(nowUnixMs);
  const maximumRequests = unsigned(budget.maximumRequests, publicInvocationCapacityStateLimits.maximumRequests);
  const windowMs = unsigned(budget.windowMs, publicInvocationCapacityStateLimits.retentionHorizonMs);
  const maximumConcurrent = unsigned(budget.maximumConcurrent, publicInvocationCapacityStateLimits.maximumConcurrent);
  if (maximumRequests === 0 || windowMs === 0 || maximumConcurrent === 0 || now < state.lastObservedUnixMs) return unavailable();
  // Validate caller-held DATA rather than branding it as an owning frame.
  const current = decodePublicInvocationCapacityState(canonicalJsonV1String(state), state.application, state.operationId);
  const retained = current.buckets.filter(([at]) => now - at < publicInvocationCapacityStateLimits.retentionHorizonMs);
  const used = retained.reduce((total, [at, count]) => now - at < windowMs ? total + count : total, 0);
  if (!Number.isSafeInteger(used) || used >= maximumRequests) return unavailable();
  const next: (readonly [number, number])[] = [...retained], last = next[next.length - 1];
  if (last?.[0] === now) { const pair: readonly [number, number] = [now, last[1] + 1]; next[next.length - 1] = Object.freeze(pair); }
  else {
    if (next.length >= publicInvocationCapacityStateLimits.maximumBuckets) return unavailable();
    const pair: readonly [number, number] = [now, 1]; next.push(Object.freeze(pair));
  }
  const encoded = canonicalJsonV1String({ ...current, lastObservedUnixMs: now, buckets: next });
  const checked = decodePublicInvocationCapacityState(encoded, current.application, current.operationId);
  return Object.freeze({ state: checked, encoded });
}
