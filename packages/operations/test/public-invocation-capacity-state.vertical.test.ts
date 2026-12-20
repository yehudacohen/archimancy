import { canonicalJsonV1String } from '@archimancy/core';
import { expect, it } from 'vitest';
import { chargePublicInvocationCapacity, decodePublicInvocationCapacityState, initialPublicInvocationCapacityState,
  publicInvocationCapacityKey, publicInvocationCapacityStateLimits } from '../src/public-invocation-capacity-state.js';

// Pure DATA only. No SQL/native reservation/atomicity/concurrency/clock proof.
const application = 'neutral-capacity', operationId = 'archimancy://http/api/operations/submit';
const budget = { maximumRequests: 2, windowMs: 1000, maximumConcurrent: 2 };
function initial() { return initialPublicInvocationCapacityState(application, operationId); }
it('uses stable application/operation coordinates independent of policy, receipt, version and window changes', () => {
  const key = publicInvocationCapacityKey(application, operationId);
  expect(publicInvocationCapacityKey(application, operationId)).toBe(key);
  expect(publicInvocationCapacityKey(application, null)).not.toBe(key);
  expect(publicInvocationCapacityKey('other', operationId)).not.toBe(key);
  expect(publicInvocationCapacityKey(application, 'archimancy://http/api/operations/other')).not.toBe(key);
  expect(initial()).not.toHaveProperty('policyRevision'); expect(initial()).not.toHaveProperty('windowId');
});
it('charges equal-time requests into the same bucket and refuses exhaustion without changing the old state', () => {
  const one = chargePublicInvocationCapacity(initial(), budget, 1000), two = chargePublicInvocationCapacity(one.state, budget, 1000);
  const before = canonicalJsonV1String(two.state);
  expect(two.state.buckets).toEqual([[1000, 2]]);
  expect(() => chargePublicInvocationCapacity(two.state, budget, 1000)).toThrow('CAPACITY_UNAVAILABLE');
  expect(canonicalJsonV1String(two.state)).toBe(before); expect(Object.isFrozen(two.state.buckets[0])).toBe(true);
});
it('retains earlier activity when a later policy increases the window instead of resetting its namespace/history', () => {
  const one = chargePublicInvocationCapacity(initial(), { ...budget, windowMs: 1 }, 1000);
  const two = chargePublicInvocationCapacity(one.state, { ...budget, windowMs: 1 }, 1500);
  expect(two.state.buckets).toEqual([[1000, 1], [1500, 1]]);
  expect(() => chargePublicInvocationCapacity(two.state, { ...budget, windowMs: 1000 }, 1600)).toThrow('CAPACITY_UNAVAILABLE');
  // Increasing the request cap is explicit policy; it does not erase history.
  expect(chargePublicInvocationCapacity(two.state, { ...budget, maximumRequests: 3 }, 1600).state.buckets).toHaveLength(3);
});
it('uses the exact sliding-window boundary and retains the maximum future window horizon', () => {
  const one = chargePublicInvocationCapacity(initial(), budget, 1000);
  const two = chargePublicInvocationCapacity(one.state, budget, 1001);
  expect(chargePublicInvocationCapacity(two.state, budget, 2000).state.buckets).toEqual([[1000, 1], [1001, 1], [2000, 1]]);
  const muchLater = chargePublicInvocationCapacity(two.state, budget, 1001 + publicInvocationCapacityStateLimits.retentionHorizonMs);
  expect(muchLater.state.buckets).toEqual([[1001 + publicInvocationCapacityStateLimits.retentionHorizonMs, 1]]);
  expect(muchLater.state.lastObservedUnixMs).toBe(1001 + publicInvocationCapacityStateLimits.retentionHorizonMs);
});
it.each([-1, NaN, Infinity, 9007199254740992, 0.5])('refuses invalid authority time %s', now => {
  expect(() => chargePublicInvocationCapacity(initial(), budget, now)).toThrow('CAPACITY_UNAVAILABLE');
});
it('refuses clock rollback after history ages out instead of accepting a new epoch', () => {
  const one = chargePublicInvocationCapacity(initial(), budget, 100000000);
  const later = chargePublicInvocationCapacity(one.state, budget, 200000000);
  expect(() => chargePublicInvocationCapacity(later.state, budget, 100000001)).toThrow('CAPACITY_UNAVAILABLE');
});
it.each([
  { ...budget, maximumRequests: 0 }, { ...budget, windowMs: 0 }, { ...budget, maximumConcurrent: 0 },
  { ...budget, maximumRequests: 1000001 }, { ...budget, windowMs: 86400001 }, { ...budget, maximumConcurrent: 1025 },
])('refuses missing/invalid/above-envelope policy bounds %j', value => {
  expect(() => chargePublicInvocationCapacity(initial(), value, 1000)).toThrow('CAPACITY_UNAVAILABLE');
});
it('refuses foreign, malformed, duplicate, unordered, future and incompatible-horizon retained state', () => {
  const state = chargePublicInvocationCapacity(initial(), budget, 1000).state;
  for (const change of [{ application: 'other' }, { operationId: null }, { retentionHorizonMs: 1000 }, { unexpected: true },
    { buckets: [] }, { lastObservedUnixMs: 1001 }, { buckets: [[1000, 0]] }, { buckets: [[1000, 1], [1000, 1]] }, { buckets: [[1001, 1]] },
    { buckets: [[1000, 1], [999, 1]] }, { buckets: [[1000, 1000001]] }, { buckets: [[1000, 1, 2]] }]) {
    expect(() => decodePublicInvocationCapacityState(JSON.stringify({ ...state, ...change }), application, operationId)).toThrow('CAPACITY_UNAVAILABLE');
  }
});
it('refuses state byte/entry exhaustion rather than pruning still-live buckets to admit work', () => {
  const maximum = publicInvocationCapacityStateLimits.maximumBuckets;
  const state = { ...initial(), lastObservedUnixMs: maximum, buckets: Array.from({ length: maximum }, (_, n): readonly [number, number] => [n + 1, 1]) };
  // A smaller byte limit may refuse before the entry limit: both are hard
  // capacity bounds, neither is a promise that every envelope maximum fits.
  expect(() => chargePublicInvocationCapacity(state, { ...budget, maximumRequests: 1000000 }, maximum + 1)).toThrow('CAPACITY_UNAVAILABLE');
  expect(() => decodePublicInvocationCapacityState(' '.repeat(publicInvocationCapacityStateLimits.maximumBytes + 1), application, operationId)).toThrow('CAPACITY_UNAVAILABLE');
});

it('refuses an otherwise structurally valid retained document over the unchanged byte bound', () => {
  const size = publicInvocationCapacityStateLimits.maximumBuckets, now = 1700000000000;
  const state = { ...initial(), lastObservedUnixMs: now,
    buckets: Array.from({ length: size }, (_, n): readonly [number, number] => [now - size + n + 1, 1000000]) };
  const encoded = canonicalJsonV1String(state);
  expect(new TextEncoder().encode(encoded).byteLength).toBeGreaterThan(publicInvocationCapacityStateLimits.maximumBytes);
  // Removing only the byte guard makes this complete current-format document
  // decode successfully; whitespace/malformed JSON would be a vacuous control.
  expect(() => decodePublicInvocationCapacityState(encoded, application, operationId)).toThrow('CAPACITY_UNAVAILABLE');
});
