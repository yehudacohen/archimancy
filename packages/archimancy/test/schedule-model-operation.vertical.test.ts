// typecast-file-boundary: test harness wires canonical schedule admissions to the PGlite command runtime.
import {
  type ApplicationScheduleAuthorityRevalidator,
  app,
  createDeterministicApplicationScheduleRuntime,
  event,
  installApplicationScheduleRuntimeResolver,
  registerFixedApplicationSchedule,
  schedule,
  type,
} from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import {
  installApplicationInvocationAdmissionResolver,
  installApplicationOperationRuntimeResolver,
  requireApplicationInvocationAdmission,
} from '@archimancy/client';
import {
  type ApplicationAdmissionInvocationContextV1,
  applicationAdmissionInvocationView,
  createApplicationAdmissionContextV1,
  validateApplicationAdmissionContextV1WithoutReceipt,
} from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  applicationModelOperationRequestDigest,
  runApplicationModelOperation,
} from '../src/application-model-operations.js';
import {
  type ApplicationRuntimeModelContract,
  applicationModelMigrationSql,
} from '../src/application-models.js';
import { applicationCommandPrincipalValues } from '../src/command-principal.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import { applicationModelOperationDeclaration } from '../src/native-models.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

function runtimeModel(name: string, tableName: string): ApplicationRuntimeModelContract {
  return {
    name,
    tableName,
    provider: 'postgres',
    database: 'schedule-operation-test',
    clusterName: 'schedule-operation-test',
    secretName: 'schedule-operation-test',
    secretKey: 'uri',
    connectionEnvName: 'UNUSED_DATABASE',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
  };
}

function humanAdmission(user: string, admittedAt: string): ApplicationAdmissionInvocationContextV1 {
  const deadline = new Date(Date.parse(admittedAt) + 86_400_000).toISOString();
  const principal = Object.freeze({
    id: `principal:test:human:${user}`,
    identity: Object.freeze({
      id: `identity:test:human:${user}`,
      kind: 'human' as const,
      issuer: 'archimancy://test',
      subject: user,
    }),
    kind: 'human' as const,
    authenticationMethod: 'test-session',
    audience: Object.freeze(['schedule-operation-test']),
    roles: Object.freeze(['authenticated', 'operator']),
    trustedContextDigest: `sha256:${user}-scope`,
    catalogRevision: 'catalog:test',
    authorityRevision: 'authority:test',
    admittedAt,
    expiresAt: deadline,
  });
  return applicationAdmissionInvocationView(validateApplicationAdmissionContextV1WithoutReceipt(
    createApplicationAdmissionContextV1({
      admission: { principal, trustedContext: { scope: 'neutral', principalScope: user } },
      operation: { id: 'archimancy://routes/schedules/operations/configure', transport: 'http' },
      correlationId: `configure-${user}`,
    }),
    { now: Date.parse(admittedAt) },
  ));
}

const application = app('schedule-operation-test');
const database = application.database.postgres('schedule-operation-test', {
  schema: {
    counters: model('sched_op_counters', {
      id: field.text('id').primaryKey(),
      generation: field.integer('generation').notNull(),
      value: field.integer('value').notNull(),
    }, { name: 'ScheduledCounter' }),
    auditNotes: model('sched_op_audit_notes', {
      id: field.text('id').primaryKey(),
      note: field.text('note').notNull(),
    }, { name: 'ScheduledAuditNote' }),
    changes: model('sched_op_counter_changes', {
      id: field.text('id').primaryKey(),
      request: field.jsonb('request').notNull(),
      requestDigest: field.text('request_digest').notNull().default(''),
      generation: field.integer('generation').notNull().default(0),
      outcome: field.text('outcome').notNull().default('rejected'),
      rejectionCode: field.text('rejection_code').notNull().default(''),
      operatedByPrincipalId: field.text('operated_by_principal_id').notNull().default(''),
      operatedAt: field.text('operated_at').notNull().default(''),
    }, { name: 'ScheduledCounterChange' }),
  },
});
const ScheduledCounter = application.model(database.schema.counters, { name: 'ScheduledCounter', database });
const ScheduledAuditNote = application.model(database.schema.auditNotes, { name: 'ScheduledAuditNote', database });
const ScheduledCounterChange = application.model(database.schema.changes, { name: 'ScheduledCounterChange', database });
const CounterAdjusted = event('neutral.scheduled-counter.adjusted.v1', {
  payload: type({ counterId: 'string', value: 'number.integer' }),
});

const AdjustCounter = ScheduledCounter.operation('adjust', {
  input: type({
    request: {
      counterId: 'string',
      expectedGeneration: 'number.integer >= 0',
      delta: 'number.integer',
      maxValue: 'number.integer >= 0',
    },
    '+': 'reject',
  }),
  record: ScheduledCounterChange,
  rejections: ['limit-exceeded'],
  fence: 'request.expectedGeneration',
  events: [CounterAdjusted],
  transaction: { models: [ScheduledAuditNote] },
}, async ({ request }, context) => {
  const counter = await context.target(request.counterId);
  const currentValue = Number((counter.value as { value?: number } | undefined)?.value ?? 0);
  const nextValue = currentValue + request.delta;
  const audit = context.models.ScheduledAuditNote;
  if (!audit) throw new Error('ScheduledAuditNote participant missing');
  await audit.create({
    id: `audit:${context.operationId}`,
    spec: { id: `audit:${context.operationId}`, note: `delta=${request.delta}` },
  });
  context.emit(CounterAdjusted, { counterId: request.counterId, value: nextValue });
  if (nextValue > request.maxValue) {
    context.reject('limit-exceeded');
  }
  counter.update({ value: nextValue });
  return { outcome: 'adjusted' };
});

describe('schedule calling Model.operation end-to-end (PostgreSQL / PGlite)', () => {

  const counterModel = runtimeModel('ScheduledCounter', 'sched_op_counters');
  const auditModel = runtimeModel('ScheduledAuditNote', 'sched_op_audit_notes');
  const changeModel = runtimeModel('ScheduledCounterChange', 'sched_op_counter_changes');
  const declaration = applicationModelOperationDeclaration(AdjustCounter);
  if (!declaration) throw new Error('AdjustCounter operation declaration missing');

  let engine: PGlite;
  let sql: ApplicationPostgresSql;
  const disposers: Array<() => void> = [];
  const ambientAdmission = new AsyncLocalStorage<ApplicationAdmissionInvocationContextV1>();

  beforeEach(async () => {
    engine = new PGlite();
    await engine.exec(applicationModelMigrationSql(counterModel));
    await engine.exec(applicationModelMigrationSql(auditModel));
    await engine.exec(applicationModelMigrationSql(changeModel));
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

    disposers.push(installApplicationInvocationAdmissionResolver(() => ambientAdmission.getStore()));
    disposers.push(installApplicationOperationRuntimeResolver(() => ({
      async execute(operation, rawInput) {
        if (operation.id !== `${changeModel.name}.create`) {
          throw new Error(`Unexpected operation ${operation.id}`);
        }
        const admission = requireApplicationInvocationAdmission();
        const input = rawInput as Record<string, unknown>;
        declaration.input.assert(input);
        const operationId = String(input[declaration.contract.recordIdentity]);
        const result = await sql.begin((transaction) => executePostgresModelCommand({
          bindingId: `${changeModel.name}-models.${changeModel.name}.create.v1`,
          operation: 'create',
          model: changeModel,
          models: [changeModel, counterModel, auditModel],
          outbox: [CounterAdjusted],
          command: { name: `models.${changeModel.name}.create`, version: 'v1' },
          initialize: (cmdInput) => ({ ...cmdInput }),
          transaction,
          message: {
            id: operationId,
            input,
            targetKey: operationId,
            idempotencyKey: operationId,
            context: {
              digest: admission.trustedContext.digest,
              values: applicationCommandPrincipalValues(admission.principal),
            },
          },
          handler: async (target, cmdInput, context) => {
            await runApplicationModelOperation(
              declaration.contract,
              target,
              cmdInput,
              context,
              declaration.handler,
            );
            return { identity: target.identity, value: target.value };
          },
        }));
        return {
          identity: result.model.id,
          value: result.model.spec,
          replayed: result.replayed,
        } as never;
      },
    })));
  });

  afterEach(async () => {
    while (disposers.length > 0) disposers.pop()?.();
    await engine.close();
  });

  test('fixed schedule invokes Model.operation on tick, replays idempotently, and rolls back side effects on rejection', async () => {
    const clock = { now: new Date('2026-06-01T00:00:00.000Z') };
    const scheduleRuntime = createDeterministicApplicationScheduleRuntime({
      applicationId: 'schedule-operation-test',
      environmentId: 'test',
      now: () => clock.now,
      admissionRunner: {
        run: (admission, fn) => ambientAdmission.run(admission, fn),
      },
    });
    disposers.push(installApplicationScheduleRuntimeResolver(() => scheduleRuntime));

    let tickCount = 0;
    let firstTickAdmission: ApplicationAdmissionInvocationContextV1 | undefined;
    const HourlySweep = schedule(
      {
        id: 'neutral.counter.hourly-sweep.v1',
        cron: '0 * * * *',
        timezone: 'UTC',
      },
      async (context) => {
        tickCount += 1;
        if (tickCount === 1) firstTickAdmission = context.admission;
        // Tick 1: valid adjustment (0 -> 5, max 10). Tick 2: exceeds limit (5 + 8 > 10 -> domain rejection).
        const request = tickCount === 1
          ? { counterId: 'c-1', expectedGeneration: 0, delta: 5, maxValue: 10 }
          : { counterId: 'c-1', expectedGeneration: 1, delta: 8, maxValue: 10 };
        return await AdjustCounter({ id: context.occurrenceId, request } as never);
      },
    );

    await registerFixedApplicationSchedule(scheduleRuntime, HourlySweep);

    // Tick 1: succeeds and commits target, auxiliary model, outbox event, and receipt stamped with scheduler service principal.
    clock.now = new Date('2026-06-01T01:00:00.000Z');
    const [firstTick] = await scheduleRuntime.tick(clock.now);
    expect(firstTick).toMatchObject({
      definitionId: 'neutral.counter.hourly-sweep.v1',
      instanceId: 'fixed',
      state: 'succeeded',
    });
    const firstOccurrenceId = firstTick!.occurrenceId;
    const expectedServicePrincipal = 'principal:schedule-operation-test:scheduler:test';

    expect((await engine.query('SELECT id, spec FROM sched_op_counters')).rows).toEqual([
      { id: 'c-1', spec: { id: 'c-1', value: 5, generation: 1 } },
    ]);
    expect((await engine.query('SELECT id, spec FROM sched_op_audit_notes')).rows).toEqual([
      { id: `audit:${firstOccurrenceId}`, spec: { id: `audit:${firstOccurrenceId}`, note: 'delta=5' } },
    ]);
    expect((await engine.query('SELECT outbox.contract_name, outbox.contract_version, COALESCE(outbox.payload, stream.payload) AS payload FROM archimancy_event_outbox outbox LEFT JOIN archimancy_public_stream_events stream ON stream.id = outbox.id')).rows).toEqual([
      { contract_name: 'neutral.scheduled-counter.adjusted', contract_version: 'v1', payload: { counterId: 'c-1', value: 5 } },
    ]);
    const firstReceiptRows = (await engine.query<{ id: string; spec: Record<string, unknown> }>(
      'SELECT id, spec FROM sched_op_counter_changes WHERE id = $1',
      [firstOccurrenceId],
    )).rows;
    expect(firstReceiptRows).toHaveLength(1);
    expect(firstReceiptRows[0]?.spec).toMatchObject({
      outcome: 'adjusted',
      rejectionCode: '',
      generation: 1,
      operatedByPrincipalId: expectedServicePrincipal,
      requestDigest: applicationModelOperationRequestDigest('ScheduledCounter.adjust', {
        request: { counterId: 'c-1', expectedGeneration: 0, delta: 5, maxValue: 10 },
      }),
    });

    // Idempotent replay of the exact same redelivered occurrenceId + request returns retained result without mutating state again.
    expect(firstTickAdmission).toBeDefined();
    const replay = await ambientAdmission.run(firstTickAdmission!, () =>
      AdjustCounter({
        id: firstOccurrenceId,
        request: { counterId: 'c-1', expectedGeneration: 0, delta: 5, maxValue: 10 },
      } as never),
    );
    expect(replay).toMatchObject({ replayed: true, identity: firstOccurrenceId });
    expect((await engine.query('SELECT id, spec FROM sched_op_counters')).rows).toEqual([
      { id: 'c-1', spec: { id: 'c-1', value: 5, generation: 1 } },
    ]);

    // Tick 2: hits domain rejection; auxiliary write and event are rolled back via savepoint while rejected receipt commits.
    clock.now = new Date('2026-06-01T02:00:00.000Z');
    const [secondTick] = await scheduleRuntime.tick(clock.now);
    expect(secondTick).toMatchObject({
      definitionId: 'neutral.counter.hourly-sweep.v1',
      instanceId: 'fixed',
      state: 'succeeded',
    });
    const secondOccurrenceId = secondTick!.occurrenceId;

    expect((await engine.query('SELECT id, spec FROM sched_op_counters')).rows).toEqual([
      { id: 'c-1', spec: { id: 'c-1', value: 5, generation: 1 } },
    ]);
    expect((await engine.query('SELECT id FROM sched_op_audit_notes')).rows).toEqual([
      { id: `audit:${firstOccurrenceId}` },
    ]);
    expect((await engine.query('SELECT contract_name, payload FROM archimancy_event_outbox')).rows).toHaveLength(1);
    const secondReceiptRows = (await engine.query<{ id: string; spec: Record<string, unknown> }>(
      'SELECT id, spec FROM sched_op_counter_changes WHERE id = $1',
      [secondOccurrenceId],
    )).rows;
    expect(secondReceiptRows).toHaveLength(1);
    expect(secondReceiptRows[0]?.spec).toMatchObject({
      outcome: 'rejected',
      rejectionCode: 'limit-exceeded',
      generation: 1,
      operatedByPrincipalId: expectedServicePrincipal,
    });
  }, 30_000);

  test('principal-backed dynamic schedule propagates revalidated causal principal into Model.operation receipt', async () => {
    const clock = { now: new Date('2026-06-01T00:00:00.000Z') };
    const scheduleRuntime = createDeterministicApplicationScheduleRuntime({
      applicationId: 'schedule-operation-test',
      environmentId: 'test',
      now: () => clock.now,
      admissionRunner: {
        run: (admission, fn) => ambientAdmission.run(admission, fn),
      },
    });
    disposers.push(installApplicationScheduleRuntimeResolver(() => scheduleRuntime));

    const revalidate: ApplicationScheduleAuthorityRevalidator = (recorded) => ({
      state: 'current',
      roles: ['authenticated', 'operator'],
      trustedContext: recorded.trustedContext,
    });

    const PrincipalSweep = schedule(
      {
        id: 'neutral.counter.principal-sweep.v1',
        input: type({ counterId: 'string', delta: 'number.integer' }),
        authority: { runAs: 'principal', revalidate },
      },
      async (input, context) => {
        return await AdjustCounter({
          id: context.occurrenceId,
          request: {
            counterId: input.counterId,
            expectedGeneration: 0,
            delta: input.delta,
            maxValue: 50,
          },
        } as never);
      },
    );

    const operatorAdmission = humanAdmission('operator-7', clock.now.toISOString());
    await ambientAdmission.run(operatorAdmission, () =>
      PrincipalSweep.schedule({
        id: 'counter-p1',
        revision: '1',
        every: '1h',
        input: { counterId: 'c-principal', delta: 7 },
      }),
    );

    clock.now = new Date('2026-06-01T01:00:00.000Z');
    const [receipt] = await scheduleRuntime.tick(clock.now);
    expect(receipt).toMatchObject({
      definitionId: 'neutral.counter.principal-sweep.v1',
      instanceId: 'counter-p1',
      state: 'succeeded',
    });

    expect((await engine.query('SELECT id, spec FROM sched_op_counters WHERE id = $1', ['c-principal'])).rows).toEqual([
      { id: 'c-principal', spec: { id: 'c-principal', value: 7, generation: 1 } },
    ]);
    const changeRows = (await engine.query<{ id: string; spec: Record<string, unknown> }>(
      'SELECT id, spec FROM sched_op_counter_changes WHERE id = $1',
      [receipt!.occurrenceId],
    )).rows;
    expect(changeRows).toHaveLength(1);
    expect(changeRows[0]?.spec).toMatchObject({
      outcome: 'adjusted',
      rejectionCode: '',
      generation: 1,
      operatedByPrincipalId: 'principal:test:human:operator-7',
    });
  }, 30_000);
});
