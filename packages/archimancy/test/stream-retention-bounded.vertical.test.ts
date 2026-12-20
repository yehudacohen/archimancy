// typecast-file-boundary: PGlite and the recording double bridge raw rows into the ApplicationPostgresSql runtime contract.
import { PGlite } from '@electric-sql/pglite';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, test, vi } from 'vitest';
import {
  app,
  applicationRelationalFrameworkMigrationSql,
  createPostgresApplicationStream,
  enforcePostgresApplicationStreamRetention,
  event,
} from '../src/index.js';
import { applicationModelMigrationSql } from '../src/application-models.js';
import { type } from '../src/dsl.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

function recordingPglite(engine: PGlite, statements: string[]): ApplicationPostgresSql {
  const unsafe = async (query: string, parameters: readonly unknown[] = []) => {
    statements.push(query);
    return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
  };
  const transaction: ApplicationPostgresTransactionSql = { unsafe, json: (value: unknown) => JSON.stringify(value) };
  return {
    unsafe,
    async begin<TResult>(operation: (transaction: ApplicationPostgresTransactionSql) => Promise<TResult>) {
      await engine.exec('BEGIN');
      try {
        const result = await operation(transaction);
        await engine.exec('COMMIT');
        return result;
      } catch (error) {
        await engine.exec('ROLLBACK');
        throw error;
      }
    },
    json: (value: unknown) => JSON.stringify(value),
    async end() {},
  } as unknown as ApplicationPostgresSql;
}

async function neutralStreamDatabase(retention: { readonly maxAgeSeconds: number; readonly maxMessages?: number }) {
  const engine = new PGlite();
  const items = pgTable('neutral_retention_items', { id: text('id').primaryKey() });
  const application = app('neutral-stream-retention');
  const database = application.database.postgres('main', { schema: { items } });
  const Item = application.model(items, { name: 'RetentionItem', database });
  await engine.exec('CREATE TABLE neutral_retention_items (id text PRIMARY KEY);');
  await engine.exec(applicationRelationalFrameworkMigrationSql(database, [Item]));
  await engine.exec(applicationModelMigrationSql({
    name: 'RetentionItem',
    tableName: 'neutral_retention_items',
    provider: 'postgres',
    database: 'main',
    clusterName: 'main',
    secretName: 'main-app',
    secretKey: 'uri',
    connectionEnvName: 'ARCHIMANCY_DB_MAIN_URL',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
  }));
  const stream = application.stream(event('neutral.retained.v1', { payload: type({ n: 'number' }) }), {
    database,
    retention,
    partitionBy: () => 'p',
    authorize: async () => true,
  });
  return { engine, stream };
}

async function appendRows(engine: PGlite, count: number, recordedAt: string): Promise<void> {
  await engine.exec(`INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at)
SELECT 'event-' || g || '-' || md5('${recordedAt}'), 'neutral.retained', 'v1', 'p',
  jsonb_build_object('id', 'event-' || g, 'contract', jsonb_build_object('name', 'neutral.retained', 'version', 'v1')),
  jsonb_build_object('n', g), NULL, '${recordedAt}'::timestamptz
FROM generate_series(1, ${count}) AS g;`);
}

async function retainedCount(engine: PGlite): Promise<number> {
  return Number((await engine.query<{ count: number }>("SELECT count(*)::int AS count FROM archimancy_public_stream_events WHERE contract_name = 'neutral.retained'")).rows[0]?.count);
}

describe('Bounded public stream retention', () => {
  test('trims while a producer holds the stream commit scope, under its own single-runner key', async () => {
    const application = app('neutral-stream-retention-lock');
    const database = application.database.postgres('main', { schema: {} });
    const stream = application.stream(event('neutral.locked.v1', { payload: type({ n: 'number' }) }), {
      database,
      retention: { maxAgeSeconds: 60 },
      partitionBy: () => 'p',
      authorize: async () => true,
    });
    // A producer mid-append holds the commit scope exclusively; every other try-lock succeeds.
    const unsafe = vi.fn(async (query: string, parameters: readonly unknown[] = []) => {
      if (query.includes('pg_try_advisory_xact_lock')) {
        return [{ acquired: !String(parameters[0]).includes('public-stream-commit') }];
      }
      return query.includes('DELETE FROM archimancy_public_stream_events') ? [{ id: 'old-1' }, { id: 'old-2' }] : [];
    });
    const sql = { unsafe, begin: (handler: (transaction: { unsafe: typeof unsafe }) => unknown) => handler({ unsafe }) } as never;

    await expect(enforcePostgresApplicationStreamRetention({ stream, sql, now: new Date('2026-12-12T00:00:00.000Z') })).resolves.toEqual({ deleted: 2 });
    const locks = unsafe.mock.calls.filter(([query]) => String(query).includes('advisory')).map(([query, parameters]) => [query, parameters]);
    expect(locks).toEqual([['SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', ['archimancy:public-stream-retention:v1:neutral.locked:v1']]]);
  });

  test('deletes at most one batch per call and drains a backlog over later calls', async () => {
    const { engine, stream } = await neutralStreamDatabase({ maxAgeSeconds: 3_600 });
    try {
      await appendRows(engine, 2_500, '2026-12-01T00:00:00.000Z');
      await appendRows(engine, 10, '2026-12-12T00:00:00.000Z');
      const statements: string[] = [];
      const sql = recordingPglite(engine, statements);
      const now = new Date('2026-12-12T00:00:05.000Z');

      await expect(enforcePostgresApplicationStreamRetention({ stream, sql, now, batchSize: 1_000 })).resolves.toEqual({ deleted: 1_000 });
      expect(await retainedCount(engine)).toBe(1_510);
      await expect(enforcePostgresApplicationStreamRetention({ stream, sql, now, batchSize: 1_000 })).resolves.toEqual({ deleted: 1_000 });
      await expect(enforcePostgresApplicationStreamRetention({ stream, sql, now, batchSize: 1_000 })).resolves.toEqual({ deleted: 500 });
      await expect(enforcePostgresApplicationStreamRetention({ stream, sql, now, batchSize: 1_000 })).resolves.toEqual({ deleted: 0 });
      expect(await retainedCount(engine)).toBe(10);
    } finally {
      await engine.close();
    }
  });

  test('decides from two index seeks that a stream under its message cap has nothing to trim', async () => {
    const { engine, stream } = await neutralStreamDatabase({ maxAgeSeconds: 3_600, maxMessages: 10_000_000 });
    try {
      await appendRows(engine, 5_000, '2026-12-12T00:00:00.000Z');
      const statements: string[] = [];
      const sql = recordingPglite(engine, statements);

      await expect(enforcePostgresApplicationStreamRetention({ stream, sql, now: new Date('2026-12-12T00:00:05.000Z') })).resolves.toEqual({ deleted: 0 });
      // Counting back from the newest row is the work that scaled with the stream; a stream under its cap never pays it.
      expect(statements.filter((statement) => /OFFSET/i.test(statement))).toEqual([]);
      expect(await retainedCount(engine)).toBe(5_000);
    } finally {
      await engine.close();
    }
  });

  test('trims a stream over its message cap to the cap, one batch per call', async () => {
    const { engine, stream } = await neutralStreamDatabase({ maxAgeSeconds: 3_600, maxMessages: 1_200 });
    try {
      await appendRows(engine, 3_000, '2026-12-12T00:00:00.000Z');
      const sql = recordingPglite(engine, []);
      const now = new Date('2026-12-12T00:00:05.000Z');

      await expect(enforcePostgresApplicationStreamRetention({ stream, sql, now, batchSize: 1_000 })).resolves.toEqual({ deleted: 1_000 });
      await expect(enforcePostgresApplicationStreamRetention({ stream, sql, now, batchSize: 1_000 })).resolves.toEqual({ deleted: 800 });
      await expect(enforcePostgresApplicationStreamRetention({ stream, sql, now, batchSize: 1_000 })).resolves.toEqual({ deleted: 0 });
      expect(await retainedCount(engine)).toBe(1_200);
      // The floor names the newest deleted row, so a reader behind it sees the gap.
      const floor = (await engine.query<{ deleted_through: string }>("SELECT deleted_through::text FROM archimancy_public_stream_retention_floors WHERE contract_name = 'neutral.retained' AND context_digest = ''")).rows[0]?.deleted_through;
      const oldest = (await engine.query<{ sequence: string }>("SELECT min(sequence)::text AS sequence FROM archimancy_public_stream_events WHERE contract_name = 'neutral.retained'")).rows[0]?.sequence;
      expect(BigInt(String(floor)) + 1n).toBe(BigInt(String(oldest)));
    } finally {
      await engine.close();
    }
  });

  test('reads a replay page and its retention floor in one statement', async () => {
    const { engine, stream } = await neutralStreamDatabase({ maxAgeSeconds: 3_600, maxMessages: 1_000 });
    try {
      await appendRows(engine, 1_500, '2026-12-12T00:00:00.000Z');
      await enforcePostgresApplicationStreamRetention({ stream, sql: recordingPglite(engine, []), now: new Date('2026-12-12T00:00:05.000Z'), batchSize: 1_000 });
      const statements: string[] = [];
      const source = createPostgresApplicationStream({
        stream,
        sql: recordingPglite(engine, statements),
        principal: { id: 'archimancy:processor:neutral' },
        internalConsumer: { kind: 'processor', name: 'neutral' },
      });

      const page = await source.read(0, 10);
      expect(page.items).toHaveLength(10);
      expect(page.retentionFloor).toBeGreaterThan(0);
      expect(page.items[0]?.sequence).toBe(page.retentionFloor + 1);
      // Retention no longer excludes readers, so the floor and the rows must share one snapshot.
      expect(statements.filter((statement) => statement.includes('archimancy_public_stream_retention_floors'))).toHaveLength(1);
      expect(statements.find((statement) => statement.includes('archimancy_public_stream_retention_floors'))).toContain('archimancy_public_stream_events');

      const empty = await source.read(Number.MAX_SAFE_INTEGER - 1, 10);
      expect(empty).toMatchObject({ items: [], exhausted: true, retentionFloor: page.retentionFloor });
    } finally {
      await engine.close();
    }
  });
});
