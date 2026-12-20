import { createApplicationOperationAuthorityRuntime } from '../../operations/src/runtime.js';
import type { ApplicationOperationCatalog } from '@archimancy/core';
import { app, command, event } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { type } from '@archimancy/archimancy/dsl';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applicationModelMigrationSql, type ApplicationModelCommandParticipantClient, type ApplicationRuntimeModelContract } from '../src/application-models.js';
import { recordPostgresModelCommandTerminalFailure, executePostgresModelCommand, type PostgresModelCommandExecution } from '../src/model-command-postgres-runtime.js';
import { currentApplicationNativeModelEditContext, withApplicationNativeModelClients, withApplicationNativeModelEditContext,
  withApplicationNativeModelTransactionRuntime, type ApplicationNativeModelEditContext,
  type ApplicationNativeModelTransactionRuntime } from '../src/native-model-execution.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

function publicFixture() {
  const application = app('protected-recording-options');
  const records = model('protected_recording_options', { id: field.text('id').primaryKey(), count: field.integer('count').notNull() }, { name: 'ProtectedRecordingOptions' });
  const database = application.database.postgres('main', { schema: { records } });
  return application.model(records, { name: 'ProtectedRecordingOptions', database });
}

function context(protectedRecordingTime = false): ApplicationNativeModelEditContext {
  return Object.freeze({ commandId: 'operation', attempt: 1, now: '2026-01-01T00:00:00.000Z',
    protectedRecordingTime, recordingTime: async () => '2026-10-08T08:00:00.123Z', id: () => 'stable-id' });
}

function participant() {
  const get = vi.fn(async () => ({ id: 'one', spec: { id: 'one', count: 0 }, revision: 'original' }));
  const client: ApplicationModelCommandParticipantClient = { get, async query() { return { items: [] }; },
    async create() { throw new Error('unused'); }, async patch() { throw new Error('unused'); }, async delete() {} };
  return { get, client };
}

describe('public native Model.edit recording-clock option', () => {
  it.each([undefined, { recordingTime: 'database' as const }])('forwards the closed option without moving the callback (%j)', async options => {
    const Record = publicFixture(), handler = vi.fn(async () => ({ accepted: true }));
    const captured: Array<{ identity: unknown; handler: unknown; protectedRecordingTime: boolean | undefined }> = [];
    const runtime: ApplicationNativeModelTransactionRuntime = { async edit(request) {
      captured.push({ identity: request.identity, handler: request.handler, protectedRecordingTime: request.protectedRecordingTime });
      throw new Error('forwarding-probe');
    } };
    await expect(withApplicationNativeModelTransactionRuntime(runtime, () => Record.edit('one', handler, options))).rejects.toThrow('forwarding-probe');
    expect(captured).toEqual([{ identity: 'one', handler, protectedRecordingTime: options ? true : undefined }]);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([null, false, 'database', {}, { recordingTime: 'envelope' }, { recordingTime: 'database', extra: true }])('rejects invalid option %j before runtime authority', async options => {
    const Record = publicFixture(), touched = vi.fn();
    const runtime: ApplicationNativeModelTransactionRuntime = { async edit() { touched(); throw new Error('must not enter'); } };
    await expect(Promise.resolve().then(() => withApplicationNativeModelTransactionRuntime(runtime, () => Reflect.apply(Record.edit, undefined,
      ['one', async () => ({}), options])))).rejects.toThrow('recording-time-option-invalid');
    expect(touched).not.toHaveBeenCalled();
  });

  it('snapshots the option once rather than forwarding a live options object', async () => {
    const Record = publicFixture(); let reads = 0;
    const options = { get recordingTime() { reads += 1; return 'database' as const; } };
    const runtime: ApplicationNativeModelTransactionRuntime = { async edit(request) {
      expect(request.protectedRecordingTime).toBe(true); throw new Error('forwarding-probe');
    } };
    await expect(withApplicationNativeModelTransactionRuntime(runtime, () => Record.edit('one', async () => ({}), options))).rejects.toThrow('forwarding-probe');
    expect(reads).toBe(1);
  });

  it('refuses a nested opt-in under a legacy boundary before its participant read', async () => {
    const Record = publicFixture(), p = participant();
    await expect(withApplicationNativeModelClients({ ProtectedRecordingOptions: p.client }, () =>
      withApplicationNativeModelEditContext(context(), () => Record.edit('one', async () => ({}), { recordingTime: 'database' }))))
      .rejects.toThrow('protected-boundary-required');
    expect(p.get).not.toHaveBeenCalled();
  });

  it.each([undefined, { recordingTime: 'database' as const }])('inherits a protected outer context in the active-client path (%j)', async options => {
    const Record = publicFixture(), p = participant(), outer = context(true);
    const result = await withApplicationNativeModelClients({ ProtectedRecordingOptions: p.client }, () =>
      withApplicationNativeModelEditContext(outer, () => Record.edit('one', async (_target, inherited) => {
        expect(inherited).toEqual(outer); expect(inherited.protectedRecordingTime).toBe(true); return { accepted: true };
      }, options)));
    expect(result).toEqual({ accepted: true }); expect(p.get).toHaveBeenCalledOnce();
  });
});

const primary: ApplicationRuntimeModelContract = { name: 'RecordingPrimary', tableName: 'recording_primary', provider: 'postgres',
  database: 'test', clusterName: 'test', secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_RECORDING',
  constraints: [], indexes: [], retention: { mode: 'retain' } };
const secondary: ApplicationRuntimeModelContract = { ...primary, name: 'RecordingSecondary', tableName: 'recording_secondary' };
const Changed = event('recording.changed.v1', { payload: type({ accepted: 'boolean' }) });
const Dispatch = command('recording.dispatch.v1', { input: type({}), output: type({ accepted: 'boolean' }) });

describe('protected recording option at the owning command kernel', () => {
  let engine: PGlite, sql: ApplicationPostgresSql;
  let queries: { query: string; parameters: readonly unknown[] }[];
  beforeEach(async () => {
    queries = [];
    engine = new PGlite();
    for (const definition of [primary, secondary]) {
      await engine.exec(applicationModelMigrationSql(definition));
      await engine.query(`INSERT INTO ${definition.tableName} (id, spec, revision) VALUES ($1, $2::jsonb, $3)`, ['one', JSON.stringify({ count: 0 }), 'original']);
    }
    sql = { async unsafe(query, parameters = []) { queries.push({ query, parameters }); return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows; },
      async begin(run) { return engine.transaction(transaction => run({
        async unsafe(query, parameters = []) { queries.push({ query, parameters }); return (await transaction.query<Record<string, unknown>>(query, [...parameters])).rows; },
        json: value => JSON.stringify(value),
      })); }, async end() {} };
  });
  afterEach(async () => { await engine.close(); });
  const run = (handler: PostgresModelCommandExecution<object, object, object, object>['handler'], protectedRecordingTime = true) =>
    sql.begin(transaction => executePostgresModelCommand({ transaction, model: primary, models: [secondary], bindingId: 'Recording.edit', protectedRecordingTime,
      command: { name: 'recording.edit', version: 'v1' }, outbox: [Changed], commands: [Dispatch],
      message: { id: 'recording-operation', input: {}, targetKey: 'one', idempotencyKey: 'recording-operation', recordedAt: '2026-01-01T00:00:00.000Z' }, handler }));

  const preparedAuthority = async () => {
    const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'native-kernel-lock-order', revision: 'catalog-1', digest: `sha256:${'d'.repeat(64)}`, state: 'proposed',
      operations: [{ apiVersion: 'archimancy.operation/v1alpha1', id: 'archimancy://models/RecordingPrimary/operations/update',
        version: 'v1', name: 'update', kind: 'model.update',
        input: { digest: `sha256:${'a'.repeat(64)}`, schema: {} }, output: { digest: `sha256:${'b'.repeat(64)}`, schema: {} }, errors: {},
        authority: { classification: 'assigned', grantable: false, delegable: false,
          checks: ['admission', 'execution', 'pre-commit'], defaultScope: { kind: 'all' } },
        transports: [], placement: { nodeId: 'handler.recording', runtime: 'command-processor' } }] };
    // Genuine existing facade and owning SQL engine, prepared OUTSIDE business
    // transaction. No principal/grant or public-native authority is fabricated.
    const authority = createApplicationOperationAuthorityRuntime({ application: catalog.application, catalog, sql });
    await authority.prepare(); queries = []; return authority;
  };

  it('enters the actual catalog/authority facade before native business locks and preserves the protected recording frontier', async () => {
    const authority = await preparedAuthority();
    await sql.begin(transaction => executePostgresModelCommand({ transaction, model: primary, bindingId: 'Recording.scoped', protectedRecordingTime: true,
      command: { name: 'recording.scoped', version: 'v1' },
      message: { id: 'scoped-operation', input: {}, targetKey: 'one', idempotencyKey: 'scoped-operation' },
      withinAuthorityTransaction: (actual, body) => { expect(actual).toBe(transaction); return authority.withinTransaction(actual, body); },
      async handler(target) { await currentApplicationNativeModelEditContext().recordingTime(); target.patch({ spec: { count: 1 } }); return {}; } }));
    const catalog = queries.findIndex(row => row.parameters[0] === 'archimancy.catalog:native-kernel-lock-order');
    const application = queries.findIndex(row => row.parameters[0] === 'archimancy.authority:native-kernel-lock-order');
    const target = queries.findIndex(row => typeof row.parameters[0] === 'string' && row.parameters[0].startsWith('target:'));
    expect(catalog).toBe(0); expect(application).toBeGreaterThan(catalog); expect(target).toBeGreaterThan(application);
    expect((await engine.query('SELECT spec FROM recording_primary')).rows).toEqual([{ spec: { count: 1 } }]);
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toHaveLength(1);
    // One in-process SQL transaction/order observation, NOT two-connection
    // deadlock/replica/profile or public receipt/permission qualification.
  }, 30_000);

  it('rolls back actual native model/journal work when the scoped facade body fails after kernel completion', async () => {
    const authority = await preparedAuthority(), cause = new Error('NEUTRAL_AUTHORITY_SCOPE_FAILED');
    await expect(sql.begin(transaction => executePostgresModelCommand({ transaction, model: primary, bindingId: 'Recording.scope-failure',
      command: { name: 'recording.scope-failure', version: 'v1' },
      message: { id: 'scope-failure', input: {}, targetKey: 'one', idempotencyKey: 'scope-failure' },
      withinAuthorityTransaction: (actual, body) => authority.withinTransaction(actual, async () => { await body(); throw cause; }),
      async handler(target) { target.patch({ spec: { count: 1 } }); return {}; } }))).rejects.toBe(cause);
    expect((await engine.query('SELECT spec FROM recording_primary')).rows).toEqual([{ spec: { count: 0 } }]);
    for (const table of ['archimancy_command_inbox', 'archimancy_command_results', 'archimancy_model_history'])
      expect((await engine.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
  }, 30_000);

  it('cannot catch a duplicate scoped dispatch and commit the first actual model/journal prefix', async () => {
    const authority = await preparedAuthority(); let calls = 0;
    await expect(sql.begin(transaction => executePostgresModelCommand({ transaction, model: primary, bindingId: 'Recording.scope-duplicate',
      command: { name: 'recording.scope-duplicate', version: 'v1' },
      message: { id: 'scope-duplicate', input: {}, targetKey: 'one', idempotencyKey: 'scope-duplicate' },
      withinAuthorityTransaction: (actual, body) => authority.withinTransaction(actual, async () => { await body(); try { await body(); } catch {} }),
      async handler(target) { calls++; target.patch({ spec: { count: 1 } }); return {}; } }))).rejects.toThrow('SCOPE_UNAVAILABLE');
    expect(calls).toBe(1); expect((await engine.query('SELECT spec FROM recording_primary')).rows).toEqual([{ spec: { count: 0 } }]);
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toEqual([]);
  }, 30_000);

  it('enters the genuine scope before terminal-result locks and rolls back a post-body scope failure', async () => {
    const authority = await preparedAuthority(), cause = new Error('NEUTRAL_TERMINAL_SCOPE_FAILED');
    await expect(recordPostgresModelCommandTerminalFailure({ sql, model: primary, bindingId: 'Recording.failed',
      command: { name: 'recording.failed', version: 'v1' },
      message: { id: 'terminal-operation', input: {}, targetKey: 'one', idempotencyKey: 'terminal-operation' },
      withinAuthorityTransaction: (transaction, body) => authority.withinTransaction(transaction, async () => { await body(); throw cause; }),
    }, { code: 'processing_failed', attempts: 2 })).rejects.toBe(cause);
    expect(queries[0]?.parameters[0]).toBe('archimancy.catalog:native-kernel-lock-order');
    expect(queries[1]?.parameters[0]).toBe('archimancy.authority:native-kernel-lock-order');
    expect(queries.some(row => row.query.startsWith('INSERT INTO archimancy_command_results'))).toBe(true);
    expect((await engine.query('SELECT * FROM archimancy_command_inbox')).rows).toEqual([]);
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toEqual([]);
  }, 30_000);

  it.each(['primary-patch', 'primary-delete', 'participant-create', 'participant-patch', 'participant-delete', 'emit', 'send'] as const)
    ('refuses %s before capture and rolls the entire attempt back', async action => {
      await expect(run(async (target, _input, commandContext) => {
        const client = commandContext.models[secondary.name]; if (!client) throw new Error('missing participant');
        if (action === 'primary-patch') target.patch({ spec: { count: 1 } });
        else if (action === 'primary-delete') target.delete();
        else if (action === 'participant-create') await client.create({ id: 'new', spec: { count: 1 } });
        else if (action === 'participant-patch') await client.patch({ id: 'one' }, { spec: { count: 1 } });
        else if (action === 'participant-delete') await client.delete({ id: 'one' });
        else if (action === 'emit') commandContext.emit(Changed, { accepted: true });
        else commandContext.send(Dispatch, {}, { targetKey: 'one' });
        return {};
      })).rejects.toThrow('required-before-mutation');
      for (const definition of [primary, secondary]) expect((await engine.query(`SELECT id, spec FROM ${definition.tableName}`)).rows)
        .toEqual([{ id: 'one', spec: { count: 0 } }]);
      for (const table of ['archimancy_command_inbox', 'archimancy_command_results', 'archimancy_event_outbox', 'archimancy_command_outbox'])
        expect((await engine.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
    }, 30_000);

  it('accepts protected mutations and effects only after the shared clock captures', async () => {
    await run(async (target, _input, commandContext) => {
      const client = commandContext.models[secondary.name]; if (!client) throw new Error('missing participant');
      // Rows this handler writes below are read for edit: a shared read then a write of the same row is refused.
      await client.get({ id: 'one' }, { forEdit: true }); await client.get({ id: 'new' }, { forEdit: true });
      const nativeContext = currentApplicationNativeModelEditContext();
      expect(nativeContext.protectedRecordingTime).toBe(true); expect(Object.isFrozen(nativeContext)).toBe(true);
      const recordedAt = await nativeContext.recordingTime();
      target.patch({ spec: { count: 1 } });
      await client.patch({ id: 'one' }, { spec: { count: 1 } });
      await client.create({ id: 'new', spec: { count: 1 } });
      commandContext.emit(Changed, { accepted: true }); commandContext.send(Dispatch, {}, { targetKey: 'one' });
      return { recordedAt };
    });
    expect((await engine.query('SELECT spec FROM recording_primary')).rows).toEqual([{ spec: { count: 1 } }]);
    expect((await engine.query('SELECT id, spec FROM recording_secondary ORDER BY id')).rows)
      .toEqual([{ id: 'new', spec: { count: 1 } }, { id: 'one', spec: { count: 1 } }]);
    expect((await engine.query('SELECT * FROM archimancy_event_outbox')).rows).toHaveLength(1);
    expect((await engine.query('SELECT * FROM archimancy_command_outbox')).rows).toHaveLength(1);
  }, 30_000);

  it('cannot commit after a callback catches a protected mutation violation', async () => {
    await expect(run(async target => {
      try { target.patch({ spec: { count: 1 } }); } catch {}
      return { attempted: true };
    })).rejects.toThrow('recording-clock-poisoned');
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toEqual([]);
    expect((await engine.query('SELECT spec FROM recording_primary')).rows).toEqual([{ spec: { count: 0 } }]);
  }, 30_000);

  it('keeps legacy mutation without capture when the option is omitted', async () => {
    await run(async target => { expect(currentApplicationNativeModelEditContext().protectedRecordingTime).toBe(false); target.patch({ spec: { count: 1 } }); return {}; }, false);
    expect((await engine.query('SELECT spec FROM recording_primary')).rows).toEqual([{ spec: { count: 1 } }]);
  }, 30_000);
});
