import { event } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { canonicalJsonV1String, type ApplicationAuthorizationReceipt } from '@archimancy/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { type ApplicationRuntimeModelContract, applicationModelMigrationSql } from '../src/application-models.js';
import { type ApplicationNativeModelTransactionRequest, createApplicationNativeModelHandle, getApplicationNativeModelObject, insertApplicationNativeModelObject, currentApplicationNativeModelEditContext,
  withApplicationNativeModelReadClients, withApplicationNativeModelTransactionRuntime } from '../src/native-model-execution.js';
import { applicationPostgresModelReadClients, closePostgresModelCommandRuntime, withApplicationNativeResultLookup, executePostgresModelCommand, executeFunctionNativePostgresTransaction, executeFunctionNativePostgresModelEdit, type FunctionNativePostgresNestedOperation, type FunctionNativePostgresModelEditExecution } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { createApplicationFunctionNativeOperationHandle } from '../src/stream-worker-runtime.js';

const adapter = vi.hoisted((): { client?: ApplicationPostgresSql } => ({}));
vi.mock('../src/postgres-runtime-loader.js', () => ({
  createApplicationPostgresSql: async () => {
    if (!adapter.client) throw new Error('Missing isolated PostgreSQL adapter.');
    return adapter.client;
  },
}));

// Actual kernel + generated framework tables in a private in-process engine.
// This is not current authorization, first-record admission or live-provider evidence.
describe('native edit submitted-input custody', () => {
  let engine: PGlite;
  const model: ApplicationRuntimeModelContract = {
    name: 'Entry', tableName: 'submitted_input_entries', provider: 'postgres', database: 'test',
    clusterName: 'test', secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE',
    constraints: [], indexes: [], retention: { mode: 'retain' },
  };
  const execution = (input: import('@archimancy/core').JsonValue) => ({
    bindingId: 'Entry.native-edit', model, models: [model], outbox: [],
    databaseUrl: 'postgres://in-process-test-only',
    delivery: { id: 'original-operation', idempotencyKey: 'original-operation', input },
  });

  beforeEach(async () => {
    engine = new PGlite();
    await engine.exec(applicationModelMigrationSql(model));
    await engine.query('INSERT INTO submitted_input_entries (id, spec, revision) VALUES ($1, $2::jsonb, $3)',
      ['one', JSON.stringify({ title: 'original row' }), 'original-revision']);
    adapter.client = {
      async unsafe(query, parameters = []) { return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows; },
      async begin(run) {
        return engine.transaction(async sql => {
          const transaction: ApplicationPostgresTransactionSql = {
            async unsafe(query, parameters = []) { return (await sql.query<Record<string, unknown>>(query, [...parameters])).rows; },
            json: value => JSON.stringify(value),
          };
          return run(transaction);
        });
      },
      async end() {},
    };
  });
  afterEach(async () => {
    await closePostgresModelCommandRuntime();
    delete adapter.client;
    await engine.close();
  });

  it('forwards the captured scope through actual Model.edit and keeps its real body result', async () => {
    const events: string[] = [];
    const configured: FunctionNativePostgresModelEditExecution = { ...execution({ neutral: true }),
      async withinAuthorityTransaction(_sql, body) { events.push('scope'); await body(); events.push('scope-end'); },
    };
    const pending = executeFunctionNativePostgresModelEdit(configured, { model: 'Entry', identity: 'one',
      async handler(target) { events.push('handler'); await target.update({ title: 'updated' }); return { recorded: 'actual' }; } });
    Object.defineProperty(configured, 'withinAuthorityTransaction', { value: async () => { throw new Error('LATE_SCOPE_REPLACEMENT'); } });
    const result = await pending;
    expect(result).toEqual({ recorded: 'actual' }); expect(events).toEqual(['scope', 'handler', 'scope-end']);
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toHaveLength(1);
    // Scope is an inert forwarding port here; the protected-recording fixture
    // separately binds the genuine canonical facade on its owning SQL engine.
  }, 30_000);

  it('retains the captured root scope around nested native work on the original SQL owner', async () => {
    const events: string[] = []; let rootSql: ApplicationPostgresTransactionSql | undefined;
    const result = await executeFunctionNativePostgresTransaction({ bindingId: 'Entry.root', databaseUrl: 'postgres://in-process-test-only',
      connectionModel: model, operations: [], delivery: execution({ neutral: true }).delivery,
      async withinAuthorityTransaction(transaction, body) { rootSql = transaction; events.push('root-scope'); await body(); events.push('root-end'); },
    }, async () => {
      if (!rootSql) throw new Error('MISSING_ROOT_SCOPE_TRANSACTION');
      events.push('root-body');
      const nested = await executePostgresModelCommand({ transaction: rootSql, model, bindingId: 'Entry.nested',
        command: { name: 'entry.nested', version: 'v1' },
        message: { id: 'nested-operation', input: {}, targetKey: 'one', idempotencyKey: 'nested-operation' },
        async withinAuthorityTransaction(transaction, body) { expect(transaction).toBe(rootSql); events.push('nested-scope'); await body(); events.push('nested-end'); },
        async handler(target) { events.push('nested-body'); target.patch({ spec: { title: 'nested' } }); return { actual: true }; },
      });
      return nested.output;
    });
    expect(result).toEqual({ actual: true });
    expect(events).toEqual(['root-scope', 'root-body', 'nested-scope', 'nested-body', 'nested-end', 'root-end']);
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toHaveLength(1);
    // Inert scopes prove forwarding/join only; no current canonical permission,
    // cross-repository lock order, public factory or actual provider is granted.
  }, 30_000);

  it.each([{ owner: 'root', shape: 'accessor' }, { owner: 'command', shape: 'accessor' }, { owner: 'root', shape: 'late-getter' }, { owner: 'command', shape: 'late-getter' }, { owner: 'root', shape: 'proxy' }, { owner: 'command', shape: 'proxy' }] as const)('preserves original nested scope shape/capture for $owner $shape', async ({ owner, shape }) => {
    const late = shape === 'late-getter';
    await engine.query('INSERT INTO submitted_input_entries (id, spec, revision) VALUES ($1, $2::jsonb, $3)',
      ['two', JSON.stringify({ title: 'nested original' }), 'nested-original']);
    let reads = 0, bodies = 0, scopes = 0;
    const operationId = 'models.Entry.update.v1';
    const nested: FunctionNativePostgresNestedOperation = { operationId, bindingId: 'Entry.nested-accessor', operation: 'update',
      command: { name: 'entries.update', version: 'v1' }, errors: [], schemas: { input: {}, output: {}, errors: {} },
      model, models: [model], selfRead: false, historyModels: [], history: false, outbox: [], commands: [], ordering: 'serial',
      retry: { mode: 'boundedExponentialBackoff', maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1 },
      async withinAuthorityTransaction(_transaction, body) { scopes++; await body(); },
      async handler(target) { bodies++; target.patch({ spec: { title: 'nested updated' } }); return {}; },
    };
    const replaceScope = () => Object.defineProperty(nested, 'withinAuthorityTransaction', { configurable: true, enumerable: true, get() {
      reads++; throw new Error('NESTED_SCOPE_GETTER_MUST_NOT_RUN');
    } });
    if (late) {
      const base = adapter.client; if (!base) throw new Error('MISSING_SQL_FIXTURE');
      adapter.client = { ...base, async begin(work) { replaceScope(); return base.begin(work); } };
    } else if (shape === 'accessor') replaceScope();
    const selectedNested = shape === 'proxy' ? new Proxy(nested, { get() { reads++; throw new Error('NESTED_PROXY_MUST_NOT_RUN'); } }) : nested;
    const invoke = createApplicationFunctionNativeOperationHandle<{ id: string }, object>({
      operation: { apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: operationId,
        model: 'Entry', name: 'update', operation: 'update', transport: 'command' },
      command: { id: operationId }, key: input => input.id,
    });
    const pending = owner === 'root'
      ? executeFunctionNativePostgresTransaction({ bindingId: 'Entry.accessor-root', databaseUrl: 'postgres://in-process-test-only',
          connectionModel: model, operations: [selectedNested], delivery: execution({}).delivery }, () => invoke({ id: 'two' }))
      : sqlCommand();
    function sqlCommand() {
      return executePostgresModelCommand({ model, bindingId: 'Entry.accessor-command', databaseUrl: 'postgres://in-process-test-only',
        command: { name: 'entries.parent', version: 'v1' }, atomicOperations: [selectedNested],
        message: { id: 'parent-operation', input: {}, targetKey: 'one', idempotencyKey: 'parent-operation' },
        handler: () => invoke({ id: 'two' }),
      });
    }
    if (late) await pending;
    else await expect(pending).rejects.toThrow('SCOPE_INVALID');
    expect(reads).toBe(0); expect(bodies).toBe(late ? 1 : 0); expect(scopes).toBe(late ? 1 : 0);
    const results = (await engine.query('SELECT * FROM archimancy_command_results')).rows;
    // Either owner records one result: the root's nested operation records its own,
    // and a model command records the whole batch on its own row.
    expect(results).toHaveLength(late ? 1 : 0);
    expect((await engine.query('SELECT spec FROM submitted_input_entries WHERE id = $1', ['two'])).rows).toEqual([{ spec: { title: late ? 'nested updated' : 'nested original' } }]);
  }, 30_000);

  it.each([{ owner: 'root', shape: 'enumerable' }, { owner: 'command', shape: 'enumerable' },
    { owner: 'root', shape: 'nonenumerable' }, { owner: 'command', shape: 'nonenumerable' },
    { owner: 'root', shape: 'inherited' }, { owner: 'command', shape: 'inherited' },
    { owner: 'root', shape: 'throwing' }, { owner: 'command', shape: 'throwing' }] as const)
    ('retains original named revalidator Get for $owner $shape before rest-copy', async ({ owner, shape }) => {
      await engine.query('INSERT INTO submitted_input_entries (id, spec, revision) VALUES ($1, $2::jsonb, $3)',
        ['two', JSON.stringify({ title: 'nested original' }), 'nested-original']);
      const order: string[] = [], cause = new Error('NAMED_REVALIDATOR_READ_FAILED'); let bodies = 0;
      const operationId = 'models.Entry.update.v1';
      const schemas = { input: {}, output: {}, errors: {} };
      const nested: FunctionNativePostgresNestedOperation = { operationId, bindingId: 'Entry.named-revalidator', operation: 'update',
        command: { name: 'entries.update', version: 'v1' }, errors: [], schemas, model, models: [model], selfRead: false,
        historyModels: [], history: false, outbox: [], commands: [], ordering: 'serial',
        retry: { mode: 'boundedExponentialBackoff', maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1 },
        async handler(target) { bodies++; target.patch({ spec: { title: 'named getter retained' } }); return {}; },
      };
      const read = function (this: object) {
        expect(this).toBe(nested); order.push('named'); if (shape === 'throwing') throw cause;
        // Inert metadata port only. No receipt is supplied to invoke it or
        // infer a real authorization result from these forwarding controls.
        return async () => ({ allowed: true });
      };
      if (shape === 'inherited') Object.setPrototypeOf(nested, Object.defineProperty({}, 'revalidateAuthorization', { get: read }));
      else Object.defineProperty(nested, 'revalidateAuthorization', { enumerable: shape === 'enumerable', get: read });
      Object.defineProperty(nested, 'schemas', { enumerable: true, get() { order.push('rest'); return schemas; } });
      const invoke = createApplicationFunctionNativeOperationHandle<{ id: string }, object>({
        operation: { apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: operationId,
          model: 'Entry', name: 'update', operation: 'update', transport: 'command' },
        command: { id: operationId }, key: input => input.id,
      });
      const pending = owner === 'root'
        ? executeFunctionNativePostgresTransaction({ bindingId: 'Entry.named-root', databaseUrl: 'postgres://in-process-test-only',
            connectionModel: model, operations: [nested], delivery: execution({}).delivery }, () => invoke({ id: 'two' }))
        : executePostgresModelCommand({ model, bindingId: 'Entry.named-command', databaseUrl: 'postgres://in-process-test-only',
            command: { name: 'entries.parent', version: 'v1' }, atomicOperations: [nested],
            message: { id: 'parent-operation', input: {}, targetKey: 'one', idempotencyKey: 'parent-operation' }, handler: () => invoke({ id: 'two' }) });
      if (shape === 'throwing') {
        await expect(pending).rejects.toBe(cause); expect(bodies).toBe(0); expect(order).toEqual(['named']);
        expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toEqual([]);
      } else {
        await pending; expect(bodies).toBe(1); expect(order).toEqual(['named', 'rest']);
      }
    }, 30_000);

  it('retains canonical submitted bytes and digest, replays original result after row removal, and conflicts on changed input', async () => {
    const input = { declaration: { value: 'submitted', count: 1 }, scopeHint: 'untrusted-business-field' };
    const handler = vi.fn(async () => ({ recorded: 'original result' }));
    const request = { model: 'Entry', identity: 'one', handler };
    await expect(executeFunctionNativePostgresModelEdit(execution(input), request)).resolves.toEqual({ recorded: 'original result' });
    const rows = await engine.query<{ input: { canonicalInput: string; inputDigest: string } }>('SELECT input FROM archimancy_command_inbox');
    const canonicalInput = canonicalJsonV1String(input);
    expect(rows.rows).toEqual([{ input: { canonicalInput, inputDigest: createHash('sha256').update(canonicalInput).digest('hex') } }]);
    await engine.query('DELETE FROM submitted_input_entries WHERE id = $1', ['one']);
    await expect(executeFunctionNativePostgresModelEdit(execution({ scopeHint: input.scopeHint, declaration: { count: 1, value: 'submitted' } }), request)).resolves.toEqual({ recorded: 'original result' });
    await expect(executeFunctionNativePostgresModelEdit(execution({ ...input, declaration: { value: 'changed', count: 1 } }), request)).rejects.toThrow('archimancy-command-input-conflict');
    expect(handler).toHaveBeenCalledOnce();
    expect((await engine.query('SELECT * FROM submitted_input_entries')).rows).toEqual([]);
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toHaveLength(1);
  }, 30_000);

  it('admits only kernel-completed lookup values, preserves genuine new-writer completion and joins unawaited entry', async () => {
    // Receipt/revalidators are explicitly inert authority ports here. The real
    // emitted HTTP cases separately use the canonical authority service.
    const principal = testApplicationPrincipal('lookup-completion');
    const writer: ApplicationAuthorizationReceipt = {
      apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: 'writer-receipt',
      application: 'test', operationId: 'archimancy://models/Entry/operations/edit', operationVersion: 'v1',
      catalogRevision: principal.catalogRevision, authorityRevision: principal.authorityRevision,
      principal, trustedContextDigest: principal.trustedContextDigest,
      matchedPermissionIds: [], matchedGrantIds: [], inputDigest: 'native-input-digest',
      target: { kind: 'target', model: 'Entry', identity: { id: 'one' } }, scopeEvidence: [],
      audience: 'test', transport: 'http', admittedAt: '2026-10-08T00:00:00Z',
    };
    const reader = { ...writer, id: 'reader-receipt', authorizationUse: 'result-read' as const };
    let writeAllowed = false, scopeReads = 0;
    const scope = async (_transaction: ApplicationPostgresTransactionSql, body: () => Promise<void>) => { await body(); };
    const configured: FunctionNativePostgresModelEditExecution = { ...execution({ original: true }),
      withinAuthorityTransaction: scope,
      resultReadAuthorizationReceipt: reader,
      authorizeNewWrite: async () => { writeAllowed = true; return writer; },
      revalidateAuthorization: async () => ({ allowed: true }),
    };
    const handler = vi.fn(async () => ({ recorded: 'original' }));
    const request = { model: 'Entry', identity: 'one', handler };
    await expect(withApplicationNativeResultLookup(() => true, () => ({ invented: true })))
      .rejects.toThrow('archimancy-command-result-read-denied');
    await expect(withApplicationNativeResultLookup(() => false, () => { throw undefined; }))
      .rejects.toThrow('archimancy-command-result-read-denied');
    await expect(withApplicationNativeResultLookup(() => writeAllowed, async () => {
      const pending = executeFunctionNativePostgresModelEdit(configured, request);
      Object.defineProperty(configured, 'withinAuthorityTransaction', { configurable: true, enumerable: true, get() { scopeReads++; throw new Error('LATE_LOOKUP_SCOPE_GETTER'); } });
      const result = await pending;
      return { result, outer: 'genuinely-admitted-writer' };
    })).resolves.toEqual({ result: { recorded: 'original' }, outer: 'genuinely-admitted-writer' });
    expect(scopeReads).toBe(0);
    Object.defineProperty(configured, 'withinAuthorityTransaction', { configurable: true, enumerable: true, writable: true, value: scope });
    writeAllowed = false;
    const original = await withApplicationNativeResultLookup(() => false, () => executeFunctionNativePostgresModelEdit(configured, request));
    expect(original).toEqual({ recorded: 'original' });
    await expect(withApplicationNativeResultLookup(() => false, () => original))
      .rejects.toThrow('archimancy-command-result-read-denied');
    let escaped: Promise<unknown> | undefined;
    const pending = withApplicationNativeResultLookup(() => false, () => {
      escaped = executeFunctionNativePostgresModelEdit({ ...configured,
        delivery: { ...configured.delivery, id: 'unawaited-operation', idempotencyKey: 'unawaited-operation' } }, request);
      void escaped.catch(() => {});
      return { invented: true };
    });
    await expect(pending).rejects.toThrow('archimancy-command-result-read-denied');
    if (!escaped) throw new Error('MISSING_UNAWAITED_KERNEL_PROMISE');
    await expect(escaped).rejects.toThrow('archimancy-command-result-read-denied');
    expect(handler).toHaveBeenCalledOnce();
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toHaveLength(1);
  }, 30_000);

  it('reads a participant inside an admitted edit, and refuses a model read after a replayed edit, naming the remedy', async () => {
    const other: ApplicationRuntimeModelContract = { ...model, name: 'Other', tableName: 'submitted_input_others' };
    await engine.exec(applicationModelMigrationSql(other));
    await engine.query('INSERT INTO submitted_input_others (id, spec, revision) VALUES ($1, $2::jsonb, $3)', ['x', JSON.stringify({ title: 'other row' }), 'r1']);
    const principal = testApplicationPrincipal('lookup-read-inside-edit');
    const writer: ApplicationAuthorizationReceipt = {
      apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: 'writer-receipt',
      application: 'test', operationId: 'archimancy://models/Entry/operations/edit', operationVersion: 'v1',
      catalogRevision: principal.catalogRevision, authorityRevision: principal.authorityRevision,
      principal, trustedContextDigest: principal.trustedContextDigest,
      matchedPermissionIds: [], matchedGrantIds: [], inputDigest: 'native-input-digest',
      target: { kind: 'target', model: 'Entry', identity: { id: 'one' } }, scopeEvidence: [],
      audience: 'test', transport: 'http', admittedAt: '2026-10-08T00:00:00Z',
    };
    let writeAllowed = false;
    const configured: FunctionNativePostgresModelEditExecution = { ...execution({ original: true }), models: [model, other],
      withinAuthorityTransaction: async (_transaction, body) => { await body(); },
      resultReadAuthorizationReceipt: { ...writer, id: 'reader-receipt', authorizationUse: 'result-read' },
      authorizeNewWrite: async () => { writeAllowed = true; return writer; },
      revalidateAuthorization: async () => ({ allowed: true }),
    };
    // The emitted HTTP route's shape: transaction runtime, result lookup, then the route's read clients around the handler.
    const Entry = createApplicationNativeModelHandle('Entry'), Other = createApplicationNativeModelHandle('Other');
    const route = (afterEdit: 'return-edit-result' | 'read-after-edit') => withApplicationNativeModelTransactionRuntime(
      Object.freeze({ edit: <TValue extends object, TIdentity, TResult>(modelRequest: ApplicationNativeModelTransactionRequest<TValue, TIdentity, TResult>) =>
        executeFunctionNativePostgresModelEdit(configured, modelRequest) }),
      () => withApplicationNativeResultLookup(() => writeAllowed, async () => withApplicationNativeModelReadClients(
        await applicationPostgresModelReadClients(adapter.client ?? "", configured.models), async () => {
          const result = await Entry.edit('one', async (locked: { update(patch: object): Promise<void> }) => {
            const read = await Other.require('x');
            await locked.update({ title: 'redeemed' });
            return { read: read.identity };
          });
          if (afterEdit === 'read-after-edit') await Entry.require('one');
          return result;
        })));
    await expect(route('read-after-edit')).resolves.toEqual({ read: 'x' });
    // A retry with the same idempotency key replays the retained result without a new writer admission.
    writeAllowed = false;
    await expect(route('return-edit-result')).resolves.toEqual({ read: 'x' });
    const refused = await route('read-after-edit').then(() => undefined, (error: unknown) => error);
    expect(refused).toMatchObject({ code: 'archimancy-command-lookup-only' });
    expect(String(refused)).toContain('Return the value from inside Model.edit');
  }, 30_000);

  it('captures a protected database time once and replays it without clock or handler re-entry', async () => {
    const statements: string[] = [];
    const base = adapter.client;
    if (!base) throw new Error('Missing fixture SQL');
    adapter.client = { ...base, async begin(run) { return base.begin(transaction => run({ ...transaction,
      async unsafe(query, parameters) { statements.push(query); return transaction.unsafe(query, parameters); },
    })); } };
    let escaped: (() => Promise<string>) | undefined;
    const handler = vi.fn(async (_target, context) => {
      escaped = context.recordingTime;
      const first = await context.recordingTime(), second = await context.recordingTime();
      expect(second).toBe(first); expect(context.now).toBe('2026-01-01T00:00:00.000Z');
      return { recordedAt: first };
    });
    const input = { declaration: 'clock-once' };
    const configured = { ...execution(input), delivery: { ...execution(input).delivery, recordedAt: '2026-01-01T00:00:00.000Z' } };
    const request = { model: 'Entry', identity: 'one', idempotencyKey: 'stable-business-operation', protectedRecordingTime: true, handler };
    const original = await executeFunctionNativePostgresModelEdit(configured, request);
    expect(original.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
    await engine.query('DELETE FROM submitted_input_entries');
    expect(await executeFunctionNativePostgresModelEdit({ ...configured, delivery: { ...configured.delivery, id: 'fresh-transport', idempotencyKey: 'fresh-transport' } }, request)).toEqual(original);
    expect(handler).toHaveBeenCalledOnce(); expect(statements.filter(query => query.includes('clock_timestamp()'))).toHaveLength(1);
    if (!escaped) throw new Error('Missing captured facet');
    await expect(escaped()).rejects.toThrow('participant-expired');
  }, 30_000);

  it('rejects a new participant lock after recording time and rolls the complete edit back', async () => {
    const other = { ...model, name: 'Other', tableName: 'clock_other_entries' };
    await engine.exec(applicationModelMigrationSql(other));
    await expect(executeFunctionNativePostgresModelEdit({ ...execution({}), models: [model, other] }, {
      model: 'Entry', identity: 'one', handler: async (_target, context) => {
        await context.recordingTime();
        await getApplicationNativeModelObject('Other', 'new-key');
        return { mustNotCommit: true };
      },
    })).rejects.toThrow('recording-clock-lock-phase-sealed');
    expect((await engine.query('SELECT * FROM archimancy_command_inbox')).rows).toEqual([]);
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toEqual([]);
    expect((await engine.query('SELECT spec FROM submitted_input_entries')).rows).toEqual([{ spec: { title: 'original row' } }]);
  }, 30_000);

  it('uses one captured time for primary and participant metadata, history, receipt and outbox', async () => {
    const slot = { ...model, name: 'ClockSlot', tableName: 'recording_clock_slots' };
    await engine.exec(applicationModelMigrationSql(slot));
    const time = '2026-10-08T12:34:56.789Z';
    const Changed = event('clock.changed.v1', { payload: type({ recordedAt: 'string' }) });
    let clockReads = 0;
    await engine.transaction(async sql => {
      const transaction: ApplicationPostgresTransactionSql = {
        json: value => JSON.stringify(value),
        async unsafe(query, parameters = []) {
          if (query.includes('clock_timestamp()')) { clockReads += 1; return [{ recording_time_ms: String(Date.parse(time)) }]; }
          return (await sql.query<Record<string, unknown>>(query, [...parameters])).rows;
        },
      };
      await executePostgresModelCommand({ model, models: [slot], transaction, history: true, historyModels: [slot.name],
        bindingId: 'clock-metadata', command: { name: 'clock-metadata', version: 'v1' }, outbox: [Changed],
        message: { id: 'clock-metadata', input: {}, targetKey: 'one', idempotencyKey: 'clock-metadata', recordedAt: '2000-01-01T00:00:00.000Z' },
        async handler(target, _input, context) {
          expect(await getApplicationNativeModelObject(slot.name, 'new-slot', { forEdit: true })).toBeUndefined();
          const recordedAt = await currentApplicationNativeModelEditContext().recordingTime();
          target.patch({ spec: { title: 'updated' } });
          await insertApplicationNativeModelObject(slot.name, { id: 'new-slot', recordedAt });
          context.emit(Changed, { recordedAt });
          return { recordedAt };
        },
      });
    });
    expect(clockReads).toBe(1);
    for (const [table, column, count] of [
      ['submitted_input_entries', 'updated_at', 1], ['recording_clock_slots', 'created_at', 1],
      ['recording_clock_slots', 'updated_at', 1],
      ['archimancy_model_history', 'recorded_at', 2], ['archimancy_command_inbox', 'received_at', 1],
      ['archimancy_command_results', 'completed_at', 1], ['archimancy_event_outbox', 'created_at', 1],
      ['archimancy_public_stream_events', 'recorded_at', 1],
    ] as const) {
      const rows = (await engine.query<Record<string, Date>>(`SELECT ${column} FROM ${table}`)).rows;
      expect(rows, table).toHaveLength(count);
      expect(rows.map(row => row[column]?.toISOString()), table).toEqual(Array(count).fill(time));
    }
    const result = (await engine.query<{ output: { recordedAt: string } }>('SELECT output FROM archimancy_command_results')).rows[0];
    expect(result?.output).toEqual({ recordedAt: time });
    const outbox = (await engine.query<{ envelope: { recordedAt: string } }>('SELECT stream.envelope FROM archimancy_event_outbox outbox JOIN archimancy_public_stream_events stream ON stream.id = outbox.id')).rows[0];
    expect(outbox?.envelope.recordedAt).toBe(time);
  }, 30_000);

  it('captures submitted input before a handler can mutate its object', async () => {
    const input = { title: 'original input' };
    const canonicalInput = canonicalJsonV1String(input);
    await executeFunctionNativePostgresModelEdit(execution(input), {
      model: 'Entry', identity: 'one', handler: async () => {
        input.title = 'changed during callback';
        return { accepted: true };
      },
    });
    const rows = await engine.query<{ input: { canonicalInput: string } }>('SELECT input FROM archimancy_command_inbox');
    expect(rows.rows[0]?.input.canonicalInput).toBe(canonicalInput);
  }, 30_000);

  it('refuses missing trigger input rather than substituting an empty object', async () => {
    const { input: _input, ...delivery } = execution({}).delivery;
    const handler = vi.fn(async () => ({ accepted: true }));
    await expect(Reflect.apply(executeFunctionNativePostgresModelEdit, undefined, [
      { ...execution({}), delivery }, { model: 'Entry', identity: 'one', handler },
    ])).rejects.toMatchObject({ code: 'CANONICAL_JSON_UNDEFINED' });
    expect(handler).not.toHaveBeenCalled();
    expect((await engine.query('SELECT * FROM archimancy_command_inbox')).rows).toEqual([]);
  }, 30_000);

  it('revalidates current result-read on the actual native kernel path and leaves the original receipt intact on denial', async () => {
    const principal = testApplicationPrincipal('native-reader');
    const receipt: ApplicationAuthorizationReceipt = {
      apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: 'native-receipt',
      application: 'test', operationId: 'archimancy://models/Entry/operations/edit', operationVersion: 'v1',
      catalogRevision: principal.catalogRevision, authorityRevision: principal.authorityRevision,
      principal, trustedContextDigest: principal.trustedContextDigest,
      matchedPermissionIds: [], matchedGrantIds: [], inputDigest: 'native-input-digest',
      target: { kind: 'target', model: 'Entry', identity: { id: 'one' } }, scopeEvidence: [],
      audience: 'test', transport: 'http', admittedAt: '2026-10-07T00:00:00.000Z',
    };
    let resultReadAllowed = true;
    const boundaries: string[] = [];
    const revalidateAuthorization: NonNullable<FunctionNativePostgresModelEditExecution['revalidateAuthorization']> = async (_receipt, boundary, context) => {
      boundaries.push(boundary);
      await context.transaction.unsafe('SELECT 1 AS current_authority_check');
      return boundary !== 'result-read' || resultReadAllowed
        ? { allowed: true }
        : { allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED', message: 'not public' };
    };
    const base = execution({ title: 'original business input' });
    const protectedExecution = {
      ...base, revalidateAuthorization,
      delivery: { ...base.delivery, authorizationReceipt: receipt,
        context: { values: {}, digest: principal.trustedContextDigest } },
    };
    const handler = vi.fn(async () => ({ privateResult: 'original result' }));
    const request = { model: 'Entry', identity: 'one', handler };
    await expect(executeFunctionNativePostgresModelEdit(protectedExecution, request)).resolves.toEqual({ privateResult: 'original result' });
    await engine.query('DELETE FROM submitted_input_entries WHERE id = $1', ['one']);
    resultReadAllowed = false;
    await expect(executeFunctionNativePostgresModelEdit(protectedExecution, request)).rejects.toThrow('archimancy-command-result-read-denied');
    const retained = await engine.query<{ output: object }>('SELECT output FROM archimancy_command_results');
    expect(retained.rows).toEqual([{ output: { returned: true, value: { privateResult: 'original result' } } }]);
    resultReadAllowed = true;
    await expect(executeFunctionNativePostgresModelEdit(protectedExecution, request)).resolves.toEqual({ privateResult: 'original result' });
    expect(boundaries).toEqual(['pre-commit', 'result-read', 'result-read']);
    expect(handler).toHaveBeenCalledOnce();
    expect((await engine.query('SELECT * FROM submitted_input_entries')).rows).toEqual([]);
    expect((await engine.query('SELECT * FROM archimancy_command_inbox')).rows).toHaveLength(1);
  }, 30_000);
});
