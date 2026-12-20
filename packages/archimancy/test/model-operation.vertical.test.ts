// typecast-file-boundary: negative fixtures and the runner harness cross typed overload boundaries deliberately.
import { PGlite } from '@electric-sql/pglite';
import { app, applicationGraphFor, applicationModelOperationReceipt, event, type } from '@archimancy/archimancy';
import { applicationOperationReceiptColumns, field, model } from '@archimancy/archimancy/drizzle';
import { getTableColumns } from 'drizzle-orm';
import type { ApplicationCommandHandlerNode, ApplicationCommandNode } from '@archimancy/core';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  type ApplicationModelOperationContract,
  applicationModelOperationRequestDigest,
  runApplicationModelOperation,
} from '../src/application-model-operations.js';
import {
  type ApplicationModelCommandContext,
  type ApplicationModelCommandTarget,
  type ApplicationRuntimeModelContract,
  applicationModelMigrationSql,
} from '../src/application-models.js';
import { applicationCommandPrincipalValues } from '../src/command-principal.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import { applicationModelOperationDeclaration } from '../src/native-models.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

function schema() {
  const counters = model('neutral_counters', {
    id: field.text('id').primaryKey(),
    generation: field.integer('generation').notNull(),
    value: field.integer('value').notNull(),
  }, { name: 'Counter' });
  const changes = model('neutral_counter_changes', {
    id: field.uuid('id').primaryKey(),
    request: field.jsonb('request').notNull(),
    requestDigest: field.text('request_digest').notNull().default(''),
    generation: field.integer('generation').notNull().default(0),
    outcome: field.text('outcome').notNull().default('rejected'),
    rejectionCode: field.text('rejection_code').notNull().default(''),
    operatedByPrincipalId: field.text('operated_by_principal_id').notNull().default(''),
    operatedAt: field.timestamp('operated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    previousValue: field.integer('previous_value'),
  }, { name: 'CounterChange' });
  const plain = model('neutral_plain_rows', { id: field.text('id').primaryKey(), value: field.integer('value').notNull() }, { name: 'Plain' });
  const resets = model('neutral_counter_resets', {
    id: field.text('id').primaryKey(), request: field.jsonb('request').notNull(), outcome: field.text('outcome').notNull().default(''),
  }, { name: 'Reset' });
  return { counters, changes, plain, resets };
}
const request = type({ request: { counterId: 'string > 0', expectedGeneration: 'number.integer >= 0', value: 'number.integer' }, '+': 'reject' });

function declare() {
  const tables = schema();
  const application = app('neutral-model-operation');
  const database = application.database.postgres('counters', { schema: tables });
  const Counter = application.model(tables.counters, { name: 'Counter', database });
  const CounterChange = application.model(tables.changes, { name: 'CounterChange', database });
  const Plain = application.model(tables.plain, { name: 'Plain', database });
  const Reset = application.model(tables.resets, { name: 'Reset', database });
  return { application, Counter, CounterChange, Plain, Reset };
}

describe('Model.operation declaration', () => {
  test('lowers to the record create with a closed identity-plus-request input, and owns the record and target writes', () => {
    const { application, Counter, CounterChange, Reset } = declare();
    const SetCounter = Counter.operation('set', { input: request, record: CounterChange, rejections: ['unchanged'], fence: 'request.expectedGeneration' },
      async ({ request }, context) => {
        const counter = await context.target(request.counterId);
        if (counter.value?.value === request.value) context.reject('unchanged');
        counter.update({ value: request.value });
        return { outcome: 'set' };
      });
    expect(SetCounter).toBe(CounterChange.create);
    const graph = applicationGraphFor(application.composition);
    const handlers = graph?.nodes.filter((node): node is ApplicationCommandHandlerNode => node.kind === 'commandHandler') ?? [];
    const create = handlers.find(node => node.name === 'CounterChange-models.CounterChange.create.v1');
    expect(create?.handlerSource).toContain('"apiVersion":"archimancy.modelOperation/v1"');
    expect(create?.handlerSource).toContain('"rejections":["unchanged","stale-generation","generation-exhausted"]');
    expect(create?.transaction.models.map(reference => reference.nodeId)).toEqual(expect.arrayContaining(['model.counter', 'model.counter-change']));
    for (const name of ['Counter-models.Counter.create.v1', 'Counter-models.Counter.update.v1', 'Counter-models.Counter.delete.v1',
      'CounterChange-models.CounterChange.update.v1', 'CounterChange-models.CounterChange.delete.v1']) {
      expect(handlers.find(node => node.name === name)?.beforeCommit?.source).toContain('ARCHIMANCY_MODEL_OPERATION_OWNED');
    }
    const command = graph?.nodes.find((node): node is ApplicationCommandNode => node.kind === 'command' && node.name === 'models.CounterChange.create.v1');
    const input = command?.contract.input.jsonSchema as { properties?: Record<string, unknown> };
    expect(Object.keys(input.properties ?? {}).sort()).toEqual(['id', 'request']);
    // A second operation on the same target keeps the one target protection.
    expect(() => Counter.operation('reset', { input: request, record: Reset }, async () => ({ outcome: 'reset' }))).not.toThrow();
  });

  test('refuses declarations it cannot own', () => {
    const { Counter, CounterChange, Plain } = declare();
    const handler = async () => ({ outcome: 'set' });
    expect(() => Counter.operation('set', { input: type({ missing: 'string' }), record: CounterChange }, handler)).toThrow('ARCHIMANCY_MODEL_OPERATION_INPUT_UNRECORDED');
    expect(() => Counter.operation('set', { input: request, record: Counter as never }, handler)).toThrow('ARCHIMANCY_MODEL_OPERATION_RECORD_REQUIRED');
    expect(() => Counter.operation('set', { input: request, record: CounterChange, rejections: ['stale-generation' as never] }, handler)).toThrow('ARCHIMANCY_MODEL_OPERATION_REJECTION_INVALID');
    expect(() => Counter.operation('set', { input: request, record: CounterChange, fence: 'other.expectedGeneration' }, handler)).toThrow('ARCHIMANCY_MODEL_OPERATION_FENCE_INVALID');
    expect(() => Plain.operation('set', { input: request, record: CounterChange, fence: 'request.expectedGeneration' }, handler)).toThrow('needs an integer generation column');
    expect(() => Counter.operation('Set Counter', { input: request, record: CounterChange }, handler)).toThrow('ARCHIMANCY_MODEL_OPERATION_NAME_INVALID');
  });

  test('describes the opt-in receipt read', () => {
    const { changes } = schema();
    const receipt = applicationModelOperationReceipt(changes);
    expect(receipt.input({ id: '00000000-0000-4000-8000-000000000000', extra: true })).toBeInstanceOf(type.errors);
    expect(receipt.output(null)).toBeNull();
    expect(receipt.output({ status: 'retained-operation', operation: { id: 'x' } })).toBeInstanceOf(type.errors);
  });
});

describe('runApplicationModelOperation', () => {
  const contract: ApplicationModelOperationContract = {
    apiVersion: 'archimancy.modelOperation/v1', name: 'set', model: 'Counter', modelIdentity: 'id', record: 'CounterChange', recordIdentity: 'id',
    input: ['request'], rejections: ['unchanged', 'stale-generation', 'generation-exhausted'], fence: ['request', 'expectedGeneration'],
    stamps: { requestDigest: 'requestDigest', generation: 'generation', principal: 'operatedByPrincipalId', time: 'operatedAt', outcome: 'outcome', rejection: 'rejectionCode' },
  };
  function harness(existing?: Record<string, unknown>, principal: object | null = { id: 'operator', kind: 'human' }) {
    const writes: unknown[] = [];
    let recorded: Record<string, unknown> = {};
    const record = { identity: 'op-1', value: {}, patch(patch: { spec: Record<string, unknown> }) { recorded = { ...recorded, ...patch.spec }; } } as unknown as ApplicationModelCommandTarget<object, object>;
    const context = {
      now: '2026-11-23T12:00:00.000Z',
      ...(principal ? { principal } : {}),
      models: { Counter: {
        async get() { return existing ? { id: 'c', spec: existing } : undefined; },
        async create(value: unknown) { writes.push(['create', value]); return value; },
        async patch(ref: unknown, patch: unknown) { writes.push(['patch', ref, patch]); return patch; },
      } },
    } as unknown as ApplicationModelCommandContext;
    const run = (input: object, handler: (request: never, context: never) => unknown) =>
      runApplicationModelOperation(contract, record, { id: 'op-1', ...input }, context, handler as (request: object, context: object) => unknown);
    return { run, writes, recorded: () => recorded };
  }
  const input = (expectedGeneration: number, value: number) => ({ request: { counterId: 'c', expectedGeneration, value } });
  type Context = { target(key: string, observe?: (current: { value: number } | undefined) => object): Promise<{ value?: { value: number }; update(patch: object): void }>; reject(code: string, fields?: object): never };

  test('stamps the record and writes the target once with the next generation', async () => {
    const h = harness();
    await h.run(input(0, 3), async ({ request }: { request: { counterId: string; value: number } }, context: Context) => {
      const counter = await context.target(request.counterId, current => ({ previousValue: current?.value ?? null }));
      counter.update({ value: request.value });
      return { outcome: 'set' };
    });
    expect(h.writes).toEqual([['create', { id: 'c', spec: { id: 'c', value: 3, generation: 1 } }]]);
    expect(h.recorded()).toEqual({
      request: input(0, 3).request, requestDigest: applicationModelOperationRequestDigest('Counter.set', input(0, 3)),
      operatedByPrincipalId: 'operator', operatedAt: '2026-11-23T12:00:00.000Z', previousValue: null, outcome: 'set', rejectionCode: '', generation: 1,
    });
  });

  test('leaves an omitted optional input property out of the request and its digest, and attributes a framework actor to its causal principal', async () => {
    const optional: ApplicationModelOperationContract = { ...contract, input: ['request', 'note'], fence: undefined } as unknown as ApplicationModelOperationContract;
    let recorded: Record<string, unknown> = {};
    const record = { identity: 'op-2', value: {}, patch(patch: { spec: Record<string, unknown> }) { recorded = { ...recorded, ...patch.spec }; } } as unknown as ApplicationModelCommandTarget<object, object>;
    const context = {
      now: '2026-11-23T12:00:00.000Z',
      principal: { id: 'relay-actor', kind: 'service', authenticationMethod: 'archimancy-framework-actor/neutral-relay', causalPrincipalId: 'upstream:subject-1' },
      models: { Counter: { async get() { return undefined; }, async create(value: unknown) { return value; }, async patch() { return {}; } } },
    } as unknown as ApplicationModelCommandContext;
    await runApplicationModelOperation(optional, record, { id: 'op-2', request: { counterId: 'c' } }, context, (async () => ({ outcome: 'set' })) as (request: object, context: object) => unknown);
    expect(recorded).not.toHaveProperty('note');
    expect(recorded.requestDigest).toBe(applicationModelOperationRequestDigest('Counter.set', { request: { counterId: 'c' } }));
    expect(recorded.operatedByPrincipalId).toBe('upstream:subject-1');
  });

  test('retains fence and domain rejections, keeps observed fields and discards the staged write', async () => {
    const stale = harness({ id: 'c', generation: 4, value: 3 });
    await stale.run(input(3, 5), async ({ request }: { request: { counterId: string } }, context: Context) => {
      await context.target(request.counterId, current => ({ previousValue: current?.value ?? null }));
      throw new Error('domain code must not run after a stale fence');
    });
    expect(stale.writes).toEqual([]);
    expect(stale.recorded()).toMatchObject({ outcome: 'rejected', rejectionCode: 'stale-generation', generation: 4, previousValue: 3 });

    const exhausted = harness({ id: 'c', generation: 2_147_483_647, value: 3 });
    await exhausted.run(input(2_147_483_647, 5), async ({ request }: { request: { counterId: string } }, context: Context) => {
      await context.target(request.counterId);
      return { outcome: 'set' };
    });
    expect(exhausted.recorded()).toMatchObject({ outcome: 'rejected', rejectionCode: 'generation-exhausted' });

    const unchanged = harness({ id: 'c', generation: 1, value: 3 });
    await unchanged.run(input(1, 3), async ({ request }: { request: { counterId: string; value: number } }, context: Context) => {
      const counter = await context.target(request.counterId);
      counter.update({ value: request.value });
      context.reject('unchanged', { previousValue: counter.value?.value });
    });
    expect(unchanged.writes).toEqual([]);
    expect(unchanged.recorded()).toMatchObject({ outcome: 'rejected', rejectionCode: 'unchanged', generation: 1, previousValue: 3 });
  });

  test('refuses an undeclared rejection, a reopened or unopened fenced target, a missing principal and an authored rejected outcome', async () => {
    const open = async ({ request }: { request: { counterId: string } }, context: Context) => context.target(request.counterId);
    await expect(harness().run(input(0, 1), (_request: never, context: Context) => context.reject('other'))).rejects.toThrow('ARCHIMANCY_MODEL_OPERATION_REJECTION_UNDECLARED');
    await expect(harness().run(input(0, 1), async (value: { request: { counterId: string } }, context: Context) => {
      await open(value, context); await open(value, context); return { outcome: 'set' };
    })).rejects.toThrow('ARCHIMANCY_MODEL_OPERATION_TARGET_REOPENED');
    await expect(harness().run(input(0, 1), async () => ({ outcome: 'set' }))).rejects.toThrow('ARCHIMANCY_MODEL_OPERATION_TARGET_REQUIRED');
    await expect(harness(undefined, null).run(input(0, 1), async () => ({ outcome: 'set' }))).rejects.toThrow('ARCHIMANCY_MODEL_OPERATION_PRINCIPAL_REQUIRED');
    await expect(harness().run(input(0, 1), async (value: { request: { counterId: string } }, context: Context) => {
      await open(value, context); return { outcome: 'rejected' };
    })).rejects.toThrow('ARCHIMANCY_MODEL_OPERATION_RESULT_INVALID');
  });
});

describe('Model.operation rejection atomicity (PostgreSQL / PGlite)', () => {
  const runtimeModel = (name: string, tableName: string): ApplicationRuntimeModelContract => ({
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
  });
  const counterModel = runtimeModel('Counter', 'op_atomicity_counters');
  const changeModel = runtimeModel('CounterChange', 'op_atomicity_counter_changes');
  const sideEffectModel = runtimeModel('SideEffect', 'op_atomicity_side_effects');
  const CounterAdjusted = event('neutral.counter.adjusted.v1', { payload: type({ counterId: 'string', value: 'number.integer' }) });
  const contract: ApplicationModelOperationContract = {
    apiVersion: 'archimancy.modelOperation/v1',
    name: 'set',
    model: 'Counter',
    modelIdentity: 'id',
    record: 'CounterChange',
    recordIdentity: 'id',
    input: ['request'],
    rejections: ['unchanged', 'stale-generation', 'generation-exhausted'],
    fence: ['request', 'expectedGeneration'],
    stamps: {
      requestDigest: 'requestDigest',
      generation: 'generation',
      principal: 'operatedByPrincipalId',
      time: 'operatedAt',
      outcome: 'outcome',
      rejection: 'rejectionCode',
    },
  };

  let engine: PGlite;
  let sql: ApplicationPostgresSql;

  beforeEach(async () => {
    engine = new PGlite();
    await engine.exec(applicationModelMigrationSql(counterModel));
    await engine.exec(applicationModelMigrationSql(changeModel));
    await engine.exec(applicationModelMigrationSql(sideEffectModel));
    sql = {
      async unsafe(query, parameters = []) {
        return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
      },
      async begin(run) {
        return engine.transaction(async (provider) => run({
          async unsafe(query, parameters = []) {
            return (await provider.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
          json: (value) => JSON.stringify(value),
        }));
      },
      async end() {},
    };
  });

  afterEach(async () => {
    await engine.close();
  });

  const submit = (
    operationId: string,
    payload: { readonly counterId: string; readonly expectedGeneration: number; readonly value: number },
    handler: (
      request: { readonly request: { readonly counterId: string; readonly expectedGeneration: number; readonly value: number } },
      context: ApplicationModelCommandContext & {
        target(key: string): Promise<{ value?: Record<string, unknown>; generation: number; update(patch: object): void }>;
        reject(code: string, fields?: Readonly<Record<string, unknown>>): never;
      },
    ) => unknown,
  ) => sql.begin((transaction) => executePostgresModelCommand({
    bindingId: 'CounterChange-models.CounterChange.create.v1',
    operation: 'create',
    model: changeModel,
    models: [changeModel, counterModel, sideEffectModel],
    outbox: [CounterAdjusted],
    command: { name: 'models.CounterChange.create', version: 'v1' },
    initialize: (input) => ({ ...input }),
    transaction,
    message: {
      id: operationId,
      input: { id: operationId, request: payload },
      targetKey: operationId,
      idempotencyKey: operationId,
      context: {
        digest: 'neutral-digest',
        values: applicationCommandPrincipalValues({
          id: 'operator-1',
          kind: 'human',
          authenticationMethod: 'test',
          audience: ['application'],
          trustedContextDigest: 'neutral-digest',
          catalogRevision: 'neutral-catalog',
          authorityRevision: 'neutral-authority',
          admittedAt: '2026-12-06T00:00:00.000Z',
          identity: { id: 'operator-1', kind: 'human', issuer: 'test', subject: 'operator-1' },
        }),
      },
    },
    handler: async (target, input, context) => {
      await runApplicationModelOperation(
        contract,
        target,
        input,
        context,
        handler as unknown as (request: object, operationContext: object) => unknown,
      );
      return { identity: target.identity, value: target.value };
    },
  }));

  test('rolls back writes to a second model when the handler calls context.reject(...), while committing the rejected receipt', async () => {
    const result = await submit(
      'op-reject-second-model',
      { counterId: 'c-1', expectedGeneration: 0, value: 10 },
      async ({ request }, context) => {
        const counter = await context.target(request.counterId);
        const sideEffects = context.models.SideEffect;
        if (!sideEffects) throw new Error('SideEffect participant missing');
        await sideEffects.create({
          id: 'side-1',
          spec: { id: 'side-1', note: 'must-roll-back' },
        });
        counter.update({ value: request.value });
        context.reject('unchanged');
      },
    );

    expect(result.replayed).toBe(false);
    expect((await engine.query('SELECT id, spec FROM op_atomicity_side_effects')).rows).toEqual([]);
    expect((await engine.query('SELECT id, spec FROM op_atomicity_counters')).rows).toEqual([]);
    const receipts = (await engine.query<{ id: string; spec: Record<string, unknown> }>(
      'SELECT id, spec FROM op_atomicity_counter_changes WHERE id = $1',
      ['op-reject-second-model'],
    )).rows;
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.spec).toMatchObject({
      outcome: 'rejected',
      rejectionCode: 'unchanged',
      generation: 0,
      operatedByPrincipalId: 'operator-1',
    });
  }, 30_000);

  test('discards declared events emitted via context.emit(...) when the handler calls context.reject(...)', async () => {
    await submit(
      'op-reject-emitted-event',
      { counterId: 'c-2', expectedGeneration: 0, value: 20 },
      async ({ request }, context) => {
        await context.target(request.counterId);
        context.emit(CounterAdjusted, { counterId: request.counterId, value: request.value });
        context.reject('unchanged');
      },
    );

    const outbox = (await engine.query('SELECT contract_name, contract_version, payload FROM archimancy_event_outbox')).rows;
    expect(outbox).toEqual([]);
    const receipts = (await engine.query<{ id: string; spec: Record<string, unknown> }>(
      'SELECT id, spec FROM op_atomicity_counter_changes WHERE id = $1',
      ['op-reject-emitted-event'],
    )).rows;
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.spec).toMatchObject({
      outcome: 'rejected',
      rejectionCode: 'unchanged',
    });
  }, 30_000);

  test('commits both second-model writes and declared context.emit(...) events when the operation succeeds', async () => {
    await submit(
      'op-commit-control',
      { counterId: 'c-3', expectedGeneration: 0, value: 42 },
      async ({ request }, context) => {
        const counter = await context.target(request.counterId);
        const sideEffects = context.models.SideEffect;
        if (!sideEffects) throw new Error('SideEffect participant missing');
        await sideEffects.create({
          id: 'side-ok',
          spec: { id: 'side-ok', note: 'committed' },
        });
        context.emit(CounterAdjusted, { counterId: request.counterId, value: request.value });
        counter.update({ value: request.value });
        return { outcome: 'set' };
      },
    );

    expect((await engine.query('SELECT id, spec FROM op_atomicity_side_effects')).rows).toEqual([
      { id: 'side-ok', spec: { id: 'side-ok', note: 'committed' } },
    ]);
    expect((await engine.query('SELECT id, spec FROM op_atomicity_counters')).rows).toEqual([
      { id: 'c-3', spec: { id: 'c-3', value: 42, generation: 1 } },
    ]);
    const outbox = (await engine.query<{ contract_name: string; contract_version: string; payload: Record<string, unknown> }>(
      'SELECT outbox.contract_name, outbox.contract_version, COALESCE(outbox.payload, stream.payload) AS payload FROM archimancy_event_outbox outbox LEFT JOIN archimancy_public_stream_events stream ON stream.id = outbox.id',
    )).rows;
    expect(outbox).toEqual([
      { contract_name: 'neutral.counter.adjusted', contract_version: 'v1', payload: { counterId: 'c-3', value: 42 } },
    ]);
    const receipts = (await engine.query<{ id: string; spec: Record<string, unknown> }>(
      'SELECT id, spec FROM op_atomicity_counter_changes WHERE id = $1',
      ['op-commit-control'],
    )).rows;
    expect(receipts[0]?.spec).toMatchObject({
      outcome: 'set',
      rejectionCode: '',
      generation: 1,
    });
  }, 30_000);
});

describe('opt-in applicationOperationReceiptColumns', () => {
  test('adds outcome, operatedAt, and nullable payload only to models that explicitly opt in, leaving existing models untouched', async () => {
    const optInTable = model('neutral_opt_in_receipts', {
      id: field.uuid('id').primaryKey(),
      request: field.jsonb('request').notNull(),
      ...applicationOperationReceiptColumns<{ readonly appliedValue: number }>({ generation: true }),
    }, { name: 'OptInReceipt' });
    const legacyTable = model('neutral_legacy_receipts', {
      id: field.uuid('id').primaryKey(),
      request: field.jsonb('request').notNull(),
      outcome: field.text('outcome').notNull().default(''),
      payload: field.text('payload').notNull().default('legacy'),
    }, { name: 'LegacyReceipt' });
    const minimalOptInTable = model('neutral_minimal_opt_in_receipts', {
      id: field.text('id').primaryKey(),
      request: field.jsonb('request').notNull(),
      ...applicationOperationReceiptColumns({ payload: false, requestDigest: false, operatedByPrincipalId: false, rejectionCode: false }),
    }, { name: 'MinimalOptInReceipt' });
    const targetTable = model('neutral_opt_in_targets', {
      id: field.text('id').primaryKey(),
      generation: field.integer('generation').notNull(),
      value: field.integer('value').notNull(),
    }, { name: 'OptInTarget' });

    // Opt-in table has framework-stamped columns including nullable payload; minimal option omits disabled columns.
    const optInColumns = getTableColumns(optInTable);
    expect(Object.keys(optInColumns).sort()).toEqual([
      'generation', 'id', 'operatedAt', 'operatedByPrincipalId', 'outcome', 'payload', 'rejectionCode', 'request', 'requestDigest',
    ]);
    expect(optInColumns.outcome.notNull).toBe(true);
    expect(optInColumns.operatedAt.notNull).toBe(true);
    expect(optInColumns.payload.notNull).toBe(false);
    expect(Object.keys(getTableColumns(minimalOptInTable)).sort()).toEqual(['id', 'operatedAt', 'outcome', 'request']);
    // Existing legacy table columns are untouched.
    expect(Object.keys(getTableColumns(legacyTable)).sort()).toEqual(['id', 'outcome', 'payload', 'request']);

    const application = app('neutral-opt-in-receipt-columns');
    const database = application.database.postgres('opt-in', {
      schema: { optInTable, legacyTable, targetTable },
    });
    const Target = application.model(targetTable, { name: 'OptInTarget', database });
    const OptInReceipt = application.model(optInTable, { name: 'OptInReceipt', database });
    const LegacyReceipt = application.model(legacyTable, { name: 'LegacyReceipt', database });

    const optInOp = Target.operation('apply', {
      input: request,
      record: OptInReceipt,
      rejections: ['unchanged'],
      fence: 'request.expectedGeneration',
    }, async ({ request: req }, context) => {
      const target = await context.target(req.counterId);
      if (target.value?.value === req.value) context.reject('unchanged');
      target.update({ value: req.value });
      return { outcome: 'applied', payload: { appliedValue: req.value } };
    });

    const legacyOp = Target.operation('legacyApply', {
      input: request,
      record: LegacyReceipt,
      rejections: ['unchanged'],
    }, async ({ request: req }, context) => {
      const target = await context.target(req.counterId);
      if (target.value?.value === req.value) context.reject('unchanged');
      target.update({ value: req.value });
      return { outcome: 'applied' };
    });

    const optInDecl = applicationModelOperationDeclaration(optInOp);
    const legacyDecl = applicationModelOperationDeclaration(legacyOp);
    expect(optInDecl?.contract.stamps).toEqual({
      requestDigest: 'requestDigest',
      generation: 'generation',
      principal: 'operatedByPrincipalId',
      time: 'operatedAt',
      outcome: 'outcome',
      rejection: 'rejectionCode',
      payload: 'payload',
    });
    // Legacy receipt model did NOT opt in, so payload is NOT stamped even though a column named `payload` exists.
    expect(legacyDecl?.contract.stamps).toEqual({ outcome: 'outcome' });

    // Opt-in receipt schema validates both success (structured payload) and rejection (payload: null).
    const receiptContract = applicationModelOperationReceipt(optInTable);
    expect(receiptContract.output.assert({
      status: 'retained-operation',
      operation: {
        id: '11111111-1111-4111-8111-111111111111',
        request: { counterId: 'c1', expectedGeneration: 0, value: 9 },
        requestDigest: 'sha256:abc',
        generation: 1,
        outcome: 'applied',
        rejectionCode: '',
        operatedByPrincipalId: 'operator-1',
        operatedAt: '2026-12-06T00:00:00.000Z',
        payload: { appliedValue: 9 },
      },
    })).toBeDefined();
    expect(receiptContract.output.assert({
      status: 'retained-operation',
      operation: {
        id: '22222222-2222-4222-8222-222222222222',
        request: { counterId: 'c1', expectedGeneration: 0, value: 9 },
        requestDigest: 'sha256:abc',
        generation: 0,
        outcome: 'rejected',
        rejectionCode: 'unchanged',
        operatedByPrincipalId: 'operator-1',
        operatedAt: '2026-12-06T00:00:00.000Z',
        payload: null,
      },
    })).toBeDefined();

    // Runtime execution stamps payload=null on rejection and preserves payload on success.
    const rows = new Map<string, Record<string, unknown>>();
    const makeRecord = (id: string, input: Record<string, unknown>) => {
      let value: Record<string, unknown> = { ...input };
      return {
        identity: id,
        get value() { return value; },
        get spec() { return value; },
        patch(patch: { readonly spec?: Readonly<Record<string, unknown>> }) { value = { ...value, ...patch.spec }; },
      } as unknown as ApplicationModelCommandTarget<object, object>;
    };
    const makeContext = () => ({
      commandId: 'cmd-1',
      attempt: 1,
      now: '2026-12-06T03:00:00.000Z',
      principal: { id: 'operator-1', kind: 'human' },
      trustedContext: {},
      models: {
        OptInTarget: {
          get: async ({ id }: { readonly id: string }) => rows.has(id) ? { id, spec: rows.get(id)! } : undefined,
          create: async ({ id, spec }: { readonly id: string; readonly spec: Record<string, unknown> }) => { rows.set(id, spec); return { id, spec }; },
          patch: async ({ id }: { readonly id: string }, { spec }: { readonly spec: Record<string, unknown> }) => {
            const next = { ...rows.get(id), ...spec };
            rows.set(id, next);
            return { id, spec: next };
          },
        },
      },
    }) as unknown as ApplicationModelCommandContext;

    const okRecord = makeRecord('11111111-1111-4111-8111-111111111111', {
      id: '11111111-1111-4111-8111-111111111111',
      request: { counterId: 'c-opt', expectedGeneration: 0, value: 9 },
    });
    await runApplicationModelOperation(optInDecl!.contract, okRecord, okRecord.value, makeContext(), optInDecl!.handler);
    expect(okRecord.value).toMatchObject({
      outcome: 'applied',
      rejectionCode: '',
      operatedAt: '2026-12-06T03:00:00.000Z',
      payload: { appliedValue: 9 },
    });

    const rejectedRecord = makeRecord('22222222-2222-4222-8222-222222222222', {
      id: '22222222-2222-4222-8222-222222222222',
      request: { counterId: 'c-opt', expectedGeneration: 1, value: 9 },
    });
    await runApplicationModelOperation(optInDecl!.contract, rejectedRecord, rejectedRecord.value, makeContext(), optInDecl!.handler);
    expect(rejectedRecord.value).toMatchObject({
      outcome: 'rejected',
      rejectionCode: 'unchanged',
      operatedAt: '2026-12-06T03:00:00.000Z',
      payload: null,
    });

    const legacyRejectedRecord = makeRecord('33333333-3333-4333-8333-333333333333', {
      id: '33333333-3333-4333-8333-333333333333',
      request: { counterId: 'c-opt', expectedGeneration: 1, value: 9 },
      payload: 'legacy',
    });
    await runApplicationModelOperation(legacyDecl!.contract, legacyRejectedRecord, legacyRejectedRecord.value, makeContext(), legacyDecl!.handler);
    expect(legacyRejectedRecord.value).toMatchObject({
      outcome: 'rejected',
      payload: 'legacy',
    });
  });
});
