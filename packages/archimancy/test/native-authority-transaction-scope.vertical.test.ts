import { expect, it } from 'vitest';
import { captureNativeAuthorityTransactionScope, copyNativeAuthorityScopeMetadata, withinNativeAuthorityTransaction } from '../src/native-authority-transaction-scope.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

// Inert lifetime double only: no SQL, actual facade/locks/current permission,
// native model/clock/public grant, real driver, commit or rollback proof.
const transaction: ApplicationPostgresTransactionSql = { async unsafe() { throw new Error('SQL_MUST_NOT_RUN'); }, json(value) { return value; } };
function gate() { let resolve: () => void = () => {}; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
it('preserves the legacy absent path and actual body result, including undefined', async () => {
  const value = { actual: true };
  expect(await withinNativeAuthorityTransaction(undefined, transaction, async () => value)).toBe(value);
  expect(await withinNativeAuthorityTransaction(undefined, transaction, async () => undefined)).toBeUndefined();
  expect(captureNativeAuthorityTransactionScope({})).toBeUndefined();
});
it('enters the captured scope before work, forwards exact SQL and returns only actual kernel completion', async () => {
  const events: string[] = [], value = { actual: true };
  const captured = captureNativeAuthorityTransactionScope({ async withinAuthorityTransaction(sql: unknown, run: () => Promise<void>) {
    expect(sql).toBe(transaction); events.push('scope-enter'); await run(); events.push('scope-exit'); return { forged: true };
  } });
  expect(await withinNativeAuthorityTransaction(captured, transaction, async () => { events.push('body'); return value; })).toBe(value);
  expect(events).toEqual(['scope-enter', 'body', 'scope-exit']);
});
it('captures the method once and refuses accessors, proxies, inherited and nonfunction fields without body work', () => {
  let calls = 0; const first = async (_sql: unknown, run: () => Promise<void>) => { calls++; await run(); };
  const execution = { withinAuthorityTransaction: first }, captured = captureNativeAuthorityTransactionScope(execution);
  execution.withinAuthorityTransaction = async () => { throw new Error('LATE_REPLACEMENT'); };
  expect(captured).toBe(first);
  for (const value of [{ get withinAuthorityTransaction() { calls++; return first; } }, Object.create({ withinAuthorityTransaction: first }),
    { withinAuthorityTransaction: true }, { withinAuthorityTransaction: null }, new Proxy({}, { getOwnPropertyDescriptor() { calls++; return undefined; } }),
    Object.create(new Proxy({}, { has() { calls++; throw new Error('PROTOTYPE_PROXY_MUST_NOT_RUN'); } }))])
    expect(() => captureNativeAuthorityTransactionScope(value)).toThrow('SCOPE_INVALID');
  expect(calls).toBe(0);
});
it('refuses a scoped owner that never invokes the real body', async () => {
  let calls = 0; const captured = captureNativeAuthorityTransactionScope({ async withinAuthorityTransaction() {} });
  await expect(withinNativeAuthorityTransaction(captured, transaction, async () => { calls++; })).rejects.toThrow('SCOPE_UNAVAILABLE');
  expect(calls).toBe(0);
});
it('joins ignored accepted work even if the wrapper returns immediately', async () => {
  const entered = gate(), release = gate(); let returned = false;
  const captured = captureNativeAuthorityTransactionScope({ async withinAuthorityTransaction(_sql: unknown, run: () => Promise<void>) { void run(); } });
  const operation = withinNativeAuthorityTransaction(captured, transaction, async () => { entered.resolve(); await release.promise; return 'actual'; })
    .then(value => { returned = true; return value; });
  try { await Promise.race([entered.promise, operation]); expect(returned).toBe(false); release.resolve(); expect(await operation).toBe('actual'); }
  finally { release.resolve(); await Promise.allSettled([operation]); }
});
it.each([new Error('NEUTRAL_BODY_FAILED'), undefined, null])('retains an ignored/caught body failure %s', async cause => {
  const captured = captureNativeAuthorityTransactionScope({ async withinAuthorityTransaction(_sql: unknown, run: () => Promise<void>) {
    try { await run(); } catch {}
  } });
  await expect(withinNativeAuthorityTransaction(captured, transaction, async () => { throw cause; })).rejects.toBe(cause);
});
it('retains a caught duplicate-body denial and never dispatches it twice', async () => {
  let calls = 0; const captured = captureNativeAuthorityTransactionScope({ async withinAuthorityTransaction(_sql: unknown, run: () => Promise<void>) {
    await run(); try { await run(); } catch {}
  } });
  await expect(withinNativeAuthorityTransaction(captured, transaction, async () => { calls++; })).rejects.toThrow('SCOPE_UNAVAILABLE');
  expect(calls).toBe(1);
});
it('joins the accepted body after the scoped owner fails and preserves its original failure', async () => {
  const entered = gate(), release = gate(), cause = new Error('NEUTRAL_SCOPE_FAILED'); let returned = false;
  const captured = captureNativeAuthorityTransactionScope({ async withinAuthorityTransaction(_sql: unknown, run: () => Promise<void>) {
    void run(); await entered.promise; throw cause;
  } });
  const operation = withinNativeAuthorityTransaction(captured, transaction, async () => { entered.resolve(); await release.promise; })
    .catch(error => { returned = true; throw error; });
  try { await Promise.race([entered.promise, operation]); await Promise.resolve(); expect(returned).toBe(false); release.resolve(); await expect(operation).rejects.toBe(cause); }
  finally { release.resolve(); await Promise.allSettled([operation]); }
});
it('refuses a late captured body and does not poison a later transaction', async () => {
  const retained: { late?: () => Promise<void> } = {}; let calls = 0;
  const captured = captureNativeAuthorityTransactionScope({ async withinAuthorityTransaction(_sql: unknown, run: () => Promise<void>) { retained.late = run; await run(); } });
  await withinNativeAuthorityTransaction(captured, transaction, async () => { calls++; });
  if (!retained.late) throw new Error('MISSING_CONTROLLED_BODY');
  await expect(retained.late()).rejects.toThrow('SCOPE_UNAVAILABLE');
  expect(calls).toBe(1);
  expect(await withinNativeAuthorityTransaction(undefined, transaction, async () => 'next')).toBe('next');
});

it('registers synchronous duplicate denial before any queued kernel dispatch', async () => {
  let calls = 0;
  const captured = captureNativeAuthorityTransactionScope({ async withinAuthorityTransaction(_sql: unknown, run: () => Promise<void>) {
    void run(); void run();
  } });
  await expect(withinNativeAuthorityTransaction(captured, transaction, async () => { calls++; })).rejects.toThrow('SCOPE_UNAVAILABLE');
  expect(calls).toBe(0);
});
it('joins an ignored body rejection after early wrapper return without converting nullish failure to success', async () => {
  const entered = gate(), release = gate();
  const captured = captureNativeAuthorityTransactionScope({ async withinAuthorityTransaction(_sql: unknown, run: () => Promise<void>) { void run(); } });
  const operation = withinNativeAuthorityTransaction(captured, transaction, async () => { entered.resolve(); await release.promise; throw undefined; });
  const checked = expect(operation).rejects.toBeUndefined();
  try { await Promise.race([entered.promise, operation]); release.resolve(); await checked; }
  finally { release.resolve(); await Promise.allSettled([operation, checked]); }
});

it('copies scope metadata without a late getter and preserves ordinary spread receivers for other fields', () => {
  let reads = 0, otherReads = 0;
  const method = async (_sql: unknown, run: () => Promise<void>) => { await run(); };
  const execution = { withinAuthorityTransaction: method, other: 'captured' };
  const captured = captureNativeAuthorityTransactionScope(execution);
  Object.defineProperty(execution, 'withinAuthorityTransaction', { enumerable: true, get() { reads++; throw new Error('LATE_SCOPE_GETTER'); } });
  Object.defineProperty(execution, 'other', { enumerable: true, get() { otherReads++; expect(this).toBe(execution); return 'actual'; } });
  const copy = copyNativeAuthorityScopeMetadata(execution, captured);
  expect(copy.withinAuthorityTransaction).toBe(method); expect(copy.other).toBe('actual');
  expect(reads).toBe(0); expect(otherReads).toBe(1);
  expect(Object.getOwnPropertyDescriptor(copy, 'withinAuthorityTransaction')?.get).toBeUndefined();
});

it('retains named Get before metadata rest and never reads the excluded field twice', () => {
  const order: string[] = [], cause = new Error('NAMED_METADATA_READ_FAILED');
  const method = async (_sql: unknown, run: () => Promise<void>) => { await run(); };
  const execution = { withinAuthorityTransaction: method, other: 'captured', get revalidateAuthorization() { order.push('named'); return method; } };
  Object.defineProperty(execution, 'other', { enumerable: true, get() { order.push('rest'); expect(this).toBe(execution); return 'actual'; } });
  const captured = captureNativeAuthorityTransactionScope(execution);
  const named = execution.revalidateAuthorization;
  const copied = copyNativeAuthorityScopeMetadata(execution, captured, ['revalidateAuthorization']);
  expect(named).toBe(method); expect(copied.other).toBe('actual');
  expect(Object.hasOwn(copied, 'revalidateAuthorization')).toBe(false); expect(order).toEqual(['named', 'rest']);
  Object.defineProperty(execution, 'revalidateAuthorization', { get() { throw cause; } });
  expect(() => execution.revalidateAuthorization).toThrow(cause);
});
