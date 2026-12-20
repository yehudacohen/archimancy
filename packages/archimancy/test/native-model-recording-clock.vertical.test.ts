import { expect, it, vi } from 'vitest';
import { createNativeModelRecordingClock, enterNativeModelRecordingClock, nativeModelRecordingClockFirstFailure, nativeModelRecordingClockFor } from '../src/native-model-recording-clock.js';
import {
  type ApplicationPostgresTransactionSql,
  forgetApplicationPostgresTransactionSettings,
  installApplicationPostgresTransactionSettings,
} from '../src/postgres-runtime-contract.js';

function fixture(...values: readonly unknown[]) {
  const value = values.length ? values[0] : '1791446400123';
  const unsafe = vi.fn(async (_query: string, _parameters?: readonly unknown[]) => [{ recording_time_ms: value }]);
  const transaction: ApplicationPostgresTransactionSql = { unsafe, json: input => JSON.stringify(input) };
  return { transaction, unsafe };
}

it('captures one database millisecond clock after settled locks and shares it across nested callers', async () => {
  const f = fixture(), owner = enterNativeModelRecordingClock(f.transaction, 1);
  await owner.clock.lock('physical:one', async () => undefined);
  const nested = enterNativeModelRecordingClock(f.transaction, 1);
  expect(nested.clock).toBe(owner.clock); expect(nested.owner).toBe(false);
  const times = await Promise.all([owner.clock.capture(() => {}), nested.clock.capture(() => {})]);
  expect(times).toEqual(['2026-10-08T08:00:00.123Z', '2026-10-08T08:00:00.123Z']);
  expect(f.unsafe).toHaveBeenCalledOnce(); expect(f.unsafe.mock.calls[0]?.[0]).toContain('clock_timestamp()');
  await owner.clock.lock('physical:one', async () => undefined);
  owner.clock.beforeMutation(true); await nested.close(); owner.clock.assertSettled(); await owner.close();
  expect(nativeModelRecordingClockFor(f.transaction)).toBeUndefined();
  await expect(owner.clock.capture(() => {})).rejects.toThrow('expired');
});

it('joins already accepted business locks before querying the database clock', async () => {
  const f = fixture(), clock = createNativeModelRecordingClock(f.transaction, 1);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const pending = clock.lock('one', () => waiting);
  const capture = clock.capture(() => {});
  await Promise.resolve(); expect(f.unsafe).not.toHaveBeenCalled();
  release(); await pending;
  expect(await capture).toBe('2026-10-08T08:00:00.123Z');
  expect(f.unsafe).toHaveBeenCalledOnce(); await clock.retire();
});

it.each(['point', 'query'] as const)('rejects a new %s lock after sealing and prevents ignored violations from committing', async kind => {
  const f = fixture(), clock = createNativeModelRecordingClock(f.transaction, 1);
  await clock.lock('one', async () => undefined); await clock.capture(() => {});
  const effect = vi.fn(async () => undefined);
  await expect(kind === 'point' ? clock.lock('two', effect) : clock.query(effect)).rejects.toThrow('lock-phase-sealed');
  expect(effect).not.toHaveBeenCalled(); expect(() => clock.assertSettled()).toThrow('poisoned');
});

it('refuses a post-mutation clock and a protected mutation without a captured clock', async () => {
  const f = fixture(), first = createNativeModelRecordingClock(f.transaction, 1);
  first.beforeMutation(); await expect(first.capture(() => {})).rejects.toThrow('mutation-already-started');
  const second = createNativeModelRecordingClock(f.transaction, 1);
  expect(() => second.beforeMutation(true)).toThrow('required-before-mutation'); expect(f.unsafe).not.toHaveBeenCalled();
});

it('checks the handler lifetime on cached calls and rejects unsettled clock capture', async () => {
  let active = true; const current = () => { if (!active) throw new Error('handler expired'); };
  const f = fixture(), clock = createNativeModelRecordingClock(f.transaction, 1);
  await clock.capture(current); active = false; await expect(clock.capture(current)).rejects.toThrow('handler expired');
  let release: ((rows: readonly Record<string, unknown>[]) => void) | undefined;
  const transaction: ApplicationPostgresTransactionSql = { unsafe: () => new Promise(resolve => { release = resolve; }), json: JSON.stringify };
  const pendingClock = createNativeModelRecordingClock(transaction, 1); const capture = pendingClock.capture(() => {});
  await Promise.resolve(); await Promise.resolve();
  expect(() => pendingClock.assertSettled()).toThrow('observation-pending'); release?.([{ recording_time_ms: '1791446400123' }]);
  await expect(capture).rejects.toThrow('poisoned');
});

it('uses a fresh database time on retry instead of preserving failed-attempt time', async () => {
  const f = fixture(), first = enterNativeModelRecordingClock(f.transaction, 1);
  await first.clock.capture(() => {}); await first.close();
  f.unsafe.mockResolvedValue([{ recording_time_ms: '1791446400999' }]);
  const retry = enterNativeModelRecordingClock(f.transaction, 2);
  expect(await retry.clock.capture(() => {})).toBe('2026-10-08T08:00:00.999Z'); expect(f.unsafe).toHaveBeenCalledTimes(2); await retry.close();
});

it('keeps the original SQL exception identity even when its message copies a private frontier check', async () => {
  const clock = createNativeModelRecordingClock(fixture().transaction, 1);
  const cause = new Error('MODEL_DECISION_FRONTIER_CLOSED');
  await expect(clock.lock('one', async () => { throw cause; })).rejects.toBe(cause);
  await clock.retire();
});

it('names the first failure on every later poisoned refusal, rollback included', async () => {
  const thrown = (operation: () => unknown): unknown => { try { operation(); } catch (error) { return error; } return undefined; };
  const sqlFailure = new Error('neutral SQL failure');
  const clock = createNativeModelRecordingClock(fixture().transaction, 1);
  const savepoint = clock.checkpoint();
  await expect(clock.lock('one', async () => { throw sqlFailure; })).rejects.toBe(sqlFailure);
  const refusal = thrown(() => clock.rollback(savepoint));
  expect(refusal).toMatchObject({ message: 'archimancy-recording-clock-poisoned', cause: sqlFailure });
  expect(nativeModelRecordingClockFirstFailure(refusal)).toBe(sqlFailure);
  // A frontier refusal that poisoned the attempt is named by its clock error.
  const sealed = createNativeModelRecordingClock(fixture().transaction, 1);
  await sealed.capture(() => {});
  await expect(sealed.query(async () => undefined)).rejects.toThrow('lock-phase-sealed');
  const later = thrown(() => sealed.assertSettled());
  expect(nativeModelRecordingClockFirstFailure(later)).toMatchObject({ message: 'archimancy-recording-clock-lock-phase-sealed' });
  expect(nativeModelRecordingClockFirstFailure(new Error('archimancy-recording-clock-poisoned'))).toBeUndefined();
  await clock.retire(); await sealed.retire();
});

it('binds nested callers to the original attempt until awaited owner retirement', async () => {
  const f = fixture(), owner = enterNativeModelRecordingClock(f.transaction, 1);
  const nested = enterNativeModelRecordingClock(f.transaction, 1);
  expect(() => enterNativeModelRecordingClock(f.transaction, 2)).toThrow('attempt-mismatch');
  await owner.clock.capture(() => {}); await nested.close();
  expect(nativeModelRecordingClockFor(f.transaction)).toBe(owner.clock);
  await owner.clock.prepareCommit(); await owner.close();
  expect(owner.clock.value).toBeUndefined();
  expect(nativeModelRecordingClockFor(f.transaction)).toBeUndefined();
});

it('restores private recorded-value state when actual SQL rollback loses the post-savepoint capture', async () => {
  const clock = createNativeModelRecordingClock(fixture().transaction, 1), checkpoint = clock.checkpoint();
  await clock.lock('post-savepoint', async () => {}); await clock.capture(() => {});
  clock.rollback(checkpoint); expect(clock.value).toBeUndefined();
  clock.beforeTerminalWrite(); await clock.prepareCommit(); await clock.retire();
});

it('retains an earlier captured value through a later checkpoint rollback', async () => {
  const f = fixture(), clock = createNativeModelRecordingClock(f.transaction, 1);
  const recordedAt = await clock.capture(() => {}), checkpoint = clock.checkpoint();
  clock.beforeMutation(true); clock.rollback(checkpoint);
  expect(clock.value).toBe(recordedAt); expect(await clock.capture(() => {})).toBe(recordedAt);
  expect(f.unsafe).toHaveBeenCalledOnce(); await clock.retire();
});

it.each([null, undefined, '', '1.5', '9007199254740992', '8640000000000001', NaN])('refuses malformed fixed clock value %s', async value => {
  const clock = createNativeModelRecordingClock(fixture(value).transaction, 1);
  await expect(clock.capture(() => {})).rejects.toThrow('value-invalid');
  await clock.retire(); expect(clock.value).toBeUndefined();
});

it('does not invoke a clock result accessor', async () => {
  let reads = 0;
  const row = Object.defineProperty({}, 'recording_time_ms', { enumerable: true, get() { reads++; return '1791446400123'; } });
  const transaction: ApplicationPostgresTransactionSql = { unsafe: async () => [row], json: value => JSON.stringify(value) };
  const clock = createNativeModelRecordingClock(transaction, 1);
  await expect(clock.capture(() => {})).rejects.toThrow('value-invalid');
  expect(reads).toBe(0); await clock.retire();
});

it('installs transaction settings once, and again after a savepoint rollback or a savepoint it did not checkpoint reverts them', async () => {
  const f = fixture(), clock = createNativeModelRecordingClock(f.transaction, 1);
  const statements = () => f.unsafe.mock.calls.map(([query, parameters]) => `${query} ${JSON.stringify(parameters)}`);
  await installApplicationPostgresTransactionSettings(f.transaction, [['neutral.actor', 'a'], ['neutral.tenant', 't']]);
  await installApplicationPostgresTransactionSettings(f.transaction, [['neutral.actor', 'a'], ['neutral.tenant', 't']]);
  // Both in one statement, and nothing for the same values again.
  expect(statements()).toEqual(['SELECT set_config($1, $2, true), set_config($3, $4, true) ["neutral.actor","a","neutral.tenant","t"]']);

  // A setting changed after a savepoint is reverted by rolling back to it, so the next call installs it again.
  const savepoint = clock.checkpoint();
  await installApplicationPostgresTransactionSettings(f.transaction, [['neutral.actor', 'b']]);
  clock.rollback(savepoint);
  f.unsafe.mockClear();
  await installApplicationPostgresTransactionSettings(f.transaction, [['neutral.actor', 'b'], ['neutral.tenant', 't']]);
  expect(statements()).toEqual(['SELECT set_config($1, $2, true) ["neutral.actor","b"]']);

  // One released keeps it.
  const kept = clock.checkpoint();
  await installApplicationPostgresTransactionSettings(f.transaction, [['neutral.actor', 'c']]);
  clock.release(kept);
  f.unsafe.mockClear();
  await installApplicationPostgresTransactionSettings(f.transaction, [['neutral.actor', 'c']]);
  expect(statements()).toEqual([]);

  // A savepoint the framework did not checkpoint forgets what it knew, so everything is installed again.
  forgetApplicationPostgresTransactionSettings(f.transaction);
  await installApplicationPostgresTransactionSettings(f.transaction, [['neutral.actor', 'c'], ['neutral.tenant', 't']]);
  expect(statements()).toEqual(['SELECT set_config($1, $2, true), set_config($3, $4, true) ["neutral.actor","c","neutral.tenant","t"]']);
  await clock.retire();
});

