// typecast-file-boundary: Neutral SQL spy double records exact locking and SELECT statements for create-only vs mutable participants.
import { describe, expect, it } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import {
  executePostgresModelCommand,
  functionNativePostgresModelTransactionRuntime,
} from '../src/model-command-postgres-runtime.js';
import { getApplicationNativeModelObject } from '../src/native-model-execution.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../src/relational-runtime.js';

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

const testContext = {
  values: {},
  digest: applicationAdmittedContextDigest({ values: {}, digestSecret: 'neutral-create-only-test-secret-of-32-bytes' }),
  changeScopes: applicationRelationalChangeScopes({ values: {}, digestSecret: 'neutral-create-only-test-secret-of-32-bytes' }),
};

interface RecordedStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

function createRecordingTransaction(tables: Record<string, Map<string, Record<string, unknown>>>) {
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

      const selectMatch = /^SELECT \* FROM "([^"]+)" WHERE "id" = \$1/u.exec(normalized);
      if (selectMatch) {
        const row = tables[selectMatch[1] ?? '']?.get(String(parameters[0]));
        return row ? [{ ...row }] : [];
      }

      const insertMatch = /^INSERT INTO "([^"]+)" \(([^)]+)\) VALUES/u.exec(normalized);
      if (insertMatch) {
        const tableName = insertMatch[1] ?? '';
        const cols = (insertMatch[2] ?? '').split(',').map((entry) => entry.trim().replace(/^"|"$/gu, ''));
        const row: Record<string, unknown> = {};
        cols.forEach((col, index) => { row[col] = parameters[index]; });
        const table = tables[tableName] ?? new Map<string, Record<string, unknown>>();
        tables[tableName] = table;
        table.set(String(row.id), row);
        return [{ ...row }];
      }

      const updateMatch = /^UPDATE "([^"]+)" SET (.+) WHERE "id" = \$(\d+) RETURNING/u.exec(normalized);
      if (updateMatch) {
        const tableName = updateMatch[1] ?? '';
        const id = String(parameters[Number(updateMatch[3]) - 1]);
        const existing = tables[tableName]?.get(id);
        if (!existing) return [];
        const updated = { ...existing };
        for (const assignment of (updateMatch[2] ?? '').split(',')) {
          const pair = /"([^"]+)"\s*=\s*\$(\d+)/u.exec(assignment);
          if (pair) updated[pair[1] ?? ''] = parameters[Number(pair[2]) - 1];
        }
        tables[tableName]?.set(id, updated);
        return [{ id }];
      }

      return [];
    },
  };
  return { transaction, statements };
}

describe('create-only participant model point reads', () => {
  it('issues a plain SELECT with zero advisory lock and zero FOR NO KEY UPDATE on existing create-only rows while keeping edit locks on mutable models', async () => {
    const Owner = nativeModel('NeutralOwner', 'neutral_owners', ['id', 'note']);
    const ImmutableValue = nativeModel('ImmutableValue', 'immutable_values', ['id', 'payload']);
    const MutableCounter = nativeModel('MutableCounter', 'mutable_counters', ['id', 'count']);
    const { transaction, statements } = createRecordingTransaction({
      neutral_owners: new Map([['owner-1', { id: 'owner-1', note: 'init' }]]),
      immutable_values: new Map([['empty-digest', { id: 'empty-digest', payload: '[]' }]]),
      mutable_counters: new Map([['counter-1', { id: 'counter-1', count: 0 }]]),
    });

    await executePostgresModelCommand<Record<string, unknown>, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>>({
      bindingId: 'NeutralOwner.record',
      command: { name: 'models.NeutralOwner.record', version: 'v1' },
      model: Owner,
      models: [Owner, ImmutableValue, MutableCounter],
      editModels: ['MutableCounter'],
      createOnlyModels: ['ImmutableValue'],
      recordedByParent: true,
      transaction,
      message: {
        id: 'msg-1',
        input: {},
        targetKey: 'owner-1',
        idempotencyKey: 'idem-1',
        context: testContext,
      },
      async handler(_target, _input, context) {
        const immutable = await context.models.ImmutableValue?.get({ id: 'empty-digest' });
        expect(immutable?.spec).toEqual({ id: 'empty-digest', payload: '[]' });

        const counter = await context.models.MutableCounter?.get({ id: 'counter-1' });
        expect(counter?.spec).toEqual({ id: 'counter-1', count: 0 });
        return { ok: true };
      },
    });

    // Create-only model: zero advisory locks, plain SELECT without FOR NO KEY UPDATE or FOR SHARE.
    const immutableLocks = statements.filter(
      ({ sql, params }) => sql.includes('pg_advisory_xact_lock') && String(params[0] ?? '').includes('immutable_values'),
    );
    const immutableSelects = statements.filter(({ sql }) => sql.includes('FROM "immutable_values"'));
    expect(immutableLocks).toHaveLength(0);
    expect(immutableSelects).toHaveLength(1);
    expect(immutableSelects[0]?.sql).not.toMatch(/FOR\s+(?:NO\s+KEY\s+UPDATE|UPDATE|SHARE)/iu);

    // Mutable model in editModels: exclusive advisory lock + SELECT ... FOR NO KEY UPDATE preserved.
    const mutableLocks = statements.filter(
      ({ sql, params }) => sql.includes('pg_advisory_xact_lock(') && String(params[0] ?? '').includes('mutable_counters'),
    );
    const mutableSelects = statements.filter(({ sql }) => sql.includes('FROM "mutable_counters"'));
    expect(mutableLocks).toHaveLength(1);
    expect(mutableSelects).toHaveLength(1);
    expect(mutableSelects[0]?.sql).toMatch(/FOR\s+NO\s+KEY\s+UPDATE/iu);
  });

  it('allows check-before-insert on an absent create-only row without triggering a shared-to-exclusive fence upgrade', async () => {
    const Owner = nativeModel('NeutralOwner', 'neutral_owners', ['id', 'note']);
    const ImmutableValue = nativeModel('ImmutableValue', 'immutable_values', ['id', 'payload']);
    const immutableRows = new Map<string, Record<string, unknown>>();
    const { transaction, statements } = createRecordingTransaction({
      neutral_owners: new Map([['owner-1', { id: 'owner-1', note: 'init' }]]),
      immutable_values: immutableRows,
    });

    await executePostgresModelCommand<Record<string, unknown>, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>>({
      bindingId: 'NeutralOwner.createIfMissing',
      command: { name: 'models.NeutralOwner.createIfMissing', version: 'v1' },
      model: Owner,
      models: [Owner, ImmutableValue],
      createOnlyModels: ['ImmutableValue'],
      recordedByParent: true,
      transaction,
      message: {
        id: 'msg-2',
        input: {},
        targetKey: 'owner-1',
        idempotencyKey: 'idem-2',
        context: testContext,
      },
      async handler(_target, _input, context) {
        const existing = await context.models.ImmutableValue?.get({ id: 'new-digest' });
        expect(existing).toBeUndefined();
        await context.models.ImmutableValue?.create({
          id: 'new-digest',
          spec: { id: 'new-digest', payload: '[1,2,3]' },
        });
        return { created: true };
      },
    });

    expect(immutableRows.get('new-digest')).toEqual({ id: 'new-digest', payload: '[1,2,3]' });
    // Plain SELECT first, then exclusive advisory lock inside create(), then INSERT.
    const selectIdx = statements.findIndex(({ sql }) => sql.includes('FROM "immutable_values"'));
    const lockIdx = statements.findIndex(
      ({ sql, params }) => sql.includes('pg_advisory_xact_lock(') && String(params[0] ?? '').includes('immutable_values'),
    );
    const insertIdx = statements.findIndex(({ sql }) => sql.startsWith('INSERT INTO "immutable_values"'));
    expect(selectIdx).toBeGreaterThan(-1);
    expect(statements[selectIdx]?.sql).not.toMatch(/FOR\s+(?:NO\s+KEY\s+UPDATE|UPDATE|SHARE)/iu);
    expect(lockIdx).toBeGreaterThan(selectIdx);
    expect(insertIdx).toBeGreaterThan(lockIdx);
  });

  it('keeps create-only writeModels and create atomicOperations out of editModels in function-native Model.edit', async () => {
    const Owner = nativeModel('NeutralOwner', 'neutral_owners', ['id', 'note']);
    const ImmutableValue = nativeModel('ImmutableValue', 'immutable_values', ['id', 'payload']);
    const MutableCounter = nativeModel('MutableCounter', 'mutable_counters', ['id', 'count']);
    const { transaction, statements } = createRecordingTransaction({
      neutral_owners: new Map([['owner-1', { id: 'owner-1', note: 'init' }]]),
      immutable_values: new Map([['empty-digest', { id: 'empty-digest', payload: '[]' }]]),
      mutable_counters: new Map([['counter-1', { id: 'counter-1', count: 5 }]]),
    });

    const runtime = functionNativePostgresModelTransactionRuntime(() => ({
      bindingId: 'workflow.example.record.v1',
      model: Owner,
      models: [Owner, ImmutableValue, MutableCounter],
      outbox: [],
      databaseUrl: 'postgres://unused',
      transaction,
      deliveryRecordedByOwner: true,
      delivery: {
        id: 'delivery-1',
        idempotencyKey: 'delivery-1',
        input: null,
        context: testContext,
      },
      lifecycleEvents: { consumedOnly: true },
      writeModels: {
        NeutralOwner: { lifecycleEvents: { consumedOnly: true } },
        ImmutableValue: { lifecycleEvents: { consumedOnly: true }, createOnly: true },
        MutableCounter: { lifecycleEvents: { consumedOnly: true } },
      },
    }));

    await runtime.edit({
      model: 'NeutralOwner',
      identity: 'owner-1',
      handler: async (target) => {
        const immutable = await getApplicationNativeModelObject('ImmutableValue', 'empty-digest');
        expect(immutable?.spec).toEqual({ id: 'empty-digest', payload: '[]' });
        const counter = await getApplicationNativeModelObject('MutableCounter', 'counter-1');
        expect(counter?.spec).toEqual({ id: 'counter-1', count: 5 });
        await target.update({ note: 'updated' });
      },
    });

    const immutableLocks = statements.filter(
      ({ sql, params }) => sql.includes('pg_advisory_xact_lock') && String(params[0] ?? '').includes('immutable_values'),
    );
    const immutableSelects = statements.filter(({ sql }) => sql.includes('FROM "immutable_values"'));
    expect(immutableLocks).toHaveLength(0);
    expect(immutableSelects).toHaveLength(1);
    expect(immutableSelects[0]?.sql).not.toMatch(/FOR\s+(?:NO\s+KEY\s+UPDATE|UPDATE|SHARE)/iu);

    const mutableLocks = statements.filter(
      ({ sql, params }) => sql.includes('pg_advisory_xact_lock(') && String(params[0] ?? '').includes('mutable_counters'),
    );
    const mutableSelects = statements.filter(({ sql }) => sql.includes('FROM "mutable_counters"'));
    expect(mutableLocks).toHaveLength(1);
    expect(mutableSelects).toHaveLength(1);
    expect(mutableSelects[0]?.sql).toMatch(/FOR\s+NO\s+KEY\s+UPDATE/iu);
  });
});
