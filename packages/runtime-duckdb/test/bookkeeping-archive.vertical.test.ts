// typecast-file-boundary: PGlite adapter narrows rows to the framework's PostgreSQL contract.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import { applicationModelMigrationSql, type ApplicationRuntimeModelContract } from '../../archimancy/src/application-models.js';
import {
  archivePostgresCommandBookkeepingPartitions,
  createLocalDirectoryBookkeepingArchiveSink,
  executePostgresModelCommand,
  maintainPostgresCommandBookkeeping,
  relayPostgresEventOutbox,
} from '../../archimancy/src/processor-runtime.js';
import { event } from '../../archimancy/src/dsl.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { queryBookkeepingArchiveWithDuckDb } from '../src/index.js';

const day = 24 * 60 * 60 * 1000;

describe('DuckDB cold bookkeeping archive queries', { timeout: 30_000 }, () => {
  it('queries dropped PostgreSQL bookkeeping partitions back from Hive-partitioned gzip NDJSON via DuckDB', async () => {
    const engine = new PGlite();
    const sql = postgresAdapter(engine);
    const archiveDir = await mkdtemp(join(tmpdir(), 'archimancy-duckdb-bookkeeping-'));
    try {
      const record = model('Document', 'archived_documents');
      const DocumentChanged = event('document.changed.v1', { payload: type({ title: 'string' }) });
      await engine.exec(applicationModelMigrationSql(record));

      const runUpdate = (id: string, title: string) => sql.begin(transaction => executePostgresModelCommand({
        bindingId: 'document.update',
        operation: 'update',
        command: { name: 'models.Document.update', version: 'v1' },
        schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
        model: record,
        models: [record],
        ordering: 'serial',
        retry: { mode: 'never' },
        history: true,
        outbox: [DocumentChanged],
        commands: [],
        missing: 'initialize',
        initialize: () => ({ title: 'seed' }),
        message: { id, input: { title }, targetKey: 'doc-1', idempotencyKey: id },
        transaction,
        async handler(target, input, context) {
          const nextTitle = String(Reflect.get(input, 'title'));
          target.patch({ spec: { title: nextTitle } });
          context.emit(DocumentChanged, { title: nextTitle });
          return { title: nextTitle };
        },
      }));
      await runUpdate('cmd-1', 'first-version');
      await runUpdate('cmd-2', 'second-version');
      await relayPostgresEventOutbox({
        sql,
        eventLog: {
          async publish(envelope) {
            return { messageId: envelope.id, stream: 'events', subject: 'events.document.changed', sequence: 1, duplicate: false };
          },
        },
      });

      const later = new Date(Date.now() + 4 * day).toISOString();
      const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');

      const archived = await archivePostgresCommandBookkeepingPartitions({
        sql,
        application: 'archive-demo',
        sink: createLocalDirectoryBookkeepingArchiveSink(archiveDir),
        baseUri: `file://${archiveDir}`,
        now: later,
      });
      expect(archived.archived.length).toBeGreaterThanOrEqual(2);

      const purged = await maintainPostgresCommandBookkeeping({ sql, now: later, requireArchive: true });
      expect(purged.dropped).toEqual(expect.arrayContaining([
        `archimancy_model_history_p${today}`,
        `archimancy_public_stream_events_p${today}`,
      ]));
      await expect(engine.query('SELECT count(*)::int AS count FROM archimancy_model_history')).resolves.toMatchObject({ rows: [{ count: 0 }] });

      // Query dropped rows back through real DuckDB!
      const historyRows = await queryBookkeepingArchiveWithDuckDb({
        archiveRoot: archiveDir,
        table: 'archimancy_model_history',
        whereSql: "target_key = 'doc-1'",
        orderBySql: 'recorded_at ASC, id ASC',
      });
      expect(historyRows).toHaveLength(2);
      expect(historyRows.map(row => row.change)).toEqual(['insert', 'update']);
      expect(historyRows[0]?.partition).toBe(`archimancy_model_history_p${today}`);

      const streamRows = await queryBookkeepingArchiveWithDuckDb({
        archiveRoot: archiveDir,
        table: 'archimancy_public_stream_events',
        partition: `archimancy_public_stream_events_p${today}`,
        orderBySql: 'sequence ASC',
      });
      expect(streamRows).toHaveLength(2);
      expect(streamRows.map(row => row.contract_name)).toEqual(['document.changed', 'document.changed']);
    } finally {
      await engine.close();
      await rm(archiveDir, { recursive: true, force: true });
    }
  });
});

function model(name: string, tableName: string): ApplicationRuntimeModelContract {
  return {
    name,
    tableName,
    provider: 'postgres',
    database: 'application',
    clusterName: 'application-db',
    secretName: 'application-db-app',
    secretKey: 'uri',
    connectionEnvName: 'ARCHIMANCY_TRANSACTIONAL_DATABASE_APPLICATION_DATABASE_URL',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
  };
}

function postgresAdapter(engine: PGlite): ApplicationPostgresSql {
  const txAdapter = (database: PGlite | Transaction): ApplicationPostgresTransactionSql => ({
    async unsafe(query, parameters = []) {
      if (query.includes('pg_advisory_xact_lock(')) return [];
      const result = await database.query<Readonly<Record<string, unknown>>>(query, [...parameters]);
      return result.rows;
    },
    json: value => JSON.stringify(value),
  });
  return {
    ...txAdapter(engine),
    begin: fn => engine.transaction(tx => fn(txAdapter(tx))),
    end: async () => undefined,
  };
}
