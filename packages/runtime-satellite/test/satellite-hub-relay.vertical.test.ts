// The hub's relay route (design 3.6.2) on PGlite, with a neutral hub application that includes the
// satellite hub module as a generated hub build would: refusals before the quarantine lane, one
// answer per event, and request bodies read under the cap.
import { app, event, type } from '@archimancy/archimancy';
import { frameworkSatelliteHubStatements } from '@archimancy/compiler/satellites';
import { afterEach, describe, expect, test } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import {
  openSatelliteDecision, openSatelliteRelay, SatelliteRelayContractUnknown, satelliteDecisionInput, satelliteDecisionRejections, satelliteHubModule,
  satelliteRelayInput, satelliteRelayRejections, SatelliteRelayVoided,
} from '../src/hub-module.js';
import { relaySatelliteBatch, type SatelliteHubInstall, type SatelliteRelayRouteOptions } from '../src/hub-relay.js';
import { readSatelliteRequestBody } from '../src/hub-server.js';
import { type SatelliteRelayBatch, type SatelliteRelayEvent, satelliteRelayProtocol } from '../src/tether.js';
import { closeAll, compose, sqlOf } from './support.js';

const pgliteTimeout = { timeout: 30_000 };

afterEach(closeAll);

const ItemNoted = event('neutral.item-noted.v1', { payload: type({ itemId: 'string', value: 'number' }) });
const ItemFlagged = event('neutral.item-flagged.v1', { payload: type({ itemId: 'string' }) });

/** A neutral hub application with the satellite hub module, as the generated hub releases module includes it. */
function hubApplication() {
  const hub = app('neutral-relay-hub');
  hub.database.postgres('main', { schema: {} });
  const operations = hub.include(satelliteHubModule(models => ({
    relay: models.SatelliteInstall.operation('relay', {
      input: satelliteRelayInput, record: models.SatelliteRelayReceipt, rejections: satelliteRelayRejections,
      events: [ItemNoted, ItemFlagged], transaction: { models: [models.SatelliteQuarantinedEvent, models.SatelliteQuarantineDecision] },
    }, async function relaySatelliteEvent(request, context) {
      const relayed = await openSatelliteRelay(request, context);
      switch (relayed.contract) {
        // typecast: openSatelliteRelay has already validated the payload against the matched event contract schema.
        case 'neutral.item-noted.v1': context.emit(ItemNoted, relayed.payload as never, { partitionKey: relayed.partitionKey }); break;
        // typecast: openSatelliteRelay has already validated the payload against the matched event contract schema.
        case 'neutral.item-flagged.v1': context.emit(ItemFlagged, relayed.payload as never, { partitionKey: relayed.partitionKey }); break;
        default: throw new SatelliteRelayContractUnknown(relayed.contract);
      }
      return { outcome: 'accepted' };
    }),
    decideQuarantined: models.SatelliteInstall.operation('decide-quarantined', {
      input: satelliteDecisionInput, record: models.SatelliteQuarantineDecision, rejections: satelliteDecisionRejections,
      events: [SatelliteRelayVoided], transaction: { models: [models.SatelliteQuarantinedEvent, models.SatelliteRelayReceipt] },
    }, async function decideQuarantinedSatelliteEvent(request, context) {
      const decided = await openSatelliteDecision(request, context);
      context.emit(SatelliteRelayVoided, decided.voided);
      return decided.record;
    }),
  })));
  return { hub, operations };
}

async function relayRoute(overrides: Partial<SatelliteRelayRouteOptions> = {}) {
  const { hub, operations } = hubApplication();
  const sql = sqlOf(await compose({ uses: { models: true, events: false } }));
  for (const statement of frameworkSatelliteHubStatements) await sql.unsafe(statement, []);
  const options: SatelliteRelayRouteOptions = {
    sql, composition: hub.composition, relayOperation: operations.relay,
    relayable: new Map([ItemNoted, ItemFlagged].map(contract => [`${contract.name}\0${contract.version}`, contract] as const)),
    digestSecret: 'neutral-hub-context-digest-secret-0001',
    // typecast: test principal admission helper adapts a minimal principal fixture to the runtime principal shape.
    admitPrincipal: async principal => ({ ...testApplicationPrincipal(principal.id), kind: principal.kind, roles: principal.roles, authenticationMethod: principal.authenticationMethod }) as never,
    now: () => new Date('2026-12-07T00:00:00.000Z'), maxPayloadBytes: 64, quarantineCap: 100, batchLeaseMs: 30_000,
    ...overrides,
  };
  return { sql, options };
}

function install(id: string, lane: 'active' | 'quarantine'): SatelliteHubInstall {
  return Object.freeze({
    id, satellite: 'neutral-satellite', lane, release: 'r1', labels: {}, timeZone: 'UTC',
    operator: { id: 'operator-1', kind: 'human', role: 'field-operator' },
    trustedContext: { workspaceId: 'ws-1', satellite: 'neutral-satellite', install: id },
    grant: { emit: ['neutral.item-noted'], pull: [], call: [] },
  });
}

async function enrolled(sql: Awaited<ReturnType<typeof relayRoute>>['sql'], entry: SatelliteHubInstall) {
  await sql.unsafe('INSERT INTO archimancy_satellite_installs (id, satellite, state, release, trusted_context) VALUES ($1, $2, $3, $4, $5::jsonb)',
    [entry.id, entry.satellite, entry.lane === 'active' ? 'active' : 'revoked', entry.release, JSON.stringify(entry.trustedContext)]);
}

function relayed(id: string, localSequence: number, contract: string, payload: object): SatelliteRelayEvent {
  return { id, localSequence, contract: { name: contract, version: 'v1' }, payload, occurredAt: '2026-12-07T00:00:00.000Z' };
}

function batch(events: readonly SatelliteRelayEvent[]): SatelliteRelayBatch {
  return { protocol: satelliteRelayProtocol, release: 'r1', through: events.length, empty: true, sentAt: '2026-12-07T00:00:00.000Z', events };
}

describe('the hub relay route', pgliteTimeout, () => {
  test('a revoked install\'s ungranted, oversized or invalid events are refused, never quarantined for a reviewer to accept', async () => {
    const { sql, options } = await relayRoute();
    const revoked = install('install-r', 'quarantine');
    await enrolled(sql, revoked);
    const answer = await relaySatelliteBatch(options, revoked, batch([
      relayed('event-1', 1, 'neutral.item-flagged', { itemId: 'item-1' }),
      relayed('event-2', 2, 'neutral.item-noted', { itemId: 'x'.repeat(100), value: 1 }),
      relayed('event-3', 3, 'neutral.item-noted', { itemId: 'item-3', value: 'not a number' }),
      relayed('event-4', 4, 'neutral.item-noted', { itemId: 'item-4', value: 4 }),
    ]));
    expect(answer.results).toEqual([
      { id: 'event-1', outcome: 'rejected', code: 'relay_event_not_granted' },
      { id: 'event-2', outcome: 'rejected', code: 'relay_payload_too_large' },
      { id: 'event-3', outcome: 'rejected', code: 'relay_payload_invalid' },
      { id: 'event-4', outcome: 'quarantined' },
    ]);
    expect(await sql.unsafe('SELECT envelope_id FROM archimancy_satellite_quarantined_events', [])).toEqual([{ envelope_id: 'event-4' }]);
    expect(await sql.unsafe('SELECT envelope_id, outcome, payload FROM archimancy_satellite_relay_receipts ORDER BY envelope_id', [])).toEqual([
      { envelope_id: 'event-1', outcome: 'rejected', payload: null },
      { envelope_id: 'event-2', outcome: 'rejected', payload: null },
      { envelope_id: 'event-3', outcome: 'rejected', payload: null },
    ]);
  });

  test('an event whose arrival row fails gets one answer, retry, and the resend answers it by digest', async () => {
    const { sql, options } = await relayRoute();
    const active = install('install-a', 'active');
    await enrolled(sql, active);
    await sql.unsafe('ALTER TABLE archimancy_satellite_relay_arrivals ADD CONSTRAINT neutral_arrival_fault CHECK (local_sequence <> 2)', []);
    const events = [
      relayed('event-1', 1, 'neutral.item-noted', { itemId: 'item-1', value: 1 }),
      relayed('event-2', 2, 'neutral.item-noted', { itemId: 'item-2', value: 2 }),
      relayed('event-3', 3, 'neutral.item-noted', { itemId: 'item-3', value: 3 }),
    ];
    const first = await relaySatelliteBatch(options, active, batch(events));
    expect(first.results).toEqual([
      { id: 'event-1', outcome: 'accepted' },
      { id: 'event-2', outcome: 'retry', code: 'relay_error' },
      { id: 'event-3', outcome: 'retry', code: 'relay_error' },
    ]);
    await sql.unsafe('ALTER TABLE archimancy_satellite_relay_arrivals DROP CONSTRAINT neutral_arrival_fault', []);
    expect((await relaySatelliteBatch(options, active, batch(events.slice(1)))).results).toEqual([
      { id: 'event-2', outcome: 'duplicate' },
      { id: 'event-3', outcome: 'accepted' },
    ]);
  });
});

describe('hub request bodies', () => {
  test('a chunked body is read only up to the cap, whatever content-length claimed', async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 1_000) controller.close();
        else controller.enqueue(new Uint8Array(1_024));
      },
    });
    // typecast: streaming Request bodies require duplex: 'half' in Node/Bun fetch RequestInit.
    const request = new Request('http://hub.test/satellites/neutral/relay', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    expect(await readSatelliteRequestBody(request, 4_096)).toBeUndefined();
    expect(pulled).toBeLessThan(10);
    const small = await readSatelliteRequestBody(new Request('http://hub.test/', { method: 'POST', body: '{"ok":true}' }), 4_096);
    expect(new TextDecoder().decode(small)).toBe('{"ok":true}');
  });
});
