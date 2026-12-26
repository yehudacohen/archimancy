import { type } from 'arktype';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { command } from '../src/dsl.js';
import { closePostgresModelCommandRuntime, executeFunctionNativePostgresTransaction, executePostgresModelCommand, type FunctionNativePostgresNestedOperation } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { createApplicationFunctionNativeOperationHandle } from '../src/stream-worker-runtime.js';

const provider = vi.hoisted(() => {
  const state: { current: ApplicationPostgresSql | undefined } = { current: undefined };
  return state;
});
vi.mock('../src/postgres-runtime-loader.js', () => ({
  createApplicationPostgresSql: async () => {
    if (!provider.current) throw new Error('inert SQL fixture missing');
    return provider.current;
  },
}));

const model: ApplicationRuntimeModelContract = {
  name: 'RevisionEntry', tableName: 'revision_entries', provider: 'postgres', database: 'revision-test',
  clusterName: 'test', secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_REVISION_DATABASE',
  constraints: [], indexes: [], retention: { mode: 'retain' },
};
// typecast: Preserve exact literal operation tags for the inert command-kernel fixture.
const operation = {
  apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: 'RevisionEntry.update',
  model: 'RevisionEntry', name: 'update', operation: 'update', transport: 'command',
} as const;
const childCommand = command('models.RevisionEntry.update.v1', {
  input: type({ id: 'string' }), output: type({ accepted: 'boolean' }),
});

function fixture(replay = false, missing = false) {
  const queries: Array<{ query: string; parameters: readonly unknown[] }> = [];
  const transaction: ApplicationPostgresTransactionSql = {
    json: value => value,
    async unsafe(query, parameters = []) {
      queries.push({ query, parameters });
      if (query.startsWith('SELECT result.output') && replay) return [{
        output: { accepted: true }, error: null, model_revision: 'committed-revision',
        input: { id: 'child' },
        model_snapshot: { id: 'child', spec: { value: 'committed' }, revision: 'committed-revision' },
        model_deleted: false, target_key: 'child',
      }];
      if (query.startsWith('SELECT id, spec, status, revision FROM "revision_entries"')) {
        if (missing) return [];
        return [{ id: String(parameters[0]), spec: { value: 'original' }, revision: 'current-revision' }];
      }
      if (query.startsWith('UPDATE "revision_entries"')) return [{ id: String(parameters[0]) }];
      return [];
    },
  };
  const sql: ApplicationPostgresSql = {
    ...transaction, begin: callback => callback(transaction), end: async () => {},
  };
  provider.current = sql;
  const handler = vi.fn(async () => ({ accepted: true }));
  const child: FunctionNativePostgresNestedOperation = {
    operationId: operation.id, bindingId: 'RevisionEntry.update', operation: 'update',
    command: { name: 'models.RevisionEntry.update', version: 'v1' },
    errors: [], schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
    model, models: [model], selfRead: true, historyModels: [], retry: { mode: 'never' },
    history: false, outbox: [], commands: [], ordering: 'serial', handler,
  };
  const update = createApplicationFunctionNativeOperationHandle<{ id: string }, { accepted: boolean }>({
    operation, command: { id: 'models.RevisionEntry.update.v1' }, key: input => input.id,
  });
  return { queries, transaction, handler, child, update };
}

// The SQL adapter is inert and records query ordering/envelopes. These are real
// command-kernel/control-flow tests, NOT PostgreSQL lock/concurrency qualification.
describe('managed command revision propagation into the existing kernel', () => {
  beforeEach(async () => { await closePostgresModelCommandRuntime(); provider.current = undefined; });

  it.each(['stale-revision', 'current-revision'])('checks the top-level retained revision before the authored handler (%s)', async expectedRevision => {
    const f = fixture();
    const run = executePostgresModelCommand({
      bindingId: 'RevisionEntry.update', operation: 'update', model, transaction: f.transaction,
      preserveUnchangedTarget: true, command: { name: 'models.RevisionEntry.update', version: 'v1' },
      message: { id: 'top-level', input: { id: 'child' }, targetKey: 'child', idempotencyKey: 'intent', expectedRevision },
      handler: f.handler,
    });
    if (expectedRevision === 'stale-revision') {
      await expect(run).rejects.toMatchObject({ rejection: { name: 'revisionConflict', payload: { expectedRevision, actualRevision: 'current-revision' } } });
      expect(f.handler).not.toHaveBeenCalled();
      expect(f.queries.some(row => row.query.startsWith('UPDATE "revision_entries"'))).toBe(false);
    } else { await expect(run).resolves.toMatchObject({ replayed: false }); expect(f.handler).toHaveBeenCalledOnce(); }
    const lock = f.queries.findIndex(row => row.query.includes('FROM "revision_entries"') && /FOR (?:NO KEY )?UPDATE$/u.test(row.query));
    const result = f.queries.findIndex(row => row.query.startsWith('INSERT INTO archimancy_command_results'));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(result).toBeGreaterThan(lock);
  });

  it('rejects a missing retained target without invoking its handler', async () => {
    const f = fixture(false, true);
    await expect(executePostgresModelCommand({
      bindingId: 'RevisionEntry.update', operation: 'update', model, transaction: f.transaction,
      command: { name: 'models.RevisionEntry.update', version: 'v1' },
      message: { id: 'missing', input: { id: 'absent' }, targetKey: 'absent', idempotencyKey: 'missing-intent', expectedRevision: 'retained' },
      handler: f.handler,
    })).rejects.toMatchObject({ rejection: { name: 'revisionConflict', payload: { expectedRevision: 'retained', actualRevision: null } } });
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.queries.some(row => row.query.startsWith('UPDATE "revision_entries"'))).toBe(false);
  });

  it('carries the precondition through a nested command handler into the locked child kernel', async () => {
    const f = fixture();
    await expect(executePostgresModelCommand({
      bindingId: 'RevisionEntry.parent', operation: 'update', model, transaction: f.transaction,
      preserveUnchangedTarget: true, command: { name: 'parent', version: 'v1' },
      atomicOperations: [f.child],
      message: { id: 'parent', input: {}, targetKey: 'parent', idempotencyKey: 'parent-intent' },
      async handler() { return f.update({ id: 'child' }, { expectedRevision: 'stale-child' }); },
    })).rejects.toMatchObject({ rejection: { name: 'revisionConflict' } });
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.queries.some(row => row.query.includes('FROM "revision_entries"') && row.parameters[0] === 'child' && /FOR (?:NO KEY )?UPDATE$/u.test(row.query))).toBe(true);
  });

  it('carries the same precondition through a function-native enclosing transaction', async () => {
    const f = fixture();
    await expect(executeFunctionNativePostgresTransaction({
      bindingId: 'callback', databaseUrl: 'postgres://inert-revision-fixture', connectionModel: model,
      operations: [f.child], delivery: { id: 'callback', idempotencyKey: 'callback-intent', input: {} }, retry: { mode: 'never' },
    }, () => f.update({ id: 'child' }, { expectedRevision: 'stale-child' }))).rejects.toMatchObject({ rejection: { name: 'revisionConflict' } });
    expect(f.handler).not.toHaveBeenCalled();
  });

  it('preserves a staged command precondition in the durable outbox envelope', async () => {
    const f = fixture();
    await executePostgresModelCommand({
      bindingId: 'RevisionEntry.parent', operation: 'update', model, transaction: f.transaction,
      preserveUnchangedTarget: true, command: { name: 'parent', version: 'v1' }, commands: [childCommand],
      message: { id: 'parent', input: {}, targetKey: 'parent', idempotencyKey: 'parent-intent' },
      handler(_target, _input, context) {
        context.send(childCommand, { id: 'child' }, { targetKey: 'child', idempotencyKey: 'child-intent', expectedRevision: 'retained-child' });
        return {};
      },
    });
    const outbox = f.queries.filter(row => row.query.startsWith('INSERT INTO archimancy_command_outbox'));
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.query).toContain("'null'::jsonb");
    expect(outbox[0]?.parameters).toHaveLength(7);
    expect(outbox[0]?.parameters[5]).toMatchObject({
      expectedRevision: 'retained-child', payload: { id: 'child' },
      routing: { targetKey: 'child', idempotencyKey: 'child-intent' },
    });
  });

  it('refuses an accessor precondition before staging and never invokes its getter', async () => {
    const f = fixture();
    const getter = vi.fn(() => 'retained-child');
    const invalid = Object.defineProperty({ targetKey: 'child' }, 'expectedRevision', { get: getter, enumerable: true });
    await expect(executePostgresModelCommand({
      bindingId: 'RevisionEntry.parent', operation: 'update', model, transaction: f.transaction,
      preserveUnchangedTarget: true, command: { name: 'parent', version: 'v1' }, commands: [childCommand],
      message: { id: 'parent', input: {}, targetKey: 'parent', idempotencyKey: 'parent-intent' },
      handler(_target, _input, context) { context.send(childCommand, { id: 'child' }, invalid); return {}; },
    })).rejects.toThrow('APPLICATION_MUTATION_INVOCATION_OPTIONS_INVALID');
    expect(getter).not.toHaveBeenCalled();
    expect(f.queries.some(row => row.query.startsWith('INSERT INTO archimancy_command_outbox'))).toBe(false);
  });

  it('preserves durable replay before checking a changed current revision or re-running policy', async () => {
    const f = fixture(true);
    await expect(executePostgresModelCommand({
      bindingId: 'RevisionEntry.update', operation: 'update', model, transaction: f.transaction,
      command: { name: 'models.RevisionEntry.update', version: 'v1' },
      message: { id: 'replay', input: { id: 'child' }, targetKey: 'child', idempotencyKey: 'same-intent', expectedRevision: 'old-retained-revision' },
      handler: f.handler,
    })).resolves.toMatchObject({ replayed: true, output: { accepted: true } });
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.queries.some(row => row.query.endsWith('FOR UPDATE'))).toBe(false);
  });
});
