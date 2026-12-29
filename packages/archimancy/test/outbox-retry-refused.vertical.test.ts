import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  eventLogTransientRefusalSqlPattern,
  isTransientEventLogRefusal,
  isTransientEventLogRefusalMessage,
  transientEventLogProviderErrorKeys,
} from '../src/event-log-refusal.js';
import {
  DEFAULT_OUTBOX_RETRY_REFUSED_LIMIT,
  MAX_OUTBOX_RETRY_REFUSED_LIMIT,
  retryRefusedEventOutbox,
} from '../src/outbox-refusal.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

function pgliteSql(engine: PGlite): Pick<ApplicationPostgresSql, 'unsafe' | 'begin'> {
  return {
    unsafe: async (query, parameters = []) =>
      (await engine.query<Record<string, unknown>>(query, [...parameters])).rows,
    begin: async (operation) =>
      engine.transaction(async (tx) =>
        operation({
          unsafe: async (query, parameters = []) =>
            (await tx.query<Record<string, unknown>>(query, [...parameters])).rows,
          json: (value) => value,
        })),
  };
}

async function seedRow(
  engine: PGlite,
  row: {
    readonly id: string;
    readonly sequence: number;
    readonly partitionKey: string;
    readonly createdAt: string;
    readonly publishedAt?: string | null;
    readonly refusal?: { readonly code: string; readonly message: string } | null;
  },
): Promise<void> {
  await engine.query(
    `INSERT INTO archimancy_event_outbox
      (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at, refusal)
     VALUES ($1, $2, $3, 'item.changed', '1', $4, '{}'::jsonb, '{}'::jsonb, $5, $6, $7::jsonb)`,
    [
      row.id,
      row.sequence,
      `scope:${row.id}`,
      row.partitionKey,
      row.publishedAt ?? null,
      row.createdAt,
      row.refusal ? JSON.stringify(row.refusal) : null,
    ],
  );
}

describe('transient event-log refusal classification', () => {
  it('matches every shared transient provider error key and rejects permanent or near-miss tokens', () => {
    expect([...transientEventLogProviderErrorKeys]).toEqual([
      'namespace.not_found',
      'pool.not_found',
      'actor.not_found',
      'actor.run_handler_unavailable',
      'actor.state_transaction_conflict',
      'runner.not_found',
      'runner_config.not_found',
    ]);
    for (const key of transientEventLogProviderErrorKeys) {
      expect(isTransientEventLogRefusalMessage(key)).toBe(true);
      expect(
        isTransientEventLogRefusal({
          message: `archimancy-eventlog-message-refused: Rivet refused the publication with ${key}: temporary`,
        }),
      ).toBe(true);
      expect(
        isTransientEventLogRefusalMessage(`Rivet returned ${key.toUpperCase()}.`),
      ).toBe(true);
    }
    for (const rejected of [
      'archimancy-eventlog-message-refused: Rivet refused the publication with message.incoming_too_long: payload too big',
      'archimancy-eventlog-message-refused: validation.failed',
      'archimancy-eventlog-outbox-missing-stream-row: Event outbox row evt-1 references a missing stream event row.',
      'archimancy-eventlog-outbox-invalid: Event outbox row evt-1 does not contain a valid message envelope.',
      'my_namespace.not_found',
      'namespace.not_found_extra',
      'namespaceXnot_found',
      'x.namespace.not_found',
      'namespace.not_found.v2',
      'prefix-actor.not_found',
    ]) {
      expect(isTransientEventLogRefusalMessage(rejected), rejected).toBe(false);
    }
    // Ensure the SQL ARE pattern string is stable and properly escapes dots.
    expect(eventLogTransientRefusalSqlPattern()).toContain('namespace\\.not_found');
  });
});

describe('retryRefusedEventOutbox', () => {
  let engine: PGlite;

  beforeEach(async () => {
    engine = new PGlite();
    await engine.exec(`
      CREATE TABLE archimancy_event_outbox (
        id text NOT NULL,
        sequence bigint NOT NULL,
        scope text NOT NULL,
        contract_name text NOT NULL,
        contract_version text NOT NULL,
        partition_key text NOT NULL,
        envelope jsonb,
        payload jsonb,
        published_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        refusal jsonb,
        PRIMARY KEY (id, created_at)
      );
      CREATE INDEX archimancy_event_outbox_refused
        ON archimancy_event_outbox (partition_key, created_at, id)
        WHERE published_at IS NULL AND refusal IS NOT NULL;
    `);
  });

  afterEach(async () => {
    await engine.close();
  });

  it('defaults to dry-run, matches all 7 transient keys via PostgreSQL ~*, and rejects permanent/near-miss rows', async () => {
    const keys = [...transientEventLogProviderErrorKeys];
    let seq = 1;
    for (const key of keys) {
      await seedRow(engine, {
        id: `transient-${seq}`,
        sequence: seq,
        partitionKey: `p-${seq}`,
        createdAt: `2026-12-27T0${seq}:00:00.000Z`,
        refusal: {
          code: 'archimancy-eventlog-message-refused',
          message: seq === 1
            ? `Rivet returned ${key.toUpperCase()}.`
            : `archimancy-eventlog-message-refused: Rivet refused the publication with ${key}: retry later`,
        },
      });
      seq += 1;
    }
    await seedRow(engine, {
      id: 'perm-1',
      sequence: 100,
      partitionKey: 'p-perm',
      createdAt: '2026-12-27T08:00:00.000Z',
      refusal: {
        code: 'archimancy-eventlog-message-refused',
        message: 'archimancy-eventlog-message-refused: message.incoming_too_long',
      },
    });
    await seedRow(engine, {
      id: 'near-miss-1',
      sequence: 101,
      partitionKey: 'p-near',
      createdAt: '2026-12-27T08:05:00.000Z',
      refusal: {
        code: 'archimancy-eventlog-message-refused',
        message: 'archimancy-eventlog-message-refused: my_namespace.not_found_extra',
      },
    });
    await seedRow(engine, {
      id: 'near-miss-2',
      sequence: 105,
      partitionKey: 'p-near-2',
      createdAt: '2026-12-27T08:06:00.000Z',
      refusal: {
        code: 'archimancy-eventlog-message-refused',
        message: 'archimancy-eventlog-message-refused: namespace.not_found.v2',
      },
    });
    await seedRow(engine, {
      id: 'published-transient',
      sequence: 102,
      partitionKey: 'p-pub',
      createdAt: '2026-12-27T08:10:00.000Z',
      publishedAt: '2026-12-27T08:11:00.000Z',
      refusal: {
        code: 'archimancy-eventlog-message-refused',
        message: 'archimancy-eventlog-message-refused: namespace.not_found',
      },
    });
    // Downstream unpublished rows blocked behind p-1 transient refusal.
    await seedRow(engine, {
      id: 'downstream-1',
      sequence: 103,
      partitionKey: 'p-1',
      createdAt: '2026-12-27T09:00:00.000Z',
    });
    await seedRow(engine, {
      id: 'downstream-2',
      sequence: 104,
      partitionKey: 'p-1',
      createdAt: '2026-12-27T09:01:00.000Z',
    });

    const dryRun = await retryRefusedEventOutbox({
      sql: pgliteSql(engine),
      filter: { transientOnly: true },
    });
    expect(dryRun).toMatchObject({
      mode: 'dry-run',
      matched: keys.length,
      requeued: 0,
      remaining: keys.length,
      unrecoverableMissingStreamRow: 0,
      distinctPartitions: keys.length,
      blockedDownstream: 2,
      partitionsWithEarlierUnmatchedRefusal: [],
      requeuedIds: [],
    });
    expect(dryRun.oldestCreatedAt).toBeTruthy();
    expect(dryRun.newestCreatedAt).toBeTruthy();
    expect(dryRun.sampleRefusals.length).toBe(keys.length);

    // Zero rows mutated by dry-run.
    const stillRefused = (
      await engine.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM archimancy_event_outbox WHERE published_at IS NULL AND refusal IS NOT NULL',
      )
    ).rows[0]?.count;
    expect(stillRefused).toBe(String(keys.length + 3));

    // Apply clears strictly the 7 transient rows, leaving permanent and near-miss intact.
    const applied = await retryRefusedEventOutbox({
      sql: pgliteSql(engine),
      filter: { transientOnly: true },
      apply: true,
    });
    expect(applied.mode).toBe('apply');
    expect(applied.requeued).toBe(keys.length);
    expect(applied.remaining).toBe(0);
    expect(applied.requeuedIds).toEqual(keys.map((_, index) => `transient-${index + 1}`));

    const remainingIds = (
      await engine.query<{ id: string }>(
        'SELECT id FROM archimancy_event_outbox WHERE published_at IS NULL AND refusal IS NOT NULL ORDER BY id',
      )
    ).rows.map((row) => row.id);
    expect(remainingIds).toEqual(['near-miss-1', 'near-miss-2', 'perm-1']);
  });

  it('bounds requeue with --limit in FIFO (created_at, id) order and scopes by --partition-key', async () => {
    await seedRow(engine, {
      id: 'evt-b-1',
      sequence: 1,
      partitionKey: 'orders',
      createdAt: '2026-12-27T01:00:00.000Z',
      refusal: { code: 'archimancy-eventlog-message-refused', message: 'namespace.not_found' },
    });
    await seedRow(engine, {
      id: 'evt-a-1',
      sequence: 2,
      partitionKey: 'orders',
      createdAt: '2026-12-27T01:00:00.000Z',
      refusal: { code: 'archimancy-eventlog-message-refused', message: 'namespace.not_found' },
    });
    await seedRow(engine, {
      id: 'evt-c-1',
      sequence: 3,
      partitionKey: 'orders',
      createdAt: '2026-12-27T02:00:00.000Z',
      refusal: { code: 'archimancy-eventlog-message-refused', message: 'namespace.not_found' },
    });
    await seedRow(engine, {
      id: 'other-1',
      sequence: 4,
      partitionKey: 'billing',
      createdAt: '2026-12-27T00:30:00.000Z',
      refusal: { code: 'archimancy-eventlog-message-refused', message: 'namespace.not_found' },
    });

    const applied = await retryRefusedEventOutbox({
      sql: pgliteSql(engine),
      filter: { transientOnly: true, partitionKey: 'orders' },
      limit: 2,
      apply: true,
    });
    expect(applied.matched).toBe(3);
    expect(applied.requeued).toBe(2);
    expect(applied.remaining).toBe(1);
    expect(applied.requeuedIds).toEqual(['evt-a-1', 'evt-b-1']);

    const remainingIds = (
      await engine.query<{ id: string }>(
        'SELECT id FROM archimancy_event_outbox WHERE published_at IS NULL AND refusal IS NOT NULL ORDER BY id',
      )
    ).rows.map((row) => row.id);
    expect(remainingIds).toEqual(['evt-c-1', 'other-1']);
  });

  it('matches --reason-contains literally without LIKE or regex wildcard expansion', async () => {
    await seedRow(engine, {
      id: 'literal-hit',
      sequence: 1,
      partitionKey: 'p1',
      createdAt: '2026-12-27T01:00:00.000Z',
      refusal: { code: 'archimancy-eventlog-message-refused', message: 'rate 100%_limit (edge.v1)' },
    });
    await seedRow(engine, {
      id: 'wildcard-trap',
      sequence: 2,
      partitionKey: 'p2',
      createdAt: '2026-12-27T01:01:00.000Z',
      refusal: { code: 'archimancy-eventlog-message-refused', message: 'rate 100XXlimit (edgeXv1)' },
    });

    const applied = await retryRefusedEventOutbox({
      sql: pgliteSql(engine),
      filter: { reasonContains: '100%_LIMIT (edge.v1)' },
      apply: true,
    });
    expect(applied.matched).toBe(1);
    expect(applied.requeuedIds).toEqual(['literal-hit']);
  });

  it('warns about earlier unmatched refusals and does not overcount unblockable downstream rows', async () => {
    await seedRow(engine, {
      id: 'earlier-perm',
      sequence: 1,
      partitionKey: 'stuck',
      createdAt: '2026-12-27T01:00:00.000Z',
      refusal: { code: 'archimancy-eventlog-message-refused', message: 'message.incoming_too_long' },
    });
    await seedRow(engine, {
      id: 'later-transient',
      sequence: 2,
      partitionKey: 'stuck',
      createdAt: '2026-12-27T02:00:00.000Z',
      refusal: { code: 'archimancy-eventlog-message-refused', message: 'actor.not_found' },
    });
    await seedRow(engine, {
      id: 'queued-behind-both',
      sequence: 3,
      partitionKey: 'stuck',
      createdAt: '2026-12-27T03:00:00.000Z',
    });

    const dryRun = await retryRefusedEventOutbox({
      sql: pgliteSql(engine),
      filter: { transientOnly: true },
    });
    expect(dryRun.matched).toBe(1);
    expect(dryRun.blockedDownstream).toBe(0);
    expect(dryRun.partitionsWithEarlierUnmatchedRefusal).toHaveLength(1);
    expect(dryRun.partitionsWithEarlierUnmatchedRefusal[0]).toMatchObject({
      partitionKey: 'stuck',
      earlierRefusalId: 'earlier-perm',
    });
  });

  it('skips unrecoverable pointer-only rows with missing stream rows and requeues only recoverable rows', async () => {
    await engine.exec(`
      CREATE TABLE archimancy_public_stream_events (
        id text NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (id, recorded_at)
      );
      INSERT INTO archimancy_public_stream_events (id, recorded_at)
      VALUES ('evt-stream-backed', '2026-12-27T01:00:00.000Z');
      INSERT INTO archimancy_event_outbox
        (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, created_at, refusal)
      VALUES
        ('evt-inline', 1, 's1', 'item.changed', '1', 'p-inline', '{}'::jsonb, '{}'::jsonb, '2026-12-27T01:00:00.000Z',
         '{"code":"archimancy-eventlog-message-refused","message":"namespace.not_found"}'::jsonb),
        ('evt-stream-backed', 2, 's2', 'item.changed', '1', 'p-stream', NULL, NULL, '2026-12-27T01:01:00.000Z',
         '{"code":"archimancy-eventlog-message-refused","message":"namespace.not_found"}'::jsonb),
        ('evt-missing-stream', 3, 's3', 'item.changed', '1', 'p-missing', NULL, NULL, '2026-12-27T01:02:00.000Z',
         '{"code":"archimancy-eventlog-message-refused","message":"namespace.not_found"}'::jsonb),
        ('evt-downstream-missing', 4, 's4', 'item.changed', '1', 'p-missing', '{}'::jsonb, '{}'::jsonb, '2026-12-27T01:03:00.000Z', NULL),
        ('evt-downstream-inline', 5, 's5', 'item.changed', '1', 'p-inline', '{}'::jsonb, '{}'::jsonb, '2026-12-27T01:04:00.000Z', NULL);
    `);

    const dryRun = await retryRefusedEventOutbox({
      sql: pgliteSql(engine),
      filter: { transientOnly: true },
    });
    expect(dryRun).toMatchObject({
      mode: 'dry-run',
      matched: 2,
      requeued: 0,
      remaining: 2,
      unrecoverableMissingStreamRow: 1,
      distinctPartitions: 2,
      blockedDownstream: 1,
      requeuedIds: [],
    });

    const applied = await retryRefusedEventOutbox({
      sql: pgliteSql(engine),
      filter: { transientOnly: true },
      apply: true,
    });
    expect(applied).toMatchObject({
      mode: 'apply',
      matched: 2,
      requeued: 2,
      remaining: 0,
      unrecoverableMissingStreamRow: 1,
      requeuedIds: ['evt-inline', 'evt-stream-backed'],
    });

    const stillRefusedIds = (
      await engine.query<{ id: string }>(
        'SELECT id FROM archimancy_event_outbox WHERE published_at IS NULL AND refusal IS NOT NULL ORDER BY id',
      )
    ).rows.map((row) => row.id);
    expect(stillRefusedIds).toEqual(['evt-missing-stream']);
  });

  it('handles absent archimancy_public_stream_events gracefully by treating NULL-envelope rows as unrecoverable', async () => {
    await engine.exec(`
      INSERT INTO archimancy_event_outbox
        (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, created_at, refusal)
      VALUES
        ('evt-inline-only', 1, 's1', 'item.changed', '1', 'p1', '{}'::jsonb, '{}'::jsonb, '2026-12-27T01:00:00.000Z',
         '{"code":"archimancy-eventlog-message-refused","message":"namespace.not_found"}'::jsonb),
        ('evt-null-no-table', 2, 's2', 'item.changed', '1', 'p2', NULL, NULL, '2026-12-27T01:01:00.000Z',
         '{"code":"archimancy-eventlog-message-refused","message":"namespace.not_found"}'::jsonb);
    `);

    const applied = await retryRefusedEventOutbox({
      sql: pgliteSql(engine),
      filter: { transientOnly: true },
      apply: true,
    });
    expect(applied).toMatchObject({
      mode: 'apply',
      matched: 1,
      requeued: 1,
      remaining: 0,
      unrecoverableMissingStreamRow: 1,
      requeuedIds: ['evt-inline-only'],
    });
  });

  it('rejects missing filters and out-of-range limits', async () => {
    expect(DEFAULT_OUTBOX_RETRY_REFUSED_LIMIT).toBe(100);
    expect(MAX_OUTBOX_RETRY_REFUSED_LIMIT).toBe(10_000);
    await expect(
      retryRefusedEventOutbox({ sql: pgliteSql(engine), filter: {} }),
    ).rejects.toThrow(/explicit filter/u);
    await expect(
      retryRefusedEventOutbox({ sql: pgliteSql(engine), filter: { reasonContains: '   ' } }),
    ).rejects.toThrow(/non-empty/u);
    await expect(
      retryRefusedEventOutbox({ sql: pgliteSql(engine), filter: { transientOnly: true }, limit: 0 }),
    ).rejects.toThrow(/between 1 and 10000/u);
    await expect(
      retryRefusedEventOutbox({ sql: pgliteSql(engine), filter: { transientOnly: true }, limit: 10_001 }),
    ).rejects.toThrow(/between 1 and 10000/u);
  });
});
