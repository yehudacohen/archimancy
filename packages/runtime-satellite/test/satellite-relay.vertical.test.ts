import { afterEach, describe, expect, test } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { createSatelliteTether, relaySatelliteOutbox, type SatelliteHubChannel, type SatelliteRelayBatch, type SatelliteRelayEvent, satelliteRelayProtocol } from '../src/index.js';
import { satelliteRelayEvent } from '../src/tether.js';
import { exportSatelliteRows, importSatelliteRows, SatelliteRowImportRefused } from '../src/row-replay.js';
import { createFakeSatelliteHub } from '../src/testing.js';
import { closeAll, compose, credentials, notedIds, outboxOf, rows, setCounter, sqlOf, tetherTo } from './support.js';

/** Each test opens embedded PGlite stores, which start slowly on a loaded machine. */
const pgliteTimeout = { timeout: 30_000 };

afterEach(closeAll);

/** A satellite with `count` relayable events committed, and the hub it relays to. */
async function satelliteWith(count: number, hub = createFakeSatelliteHub()) {
  const runtime = await compose({ uses: { models: true, events: true } });
  for (let value = 1; value <= count; value += 1) await setCounter(runtime, `op-${value}`, { counterId: 'c-1', value });
  return { runtime, hub, outbox: outboxOf(runtime), ids: await notedIds(runtime) };
}

function event(id: string, localSequence: number, payload: object = { value: localSequence }, contract = 'neutral.counter.noted'): SatelliteRelayEvent {
  return { id, localSequence, contract: { name: contract, version: 'v1' }, payload, occurredAt: '2026-12-06T00:00:00.000Z' };
}

function batch(events: readonly SatelliteRelayEvent[], release = 'release-1'): SatelliteRelayBatch {
  return { protocol: satelliteRelayProtocol, release, through: events.at(-1)?.localSequence ?? 0, empty: true, sentAt: '2026-12-06T00:00:00.000Z', events };
}

describe('the tether', pgliteTimeout, () => {
  test('drains outbox rows to the hub in local order, at least once, deduplicated by the operation-derived event id', async () => {
    const { runtime, hub, outbox, ids } = await satelliteWith(2);
    const tether = tetherTo(hub);
    const [row] = await rows(runtime, 'SELECT max(sequence)::int AS through FROM archimancy_event_outbox');
    const through = Number(row?.through);

    hub.setOnline(false);
    const offline = await relaySatelliteOutbox(outbox, tether);
    // The record-created events are not in the relay manifest: they are marked without leaving.
    expect(offline).toMatchObject({ batches: 0, keptLocal: [expect.any(String), expect.any(String)], stoppedBy: { code: 'SATELLITE_HUB_UNREACHABLE' } });
    expect(await outbox.pending()).toBe(2);

    // The hub commits the batch but its answer is lost: nothing is marked, so it is sent again.
    hub.setOnline(true);
    hub.loseNextAnswer();
    expect((await relaySatelliteOutbox(outbox, tether)).stoppedBy).toBeDefined();
    expect(await outbox.pending()).toBe(2);
    expect(await relaySatelliteOutbox(outbox, tether)).toMatchObject({ outcomes: { duplicate: ids } });
    expect(await outbox.pending()).toBe(0);

    expect(hub.ingested.map(entry => [entry.event.id, entry.partitionKey])).toEqual(ids.map(id => [id, 'install-1']));
    expect(hub.ingested.map(entry => entry.event.payload)).toEqual([{ counterId: 'c-1', value: 1 }, { counterId: 'c-1', value: 2 }]);
    const [lost, resent] = hub.batches('install-1');
    expect(lost).toMatchObject({ protocol: 'archimancy.satellite-relay/v1', release: 'release-1', empty: true, through });
    expect(resent?.events.map(entry => entry.id)).toEqual(ids);
    expect(hub.presence('install-1')).toMatchObject({ watermark: through, drainedAt: expect.any(String) });
    // A replayed operation reuses its event identity rather than queueing a new one.
    await setCounter(runtime, 'op-1', { counterId: 'c-1', value: 1 });
    expect(await outbox.pending()).toBe(0);
  });

  test('stops the pass at the first retry, so later events never reach the hub ahead of it', async () => {
    const { outbox, ids } = await satelliteWith(3);
    const sent: string[][] = [];
    // A hub that answers retry for the second event but accepts the third: the tether must not trust the third.
    const answers = [['accepted', 'retry', 'accepted'], ['accepted', 'accepted']] as const;
    const channel: SatelliteHubChannel = {
      async relay(request) {
        sent.push(request.events.map(entry => entry.id));
        const outcomes = answers[sent.length - 1] ?? [];
        return { results: request.events.map((entry, index) => ({ id: entry.id, outcome: outcomes[index] ?? 'accepted' })) };
      },
    };
    const tether = createSatelliteTether({ channel, release: 'release-1', relayContracts: ['neutral.counter.noted'] });
    const first = await relaySatelliteOutbox(outbox, tether);
    expect(first).toMatchObject({ batches: 1, outcomes: { accepted: [ids[0]] }, retrying: [ids[1], ids[2]] });
    expect(await outbox.pending()).toBe(2);
    const second = await relaySatelliteOutbox(outbox, tether);
    expect(second).toMatchObject({ outcomes: { accepted: [ids[1], ids[2]] }, retrying: [] });
    expect(sent).toEqual([ids, [ids[1], ids[2]]]);
  });

  test('keeps unlisted events local and sends a heartbeat when idle', async () => {
    let clock = Date.parse('2026-12-06T00:00:00.000Z');
    const { runtime, hub, outbox } = await satelliteWith(1);
    const now = () => new Date(clock);
    const localOnly = tetherTo(hub, { relayContracts: [], now });
    expect(await relaySatelliteOutbox(outbox, localOnly, { lastSentAt: clock })).toMatchObject({ batches: 0, keptLocal: [expect.any(String), expect.any(String)] });
    expect(hub.ingested).toEqual([]);

    await setCounter(runtime, 'op-r', { counterId: 'c-4', value: 2 });
    const tether = tetherTo(hub, { now });
    const state = { lastSentAt: clock };
    expect((await relaySatelliteOutbox(outbox, tether, state)).outcomes.accepted).toHaveLength(1);
    // Idle and inside the heartbeat interval: nothing is sent. After it: one empty batch.
    expect((await relaySatelliteOutbox(outbox, tether, state)).batches).toBe(0);
    clock += 60_000;
    expect((await relaySatelliteOutbox(outbox, tether, state)).batches).toBe(1);
    expect(hub.batches('install-1').at(-1)).toMatchObject({ events: [], empty: true });
  });
});

describe('the relay byte budget', pgliteTimeout, () => {
  test('counts the whole serialized batch against the hub\'s body cap, and rejects locally an event no batch can carry', async () => {
    const { outbox, ids } = await satelliteWith(3);
    const sizes = (await outbox.read(10)).filter(entry => entry.envelope.contract.name === 'neutral.counter.noted')
      .map(entry => Buffer.byteLength(JSON.stringify(satelliteRelayEvent(entry))));
    const envelope = Buffer.byteLength(JSON.stringify({
      protocol: satelliteRelayProtocol, release: 'release-1', through: Number.MAX_SAFE_INTEGER, empty: false, sentAt: new Date(8.64e15).toISOString(), events: [],
    }));
    const requests: SatelliteRelayBatch[] = [];
    const channel: SatelliteHubChannel = {
      async relay(request) {
        requests.push(request);
        return { results: request.events.map(entry => ({ id: entry.id, outcome: 'accepted' as const })) };
      },
    };
    // Room for two events' bytes, but not for two events and the batch around them.
    const maxBatchBytes = (sizes[0] ?? 0) + 1 + (sizes[1] ?? 0);
    expect(envelope + Math.max(...sizes)).toBeLessThanOrEqual(maxBatchBytes);
    const tether = createSatelliteTether({ channel, release: 'release-1', relayContracts: ['neutral.counter.noted'], maxBatchBytes });
    expect((await relaySatelliteOutbox(outbox, tether)).outcomes.accepted).toEqual(ids);
    expect(requests.flatMap(request => request.events.map(entry => entry.id))).toEqual(ids);
    for (const request of requests) expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThanOrEqual(maxBatchBytes);

    // An event larger than any batch can carry is rejected locally instead of being resent forever.
    const big = await satelliteWith(2);
    requests.length = 0;
    const tiny = createSatelliteTether({ channel, release: 'release-1', relayContracts: ['neutral.counter.noted'], maxBatchBytes: envelope + 20 });
    const result = await relaySatelliteOutbox(big.outbox, tiny);
    expect(result.oversized).toEqual(big.ids);
    expect(await big.outbox.pending()).toBe(0);
    expect(requests.flatMap(request => request.events)).toEqual([]);
  });
});

describe('the batch-stop rule (design 3.6.2, 3.6.6)', pgliteTimeout, () => {
  test('a hub failure midway: earlier events keep their answers, the rest retry, and the resend lands every event once, in local order', async () => {
    const { hub, outbox, ids } = await satelliteWith(4);
    const tether = tetherTo(hub);
    hub.failOperation('install-1', 2);
    const first = await relaySatelliteOutbox(outbox, tether);
    expect(first).toMatchObject({ outcomes: { accepted: [ids[0], ids[1]] }, retrying: [ids[2], ids[3]] });
    expect(hub.batches('install-1')).toHaveLength(1);
    expect(hub.receipts('install-1').map(receipt => receipt.envelopeId)).toEqual([ids[0], ids[1]]);
    await relaySatelliteOutbox(outbox, tether);
    expect(hub.ingested.map(entry => entry.event.id)).toEqual(ids);
    expect(hub.batches('install-1')[1]?.events.map(entry => entry.id)).toEqual([ids[2], ids[3]]);
  });

  test('an unknown contract ends the batch and records nothing after it', async () => {
    const hub = createFakeSatelliteHub();
    const channel = hub.channel('install-1');
    hub.setContractKnown('neutral.reading.taken', false);
    const response = await channel.relay(batch([event('e-1', 1), event('e-2', 2, { value: 2 }, 'neutral.reading.taken'), event('e-3', 3)]));
    expect(response.results).toEqual([
      { id: 'e-1', outcome: 'accepted' },
      { id: 'e-2', outcome: 'retry', code: 'relay_contract_unknown' },
      { id: 'e-3', outcome: 'retry', code: 'relay_contract_unknown' },
    ]);
    expect(hub.receipts('install-1').map(receipt => receipt.envelopeId)).toEqual(['e-1']);
    // Load shedding is a retry the same way.
    hub.setContractKnown('neutral.reading.taken', true);
    hub.shedLoad(true);
    expect((await channel.relay(batch([event('e-2', 2, { value: 2 }, 'neutral.reading.taken')]))).results).toEqual([{ id: 'e-2', outcome: 'retry', code: 'relay_load_shed' }]);
  });

  test('a revocation between admission and the operation answers retry, then the next batch takes the quarantine lane', async () => {
    const { hub, outbox, ids } = await satelliteWith(3);
    const tether = tetherTo(hub);
    hub.revokeBeforeNextOperation('install-1');
    expect(await relaySatelliteOutbox(outbox, tether)).toMatchObject({ retrying: ids });
    expect(hub.receipts('install-1')).toEqual([]);
    expect(await relaySatelliteOutbox(outbox, tether)).toMatchObject({ outcomes: { quarantined: ids } });
    // Each event is in exactly one lane: quarantined, with no receipt and nothing ingested.
    expect(hub.quarantined('install-1').map(entry => entry.envelopeId)).toEqual(ids);
    expect(hub.receipts('install-1')).toEqual([]);
    expect(hub.ingested).toEqual([]);
  });

  test('the quarantine cap answers retry instead of rejecting', async () => {
    const hub = createFakeSatelliteHub({ quarantineCap: 1 });
    hub.revoke('install-1');
    const response = await hub.channel('install-1').relay(batch([event('e-1', 1), event('e-2', 2), event('e-3', 3)]));
    expect(response.results.map(result => [result.id, result.outcome])).toEqual([['e-1', 'quarantined'], ['e-2', 'retry'], ['e-3', 'retry']]);
    expect(response.results[1]).toMatchObject({ code: 'relay_quarantine_full' });
  });

  test('a second batch for the same install while one is in flight answers retry for every event', async () => {
    const hub = createFakeSatelliteHub();
    const channel = hub.channel('install-1');
    const releaseFirst = hub.pauseNextBatch('install-1');
    const first = channel.relay(batch([event('e-1', 1)]));
    const second = await channel.relay(batch([event('e-1', 1), event('e-2', 2)]));
    expect(second.results).toEqual([
      { id: 'e-1', outcome: 'retry', code: 'relay_batch_leased' },
      { id: 'e-2', outcome: 'retry', code: 'relay_batch_leased' },
    ]);
    releaseFirst();
    expect((await first).results).toEqual([{ id: 'e-1', outcome: 'accepted' }]);
    expect(hub.presence('install-1').batchLease).toBeUndefined();
  });
});

describe('the hub relay route', pgliteTimeout, () => {
  test('checks the receipt on every call: the same payload is a duplicate, a different one a logged conflict', async () => {
    const hub = createFakeSatelliteHub();
    const channel = hub.channel('install-1');
    await channel.relay(batch([event('e-1', 1, { value: 1 })]));
    expect((await channel.relay(batch([event('e-1', 1, { value: 1 })]))).results).toEqual([{ id: 'e-1', outcome: 'duplicate' }]);
    expect((await channel.relay(batch([event('e-1', 1, { value: 99 })]))).results).toEqual([{ id: 'e-1', outcome: 'conflict', code: 'relay_payload_conflict' }]);
    expect(hub.conflicts).toEqual([expect.objectContaining({ install: 'install-1', envelopeId: 'e-1' })]);
    expect(hub.ingested).toHaveLength(1);
  });

  test('partitions by install: one envelope id from two installs is two events on two partitions', async () => {
    const hub = createFakeSatelliteHub();
    await hub.channel('install-1').relay(batch([event('e-1', 1, { value: 1 })]));
    await hub.channel('install-2').relay(batch([event('e-1', 1, { value: 2 })]));
    expect(hub.conflicts).toEqual([]);
    expect(hub.ingested.map(entry => [entry.install, entry.partitionKey, entry.hubSequence])).toEqual([['install-1', 'install-1', 1], ['install-2', 'install-2', 2]]);
  });

  test('carries the acting local principal from the outbox to the hub receipt, prefixed with the install (attribution only)', async () => {
    const { runtime, hub, outbox, ids } = await satelliteWith(1);
    // A local principal named like a hub admin stays a local name on the hub.
    await setCounter(runtime, 'op-admin', { counterId: 'c-1', value: 9 }, testApplicationPrincipal('hub-admin'));
    const [first, second] = [ids[0], (await notedIds(runtime)).at(-1)];
    expect(await relaySatelliteOutbox(outbox, tetherTo(hub))).toMatchObject({ outcomes: { accepted: [first, second] } });
    expect(hub.ingested.map(entry => entry.event.principal)).toEqual([{ id: 'local-operator' }, { id: 'hub-admin' }]);
    expect(hub.receipts('install-1').map(receipt => receipt.causalPrincipalId)).toEqual(['local:install-1:local-operator', 'local:install-1:hub-admin']);
    // An event with no local principal is the install's own.
    await hub.channel('install-1').relay(batch([event('e-service', 9)]));
    expect(hub.receipts('install-1').at(-1)?.causalPrincipalId).toBe('satellite-install:install-1');
  });

  test('records refusals as rejected receipts without the payload', async () => {
    const hub = createFakeSatelliteHub({ relayManifests: { 'release-1': ['neutral.counter.noted'] }, maxPayloadBytes: 32 });
    const response = await hub.channel('install-1').relay(batch([
      event('e-1', 1, { value: 1 }, 'neutral.other.v1'),
      event('e-2', 2, { value: 'x'.repeat(64) }),
      event('e-3', 3, { value: 3 }),
    ]));
    expect(response.results).toEqual([
      { id: 'e-1', outcome: 'rejected', code: 'relay_event_not_granted' },
      { id: 'e-2', outcome: 'rejected', code: 'relay_payload_too_large' },
      { id: 'e-3', outcome: 'accepted' },
    ]);
    const [notGranted, tooLarge] = hub.receipts('install-1');
    expect(notGranted).not.toHaveProperty('payload');
    expect(tooLarge).not.toHaveProperty('payload');
    expect(hub.ingested.map(entry => entry.event.id)).toEqual(['e-3']);
  });

  test('quarantine decisions: accept re-emits on the install partition, void emits a voided notice, a second decision replays', async () => {
    const hub = createFakeSatelliteHub();
    const channel = hub.channel('install-1');
    // e-1 was accepted while the install was active; its resend after revocation is a duplicate, not quarantined.
    await channel.relay(batch([event('e-1', 1)]));
    hub.revoke('install-1');
    expect((await channel.relay(batch([event('e-1', 1), event('e-2', 2), event('e-3', 3)]))).results.map(result => result.outcome))
      .toEqual(['duplicate', 'quarantined', 'quarantined']);
    expect(await hub.decide('install-1', 'e-2', 'accept')).toBe('accepted');
    expect(await hub.decide('install-1', 'e-3', 'void')).toBe('voided');
    expect(await hub.decide('install-1', 'e-2', 'void')).toBe('accepted');
    expect(hub.quarantined('install-1')).toEqual([]);
    expect(hub.ingested.map(entry => [entry.event.id, entry.partitionKey])).toEqual([['e-1', 'install-1'], ['e-2', 'install-1']]);
    expect(hub.voided).toEqual([{ install: 'install-1', envelopeId: 'e-3', contract: 'neutral.counter.noted' }]);
    // A decided event resent later answers by digest; it never reaches either lane again.
    expect((await channel.relay(batch([event('e-3', 3)]))).results).toEqual([{ id: 'e-3', outcome: 'duplicate' }]);
  });
});

describe('envelope identity', pgliteTimeout, () => {
  test('re-executing the same operations on a restored install with the same secret, under a new release, presents the same ids', async () => {
    const hub = createFakeSatelliteHub();
    const original = await compose({ uses: { models: true, events: true } });
    await setCounter(original, 'op-1', { counterId: 'c-1', value: 1 });
    await setCounter(original, 'op-2', { counterId: 'c-1', value: 2 });
    const ids = await notedIds(original);
    await relaySatelliteOutbox(outboxOf(original), tetherTo(hub, { release: 'release-1' }));

    // A fresh store (a restore without the outbox rows) re-executes the same deliveries.
    const restored = await compose({ uses: { models: true, events: true } });
    await setCounter(restored, 'op-1', { counterId: 'c-1', value: 1 });
    await setCounter(restored, 'op-2', { counterId: 'c-1', value: 2 });
    expect(await notedIds(restored)).toEqual(ids);
    // The release isn't in the context digest, so the hub sees the resend after an update as duplicates.
    expect(await relaySatelliteOutbox(outboxOf(restored), tetherTo(hub, { release: 'release-2' }))).toMatchObject({ outcomes: { duplicate: ids } });

    // Without the install's digest secret the ids change; the hub's domain dedupe is the backstop.
    const withoutSecret = await compose({ uses: { models: true, events: true }, credentials: credentials('another-context-digest-secret-0000000002') });
    await setCounter(withoutSecret, 'op-1', { counterId: 'c-1', value: 1 });
    expect((await notedIds(withoutSecret))[0]).not.toBe(ids[0]);
  });

  test('an import replaces each exported table\'s rows: a row the newer release deleted is gone, and a table without a primary key gets no duplicates', async () => {
    const restored = await compose({ uses: { models: true, events: true } });
    const updated = await compose({ uses: { models: true, events: true } });
    for (const runtime of [restored, updated]) {
      await rows(runtime, 'CREATE TABLE neutral_marks (label text NOT NULL)');
      await rows(runtime, "INSERT INTO neutral_marks (label) VALUES ('kept')");
      await setCounter(runtime, 'op-1', { counterId: 'c-1', value: 1 });
    }
    // Only the snapshot holds c-2: the newer release deleted it.
    await setCounter(restored, 'op-2', { counterId: 'c-2', value: 2 });
    await importSatelliteRows(sqlOf(restored), await exportSatelliteRows(sqlOf(updated)));
    expect(await rows(restored, 'SELECT id FROM neutral_counters ORDER BY id')).toEqual([{ id: 'c-1' }]);
    expect(await rows(restored, 'SELECT id FROM neutral_counter_changes ORDER BY id')).toEqual(await rows(updated, 'SELECT id FROM neutral_counter_changes ORDER BY id'));
    expect(await rows(restored, 'SELECT label FROM neutral_marks')).toEqual([{ label: 'kept' }]);
  });

  // Design 3.3: a binary rollback imports committed rows rather than re-executing them.
  test('export-and-replay imports committed receipts and outbox rows: the hub sees identical envelope ids, and local order continues', async () => {
    const hub = createFakeSatelliteHub();
    const updated = await compose({ uses: { models: true, events: true } });
    // The snapshot: taken before the new release wrote anything.
    const restored = await compose({ uses: { models: true, events: true } });
    await setCounter(updated, 'op-1', { counterId: 'c-1', value: 1 });
    await relaySatelliteOutbox(outboxOf(updated), tetherTo(hub));
    await setCounter(updated, 'op-2', { counterId: 'c-1', value: 2 });
    await setCounter(updated, 'op-3', { counterId: 'c-1', value: 3 });
    const ids = await notedIds(updated);
    const outboxQuery = 'SELECT id, sequence FROM archimancy_event_outbox ORDER BY sequence';
    const sequences = await rows(updated, outboxQuery);

    const exported = await exportSatelliteRows(sqlOf(updated));
    expect(exported.tables.map(table => table.name)).toContain('archimancy_event_outbox');
    expect(exported.tables.map(table => table.name)).not.toContain('archimancy_satellite_migrations');
    await importSatelliteRows(sqlOf(restored), exported);

    // Every row came back as written: the receipts, the model, the outbox with its local sequence.
    expect(await rows(restored, outboxQuery)).toEqual(sequences);
    expect(await rows(restored, 'SELECT id, outcome, operated_by_principal_id FROM neutral_counter_changes ORDER BY id'))
      .toEqual(await rows(updated, 'SELECT id, outcome, operated_by_principal_id FROM neutral_counter_changes ORDER BY id'));
    expect(await rows(restored, 'SELECT value FROM neutral_counters')).toEqual([{ value: 3 }]);
    // op-1 was relayed before the rollback; op-2 and op-3 go now, under the same ids.
    expect(await relaySatelliteOutbox(outboxOf(restored), tetherTo(hub))).toMatchObject({ outcomes: { accepted: ids.slice(1) } });
    expect(hub.ingested.map(entry => entry.event.id)).toEqual(ids);

    // An imported receipt replays instead of re-executing; a new operation continues past the imported sequence.
    expect(await setCounter(restored, 'op-2', { counterId: 'c-1', value: 2 })).toMatchObject({ replayed: true });
    await setCounter(restored, 'op-4', { counterId: 'c-1', value: 4 });
    const [last] = await rows(restored, 'SELECT max(sequence)::int AS through FROM archimancy_event_outbox');
    expect(Number(last?.through)).toBeGreaterThan(Math.max(...sequences.map(row => Number(row.sequence))));

    // A restored store that can't hold the rows unchanged refuses, in one transaction: nothing is imported.
    const older = await compose({ uses: { models: true, events: true } });
    await rows(older, 'ALTER TABLE neutral_counter_changes RENAME COLUMN previous_value TO previous_value_old');
    await expect(importSatelliteRows(sqlOf(older), exported)).rejects.toBeInstanceOf(SatelliteRowImportRefused);
    expect(await rows(older, 'SELECT count(*)::int AS count FROM archimancy_event_outbox')).toEqual([{ count: 0 }]);
  });
});
