import { PGlite, type Transaction } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compactPostgresModelChangesToFrontier } from '../src/postgres-outbox-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import {
  createPostgresApplicationSearchRuntime,
  postgresApplicationSearchMigrationSql,
  pruneRetiredPostgresSearchIndexes,
} from '../src/search-runtime-postgres.js';
import type { ApplicationSearchChangePage } from '../src/index.js';

interface NeutralSearchDoc {
  readonly id: string;
  readonly title: string;
}

function postgresAdapter(engine: PGlite): ApplicationPostgresSql {
  const txAdapter = (db: PGlite | Transaction): ApplicationPostgresTransactionSql => ({
    async unsafe(query, parameters) {
      if (query.includes('pg_advisory_xact_lock(')) return [];
      const result = await db.query<Record<string, unknown>>(query, [...(parameters ?? [])]);
      return result.rows;
    },
    json: value => JSON.stringify(value),
  });
  return {
    ...txAdapter(engine),
    begin: operation => engine.transaction(transaction => operation(txAdapter(transaction))),
    end: async () => undefined,
  };
}

describe('PostgreSQL search retention floor advancement and retired index GC', () => {
  let engine: PGlite;
  let sql: ApplicationPostgresSql;

  beforeEach(async () => {
    engine = new PGlite();
    sql = postgresAdapter(engine);
    await engine.exec(`
      CREATE TABLE archimancy_model_change_commit_frontier (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
        position bigint NOT NULL DEFAULT 0 CHECK (position >= 0)
      );
      INSERT INTO archimancy_model_change_commit_frontier (singleton, position) VALUES (true, 0);
      CREATE TABLE archimancy_model_changes (
        sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        commit_position bigint,
        model text NOT NULL,
        operation text NOT NULL,
        identity jsonb,
        revision text,
        context_digest text NOT NULL,
        changed_fields jsonb,
        recorded_at timestamptz NOT NULL,
        shared_copy boolean NOT NULL DEFAULT false
      );
    `);
    for (const statement of postgresApplicationSearchMigrationSql('neutral_search')) {
      await engine.exec(statement);
    }
  });

  afterEach(async () => {
    await engine.close();
  });

  it('advances search index retention_floor monotonically once archimancy_model_changes compacts old rows', async () => {
    const baseTime = Date.parse('2026-12-16T12:00:00.000Z');
    const oldRecordedAt = new Date(baseTime - 4 * 3_600 * 1_000).toISOString();
    const recentRecordedAt = new Date(baseTime - 10 * 60 * 1_000).toISOString();

    for (let position = 1; position <= 10; position += 1) {
      const recordedAt = position <= 5 ? oldRecordedAt : recentRecordedAt;
      await engine.query(
        `INSERT INTO archimancy_model_changes
          (commit_position, model, operation, identity, revision, context_digest, changed_fields, recorded_at, shared_copy)
         VALUES ($1, 'NeutralItem', 'update', $2::jsonb, $3, 'ctx-1', '["title"]'::jsonb, $4::timestamptz, false)`,
        [position, JSON.stringify(`item-${position}`), `rev-${position}`, recordedAt],
      );
    }
    await engine.query('UPDATE archimancy_model_change_commit_frontier SET position = 10 WHERE singleton = true');

    const readPageFromLog = async (afterCommitPosition: number, limit: number): Promise<ApplicationSearchChangePage> => {
      const floorRow = await engine.query<{ floor: string | null }>('SELECT min(commit_position)::text AS floor FROM archimancy_model_changes');
      const highRow = await engine.query<{ pos: string }>('SELECT position::text AS pos FROM archimancy_model_change_commit_frontier WHERE singleton = true');
      const highWatermark = Number(highRow.rows[0]?.pos ?? 0);
      const retentionFloor = floorRow.rows[0]?.floor ? Number(floorRow.rows[0].floor) : highWatermark + 1;
      const rows = await engine.query<{
        commit_position: string;
        identity: unknown;
        revision: string;
        recorded_at: string;
      }>(
        `SELECT commit_position::text, identity, revision, recorded_at::text
         FROM archimancy_model_changes
         WHERE commit_position > $1
         ORDER BY commit_position ASC
         LIMIT $2`,
        [afterCommitPosition, limit],
      );
      return {
        items: rows.rows.map(row => ({
          id: `chg-${row.commit_position}`,
          sourceModel: 'NeutralItem',
          sourceIdentity: String(row.identity),
          operation: 'update' as const,
          commitPosition: Number(row.commit_position),
          transactionId: `tx-${row.commit_position}`,
          schemaRevision: row.revision,
          recordedAt: new Date(row.recorded_at).toISOString(),
        })),
        retentionFloor,
        highWatermark,
        exhausted: rows.rows.length < limit,
      };
    };

    const runtime = await createPostgresApplicationSearchRuntime<NeutralSearchDoc>({
      logicalIndex: 'neutral-items-search',
      indexRevision: 'rev-active-1',
      sql,
      schema: 'neutral_search',
      cursorSecret: 'neutral-cursor-secret-0123456789abcdef',
      fields: {
        id: { kind: 'filter', valueType: 'string' },
        title: { kind: 'text', valueType: 'string' },
      },
      fanOutCeiling: 100,
      changes: { read: readPageFromLog },
      hydration: {
        affectedRoots: async (change) => ({ identities: [change.sourceIdentity], complete: true }),
        hydrate: async (identities) => identities.map(id => ({
          id,
          document: { id, title: `Title for ${id}` },
          sourceProjectionRevision: 'rev-1',
        })),
      },
      snapshot: {
        open: async () => ({ frontier: 10, snapshotId: 'snap-1' }),
        read: async () => ({ items: [], exhausted: true }),
        close: async () => undefined,
      },
    });

    await runtime.synchronize({ batchSize: 100 });
    expect(runtime.state()).toMatchObject({
      checkpoint: 10,
      retentionFloor: 1,
      state: 'current',
    });

    // Compact rows older than 2 hours (positions 1..5); min(commit_position) advances from 1 -> 6.
    const compacted = await compactPostgresModelChangesToFrontier({
      sql,
      safeBeforeCommitPosition: 10,
      retentionSeconds: 2 * 3_600,
      now: new Date(baseTime).toISOString(),
    });
    expect(compacted.deleted).toBe(5);

    // Next synchronize observes the compacted floor and advances retention_floor monotonically.
    await runtime.synchronize({ batchSize: 100 });
    expect(runtime.state()).toMatchObject({
      checkpoint: 10,
      retentionFloor: 6,
      state: 'current',
    });
    const stored = await engine.query<{ retention_floor: string; source_high_watermark: string }>(
      "SELECT retention_floor::text, source_high_watermark::text FROM neutral_search.archimancy_search_indexes WHERE logical_index = 'neutral-items-search'",
    );
    expect(stored.rows).toEqual([{ retention_floor: '6', source_high_watermark: '10' }]);
  });

  it('prunes undeclared and superseded search indexes in bounded batches while protecting declared and grace-window indexes', async () => {
    const nowIso = '2026-12-16T18:00:00.000Z';
    const staleAt = '2026-12-16T15:00:00.000Z'; // 3h old (> 1h grace)
    const freshAt = '2026-12-16T17:45:00.000Z'; // 15m old (< 1h grace)

    const seedIndex = async (
      logicalIndex: string,
      indexRevision: string,
      updatedAt: string,
      docCount: number,
    ) => {
      await engine.query(
        `INSERT INTO neutral_search.archimancy_search_indexes
          (logical_index, index_revision, active_generation, state, retention_floor, source_high_watermark, updated_at)
         VALUES ($1, $2, 'gen-1', 'current', 1, 100, $3::timestamptz)`,
        [logicalIndex, indexRevision, updatedAt],
      );
      await engine.query(
        `INSERT INTO neutral_search.archimancy_search_generations
          (logical_index, index_revision, generation, checkpoint)
         VALUES ($1, $2, 'gen-1', 100)`,
        [logicalIndex, indexRevision],
      );
      for (let i = 1; i <= docCount; i += 1) {
        await engine.query(
          `INSERT INTO neutral_search.archimancy_search_documents
            (logical_index, index_revision, generation, document_id, document, source_projection_revision, search_text)
           VALUES ($1, $2, 'gen-1', $3, $4::jsonb, 'rev-1', 'sample text')`,
          [logicalIndex, indexRevision, `doc-${i}`, JSON.stringify({ id: `doc-${i}` })],
        );
        await engine.query(
          `INSERT INTO neutral_search.archimancy_search_applied_changes
            (logical_index, index_revision, generation, commit_position, change_id)
           VALUES ($1, $2, 'gen-1', $3, $4)`,
          [logicalIndex, indexRevision, i, `chg-${i}`],
        );
      }
    };

    // 1. Declared active index (must NEVER be touched even if updated_at is old)
    await seedIndex('active-catalog', 'rev-current', staleAt, 4);
    // 2. Superseded old revision of declared logical index (stale -> must be pruned)
    await seedIndex('active-catalog', 'rev-old', staleAt, 3);
    // 3. Completely removed undeclared index (stale -> must be pruned across bounded batches)
    await seedIndex('retired-events', 'rev-removed', staleAt, 7);
    // 4. Fresh undeclared index inside rolling-deploy grace window (must NOT be touched yet)
    await seedIndex('rolling-temp', 'rev-rolling', freshAt, 2);

    const declaredIndexes = [{ logicalIndex: 'active-catalog', indexRevision: 'rev-current' }] as const;

    // First bounded pass (batchSize=2, maxBatches=3): makes strictly bounded progress without finishing everything.
    const pass1 = await pruneRetiredPostgresSearchIndexes({
      sql,
      schema: 'neutral_search',
      declaredIndexes,
      graceSeconds: 3_600,
      batchSize: 2,
      maxBatches: 3,
      now: nowIso,
    });
    expect(pass1.exhausted).toBe(false);
    expect(pass1.deletedAppliedChanges + pass1.deletedDocuments).toBeGreaterThan(0);

    // Subsequent bounded passes drain both stale retired indexes cleanly.
    let finalPass = pass1;
    for (let tick = 0; tick < 10 && !finalPass.exhausted; tick += 1) {
      finalPass = await pruneRetiredPostgresSearchIndexes({
        sql,
        schema: 'neutral_search',
        declaredIndexes,
        graceSeconds: 3_600,
        batchSize: 4,
        maxBatches: 10,
        now: nowIso,
      });
    }
    expect(finalPass.exhausted).toBe(true);

    // Verify ONLY the declared index and the grace-window rolling index remain.
    const remainingIndexes = await engine.query<{ logical_index: string; index_revision: string }>(
      'SELECT logical_index, index_revision FROM neutral_search.archimancy_search_indexes ORDER BY logical_index, index_revision',
    );
    expect(remainingIndexes.rows).toEqual([
      { logical_index: 'active-catalog', index_revision: 'rev-current' },
      { logical_index: 'rolling-temp', index_revision: 'rev-rolling' },
    ]);
    const remainingDocs = await engine.query<{ logical_index: string; count: string }>(
      'SELECT logical_index, count(*)::text AS count FROM neutral_search.archimancy_search_documents GROUP BY logical_index ORDER BY logical_index',
    );
    expect(remainingDocs.rows).toEqual([
      { logical_index: 'active-catalog', count: '4' },
      { logical_index: 'rolling-temp', count: '2' },
    ]);

    // Verify 42501 permission denied is handled cleanly without throwing.
    const deniedSql: ApplicationPostgresSql = {
      async unsafe() {
        throw Object.assign(new Error('permission denied for table archimancy_search_indexes'), { code: '42501' });
      },
      json: value => JSON.stringify(value),
      begin: async () => {
        throw Object.assign(new Error('permission denied'), { code: '42501' });
      },
      end: async () => undefined,
    };
    await expect(pruneRetiredPostgresSearchIndexes({
      sql: deniedSql,
      schema: 'neutral_search',
      declaredIndexes,
      now: nowIso,
    })).resolves.toEqual({
      retiredIndexes: [],
      deletedDocuments: 0,
      deletedAppliedChanges: 0,
      deletedGenerations: 0,
      deletedIndexRows: 0,
      exhausted: true,
    });
  });
});
