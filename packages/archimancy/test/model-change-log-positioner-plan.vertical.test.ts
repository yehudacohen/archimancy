import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applicationModelChangeLogMigrationStatements,
  applicationModelChangePositionBatch,
  positionApplicationModelChanges,
} from '../src/model-change-log.js';

let active: PGlite | undefined;

afterEach(async () => {
  await active?.close();
  active = undefined;
});

async function setupModelChangeSchema(db: PGlite): Promise<void> {
  await db.exec(`
    CREATE TABLE archimancy_model_change_commit_frontier (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      position bigint NOT NULL CHECK (position >= 0)
    );
    INSERT INTO archimancy_model_change_commit_frontier (singleton, position) VALUES (true, 0);
    CREATE TABLE archimancy_model_changes (
      sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      commit_position bigint,
      model text NOT NULL,
      operation text NOT NULL CHECK (operation IN ('insert', 'update', 'delete', 'invalidate', 'reset')),
      identity jsonb,
      revision text,
      context_digest text NOT NULL,
      changed_fields jsonb,
      recorded_at timestamptz NOT NULL,
      shared_copy boolean NOT NULL DEFAULT false
    );
    CREATE UNIQUE INDEX archimancy_model_changes_commit_position ON archimancy_model_changes (commit_position);
    CREATE INDEX archimancy_model_changes_model_commit_position ON archimancy_model_changes (model, commit_position);
    CREATE INDEX archimancy_model_changes_model_invalidation ON archimancy_model_changes (model, commit_position DESC)
      WHERE operation IN ('invalidate', 'reset') AND NOT shared_copy AND (identity IS NULL OR identity = 'null'::jsonb);
    CREATE INDEX archimancy_model_changes_commit_position_active ON archimancy_model_changes (commit_position, sequence)
      WHERE NOT shared_copy;
    CREATE INDEX archimancy_model_changes_recorded_at_commit ON archimancy_model_changes (recorded_at, commit_position);
  `);
  for (const statement of applicationModelChangeLogMigrationStatements()) {
    await db.exec(statement);
  }
}

async function explainPlan(db: PGlite, query: string): Promise<string> {
  const result = await db.query<Record<string, string>>(`EXPLAIN (ANALYZE, BUFFERS) ${query}`);
  return result.rows.map((row) => row['QUERY PLAN'] ?? '').join('\n');
}

describe('model change log positioner index and plan', () => {
  it('uses the pending partial index without sorting or scanning positioned rows across idle and backlog paths', async () => {
    const db = new PGlite();
    active = db;
    await setupModelChangeSchema(db);

    const positionedCount = 20_000;
    const pendingCount = applicationModelChangePositionBatch + 2_500;
    await db.exec(`
      INSERT INTO archimancy_model_changes (commit_position, model, operation, identity, context_digest, recorded_at, shared_copy)
      SELECT gs, 'Record', 'update', to_jsonb(gs::text), 'ctx', now(), false
      FROM generate_series(1, ${positionedCount}) AS gs;
      UPDATE archimancy_model_change_commit_frontier SET position = ${positionedCount} WHERE singleton;
      INSERT INTO archimancy_model_changes (model, operation, identity, context_digest, recorded_at, shared_copy)
      SELECT 'Record', 'update', to_jsonb((${positionedCount} + gs)::text), 'ctx', now(), false
      FROM generate_series(1, ${pendingCount}) AS gs;
    `);
    await db.exec('VACUUM ANALYZE archimancy_model_changes;');

    const pendingBatchPlan = await explainPlan(
      db,
      `SELECT sequence FROM archimancy_model_changes WHERE commit_position IS NULL ORDER BY sequence LIMIT ${applicationModelChangePositionBatch}`,
    );
    expect(pendingBatchPlan).toContain('archimancy_model_changes_pending_sequence');
    expect(pendingBatchPlan).not.toContain('Sort ');
    expect(pendingBatchPlan).not.toContain('archimancy_model_changes_pkey');
    expect(pendingBatchPlan).not.toContain('Seq Scan');

    const execute = async (text: string, parameters: readonly unknown[]) =>
      (await db.query<Record<string, unknown>>(text, [...parameters])).rows;

    const firstFrontier = await positionApplicationModelChanges(execute);
    expect(firstFrontier).toBe(positionedCount + applicationModelChangePositionBatch);

    const secondFrontier = await positionApplicationModelChanges(execute);
    expect(secondFrontier).toBe(positionedCount + pendingCount);

    const thirdFrontier = await positionApplicationModelChanges(execute);
    expect(thirdFrontier).toBe(positionedCount + pendingCount);

    const integrity = await db.query<{
      total: number;
      unpositioned: number;
      min_pos: string;
      max_pos: string;
      distinct_pos: number;
    }>(`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE commit_position IS NULL)::int AS unpositioned,
        min(commit_position)::text AS min_pos,
        max(commit_position)::text AS max_pos,
        count(DISTINCT commit_position)::int AS distinct_pos
      FROM archimancy_model_changes
    `);
    expect(integrity.rows[0]).toEqual({
      total: positionedCount + pendingCount,
      unpositioned: 0,
      min_pos: '1',
      max_pos: String(positionedCount + pendingCount),
      distinct_pos: positionedCount + pendingCount,
    });

    await db.exec('VACUUM ANALYZE archimancy_model_changes;');
    const idleCheckPlan = await explainPlan(
      db,
      'SELECT 1 FROM archimancy_model_changes WHERE commit_position IS NULL LIMIT 1',
    );
    expect(idleCheckPlan).toContain('archimancy_model_changes_pending_sequence');
    expect(idleCheckPlan).toContain('Index Only Scan');
    expect(idleCheckPlan).not.toContain('Seq Scan');
  }, 60_000);

  it('creates the partial index and default autovacuum settings idempotently per schema without overriding operators', async () => {
    const db = new PGlite();
    active = db;
    await db.exec('CREATE SCHEMA custom_schema; SET search_path = custom_schema;');
    await setupModelChangeSchema(db);
    // Running the migration statements a second time must be a safe no-op.
    for (const statement of applicationModelChangeLogMigrationStatements()) {
      await db.exec(statement);
    }

    const indexRow = await db.query<{ indexdef: string }>(`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'custom_schema' AND indexname = 'archimancy_model_changes_pending_sequence'
    `);
    expect(indexRow.rows[0]?.indexdef).toContain('(sequence)');
    expect(indexRow.rows[0]?.indexdef).toContain('WHERE (commit_position IS NULL)');

    const reloptsRow = await db.query<{ reloptions: string[] | null }>(`
      SELECT c.reloptions FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'custom_schema' AND c.relname = 'archimancy_model_changes'
    `);
    expect(reloptsRow.rows[0]?.reloptions).toEqual(
      expect.arrayContaining([
        'autovacuum_vacuum_scale_factor=0.01',
        'autovacuum_vacuum_threshold=50',
        'autovacuum_analyze_scale_factor=0.01',
      ]),
    );

    // Explicit operator tuning must be preserved across subsequent migrations.
    await db.exec('ALTER TABLE archimancy_model_changes SET (autovacuum_vacuum_scale_factor = 0.05);');
    for (const statement of applicationModelChangeLogMigrationStatements()) {
      await db.exec(statement);
    }
    const overriddenRow = await db.query<{ reloptions: string[] | null }>(`
      SELECT c.reloptions FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'custom_schema' AND c.relname = 'archimancy_model_changes'
    `);
    expect(overriddenRow.rows[0]?.reloptions).toContain('autovacuum_vacuum_scale_factor=0.05');
    expect(overriddenRow.rows[0]?.reloptions).not.toContain('autovacuum_vacuum_scale_factor=0.01');
  }, 30_000);

  it('self-heals a missing singleton frontier row in both positioner and migration statements', async () => {
    const db = new PGlite();
    active = db;
    await setupModelChangeSchema(db);
    const execute = async (text: string, parameters: readonly unknown[]) =>
      (await db.query<Record<string, unknown>>(text, [...parameters])).rows;

    // Seed positioned rows 1..3 and unpositioned pending rows, then remove the singleton row.
    await db.exec(`
      INSERT INTO archimancy_model_changes (commit_position, model, operation, identity, context_digest, recorded_at, shared_copy)
      SELECT gs, 'Record', 'insert', to_jsonb(gs::text), 'ctx', now(), false
      FROM generate_series(1, 3) AS gs;
      INSERT INTO archimancy_model_changes (model, operation, identity, context_digest, recorded_at, shared_copy)
      SELECT 'Record', 'insert', to_jsonb(gs::text), 'ctx', now(), false
      FROM generate_series(4, 5) AS gs;
      DELETE FROM archimancy_model_change_commit_frontier;
    `);

    const healedFrontier = await positionApplicationModelChanges(execute);
    expect(healedFrontier).toBe(5);

    const frontierRow = await db.query<{ singleton: boolean; position: string }>(
      'SELECT singleton, position::text FROM archimancy_model_change_commit_frontier',
    );
    expect(frontierRow.rows).toEqual([{ singleton: true, position: '5' }]);

    const positions = await db.query<{ commit_position: string }>(
      'SELECT commit_position::text FROM archimancy_model_changes ORDER BY sequence',
    );
    expect(positions.rows.map((row) => Number(row.commit_position))).toEqual([1, 2, 3, 4, 5]);

    // Deleting the singleton row again and re-running migrations restores (true, max(commit_position)).
    await db.exec('DELETE FROM archimancy_model_change_commit_frontier;');
    for (const statement of applicationModelChangeLogMigrationStatements()) {
      await db.exec(statement);
    }
    const migratedFrontierRow = await db.query<{ singleton: boolean; position: string }>(
      'SELECT singleton, position::text FROM archimancy_model_change_commit_frontier',
    );
    expect(migratedFrontierRow.rows).toEqual([{ singleton: true, position: '5' }]);

    // Invalid frontier errors keep the stable prefix and expose sanitized diagnostic metadata.
    await expect(positionApplicationModelChanges(async () => [{ frontier: null }])).rejects.toThrow(
      'archimancy-model-change-frontier-invalid: PostgreSQL returned an invalid model change frontier (rows=1, rawType=object, isNull=true).',
    );
    await expect(positionApplicationModelChanges(async () => [])).rejects.toThrow(
      'archimancy-model-change-frontier-invalid: PostgreSQL returned an invalid model change frontier (rows=0, rawType=undefined, isNull=false).',
    );
  }, 30_000);
});
