import { expect, it } from 'vitest';
import { createLocalDevHatchetAcceptedRuns } from '../src/local-dev-accepted-runs.js';
const id = '11111111-2222-4333-8444-555555555555';

it('retains unresolved reservations and exposes immutable value-free phases before any run ID', () => {
  const ledger = createLocalDevHatchetAcceptedRuns(), entry = ledger.reserve();
  if (!entry) throw new Error('NEUTRAL_RESERVATION');
  const before = ledger.observation();
  expect(before.entries).toEqual([{ sequence: 0, phase: 'awaiting-reference' }]);
  entry.reference();
  expect(ledger.observation().entries).toEqual([{ sequence: 0, phase: 'awaiting-run-id' }]);
  entry.identified(id.toUpperCase());
  expect(ledger.observation()).toEqual({ kind: 'accepted-root-candidates', coverage: 'maintained-runtime-roots-only',
    capacityExceeded: false, entries: [{ sequence: 0, phase: 'identified', runId: id }] });
  expect(before.entries[0]?.phase).toBe('awaiting-reference');
  expect(Object.isFrozen(before.entries[0])).toBe(true);
  expect(Object.isFrozen(before.entries)).toBe(true);
  expect(ledger.observation()).not.toHaveProperty('materialized');
  expect(ledger.observation()).not.toHaveProperty('idle');
});

it('keeps ambiguous dispatch and run-ID failures sticky rather than erasing them', () => {
  const ledger = createLocalDevHatchetAcceptedRuns(), first = ledger.reserve(), second = ledger.reserve();
  first?.unconfirmed(); first?.reference(); first?.identified(id);
  second?.reference(); second?.unconfirmed(); second?.identified(id);
  expect(ledger.observation().entries).toEqual([
    { sequence: 0, phase: 'dispatch-unconfirmed' }, { sequence: 1, phase: 'run-id-unconfirmed' },
  ]);
});

it('refuses malformed and colliding IDs as evidence without retaining arbitrary values', () => {
  const ledger = createLocalDevHatchetAcceptedRuns();
  for (const value of [id, id.toUpperCase(), 'private-error-message', { get value() { throw new Error('NEVER'); } }]) {
    const entry = ledger.reserve(); entry?.reference(); entry?.identified(value);
  }
  expect(ledger.observation().entries.map(entry => entry.phase)).toEqual([
    'identified', 'duplicate-run-id', 'run-id-invalid', 'run-id-invalid',
  ]);
  expect(JSON.stringify(ledger.observation())).not.toContain('private');
});

it('caps retained entries and makes overflow sticky even after later settlements', () => {
  const ledger = createLocalDevHatchetAcceptedRuns();
  const first = ledger.reserve();
  for (let i = 1; i < 4096; i++) expect(ledger.reserve()).toBeDefined();
  expect(ledger.reserve()).toBeUndefined();
  first?.reference(); first?.identified(id);
  expect(ledger.observation().entries).toHaveLength(4096);
  expect(ledger.observation().capacityExceeded).toBe(true);
  expect(ledger.reserve()).toBeUndefined();
});


it('reproves only exact snapshots from the same ledger, never copies or another owner', () => {
  const ledger = createLocalDevHatchetAcceptedRuns(), other = createLocalDevHatchetAcceptedRuns();
  const snapshot = ledger.observation();
  expect(ledger.reprove(snapshot)).toBe(snapshot);
  for (const candidate of [undefined, null, { ...snapshot }, other.observation()]) {
    expect(() => ledger.reprove(candidate)).toThrow('SNAPSHOT_UNREGISTERED');
  }
  expect(ledger.reprove(snapshot)).not.toHaveProperty('authority');
});

it('invalidates snapshots at each asynchronous dispatch transition', () => {
  const ledger = createLocalDevHatchetAcceptedRuns(), empty = ledger.observation();
  const entry = ledger.reserve(), pending = ledger.observation();
  expect(() => ledger.reprove(empty)).toThrow('SNAPSHOT_STALE');
  expect(() => ledger.reprove(pending)).toThrow('HISTORY_UNCONFIRMED');
  entry?.reference(); const referenced = ledger.observation();
  expect(() => ledger.reprove(pending)).toThrow('SNAPSHOT_STALE');
  expect(() => ledger.reprove(referenced)).toThrow('HISTORY_UNCONFIRMED');
  entry?.identified(id); const identified = ledger.observation();
  expect(() => ledger.reprove(referenced)).toThrow('SNAPSHOT_STALE');
  expect(ledger.reprove(identified)).toBe(identified);
  ledger.reserve(); expect(() => ledger.reprove(identified)).toThrow('SNAPSHOT_STALE');
});

it('never reproves ambiguous, invalid, colliding or overflowed history', () => {
  for (const fail of ['dispatch', 'run-id', 'invalid', 'duplicate', 'overflow']) {
    const ledger = createLocalDevHatchetAcceptedRuns(), entry = ledger.reserve();
    if (fail !== 'dispatch') entry?.reference();
    if (fail === 'dispatch' || fail === 'run-id') entry?.unconfirmed();
    else entry?.identified(fail === 'invalid' ? 'invalid' : id);
    if (fail === 'duplicate') { const duplicate = ledger.reserve(); duplicate?.reference(); duplicate?.identified(id); }
    if (fail === 'overflow') for (let i = 0; i < 4096; i++) ledger.reserve();
    expect(() => ledger.reprove(ledger.observation())).toThrow('HISTORY_UNCONFIRMED');
  }
});
