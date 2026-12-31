import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_OUTBOX_DISMISS_UNRECOVERABLE_LIMIT,
  dismissUnrecoverableEventOutbox,
  MAX_OUTBOX_DISMISS_UNRECOVERABLE_LIMIT,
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

async function createOutboxTables(engine: PGlite, options?: { readonly includeStreamTable?: boolean }): Promise<void> {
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
  `);
  if (options?.includeStreamTable !== false) {
    await engine.exec(`
      CREATE TABLE archimancy_public_stream_events (
        id text NOT NULL PRIMARY KEY,
        envelope jsonb NOT NULL,
        payload jsonb NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now()
      );
    `);
  }
}

async function seedOutboxRow(
  engine: PGlite,
  row: {
    readonly id: string;
    readonly sequence: number;
    readonly partitionKey: string;
    readonly createdAt: string;
    readonly envelope?: Record<string, unknown> | null;
    readonly publishedAt?: string | null;
    readonly refusal?: unknown;
  },
): Promise<void> {
  await engine.query(
    `INSERT INTO archimancy_event_outbox
      (id, sequence, scope, contract_name, contract_version, partition_key, envelope, payload, published_at, created_at, refusal)
     VALUES ($1, $2, $3, 'item.changed', '1', $4, $5::jsonb, $5::jsonb, $6, $7, $8::jsonb)`,
    [
      row.id,
      row.sequence,
      `scope:${row.id}`,
      row.partitionKey,
      row.envelope === undefined ? null : row.envelope === null ? null : JSON.stringify(row.envelope),
      row.publishedAt ?? null,
      row.createdAt,
      row.refusal === undefined || row.refusal === null ? null : JSON.stringify(row.refusal),
    ],
  );
}

describe('dismissUnrecoverableEventOutbox', () => {
  let engine: PGlite;

  beforeEach(async () => {
    engine = new PGlite();
  });

  afterEach(async () => {
    await engine.close();
  });

  it('fails closed without mutating when archimancy_public_stream_events is absent', async () => {
    await createOutboxTables(engine, { includeStreamTable: false });
    await seedOutboxRow(engine, {
      id: 'evt-pointer-missing-table',
      sequence: 1,
      partitionKey: 'p1',
      createdAt: '2026-01-01T00:00:00.000Z',
      envelope: null,
      refusal: {
        code: 'archimancy-eventlog-outbox-missing-stream-row',
        message: 'missing stream row',
      },
    });

    await expect(
      dismissUnrecoverableEventOutbox({ sql: pgliteSql(engine), apply: true }),
    ).rejects.toThrow(/archimancy_public_stream_events does not exist/u);

    const rows = await engine.query<{ published_at: string | null }>(
      'SELECT published_at FROM archimancy_event_outbox WHERE id = $1',
      ['evt-pointer-missing-table'],
    );
    expect(rows.rows[0]?.published_at).toBeNull();
  });

  it('dry-runs with zero mutations and dismisses only provably unrecoverable pointer-only refused rows', async () => {
    await createOutboxTables(engine);
    // Recoverable stream row present for evt-recoverable-pointer.
    await engine.query(
      `INSERT INTO archimancy_public_stream_events (id, envelope, payload, recorded_at)
       VALUES ('evt-recoverable-pointer', '{"id":"evt-recoverable-pointer"}'::jsonb, '{}'::jsonb, '2026-01-01T00:00:00.000Z')`,
    );

    await seedOutboxRow(engine, {
      id: 'evt-unrec-1',
      sequence: 1,
      partitionKey: 'p-alpha',
      createdAt: '2026-01-01T00:00:00.000Z',
      envelope: null,
      refusal: {
        code: 'archimancy-eventlog-outbox-missing-stream-row',
        message: 'Stream row compacted before relay.',
      },
    });
    await seedOutboxRow(engine, {
      id: 'evt-downstream-alpha',
      sequence: 2,
      partitionKey: 'p-alpha',
      createdAt: '2026-01-01T00:05:00.000Z',
      envelope: { id: 'evt-downstream-alpha' },
    });
    await seedOutboxRow(engine, {
      id: 'evt-unrec-2',
      sequence: 3,
      partitionKey: 'p-beta',
      createdAt: '2026-01-01T00:10:00.000Z',
      envelope: null,
      refusal: {
        code: 'archimancy-eventlog-outbox-missing-stream-row',
        message: 'Stream row compacted before relay.',
      },
    });
    await seedOutboxRow(engine, {
      id: 'evt-recoverable-pointer',
      sequence: 4,
      partitionKey: 'p-beta',
      createdAt: '2026-01-01T00:01:00.000Z',
      envelope: null,
      refusal: {
        code: 'archimancy-eventlog-message-refused',
        message: 'actor.not_found',
      },
    });
    await seedOutboxRow(engine, {
      id: 'evt-downstream-beta',
      sequence: 5,
      partitionKey: 'p-beta',
      createdAt: '2026-01-01T00:15:00.000Z',
      envelope: { id: 'evt-downstream-beta' },
    });
    await seedOutboxRow(engine, {
      id: 'evt-inline-refused',
      sequence: 6,
      partitionKey: 'p-gamma',
      createdAt: '2026-01-01T00:02:00.000Z',
      envelope: { id: 'evt-inline-refused' },
      refusal: {
        code: 'archimancy-eventlog-message-refused',
        message: 'validation.failed',
      },
    });
    await seedOutboxRow(engine, {
      id: 'evt-healthy-pointer',
      sequence: 7,
      partitionKey: 'p-delta',
      createdAt: '2026-01-01T00:03:00.000Z',
      envelope: null,
      refusal: null,
    });
    await seedOutboxRow(engine, {
      id: 'evt-already-published',
      sequence: 8,
      partitionKey: 'p-delta',
      createdAt: '2026-01-01T00:04:00.000Z',
      publishedAt: '2026-01-01T00:04:05.000Z',
      envelope: null,
      refusal: {
        code: 'archimancy-eventlog-outbox-missing-stream-row',
        message: 'Already settled.',
      },
    });

    const dryRun = await dismissUnrecoverableEventOutbox({ sql: pgliteSql(engine) });
    expect(dryRun).toMatchObject({
      mode: 'dry-run',
      dryRun: true,
      candidateCount: 2,
      dismissedCount: 0,
      remaining: 2,
      skippedRecoverable: 2,
      distinctPartitions: 2,
      unblockedDownstream: 0,
      dismissedByPartition: {},
      dismissedIds: [],
      sampleRefusals: [
        {
          code: 'archimancy-eventlog-outbox-missing-stream-row',
          message: 'Stream row compacted before relay.',
          count: 2,
        },
      ],
    });

    // Dry-run mutated zero rows.
    const untouched = await engine.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM archimancy_event_outbox WHERE id IN ('evt-unrec-1', 'evt-unrec-2') AND published_at IS NULL",
    );
    expect(untouched.rows[0]?.count).toBe('2');

    const applied = await dismissUnrecoverableEventOutbox({
      sql: pgliteSql(engine),
      apply: true,
      reason: 'compacted stream retention cleanup',
    });
    expect(applied).toMatchObject({
      mode: 'apply',
      dryRun: false,
      candidateCount: 2,
      dismissedCount: 2,
      remaining: 0,
      skippedRecoverable: 2,
      distinctPartitions: 2,
      // p-alpha downstream row is unblocked; p-beta downstream row stays behind evt-recoverable-pointer.
      unblockedDownstream: 1,
      dismissedByPartition: { 'p-alpha': 1, 'p-beta': 1 },
      dismissedIds: ['evt-unrec-1', 'evt-unrec-2'],
    });

    const afterRows = await engine.query<{
      id: string;
      published_at: string | null;
      created_at: string;
      refusal: Record<string, unknown> | null;
    }>(
      `SELECT id, published_at::text AS published_at, created_at::text AS created_at, refusal
       FROM archimancy_event_outbox ORDER BY sequence ASC`,
    );
    const byId = new Map(afterRows.rows.map((row) => [row.id, row]));

    for (const dismissedId of ['evt-unrec-1', 'evt-unrec-2']) {
      const row = byId.get(dismissedId);
      expect(row?.published_at).toBe(row?.created_at);
      expect(row?.refusal).toMatchObject({
        code: 'archimancy-eventlog-outbox-missing-stream-row',
        message: 'Stream row compacted before relay.',
        dismissed: true,
        dismissedReason: 'compacted stream retention cleanup',
      });
      expect(typeof row?.refusal?.dismissedAt).toBe('string');
    }

    // Recoverable refused, inline refused, and healthy rows stay untouched.
    expect(byId.get('evt-recoverable-pointer')?.published_at).toBeNull();
    expect(byId.get('evt-inline-refused')?.published_at).toBeNull();
    expect(byId.get('evt-healthy-pointer')?.published_at).toBeNull();
    expect(byId.get('evt-downstream-alpha')?.published_at).toBeNull();
    expect(byId.get('evt-downstream-beta')?.published_at).toBeNull();

    // retry-refused no longer sees dismissed rows as unrecoverableMissingStreamRow.
    const retryAfter = await retryRefusedEventOutbox({
      sql: pgliteSql(engine),
      filter: { transientOnly: true },
    });
    expect(retryAfter.unrecoverableMissingStreamRow).toBe(0);
    expect(retryAfter.matched).toBe(1);
  });

  it('respects limit, partitionKey, reasonContains, non-object refusal preservation, and validation', async () => {
    await createOutboxTables(engine);
    await seedOutboxRow(engine, {
      id: 'evt-a',
      sequence: 1,
      partitionKey: 'p1',
      createdAt: '2026-01-01T00:00:00.000Z',
      envelope: null,
      refusal: 'legacy-non-object-refusal',
    });
    await seedOutboxRow(engine, {
      id: 'evt-b',
      sequence: 2,
      partitionKey: 'p1',
      createdAt: '2026-01-01T00:01:00.000Z',
      envelope: null,
      refusal: { code: 'missing', message: 'Compacted Alpha' },
    });
    await seedOutboxRow(engine, {
      id: 'evt-c',
      sequence: 3,
      partitionKey: 'p2',
      createdAt: '2026-01-01T00:02:00.000Z',
      envelope: null,
      refusal: { code: 'missing', message: 'Compacted Alpha' },
    });

    const filtered = await dismissUnrecoverableEventOutbox({
      sql: pgliteSql(engine),
      filter: { partitionKey: 'p1', reasonContains: 'compacted alpha' },
      limit: 1,
      apply: true,
    });
    expect(filtered.dismissedIds).toEqual(['evt-b']);
    expect(filtered.remaining).toBe(0);

    const legacy = await dismissUnrecoverableEventOutbox({
      sql: pgliteSql(engine),
      filter: { partitionKey: 'p1' },
      apply: true,
    });
    expect(legacy.dismissedIds).toEqual(['evt-a']);
    const legacyRow = await engine.query<{ refusal: Record<string, unknown> }>(
      "SELECT refusal FROM archimancy_event_outbox WHERE id = 'evt-a'",
    );
    expect(legacyRow.rows[0]?.refusal).toMatchObject({
      originalRefusal: 'legacy-non-object-refusal',
      dismissed: true,
    });

    expect(DEFAULT_OUTBOX_DISMISS_UNRECOVERABLE_LIMIT).toBe(100);
    expect(MAX_OUTBOX_DISMISS_UNRECOVERABLE_LIMIT).toBe(10_000);
    await expect(
      dismissUnrecoverableEventOutbox({ sql: pgliteSql(engine), reason: '   ' }),
    ).rejects.toThrow(/--reason/u);
    await expect(
      dismissUnrecoverableEventOutbox({ sql: pgliteSql(engine), filter: { reasonContains: ' ' } }),
    ).rejects.toThrow(/--reason-contains/u);
    await expect(
      dismissUnrecoverableEventOutbox({ sql: pgliteSql(engine), filter: { partitionKey: ' ' } }),
    ).rejects.toThrow(/--partition-key/u);
    await expect(
      dismissUnrecoverableEventOutbox({ sql: pgliteSql(engine), limit: 0 }),
    ).rejects.toThrow(/limit/u);
    await expect(
      dismissUnrecoverableEventOutbox({ sql: pgliteSql(engine), limit: 10_001 }),
    ).rejects.toThrow(/limit/u);
  });

  it('unblocks old partitioned outbox retention immediately after dismissing unrecoverable rows', async () => {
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
      ) PARTITION BY RANGE (created_at);
      CREATE TABLE archimancy_event_outbox_p20260101 PARTITION OF archimancy_event_outbox
        FOR VALUES FROM ('2026-01-01T00:00:00.000Z') TO ('2026-01-02T00:00:00.000Z');
      CREATE TABLE archimancy_public_stream_events (
        id text NOT NULL PRIMARY KEY,
        envelope jsonb NOT NULL,
        payload jsonb NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    await seedOutboxRow(engine, {
      id: 'evt-old-unrec',
      sequence: 1,
      partitionKey: 'p-old',
      createdAt: '2026-01-01T12:00:00.000Z',
      envelope: null,
      refusal: {
        code: 'archimancy-eventlog-outbox-missing-stream-row',
        message: 'Stream row already compacted.',
      },
    });

    const retentionCutoff = '2026-02-01T00:00:00.000Z';
    const before = await engine.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM archimancy_event_outbox_p20260101 WHERE published_at IS NULL OR published_at >= $1::timestamptz',
      [retentionCutoff],
    );
    expect(before.rows[0]?.count).toBe('1');

    const result = await dismissUnrecoverableEventOutbox({
      sql: pgliteSql(engine),
      apply: true,
    });
    expect(result.dismissedIds).toEqual(['evt-old-unrec']);

    // Uses the exact predicate from archimancy_maintain_command_bookkeeping.
    const after = await engine.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM archimancy_event_outbox_p20260101 WHERE published_at IS NULL OR published_at >= $1::timestamptz',
      [retentionCutoff],
    );
    expect(after.rows[0]?.count).toBe('0');
  });

  it('opt-in includeHeldOrphans leaves default unchanged, dry-runs safely, and dismisses only held pointer orphans', async () => {
    await createOutboxTables(engine);
    await engine.query(
      "INSERT INTO archimancy_public_stream_events (id, envelope, payload) VALUES ($1, '{\"id\":\"evt-held-live-stream\"}'::jsonb, '{}'::jsonb)",
      ['evt-held-live-stream'],
    );
    // Held pointer orphan (refusal IS NULL, envelope IS NULL, stream row missing)
    await seedOutboxRow(engine, {
      id: 'evt-held-orphan',
      sequence: 1,
      partitionKey: 'p-held',
      createdAt: '2026-01-01T00:00:00.000Z',
      envelope: null,
      refusal: null,
    });
    // Held inline row (refusal IS NULL, envelope IS NOT NULL) -> MUST NOT be dismissed
    await seedOutboxRow(engine, {
      id: 'evt-held-inline',
      sequence: 2,
      partitionKey: 'p-held',
      createdAt: '2026-01-01T00:01:00.000Z',
      envelope: { id: 'evt-held-inline', payload: { ok: true } },
      refusal: null,
    });
    // Held pointer row whose stream row still exists -> MUST NOT be dismissed
    await seedOutboxRow(engine, {
      id: 'evt-held-live-stream',
      sequence: 3,
      partitionKey: 'p-held',
      createdAt: '2026-01-01T00:02:00.000Z',
      envelope: null,
      refusal: null,
    });
    // Refused unrecoverable row -> dismissed in both modes
    await seedOutboxRow(engine, {
      id: 'evt-refused-orphan',
      sequence: 4,
      partitionKey: 'p-refused',
      createdAt: '2026-01-01T00:03:00.000Z',
      envelope: null,
      refusal: { code: 'archimancy-eventlog-outbox-missing-stream-row', message: 'missing' },
    });

    // Reject combining includeHeldOrphans with reasonContains.
    await expect(
      dismissUnrecoverableEventOutbox({
        sql: pgliteSql(engine),
        includeHeldOrphans: true,
        filter: { reasonContains: 'missing' },
      }),
    ).rejects.toThrow(/cannot be combined with --reason-contains/u);

    // 1. Default (includeHeldOrphans omitted): leaves held pointer orphan untouched.
    const defaultDryRun = await dismissUnrecoverableEventOutbox({ sql: pgliteSql(engine) });
    expect(defaultDryRun.candidateCount).toBe(1);

    // 2. Opt-in dry-run: sees both refused orphan and held orphan without mutating.
    const optInDryRun = await dismissUnrecoverableEventOutbox({
      sql: pgliteSql(engine),
      includeHeldOrphans: true,
    });
    expect(optInDryRun.candidateCount).toBe(2);
    expect(optInDryRun.dismissedCount).toBe(0);
    expect(optInDryRun.skippedRecoverable).toBe(2);
    expect(optInDryRun.sampleRefusals.some((entry) => entry.code === 'held-orphan-missing-stream-row' && entry.count === 1)).toBe(true);

    const beforeApply = await engine.query<{ id: string; published_at: string | null }>(
      'SELECT id, published_at FROM archimancy_event_outbox ORDER BY id',
    );
    expect(beforeApply.rows.every((row) => row.published_at === null)).toBe(true);

    // 3. Opt-in apply: settles ONLY evt-held-orphan and evt-refused-orphan with published_at = created_at.
    const applied = await dismissUnrecoverableEventOutbox({
      sql: pgliteSql(engine),
      includeHeldOrphans: true,
      apply: true,
      reason: 'operator cleanup',
    });
    expect(applied.dismissedIds).toEqual(['evt-held-orphan', 'evt-refused-orphan']);
    expect(applied.remaining).toBe(0);
    expect(applied.skippedRecoverable).toBe(2);

    const rows = await engine.query<{ id: string; published_at: string | null; created_at: string; refusal: Record<string, unknown> | null }>(
      'SELECT id, published_at::text, created_at::text, refusal FROM archimancy_event_outbox ORDER BY id',
    );
    const byId = new Map(rows.rows.map((row) => [row.id, row]));
    expect(byId.get('evt-held-orphan')?.published_at).toBe(byId.get('evt-held-orphan')?.created_at);
    expect(byId.get('evt-held-orphan')?.refusal).toMatchObject({
      code: 'archimancy-eventlog-outbox-missing-stream-row',
      heldOrphan: true,
      dismissed: true,
      dismissedReason: 'operator cleanup',
    });
    expect(byId.get('evt-refused-orphan')?.published_at).toBe(byId.get('evt-refused-orphan')?.created_at);
    expect(byId.get('evt-held-inline')?.published_at).toBeNull();
    expect(byId.get('evt-held-live-stream')?.published_at).toBeNull();
  });
});
