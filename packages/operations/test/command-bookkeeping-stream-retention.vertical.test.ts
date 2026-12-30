import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applicationBookkeepingArchiveReceiptsTable,
  applicationCommandBookkeepingFinalizeFunction,
  applicationCommandBookkeepingMaintenanceFunction,
  applicationCommandBookkeepingPostgresSchemaStatements,
} from '../src/command-bookkeeping.js';

let database: PGlite | undefined;

afterEach(async () => {
  await database?.close();
  database = undefined;
});

async function setupBookkeeping(): Promise<PGlite> {
  const db = new PGlite();
  for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
    await db.exec(statement);
  }
  // Two expired daily partitions ordered oldest -> newest.
  await db.exec(`
    CREATE TABLE archimancy_public_stream_events_p20260101
      PARTITION OF archimancy_public_stream_events
      FOR VALUES FROM ('2026-01-01T00:00:00Z') TO ('2026-01-02T00:00:00Z');
    CREATE TABLE archimancy_public_stream_events_p20260102
      PARTITION OF archimancy_public_stream_events
      FOR VALUES FROM ('2026-01-02T00:00:00Z') TO ('2026-01-03T00:00:00Z');
    INSERT INTO ${applicationBookkeepingArchiveReceiptsTable}
      (table_name, partition_name, upper_bound, row_count, byte_length, part_count, sha256, archive_uri, format) VALUES
      ('archimancy_public_stream_events', 'archimancy_public_stream_events_p20260101', '2026-01-02T00:00:00Z', 2, 100, 1, 'sha256:0001', 's3://bucket/p20260101.parquet', 'parquet'),
      ('archimancy_public_stream_events', 'archimancy_public_stream_events_p20260102', '2026-01-03T00:00:00Z', 1, 50, 1, 'sha256:0002', 's3://bucket/p20260102.parquet', 'parquet');
  `);
  return db;
}

interface MaintainResult {
  readonly eligibleForDetach: readonly { readonly table: string; readonly partition: string }[];
  readonly retainedUnpublished: readonly string[];
  readonly defaultPurged: number;
}

async function maintain(db: PGlite): Promise<MaintainResult> {
  const result = await db.query<{ readonly result: MaintainResult }>(
    `SELECT ${applicationCommandBookkeepingMaintenanceFunction}($1, $2, $3, $4, true, $5::timestamptz, 0) AS result`,
    [3600, 3600, 3600, 3600, '2026-02-01T00:00:00Z'],
  );
  const value = result.rows[0]?.result;
  if (!value) throw new Error('Maintenance function did not return a result.');
  return value;
}

describe('command bookkeeping stream retention', () => {
  it('does not freeze archived stream partitions on refused or published outbox rows', async () => {
    database = await setupBookkeeping();
    await database.exec(`
      INSERT INTO archimancy_public_stream_events (id, sequence, contract_name, contract_version, partition_key, envelope, payload, recorded_at) VALUES
        ('evt-refused', 1, 'example.event', 'v1', 'p1', '{}'::jsonb, '{}'::jsonb, '2026-01-01T01:00:00Z'),
        ('evt-published', 2, 'example.event', 'v1', 'p1', '{}'::jsonb, '{}'::jsonb, '2026-01-01T02:00:00Z'),
        ('evt-newer', 3, 'example.event', 'v1', 'p1', '{}'::jsonb, '{}'::jsonb, '2026-01-02T01:00:00Z');
      INSERT INTO archimancy_event_outbox (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at, refusal) VALUES
        ('evt-refused', 1, 'default', 'example.event', 'v1', 'p1', NULL, NULL, NULL, '2026-01-01T01:00:00Z', '{"code":"REFUSED"}'::jsonb),
        ('evt-published', 2, 'default', 'example.event', 'v1', 'p1', NULL, NULL, '2026-01-01T02:05:00Z', '2026-01-01T02:00:00Z', NULL);
    `);

    const outcome = await maintain(database);
    const eligibleStreamPartitions = outcome.eligibleForDetach
      .filter((entry) => entry.table === 'archimancy_public_stream_events')
      .map((entry) => entry.partition)
      .sort();
    expect(eligibleStreamPartitions).toEqual([
      'archimancy_public_stream_events_p20260101',
      'archimancy_public_stream_events_p20260102',
    ]);
    expect(outcome.retainedUnpublished).not.toContain('archimancy_public_stream_events_p20260101');
    expect(outcome.retainedUnpublished).not.toContain('archimancy_public_stream_events_p20260102');
    const outboxRows = await database.query<{
      readonly id: string;
      readonly envelope: Record<string, unknown> | null;
      readonly payload: Record<string, unknown> | null;
    }>('SELECT id, envelope, payload FROM archimancy_event_outbox ORDER BY sequence');
    // evt-refused is self-inlined with its full envelope + payload; evt-published is expired & published so maintenance already purged it.
    expect(outboxRows.rows).toEqual([
      { id: 'evt-refused', envelope: { payload: {} }, payload: {} },
    ]);
  });

  it('self-inlines refused and blocked unrefused pointer rows before releasing expired archived stream partitions', async () => {
    database = await setupBookkeeping();
    await database.exec(`
      INSERT INTO archimancy_public_stream_events (id, sequence, contract_name, contract_version, partition_key, envelope, payload, recorded_at) VALUES
        ('evt-refused', 1, 'example.event', 'v1', 'p1', '{"id":"evt-refused","kind":"event"}'::jsonb, '{"value":"head"}'::jsonb, '2026-01-01T01:00:00Z'),
        ('evt-blocked', 2, 'example.event', 'v1', 'p1', '{"id":"evt-blocked","kind":"event"}'::jsonb, '{"value":"tail"}'::jsonb, '2026-01-01T02:00:00Z'),
        ('evt-newer', 3, 'example.event', 'v1', 'p1', '{"id":"evt-newer","kind":"event"}'::jsonb, '{"value":"newer"}'::jsonb, '2026-01-02T01:00:00Z');
      INSERT INTO archimancy_event_outbox (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at, refusal) VALUES
        ('evt-refused', 1, 'default', 'example.event', 'v1', 'p1', NULL, NULL, NULL, '2026-01-01T01:00:00Z', '{"code":"REFUSED"}'::jsonb),
        ('evt-blocked', 2, 'default', 'example.event', 'v1', 'p1', NULL, NULL, NULL, '2026-01-01T02:00:00Z', NULL);
    `);

    const outcome = await maintain(database);
    const eligibleStreamPartitions = outcome.eligibleForDetach
      .filter((entry) => entry.table === 'archimancy_public_stream_events')
      .map((entry) => entry.partition)
      .sort();
    expect(eligibleStreamPartitions).toEqual([
      'archimancy_public_stream_events_p20260101',
      'archimancy_public_stream_events_p20260102',
    ]);
    expect(outcome.retainedUnpublished).not.toContain('archimancy_public_stream_events_p20260101');
    expect(outcome.retainedUnpublished).not.toContain('archimancy_public_stream_events_p20260102');

    const inlined = await database.query<{
      readonly id: string;
      readonly envelope: Record<string, unknown> | null;
      readonly payload: Record<string, unknown> | null;
    }>('SELECT id, envelope, payload FROM archimancy_event_outbox ORDER BY sequence');
    expect(inlined.rows).toEqual([
      { id: 'evt-refused', envelope: { id: 'evt-refused', kind: 'event', payload: { value: 'head' } }, payload: { value: 'head' } },
      { id: 'evt-blocked', envelope: { id: 'evt-blocked', kind: 'event', payload: { value: 'tail' } }, payload: { value: 'tail' } },
    ]);

    // Detach and finalize both partitions in order; monotonic retention floor advances cleanly to 3.
    await database.exec(`
      ALTER TABLE archimancy_public_stream_events DETACH PARTITION archimancy_public_stream_events_p20260101;
      ALTER TABLE archimancy_public_stream_events DETACH PARTITION archimancy_public_stream_events_p20260102;
    `);
    await database.query(`SELECT ${applicationCommandBookkeepingFinalizeFunction}($1, $2)`, [
      'archimancy_public_stream_events',
      'archimancy_public_stream_events_p20260101',
    ]);
    await database.query(`SELECT ${applicationCommandBookkeepingFinalizeFunction}($1, $2)`, [
      'archimancy_public_stream_events',
      'archimancy_public_stream_events_p20260102',
    ]);
    const floors = await database.query<{ readonly deleted_through: string }>(
      `SELECT deleted_through::text FROM archimancy_public_stream_retention_floors WHERE contract_name = 'example.event' AND contract_version = 'v1' AND context_digest = ''`,
    );
    expect(floors.rows[0]?.deleted_through).toBe('3');
  });

  it('holds expired stream partitions safely when more than 1000 pointer rows exceed one maintenance tick', async () => {
    database = await setupBookkeeping();
    await database.exec(`
      INSERT INTO archimancy_public_stream_events (id, sequence, contract_name, contract_version, partition_key, envelope, payload, recorded_at)
      SELECT 'evt-' || i, i, 'example.event', 'v1', 'p1', jsonb_build_object('id', 'evt-' || i), jsonb_build_object('i', i), '2026-01-01T01:00:00Z'::timestamptz + make_interval(secs => i)
      FROM generate_series(1, 1005) AS i;
      INSERT INTO archimancy_public_stream_events (id, sequence, contract_name, contract_version, partition_key, envelope, payload, recorded_at)
      VALUES ('evt-newer', 1006, 'example.event', 'v1', 'p1', '{"id":"evt-newer"}'::jsonb, '{"newer":true}'::jsonb, '2026-01-02T01:00:00Z');
      INSERT INTO archimancy_event_outbox (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at, refusal)
      SELECT 'evt-' || i, i, 'default', 'example.event', 'v1', 'p1', NULL, NULL, NULL, '2026-01-01T01:00:00Z'::timestamptz + make_interval(secs => i), NULL
      FROM generate_series(1, 1005) AS i;
    `);

    const first = await maintain(database);
    expect(first.eligibleForDetach.filter((entry) => entry.table === 'archimancy_public_stream_events')).toEqual([]);
    expect(first.retainedUnpublished).toContain('archimancy_public_stream_events_p20260101');
    expect(first.retainedUnpublished).toContain('archimancy_public_stream_events_p20260102');
    const afterFirst = await database.query<{ readonly inlined: string }>(
      'SELECT count(*)::text AS inlined FROM archimancy_event_outbox WHERE envelope IS NOT NULL AND payload IS NOT NULL',
    );
    expect(afterFirst.rows[0]?.inlined).toBe('1000');

    const second = await maintain(database);
    expect(
      second.eligibleForDetach
        .filter((entry) => entry.table === 'archimancy_public_stream_events')
        .map((entry) => entry.partition)
        .sort(),
    ).toEqual([
      'archimancy_public_stream_events_p20260101',
      'archimancy_public_stream_events_p20260102',
    ]);
    const afterSecond = await database.query<{ readonly inlined: string }>(
      'SELECT count(*)::text AS inlined FROM archimancy_event_outbox WHERE envelope IS NOT NULL AND payload IS NOT NULL',
    );
    expect(afterSecond.rows[0]?.inlined).toBe('1005');
  });

  it('purges refused and published stream rows from the default partition while keeping pending unrefused rows', async () => {
    database = await setupBookkeeping();
    await database.exec(`
      INSERT INTO archimancy_public_stream_events (id, sequence, contract_name, contract_version, partition_key, envelope, payload, recorded_at) VALUES
        ('evt-def-refused', 10, 'example.event', 'v1', 'p1', '{}'::jsonb, '{}'::jsonb, '2026-01-10T01:00:00Z'),
        ('evt-def-published', 11, 'example.event', 'v1', 'p1', '{}'::jsonb, '{}'::jsonb, '2026-01-10T02:00:00Z'),
        ('evt-def-pending', 12, 'example.event', 'v1', 'p1', '{}'::jsonb, '{}'::jsonb, '2026-01-10T03:00:00Z');
      INSERT INTO archimancy_event_outbox (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at, refusal) VALUES
        ('evt-def-refused', 10, 'default', 'example.event', 'v1', 'p1', NULL, NULL, NULL, '2026-01-10T01:00:00Z', '{"code":"REFUSED"}'::jsonb),
        ('evt-def-published', 11, 'default', 'example.event', 'v1', 'p1', NULL, NULL, '2026-01-10T02:05:00Z', '2026-01-10T02:00:00Z', NULL),
        ('evt-def-pending', 12, 'default', 'example.event', 'v1', 'p1', NULL, NULL, NULL, '2026-01-10T03:00:00Z', NULL);
    `);

    await maintain(database);
    const remaining = await database.query<{ readonly id: string }>(
      `SELECT id FROM archimancy_public_stream_events_default ORDER BY sequence`,
    );
    expect(remaining.rows.map((row) => row.id)).toEqual(['evt-def-pending']);
  });
});
