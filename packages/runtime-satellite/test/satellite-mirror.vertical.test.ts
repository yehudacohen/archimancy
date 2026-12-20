// typecast-file-boundary: hub and satellite test stores use neutral PGlite schemas and direct stream event rows.
import { app, declareApplicationSatelliteReleases, event, type } from '@archimancy/archimancy';
import { frameworkSatelliteHubStatements } from '@archimancy/compiler/satellites';
import { afterEach, describe, expect, test } from 'vitest';
import { SatelliteDeliveryStore, type SatelliteHubMirror } from '../src/hub-delivery.js';
import type { SatelliteHubInstall } from '../src/hub-relay.js';
import {
  createSatelliteMirrorStore,
  mirrorSyncUnit,
  satelliteMirrorPostgresSchemaStatements,
} from '../src/mirror.js';
import { openPgliteSatelliteStore } from '../src/pglite-store.js';

const streamTablesSql = [
  `CREATE TABLE IF NOT EXISTS archimancy_public_stream_events (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id text NOT NULL UNIQUE,
    contract_name text NOT NULL,
    contract_version text NOT NULL,
    partition_key text NOT NULL,
    envelope jsonb NOT NULL,
    payload jsonb NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS archimancy_stream_processor_checkpoints (
    processor text NOT NULL,
    stream text NOT NULL,
    sequence bigint NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (processor, stream)
  )`,
  `CREATE TABLE IF NOT EXISTS archimancy_stream_processor_dead_letters (
    processor text NOT NULL,
    stream text NOT NULL,
    event_id text NOT NULL,
    sequence bigint NOT NULL,
    partition_key text NOT NULL,
    recorded_at timestamptz NOT NULL,
    payload jsonb NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    error text NOT NULL,
    PRIMARY KEY (processor, stream, event_id)
  )`,
  `CREATE TABLE IF NOT EXISTS archimancy_public_stream_retention_floors (
    contract_name text NOT NULL,
    contract_version text NOT NULL,
    deleted_through bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (contract_name, contract_version)
  )`,
  ...frameworkSatelliteHubStatements,
].join(';\n');

function makeInstall(id: string, workspaceId: string): SatelliteHubInstall {
  return {
    id,
    satellite: 'neutral-worker',
    lane: 'active',
    release: '1.0.0',
    labels: {},
    timeZone: 'UTC',
    operator: { id: `op-${id}`, kind: 'human', role: 'contributor' },
    trustedContext: { workspaceId, satellite: 'neutral-worker', install: id },
    grant: { emit: [], pull: [], mirror: ['neutral-worker.mirror.PublicBoard', 'neutral-worker.mirror.WorkspaceItems'], call: [] },
  };
}

describe('satellite mirror replication and scope enforcement (G14)', () => {
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  test('public shared mirror replicates creates, updates and deletes to every install independently after an offline period', async () => {
    const hubDb = await openPgliteSatelliteStore({
      migrations: [{ key: '0000_hub', kind: 'application', sql: streamTablesSql, digest: 'hub-mirror-test' }],
    });
    const satADb = await openPgliteSatelliteStore({
      migrations: [{ key: '0000_sat_a', kind: 'application', sql: satelliteMirrorPostgresSchemaStatements.join(';\n'), digest: 'sat-a-mirror' }],
    });
    const satBDb = await openPgliteSatelliteStore({
      migrations: [{ key: '0000_sat_b', kind: 'application', sql: satelliteMirrorPostgresSchemaStatements.join(';\n'), digest: 'sat-b-mirror' }],
    });
    closers.push(() => hubDb.close(), () => satADb.close(), () => satBDb.close());

    const now = () => new Date('2026-12-07T19:30:00.000Z');
    const deliveryStore = new SatelliteDeliveryStore(hubDb.sql, now);
    const publicBoard: SatelliteHubMirror = {
      id: 'neutral-worker.mirror.PublicBoard',
      satellite: 'neutral-worker',
      variants: { '1.0.0': { contracts: [{ name: 'neutral.board-entry', version: 'v1' }] } },
      scope: { kind: 'shared' },
      scopeKeys: { '1.0.0': { workspace: 'workspaceId' } },
    };

    const appendEvent = async (id: string, payload: object, trustedContext: Record<string, unknown> = {}) => {
      await hubDb.sql.unsafe(
        `INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, recorded_at)
         VALUES ($1, 'neutral.board-entry', 'v1', $2, $3::jsonb, $4::jsonb, now())`,
        [id, id, JSON.stringify({ contract: { name: 'neutral.board-entry', version: 'v1' }, trustedContext }), JSON.stringify(payload)],
      );
    };

    await appendEvent('evt-1', { operation: 'create', value: { id: 'job-1', title: 'First posting', reward: 10 } });
    await appendEvent('evt-2', { operation: 'create', value: { id: 'job-2', title: 'Second posting', reward: 20 } });

    const installA = makeInstall('inst-a', 'ws-1');
    const installB = makeInstall('inst-b', 'ws-2');

    const mirrorStoreA = createSatelliteMirrorStore({ sql: satADb.sql });
    const mirrorStoreB = createSatelliteMirrorStore({ sql: satBDb.sql });

    const syncA = mirrorSyncUnit({
      channel: { mirror: req => deliveryStore.mirror(publicBoard, installA, req.max ?? 100) },
      mirrors: [{ id: publicBoard.id, member: 'PublicBoard' }],
      store: mirrorStoreA,
    });
    const syncB = mirrorSyncUnit({
      channel: { mirror: req => deliveryStore.mirror(publicBoard, installB, req.max ?? 100) },
      mirrors: [{ id: publicBoard.id, member: 'PublicBoard' }],
      store: mirrorStoreB,
    });

    // Install A syncs online while Install B is offline.
    await syncA.tick?.();
    expect(await mirrorStoreA.count(publicBoard.id)).toBe(2);
    expect(await mirrorStoreA.get(publicBoard.id, 'job-1')).toEqual({ id: 'job-1', title: 'First posting', reward: 10 });

    // Hub updates job-1 and deletes job-2 while Install B is still offline.
    await appendEvent('evt-3', { operation: 'update', current: { id: 'job-1', title: 'Updated posting', reward: 25 } });
    await appendEvent('evt-4', { operation: 'delete', previous: { id: 'job-2' } });

    // Both installs sync; BOTH converge to the exact latest snapshot (no competing-consumer lease stealing!).
    await syncA.tick?.();
    await syncB.tick?.();

    expect(await mirrorStoreA.list(publicBoard.id)).toEqual([{ id: 'job-1', title: 'Updated posting', reward: 25 }]);
    expect(await mirrorStoreB.list(publicBoard.id)).toEqual([{ id: 'job-1', title: 'Updated posting', reward: 25 }]);
    expect(await mirrorStoreB.get(publicBoard.id, 'job-2')).toBeUndefined();
    expect(await mirrorStoreB.count(publicBoard.id)).toBe(1);
  }, 30_000);

  test('workspace-scoped mirror isolates tenants and refuses public mirror declarations over tenant-scoped sources', async () => {
    const hubDb = await openPgliteSatelliteStore({
      migrations: [{ key: '0000_hub', kind: 'application', sql: streamTablesSql, digest: 'hub-mirror-scope-test' }],
    });
    closers.push(() => hubDb.close());

    const deliveryStore = new SatelliteDeliveryStore(hubDb.sql, () => new Date('2026-12-07T19:30:00.000Z'));
    const privateMirror: SatelliteHubMirror = {
      id: 'neutral-worker.mirror.WorkspaceItems',
      satellite: 'neutral-worker',
      variants: { '1.0.0': { contracts: [{ name: 'neutral.private-item', version: 'v1' }] } },
      scope: { kind: 'workspace' },
      scopeKeys: { '1.0.0': { workspace: 'workspaceId' } },
    };

    await hubDb.sql.unsafe(
      `INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, recorded_at)
       VALUES
         ('p-1', 'neutral.private-item', 'v1', 'item-1', $1::jsonb, $2::jsonb, now()),
         ('p-2', 'neutral.private-item', 'v1', 'item-2', $3::jsonb, $4::jsonb, now())`,
      [
        JSON.stringify({ contract: { name: 'neutral.private-item', version: 'v1' }, trustedContext: { workspaceId: 'ws-1' } }),
        JSON.stringify({ id: 'item-1', label: 'ws-1 secret' }),
        JSON.stringify({ contract: { name: 'neutral.private-item', version: 'v1' }, trustedContext: { workspaceId: 'ws-2' } }),
        JSON.stringify({ id: 'item-2', label: 'ws-2 secret' }),
      ],
    );

    const installWs1 = makeInstall('inst-ws1', 'ws-1');
    const installWs2 = makeInstall('inst-ws2', 'ws-2');

    const batchWs1 = await deliveryStore.mirror(privateMirror, installWs1, 50);
    expect(batchWs1.events.map(e => e.id)).toEqual(['p-1']);

    const batchWs2 = await deliveryStore.mirror(privateMirror, installWs2, 50);
    expect(batchWs2.events.map(e => e.id)).toEqual(['p-2']);

    // Release-time refusal: declaring `{ scope: 'shared' }` on a workspace-scoped hub source is refused!
    const hubApp = app('neutral-mirror-hub');
    hubApp.database.postgres('main', { schema: {}, migrations: './migrations' });
    const Operator = hubApp.role('operator');
    const PrivateEvent = event('neutral.private-item.v1', { payload: type({ id: 'string' }) });
    const UndeclaredEvent = event('neutral.undeclared-item.v1', { payload: type({ id: 'string' }) });
    const WorkspaceOnlySelection = hubApp.events.of(PrivateEvent).forSatellites({ scope: 'workspace' });
    const UndeclaredSelection = hubApp.events.of(UndeclaredEvent);

    expect(() => declareApplicationSatelliteReleases({ hubApp }, [{
      satellite: 'neutral-worker',
      release: '1.0.0',
      role: Operator,
      scope: { workspace: 'workspaceId' },
      calls: {},
      pulls: {},
      mirrors: {
        WorkspaceOnly: { member: WorkspaceOnlySelection, id: 'neutral-worker.mirror.WorkspaceOnly', scope: 'shared' },
      },
      emits: [],
    }])).toThrow(/SATELLITE_MIRROR_SCOPE_MISMATCH/u);

    expect(() => declareApplicationSatelliteReleases({ hubApp }, [{
      satellite: 'neutral-worker',
      release: '1.0.0',
      role: Operator,
      scope: { workspace: 'workspaceId' },
      calls: {},
      pulls: {},
      mirrors: {
        Undeclared: { member: UndeclaredSelection, id: 'neutral-worker.mirror.Undeclared' },
      },
      emits: [],
    }])).toThrow(/SATELLITE_SOURCE_UNDECLARED/u);
  }, 30_000);
});
