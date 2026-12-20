import { canonicalJsonV1String } from '@archimancy/core';
import { expect, it } from 'vitest';
import { preparePublicInvocationCapacity, chargePublicInvocationCapacityInTransaction } from '../src/public-invocation-capacity-postgres.js';
import { decodePublicInvocationCapacityState, publicInvocationCapacityKey } from '../src/public-invocation-capacity-state.js';

// Inert driver ONLY. It proves fixed parameter/transition/ordering contracts,
// not actual SQL locks, rollback, replica concurrency or execution authority.
const application = 'neutral-capacity-sql', operation = 'archimancy://http/api/operations/submit';
const budgets = { application: { maximumRequests: 5, windowMs: 1000, maximumConcurrent: 2 },
  operation: { maximumRequests: 2, windowMs: 1000, maximumConcurrent: 1 } };
const budgetSides: readonly ('application' | 'operation')[] = ['application', 'operation'];
function fixture() {
  const rows = new Map<string, string>(), originals = new Set<string>();
  const calls: { query: string; parameters: readonly unknown[] }[] = [];
  let refusedUpdate: number | undefined, updates = 0;
  const sql = { async unsafe(query: string, parameters: readonly unknown[] = []): Promise<readonly Record<string, unknown>[]> {
    calls.push({ query, parameters });
    if (query.startsWith('SELECT document::text')) {
      const encoded = rows.get(String(parameters[2])); return encoded === undefined ? [] : [{ document: encoded }];
    }
    if (query.startsWith('SELECT id') && query.includes('kind IN')) return rows.size || originals.size ? [{ id: 'retained' }] : [];
    if (query.startsWith('SELECT id') && query.includes("document->>'operationId'")) return originals.has(String(parameters[2])) ? [{ id: 'original' }] : [];
    if (query.startsWith('INSERT')) {
      const id = String(parameters[2]); if (rows.has(id)) return [];
      rows.set(id, String(parameters[3])); return [{ id }];
    }
    if (query.startsWith('UPDATE')) {
      if (++updates === refusedUpdate) return [];
      const id = String(parameters[2]); if (rows.get(id) !== parameters[4]) return [];
      rows.set(id, String(parameters[3])); return [{ id }];
    }
    throw new Error('UNEXPECTED_CAPACITY_SQL');
  } };
  return { rows, originals, calls, sql, refuseUpdate(value: number) { refusedUpdate = value; } };
}
it('prepares one fresh application/operation pair and preserves both on ordinary re-publication', async () => {
  const owned = fixture();
  await preparePublicInvocationCapacity(owned.sql, application, [operation], []);
  expect(owned.rows.size).toBe(2);
  await chargePublicInvocationCapacityInTransaction(owned.sql, application, operation, budgets, 1000);
  const before = [...owned.rows], writes = owned.calls.filter(row => /^(INSERT|UPDATE)/u.test(row.query)).length;
  await preparePublicInvocationCapacity(owned.sql, application, [operation], [operation]);
  expect([...owned.rows]).toEqual(before);
  expect(owned.calls.filter(row => /^(INSERT|UPDATE)/u.test(row.query))).toHaveLength(writes);
  expect(owned.calls.every(row => row.parameters[0] === application)).toBe(true);
});
it('refuses old policy/original namespaces and missing retained rows rather than bootstrapping zero', async () => {
  const old = fixture();
  await expect(preparePublicInvocationCapacity(old.sql, application, [operation], [operation])).rejects.toThrow('CAPACITY_UNAVAILABLE');
  expect(old.rows.size).toBe(0);
  const original = fixture(); original.originals.add(operation);
  await expect(preparePublicInvocationCapacity(original.sql, application, [operation], [])).rejects.toThrow('CAPACITY_UNAVAILABLE');
  expect(original.rows.size).toBe(0);
  const missing = fixture(); await preparePublicInvocationCapacity(missing.sql, application, [operation], []);
  missing.rows.delete(publicInvocationCapacityKey(application, operation)); const before = [...missing.rows];
  await expect(preparePublicInvocationCapacity(missing.sql, application, [operation], [operation])).rejects.toThrow('CAPACITY_UNAVAILABLE');
  expect([...missing.rows]).toEqual(before);
});
it('preserves global request history when adding a genuinely new operation namespace', async () => {
  const owned = fixture(), next = 'archimancy://http/api/operations/other';
  await preparePublicInvocationCapacity(owned.sql, application, [operation], []);
  await chargePublicInvocationCapacityInTransaction(owned.sql, application, operation, budgets, 1000);
  const appKey = publicInvocationCapacityKey(application, null), before = owned.rows.get(appKey);
  await preparePublicInvocationCapacity(owned.sql, application, [next], [operation]);
  expect(owned.rows.get(appKey)).toBe(before);
  const encoded = owned.rows.get(publicInvocationCapacityKey(application, next)); if (!encoded) throw new Error('MISSING_NEW_COUNTER');
  expect(decodePublicInvocationCapacityState(encoded, application, next).buckets).toEqual([]);
});
it.each(budgetSides)('computes BOTH charges before any write when the %s budget refuses', async side => {
  const owned = fixture(); await preparePublicInvocationCapacity(owned.sql, application, [operation], []);
  const policy = { ...budgets, [side]: { ...budgets[side], maximumRequests: 1 } };
  await chargePublicInvocationCapacityInTransaction(owned.sql, application, operation, policy, 1000);
  const before = [...owned.rows], calls = owned.calls.length;
  await expect(chargePublicInvocationCapacityInTransaction(owned.sql, application, operation, policy, 1001)).rejects.toThrow('CAPACITY_UNAVAILABLE');
  expect([...owned.rows]).toEqual(before); expect(owned.calls.slice(calls).some(row => row.query.startsWith('UPDATE'))).toBe(false);
});
it('propagates a second-row CAS refusal; only the actual outer SQL owner can roll back a written prefix', async () => {
  const owned = fixture(); await preparePublicInvocationCapacity(owned.sql, application, [operation], []);
  const before = [...owned.rows]; owned.refuseUpdate(2);
  await expect(chargePublicInvocationCapacityInTransaction(owned.sql, application, operation, budgets, 1000)).rejects.toThrow('CAPACITY_UNAVAILABLE');
  // This fake driver has no transaction rollback. Do NOT call a partial
  // changed Map committed or atomic; the later canonical integration must
  // taint/rollback its real outer transaction on this exact failure.
  expect([...owned.rows]).not.toEqual(before);
});
it('retains original query failure instead of treating a failed read as missing fresh state', async () => {
  const cause = new Error('NEUTRAL_CAPACITY_READ_FAILED'); let writes = 0;
  await expect(preparePublicInvocationCapacity({ async unsafe(query) {
    if (/^(INSERT|UPDATE)/u.test(query)) writes++; throw cause;
  } }, application, [operation], [])).rejects.toBe(cause);
  expect(writes).toBe(0);
});
it('does not touch original, policy, permission or terminal records while charging existing capacity DATA', async () => {
  const owned = fixture(); await preparePublicInvocationCapacity(owned.sql, application, [operation], []);
  const start = owned.calls.length;
  await chargePublicInvocationCapacityInTransaction(owned.sql, application, operation, budgets, 1000);
  const activity = owned.calls.slice(start);
  expect(activity.every(row => row.parameters[1] === 'public-invocation-capacity-v2')).toBe(true);
  const state = owned.rows.get(publicInvocationCapacityKey(application, null)); if (!state) throw new Error('MISSING_APP_COUNTER');
  expect(canonicalJsonV1String(decodePublicInvocationCapacityState(state, application, null))).toBe(state);
});
