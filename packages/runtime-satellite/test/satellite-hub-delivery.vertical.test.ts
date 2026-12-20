// Pulled delivery on the hub (design 3.6.3), against the hub's framework tables on PGlite:
// a throwing predicate, the prune floor for installs that haven't pulled, and reopening
// expired leases behind rows the install can't take.
import { frameworkSatelliteHubStatements } from '@archimancy/compiler/satellites';
import { afterEach, describe, expect, test } from 'vitest';
import { type SatelliteHubSubscription, SatelliteDeliveryStore } from '../src/hub-delivery.js';
import type { SatelliteHubInstall } from '../src/hub-relay.js';
import { closeAll, compose, sqlOf } from './support.js';

const pgliteTimeout = { timeout: 30_000 };

afterEach(closeAll);

const at = new Date('2026-12-07T00:00:00.000Z');

async function hubDatabase() {
  const sql = sqlOf(await compose({ uses: { models: true, events: false } }));
  for (const statement of frameworkSatelliteHubStatements) await sql.unsafe(statement, []);
  return sql;
}

type Sql = Awaited<ReturnType<typeof hubDatabase>>;

function install(id: string, workspaceId = 'ws-1'): SatelliteHubInstall {
  return Object.freeze({
    id, satellite: 'neutral-satellite', lane: 'active', release: 'r1', labels: {}, timeZone: 'UTC',
    operator: { id: 'operator-1', kind: 'human', role: 'field-operator' },
    trustedContext: { workspaceId, satellite: 'neutral-satellite', install: id },
    grant: { emit: [], pull: ['neutral-satellite.items'], call: [] },
  });
}

async function enrolled(sql: Sql, ...installs: readonly SatelliteHubInstall[]) {
  for (const entry of installs) {
    await sql.unsafe("INSERT INTO archimancy_satellite_installs (id, satellite, state, release) VALUES ($1, $2, 'active', 'r1')", [entry.id, entry.satellite]);
  }
}

async function published(sql: Sql, events: readonly { readonly id: string; readonly payload: object; readonly workspaceId?: string; readonly partitionKey?: string }[]) {
  for (const event of events) {
    await sql.unsafe(`INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, recorded_at)
      VALUES ($1, 'neutral.item-changed', 'v1', $2, $3::jsonb, $4::jsonb, $5)`,
    [event.id, event.partitionKey ?? event.id, JSON.stringify({ trustedContext: { values: { workspaceId: event.workspaceId ?? 'ws-1' } } }), JSON.stringify(event.payload), at.toISOString()]);
  }
}

function subscription(overrides: Partial<SatelliteHubSubscription> = {}): SatelliteHubSubscription {
  return {
    id: 'neutral-satellite.items', satellite: 'neutral-satellite',
    variants: { r1: { contracts: [{ name: 'neutral.item-changed', version: 'v1' }] } },
    scope: { kind: 'shared' }, scopeKeys: {},
    ...overrides,
  };
}

describe('pulled delivery on the hub', pgliteTimeout, () => {
  test('a predicate that throws withholds that event from the install and records it, instead of blocking the subscription', async () => {
    const sql = await hubDatabase();
    const deliveries = new SatelliteDeliveryStore(sql, () => at);
    const a = install('install-a');
    await enrolled(sql, a);
    await published(sql, [{ id: 'event-1', payload: { broken: true } }, { id: 'event-2', payload: { broken: false } }]);
    const pulled = subscription({
      variants: { r1: { contracts: [{ name: 'neutral.item-changed', version: 'v1' }], predicate: (event) => {
        if (Reflect.get(event.detail, 'broken')) throw new Error('predicate bug');
        return true;
      } } },
    });
    const first = await deliveries.pull(pulled, a, 10);
    expect(first.deliveries.map(delivery => delivery.event.id)).toEqual(['event-2']);
    expect(await sql.unsafe('SELECT processor, event_id, error FROM archimancy_stream_processor_dead_letters', [])).toEqual([
      { processor: 'neutral-satellite.items@install-a', event_id: 'event-1', error: 'satellite_predicate_failed: predicate bug' },
    ]);
    // The next pull works; the cursor passed the event for this install.
    expect((await deliveries.pull(pulled, a, 10)).deliveries).toEqual([]);
  });

  test('pruning keeps settled rows while an active install of the satellite has not pulled yet, so it never re-leases them', async () => {
    const sql = await hubDatabase();
    const deliveries = new SatelliteDeliveryStore(sql, () => at);
    const a = install('install-a');
    const b = install('install-b');
    await enrolled(sql, a, b);
    await published(sql, [{ id: 'event-1', payload: {} }, { id: 'event-2', payload: {} }]);
    const pulled = subscription();
    const leased = await deliveries.pull(pulled, a, 10);
    for (const delivery of leased.deliveries) {
      expect(await deliveries.settle(pulled, a, delivery.deliveryId, delivery.epoch, 'acknowledged')).toBe('ok');
    }
    // install-b has no cursor yet: it starts from 0, so the floor is 0.
    expect(await deliveries.prune(pulled)).toBe(0);
    expect((await deliveries.pull(pulled, b, 10)).deliveries).toEqual([]);
    // Both cursors passed the settled rows: now they go.
    expect(await deliveries.prune(pulled)).toBe(2);
    expect((await deliveries.pull(pulled, b, 10)).deliveries).toEqual([]);
  });

  test('reopening expired leases pages past rows the install can\'t take', async () => {
    const sql = await hubDatabase();
    const deliveries = new SatelliteDeliveryStore(sql, () => at);
    const a = install('install-a', 'ws-1');
    const b = install('install-b', 'ws-2');
    await enrolled(sql, a, b);
    const scoped = subscription({ scope: { kind: 'workspace' }, scopeKeys: { r1: { workspace: 'workspaceId' } } });
    // More expired leases of another workspace than one scan page, then one of install-b's own.
    const others = Array.from({ length: 205 }, (_, index) => ({ id: `other-${String(index).padStart(3, '0')}`, payload: {}, workspaceId: 'ws-1' }));
    await published(sql, [...others, { id: 'own-1', payload: {}, workspaceId: 'ws-2' }]);
    expect((await deliveries.pull(scoped, a, 100)).deliveries).toHaveLength(100);
    expect((await deliveries.pull(scoped, a, 100)).deliveries).toHaveLength(100);
    expect((await deliveries.pull(scoped, a, 100)).deliveries).toHaveLength(5);
    const own = await deliveries.pull(scoped, b, 10);
    expect(own.deliveries.map(delivery => delivery.event.id)).toEqual(['own-1']);
    // Every lease expires; install-b's own comes back to it behind 205 rows it can't take.
    await sql.unsafe("UPDATE archimancy_satellite_deliveries SET lease_expires_at = $1::timestamptz - interval '1 second'", [at.toISOString()]);
    const again = await deliveries.pull(scoped, b, 10);
    expect(again.deliveries.map(delivery => [delivery.event.id, delivery.epoch])).toEqual([['own-1', 2]]);
  });
});
