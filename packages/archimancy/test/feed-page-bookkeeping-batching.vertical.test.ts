// typecast-file-boundary: Neutral SQL spy double simulates PostgreSQL rows for verifying batched bookkeeping SQL counts.
import { describe, expect, it } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import {
  executePostgresModelCommand,
  functionNativePostgresModelTransactionRuntime,
  withDeferredModelBookkeeping,
} from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../src/relational-runtime.js';

const testDeliveryContext = {
  values: {},
  digest: applicationAdmittedContextDigest({ values: {}, digestSecret: 'neutral-context-secret-of-32-bytes-or-more' }),
  changeScopes: applicationRelationalChangeScopes({ values: {}, digestSecret: 'neutral-context-secret-of-32-bytes-or-more' }),
};

function nativeModel(name: string, tableName: string, columns: readonly string[]): ApplicationRuntimeModelContract {
  return {
    name,
    tableName,
    provider: 'postgres',
    database: 'test',
    clusterName: 'test',
    secretName: 'test',
    secretKey: 'uri',
    connectionEnvName: 'UNUSED_DATABASE',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
    storageShape: 'native-relational',
    nativeRelational: {
      identity: { property: 'id', column: 'id' },
      columns: columns.map((column) => ({ property: column, column })),
    },
  };
}

interface RecordedStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

function createFakePostgresTransaction(initialRows: Record<string, Map<string, Record<string, unknown>>>) {
  const statements: RecordedStatement[] = [];
  const transaction: ApplicationPostgresTransactionSql = {
    json: (value: unknown) => JSON.stringify(value),
    async unsafe(query: string, parameters: readonly unknown[] = []) {
      statements.push({ sql: query, params: [...parameters] });
      const normalized = query.trim();
      if (normalized.startsWith('SELECT pg_advisory_xact_lock')) return [];
      if (normalized.startsWith('SELECT set_config')) return [];
      if (normalized.startsWith('SAVEPOINT') || normalized.startsWith('RELEASE SAVEPOINT') || normalized.startsWith('ROLLBACK TO SAVEPOINT')) return [];
      if (normalized.startsWith('INSERT INTO archimancy_model_changes')) return [];
      if (normalized.startsWith('INSERT INTO archimancy_model_history')) return [];
      if (normalized.startsWith('INSERT INTO archimancy_command_inbox')) return [];
      if (normalized.startsWith('INSERT INTO archimancy_command_results')) return [];

      // Native table SELECT ... WHERE "id" = $1
      const selectMatch = /^SELECT \* FROM "([^"]+)" WHERE "id" = \$1/u.exec(normalized);
      if (selectMatch) {
        const table = initialRows[selectMatch[1] ?? ''];
        const row = table?.get(String(parameters[0]));
        return row ? [{ ...row }] : [];
      }

      // Native table INSERT INTO "table" ("id", ...) VALUES (...) ... RETURNING *
      const insertMatch = /^INSERT INTO "([^"]+)" \(([^)]+)\) VALUES/u.exec(normalized);
      if (insertMatch) {
        const tableName = insertMatch[1] ?? '';
        const cols = (insertMatch[2] ?? '').split(',').map((entry) => entry.trim().replace(/^"|"$/gu, ''));
        const row: Record<string, unknown> = {};
        cols.forEach((col, index) => { row[col] = parameters[index]; });
        const table = initialRows[tableName] ?? new Map<string, Record<string, unknown>>();
        initialRows[tableName] = table;
        if (table.has(String(row.id)) && normalized.includes('ON CONFLICT')) return [];
        table.set(String(row.id), row);
        return [{ ...row }];
      }

      // Native table UPDATE "table" SET ... WHERE "id" = $N RETURNING "id"
      const updateMatch = /^UPDATE "([^"]+)" SET (.+) WHERE "id" = \$(\d+) RETURNING/u.exec(normalized);
      if (updateMatch) {
        const tableName = updateMatch[1] ?? '';
        const idParamIndex = Number(updateMatch[3]) - 1;
        const id = String(parameters[idParamIndex]);
        const table = initialRows[tableName];
        const existing = table?.get(id);
        if (!existing) return [];
        const updated = { ...existing };
        const assignments = (updateMatch[2] ?? '').split(',');
        for (const assignment of assignments) {
          const pair = /"([^"]+)"\s*=\s*\$(\d+)/u.exec(assignment);
          if (pair) {
            updated[pair[1] ?? ''] = parameters[Number(pair[2]) - 1];
          }
        }
        table?.set(id, updated);
        return [{ id }];
      }

      return [];
    },
  };
  return { transaction, statements };
}

describe('feed-page deferred model bookkeeping and conditional savepoints', () => {
  it('batches model changes into one INSERT, skips unreachable SAVEPOINTs, and avoids redundant post-insert SELECTs', async () => {
    const Counter = nativeModel('Counter', 'page_counters', ['id', 'count']);
    const Mark = nativeModel('Mark', 'page_marks', ['id', 'item']);
    const counterRows = new Map<string, Record<string, unknown>>(
      Array.from({ length: 20 }, (_, index) => [`c${index}`, { id: `c${index}`, count: 0 }]),
    );
    const { transaction, statements } = createFakePostgresTransaction({
      page_counters: counterRows,
      page_marks: new Map(),
    });

    await withDeferredModelBookkeeping(transaction, async () => {
      for (let index = 0; index < 20; index += 1) {
        const itemId = `c${index}`;
        const runtime = functionNativePostgresModelTransactionRuntime(() => ({
          bindingId: 'feed.example.batch.v1',
          model: Counter,
          models: [Counter, Mark],
          outbox: [],
          databaseUrl: 'postgres://unused',
          transaction,
          deliveryRecordedByOwner: true,
          delivery: {
            id: `feed-item:${itemId}`,
            idempotencyKey: `feed-item:${itemId}`,
            input: null,
            context: testDeliveryContext,
          },
          writeModels: {
            Counter: { lifecycleEvents: { consumedOnly: true } },
            Mark: { lifecycleEvents: { consumedOnly: true } },
          },
          lifecycleEvents: { consumedOnly: true },
        }));

        await runtime.edit({
          model: 'Counter',
          identity: itemId,
          handler: async (target) => {
            await target.update({ count: Number(Reflect.get(target, 'count')) + 1 });
          },
        });
        await runtime.insert?.({
          model: 'Mark',
          id: itemId,
          spec: { id: itemId, item: itemId },
        });
      }
    });

    const savepoints = statements.filter(({ sql }) => /SAVEPOINT/u.test(sql));
    const changeInserts = statements.filter(({ sql }) => sql.includes('INSERT INTO archimancy_model_changes'));
    const redundantPostInsertSelects = statements.filter(({ sql }) => /^SELECT "id" FROM "page_marks" WHERE "id" = \$1$/u.test(sql.trim()));

    // 40 model writes (20 edits + 20 inserts): zero SAVEPOINT round-trips, zero redundant post-insert SELECTs,
    // and ONE single batched INSERT INTO archimancy_model_changes carrying all 40 rows.
    expect(savepoints).toHaveLength(0);
    expect(redundantPostInsertSelects).toHaveLength(0);
    expect(changeInserts).toHaveLength(1);
    const batchedRows = JSON.parse(String(changeInserts[0]?.params[0])) as readonly Record<string, unknown>[];
    expect(batchedRows).toHaveLength(40);
    expect(counterRows.get('c19')?.count).toBe(1);
  });

  it('coalesces coarse invalidation changes across an entire deferred transaction into one row per model', async () => {
    const Counter = nativeModel('Counter', 'page_counters', ['id', 'count']);
    const counterRows = new Map<string, Record<string, unknown>>(
      Array.from({ length: 15 }, (_, index) => [`c${index}`, { id: `c${index}`, count: 0 }]),
    );
    const { transaction, statements } = createFakePostgresTransaction({
      page_counters: counterRows,
    });

    await withDeferredModelBookkeeping(transaction, async () => {
      for (let index = 0; index < 15; index += 1) {
        const itemId = `c${index}`;
        const runtime = functionNativePostgresModelTransactionRuntime(() => ({
          bindingId: 'feed.example.coarse.v1',
          model: Counter,
          models: [Counter],
          outbox: [],
          databaseUrl: 'postgres://unused',
          transaction,
          deliveryRecordedByOwner: true,
          changeLogGranularity: 'invalidation',
          delivery: {
            id: `feed-item:${itemId}`,
            idempotencyKey: `feed-item:${itemId}`,
            input: null,
            context: testDeliveryContext,
          },
          writeModels: {
            Counter: { lifecycleEvents: { consumedOnly: true }, changeLogGranularity: 'invalidation' },
          },
          lifecycleEvents: { consumedOnly: true },
        }));

        await runtime.edit({
          model: 'Counter',
          identity: itemId,
          handler: async (target) => {
            await target.update({ count: Number(Reflect.get(target, 'count')) + 1 });
          },
        });
      }
    });

    const changeInserts = statements.filter(({ sql }) => sql.includes('INSERT INTO archimancy_model_changes'));
    expect(changeInserts).toHaveLength(1);
    const batchedRows = JSON.parse(String(changeInserts[0]?.params[0])) as readonly Record<string, unknown>[];
    expect(batchedRows).toHaveLength(1);
    expect(batchedRows[0]?.operation).toBe('invalidate');
  });

  it('discards deferred bookkeeping on error and preserves SAVEPOINT rollback when commands declare errors', async () => {
    const Counter = nativeModel('Counter', 'page_counters', ['id', 'count']);
    const { transaction, statements } = createFakePostgresTransaction({
      page_counters: new Map([['c0', { id: 'c0', count: 0 }]]),
    });

    await expect(withDeferredModelBookkeeping(transaction, async () => {
      const runtime = functionNativePostgresModelTransactionRuntime(() => ({
        bindingId: 'feed.example.abort.v1',
        model: Counter,
        models: [Counter],
        outbox: [],
        databaseUrl: 'postgres://unused',
        transaction,
        deliveryRecordedByOwner: true,
        delivery: {
          id: 'feed-item:c0',
          idempotencyKey: 'feed-item:c0',
          input: null,
          context: testDeliveryContext,
        },
        lifecycleEvents: { consumedOnly: true },
      }));
      await runtime.edit({
        model: 'Counter',
        identity: 'c0',
        handler: async (target) => { await target.update({ count: 1 }); },
      });
      throw new Error('simulated-page-failure');
    })).rejects.toThrow('simulated-page-failure');

    expect(statements.filter(({ sql }) => sql.includes('INSERT INTO archimancy_model_changes'))).toHaveLength(0);

    // Commands declaring durable errors still open and roll back SAVEPOINT archimancy_command_handler.
    const { transaction: rejectTx, statements: rejectStatements } = createFakePostgresTransaction({
      page_counters: new Map([['c0', { id: 'c0', count: 0 }]]),
    });
    await expect(executePostgresModelCommand<Record<string, unknown>, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>>({
      bindingId: 'command.example.reject.v1',
      command: { name: 'counter.reject', version: 'v1' },
      errors: ['limitReached'],
      schemas: {
        input: { type: 'object' },
        output: { type: 'object' },
        errors: { limitReached: { type: 'object' } },
      },
      model: Counter,
      message: {
        id: 'cmd-1',
        input: {},
        targetKey: 'c0',
        idempotencyKey: 'idem-1',
      },
      recordedByParent: true,
      transaction: rejectTx,
      handler: async (_target, _input, context) => {
        return (context.reject as (name: string, payload: object) => never)('limitReached', {});
      },
    })).rejects.toThrow('limitReached');

    expect(rejectStatements.some(({ sql }) => sql === 'SAVEPOINT archimancy_command_handler')).toBe(true);
    expect(rejectStatements.some(({ sql }) => sql === 'ROLLBACK TO SAVEPOINT archimancy_command_handler')).toBe(true);
  });
});
