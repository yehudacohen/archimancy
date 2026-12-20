// typecast-file-boundary: Neutral vertical test exercises compiled stream-schedule reconciliation, Hatchet/Rivet cron emission, workflow delivery verification, and PGlite native-model RLS enforcement.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app, event, postgres, Scheduler, trustedContext, WorkflowEngine } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { type } from '@archimancy/archimancy/dsl';
import * as core from '@archimancy/core';
import { nodeConstantTimeTextEqual, nodeKeyedDigestHex } from '@archimancy/runtime/node-integrity';
import {
  decodeHatchetWorkflowTransportInput,
  encodeHatchetWorkflowTransportInput,
  reconcileHatchetWorkflowSchedule,
} from '@archimancy/runtime-hatchet';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, test } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import {
  type ApplicationRuntimeModelContract,
  applicationModelMigrationSql,
} from '../../archimancy/src/application-models.js';
import { applicationGraphFor } from '../../archimancy/src/application-builder.js';
import { applicationCommandPrincipalValues } from '../../archimancy/src/command-principal.js';
import {
  applicationPostgresModelReadClients,
  executePostgresModelCommand,
} from '../../archimancy/src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql } from '../../archimancy/src/postgres-runtime-contract.js';
import {
  applicationAdmittedContextDigest,
  applicationRelationalChangeScopes,
  applicationRelationalFrameworkMigrationSql,
} from '../../archimancy/src/relational-runtime.js';
import {
  applicationWorkflowCausalPrincipalMetadata,
  applicationWorkflowDeliveryProofMetadata,
  authenticateApplicationWorkflowInvocation,
} from '../../archimancy/src/workflow-runtime.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { applicationWorkflowCompilationEntries, emitGeneratedApplicationWorkflows } from '../src/application-workflows/index.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

function pgliteSql(engine: PGlite): ApplicationPostgresSql {
  const unsafe = async (query: string, parameters: readonly unknown[] = []) => {
    const result = await engine.query(query, [...parameters]);
    return result.rows as Record<string, unknown>[];
  };
  const json = (value: unknown) => JSON.stringify(value);
  return {
    unsafe,
    json,
    begin: async <T>(callback: (transaction: ApplicationPostgresSql) => Promise<T>): Promise<T> => {
      await engine.exec('BEGIN');
      try {
        const value = await callback({ unsafe, json } as never);
        await engine.exec('COMMIT');
        return value;
      } catch (error) {
        await engine.exec('ROLLBACK');
        throw error;
      }
    },
    end: async () => undefined,
  } as unknown as ApplicationPostgresSql;
}

function scopedRuntimeModel(): ApplicationRuntimeModelContract {
  return {
    name: 'ScopedRecord',
    tableName: 'scoped_records',
    provider: 'postgres',
    database: 'scoped-db',
    clusterName: 'scoped-db',
    secretName: 'scoped-db',
    secretKey: 'uri',
    connectionEnvName: 'SCOPED_DB_URL',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
    storageShape: 'native-relational',
    nativeRelational: {
      identity: { property: 'id', column: 'id' },
      columns: [
        { property: 'id', column: 'id', logicalType: 'string', nullable: false },
        { property: 'principalScope', column: 'principal_scope', logicalType: 'string', nullable: false },
        { property: 'label', column: 'label', logicalType: 'string', nullable: false },
      ],
      access: {
        context: 'principalScope',
        property: 'principalScope',
        column: 'principal_scope',
        setting: 'archimancy.context.principalScope',
      },
    },
  };
}

function fakeHatchetCronBoundary() {
  let nextId = 1;
  const rows: Array<{
    metadata: { id: string };
    name: string;
    cron: string;
    enabled: boolean;
    input?: unknown;
    additionalMetadata?: Record<string, unknown>;
  }> = [];
  return {
    rows,
    client: {
      cron: {
        list: async ({ cronName }: { readonly cronName?: string }) => ({
          rows: rows.filter((row) => !cronName || row.name === cronName),
        }),
        create: async (
          _workflow: string,
          input: {
            readonly name: string;
            readonly expression: string;
            readonly input: object;
            readonly additionalMetadata?: Readonly<Record<string, string>>;
          },
        ) => {
          const row = {
            metadata: { id: `cron-${nextId++}` },
            name: input.name,
            cron: input.expression,
            enabled: true,
            input: input.input,
            additionalMetadata: { ...(input.additionalMetadata ?? {}) },
          };
          rows.push(row);
          return row;
        },
        delete: async (cron: string | { readonly metadata: { readonly id: string } }) => {
          const id = typeof cron === 'string' ? cron : cron.metadata.id;
          const index = rows.findIndex((row) => row.metadata.id === id);
          if (index >= 0) rows.splice(index, 1);
        },
      },
    },
  };
}

function buildScheduledApp(engineKind: 'hatchet' | 'rivet') {
  const application = app(`schedule-scope-${engineKind}`, { namespace: `schedule-scope-${engineKind}` });
  if (engineKind === 'hatchet') {
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({
      provision: false,
      namespace: 'schedule-scope-hatchet',
      hostPort: 'hatchet:7070',
      apiUrl: 'http://hatchet:8080',
      workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'worker', namespace: 'schedule-scope-hatchet' },
    }));
    application.provide(Scheduler, Scheduler.hatchet());
  } else {
    application.provide(WorkflowEngine, WorkflowEngine.rivet({
      namespace: 'schedule-scope-rivet',
      pool: 'workflows',
    }));
  }
  const PrincipalScope = trustedContext('principalScope', { schema: type('string > 0') });
  const scopedRecords = model('scoped_records', {
    id: field.text('id').primaryKey(),
    principalScope: field.text('principal_scope').notNull(),
    label: field.text('label').notNull(),
  }, { name: 'ScopedRecord', access: 'required' });
  const database = application.database.postgres('scoped-db', {
    schema: { scopedRecords },
    access: postgres.rls({ context: PrincipalScope, column: 'principalScope' }),
  });
  const ScopedRecord = application.model(scopedRecords, { name: 'ScopedRecord', database });
  const WorkerIdentity = application.serviceIdentity('scheduled-writer');
  WorkerIdentity.can(ScopedRecord.create);

  const ExecuteScheduledWrite = application.workflow(
    'records.scheduled-write.v1',
    { input: type({ recordId: 'string > 0', label: 'string > 0' }), output: type({ recordId: 'string > 0' }) },
    {
      identity: WorkerIdentity,
      authority: [ScopedRecord.create.all()],
    },
    async function executeScheduledWrite(input) {
      await ScopedRecord.create({ id: input.recordId, principalScope: 'scheduled-scope', label: input.label });
      return { recordId: input.recordId };
    },
  );

  application.workflow(
    'records.periodic-check.v1',
    { input: type({ recordId: 'string > 0', label: 'string > 0' }), output: type({ recordId: 'string > 0' }) },
    {
      workflows: { write: ExecuteScheduledWrite },
      crons: [{ name: 'declared-periodic-check', expression: '*/15 * * * *', input: { recordId: 'periodic-1', label: 'periodic' } }],
    },
    async function runPeriodicCheck(input, context) {
      return context.child('write', input, { idempotencyKey: context.invocationId });
    },
  );

  const ScheduleChanged = event('records.schedule-changed.v1', {
    payload: type({ recordId: 'string > 0', expression: 'string > 0', revision: 'string > 0' }),
  });
  const ScheduleStream = application.stream(ScheduleChanged, {
    database,
    retention: { maxAgeSeconds: 3_600 },
    partitionBy: (payload) => payload.recordId,
    authorize: () => false,
  });

  ScheduleStream.process('sync-record-schedule', {
    schedules: { run: ExecuteScheduledWrite },
  }, async (payload, context) => {
    await context.schedules.run.reconcile({
      id: 'record-' + payload.recordId,
      expression: payload.expression,
      revision: payload.revision,
      enabled: true,
      input: { recordId: payload.recordId, label: 'scheduled' },
    });
  });

  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored application graph.');
  return graph;
}

describe('scheduled workflow trustedContext propagation onto scoped native models', () => {
  test('stream-reconciled schedule carries admitted principalScope to scoped native model while un-scoped callers still fail closed', async () => {
    const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-schedule-scoped-model-'));
    const engine = new PGlite();
    try {
      const modelContract = scopedRuntimeModel();
      await engine.exec(`
        CREATE TABLE scoped_records (
          id text PRIMARY KEY,
          principal_scope text NOT NULL,
          label text NOT NULL
        );
      `);
      await engine.exec(applicationModelMigrationSql(modelContract));
      await engine.exec(applicationRelationalFrameworkMigrationSql(undefined as never, []));

      const entrypoint = join(directory, 'application.ts');
      await writeFile(entrypoint, 'export {};\n');

      // Emit Hatchet graph (both reactive stream processor + workflow worker).
      const hatchetGraph = buildScheduledApp('hatchet');
      const [reactiveArtifacts, workflowArtifacts] = await Promise.all([
        emitGeneratedApplicationReactive({
          graph: hatchetGraph,
          outDir: join(directory, 'dist-hatchet'),
          entrypoint,
        }),
        emitGeneratedApplicationWorkflows({
          graph: hatchetGraph,
          outDir: join(directory, 'dist-hatchet'),
          entrypoint,
        }),
      ]);

      const processorArtifact = reactiveArtifacts.find(
        (artifact) => artifact.kind === 'streamProcessorWorker',
      );
      if (!processorArtifact) throw new Error('Expected generated stream processor artifact.');
      const processorSource = await readFile(
        join(dirname(processorArtifact.sourcePath), 'stream-processor.generated.ts'),
        'utf8',
      );
      expect(processorSource).toContain('function processorSchedules(context)');
      expect(processorSource).toContain('schedules: processorSchedules(authoredContext)');
      expect(processorSource).toContain('directWorkflowScheduleContracts');

      const workflowArtifact = workflowArtifacts[0];
      if (!workflowArtifact) throw new Error('Expected generated workflow artifact.');
      const workflowSource = await readFile(
        join(dirname(workflowArtifact.sourcePath), 'workflow-worker.generated.ts'),
        'utf8',
      );
      expect(workflowSource).toContain(
        'encodeHatchetWorkflowTransportInput({"recordId":"periodic-1","label":"periodic"}, authenticatedWorkflowMetadata("records.periodic-check.v1"',
      );

      // Verify Rivet declarative cron registration emits valid expression + revision + authenticatedWorkflowMetadata.
      const rivetGraph = buildScheduledApp('rivet');
      const rivetEntry = applicationWorkflowCompilationEntries({
        graph: rivetGraph,
      })[0];
      if (!rivetEntry) throw new Error('Expected Rivet workflow compilation entry.');
      const rivetWorkflowSource = generatedWorkerSource(rivetEntry.contract);
      expect(rivetWorkflowSource).toContain('worker.runtime.reconcileSchedule("records.periodic-check.v1", { id: "declared-periodic-check", expression: "*/15 * * * *", revision: ');
      expect(rivetWorkflowSource).toContain('authenticatedWorkflowMetadata("records.periodic-check.v1"');

      // Extract and execute the real generated processorSchedules + directWorkflowMetadata + workflowDelivery functions.
      const internalSecret = 'neutral-internal-workflow-secret';
      const contextSecret = 'neutral-context-digest-secret';
      const cronFixture = fakeHatchetCronBoundary();

      const extractFunction = (source: string, signature: string) => {
        const start = source.indexOf(signature);
        if (start < 0) throw new Error(`Missing ${signature}`);
        const end = source.indexOf('\n}\n', start);
        if (end < 0) throw new Error(`Unterminated ${signature}`);
        return source.slice(start, end + 3);
      };

      const schedulesStart = processorSource.indexOf('function processorSchedules(context)');
      const schedulesEnd = processorSource.indexOf('\nfunction processorWorkflows(', schedulesStart);
      const directMetaSrc = extractFunction(processorSource, 'function directWorkflowMetadata(');
      const processorHarness = new Function(
        'workflowRuntime',
        'validateWorkflowValue',
        'applicationCausalPrincipalContext',
        'processorDestinationScopes',
        'applicationAdmittedContextDigest',
        'applicationWorkflowCausalPrincipalMetadata',
        'authenticateApplicationWorkflowInvocation',
        'requiredEnv',
        `${processorSource.slice(schedulesStart, schedulesEnd)}
        ${directMetaSrc}
        return { processorSchedules, directWorkflowMetadata };`,
      )(
        {
          reconcileSchedule: (contract: string, schedule: any, metadata: any) =>
            reconcileHatchetWorkflowSchedule(cronFixture.client, contract, schedule, metadata),
        },
        (_schema: unknown, value: unknown) => value,
        core.applicationCausalPrincipalContext,
        { resolve: () => undefined },
        applicationAdmittedContextDigest,
        applicationWorkflowCausalPrincipalMetadata,
        authenticateApplicationWorkflowInvocation,
        (name: string) => (name === 'ARCHIMANCY_CONTEXT_SECRET' ? contextSecret : internalSecret),
      );

      const deliveryStart = workflowSource.indexOf('const verifiedWorkflowMetadata =');
      const deliveryEnd = workflowSource.indexOf('function workflowTelemetryBoundary(', deliveryStart);
      const workflowHarness = new Function(
        'createHash',
        'nodeKeyedDigestHex',
        'nodeConstantTimeTextEqual',
        'canonicalJsonV1String',
        'decodeHatchetWorkflowTransportInput',
        'applicationWorkflowCausalPrincipalMetadata',
        'applicationWorkflowDeliveryProofMetadata',
        'validateApplicationTelemetryEnvelopeV1',
        'requiredEnv',
        `${workflowSource.slice(deliveryStart, deliveryEnd)}
        return { workflowDelivery, metadata, authenticatedWorkflowMetadata };`,
      )(
        createHash,
        nodeKeyedDigestHex,
        nodeConstantTimeTextEqual,
        core.canonicalJsonV1String,
        decodeHatchetWorkflowTransportInput,
        applicationWorkflowCausalPrincipalMetadata,
        applicationWorkflowDeliveryProofMetadata,
        core.validateApplicationTelemetryEnvelopeV1,
        () => internalSecret,
      );

      // 1. Seed a legacy un-scoped Hatchet cron (no trustedContext) on revision 'rev-1'.
      const scheduleSpec = {
        id: 'record-rec-1',
        expression: '*/10 * * * *',
        revision: 'rev-1',
        enabled: true,
        input: { recordId: 'rec-1', label: 'scheduled' },
      } as const;
      await expect(
        reconcileHatchetWorkflowSchedule(cronFixture.client, 'records.scheduled-write.v1', scheduleSpec),
      ).resolves.toMatchObject({ state: 'created', revision: 'rev-1' });
      expect(cronFixture.rows).toHaveLength(1);

      // 2. Re-reconcile through generated processorSchedules(context) with an admitted principalScope
      //    (including non-hex admitted digest like 'workflow:...' to prove digest normalization).
      const reconciled = await processorHarness.processorSchedules({
        idempotencyKey: 'evt-1',
        event: { id: 'evt-1', contextDigest: 'workflow:parent-run-1' },
        trustedContext: { principalScope: 'scope-alpha' },
        principal: {
          id: 'principal:neutral:user-1',
          identity: { id: 'identity:neutral:user-1', kind: 'human', issuer: 'archimancy://neutral', subject: 'user-1' },
          kind: 'human',
          grantIds: [],
        },
      }).run.reconcile(scheduleSpec, { correlationId: 'corr-1' });
      expect(reconciled).toMatchObject({ state: 'created', revision: 'rev-1' });
      expect(cronFixture.rows).toHaveLength(1);

      // 3. Fire the reconciled Hatchet cron through generated workflowDelivery + metadata.
      const firedCron = cronFixture.rows[0]!;
      const delivered = workflowHarness.workflowDelivery(
        firedCron.input,
        { additionalMetadata: () => firedCron.additionalMetadata ?? {} },
        'records.scheduled-write.v1',
      );
      const runMetadata = workflowHarness.metadata(
        { workflowRunId: () => 'run-scheduled-1', retryCount: () => 0 },
        'task',
        delivered.metadata,
      );
      expect(runMetadata.trustedContext?.values).toEqual({ principalScope: 'scope-alpha' });

      // 4. Execute BOTH native model create AND native model read against PGlite with the fired cron's trustedContext.
      const sql = pgliteSql(engine);
      const commandContext = {
        values: {
          ...runMetadata.trustedContext.values,
          ...applicationCommandPrincipalValues({
            id: 'principal:neutral:worker',
            identity: { id: 'identity:neutral:worker', kind: 'service', issuer: 'archimancy://neutral', subject: 'worker' },
            kind: 'service',
            authenticationMethod: 'workflow',
            audience: ['schedule-scope-hatchet'],
            trustedContextDigest: runMetadata.trustedContext.digest,
            catalogRevision: 'cat-1',
            authorityRevision: 'auth-1',
            admittedAt: new Date().toISOString(),
          }),
        },
        digest: runMetadata.trustedContext.digest,
        changeScopes: applicationRelationalChangeScopes({
          values: runMetadata.trustedContext.values,
          digestSecret: contextSecret,
        }),
      };

      const createOutcome = await sql.begin((transaction) => executePostgresModelCommand({
        bindingId: 'ScopedRecord-models.ScopedRecord.create.v1',
        operation: 'create',
        model: modelContract,
        models: [modelContract],
        outbox: [],
        command: { name: 'models.ScopedRecord.create', version: 'v1' },
        transaction,
        message: {
          id: 'cmd-scheduled-1',
          idempotencyKey: 'cmd-scheduled-1',
          targetKey: 'rec-1',
          input: { id: 'rec-1', label: 'scheduled' },
          context: commandContext,
        },
        initialize: (cmdInput) => ({
          id: String((cmdInput as { id: string }).id),
          label: String((cmdInput as { label: string }).label),
        }),
        handler: async () => undefined,
      }));
      expect(createOutcome.replayed).toBe(false);
      expect(createOutcome.model.spec).toMatchObject({
        id: 'rec-1',
        principalScope: 'scope-alpha',
        label: 'scheduled',
      });

      const readClients = await applicationPostgresModelReadClients(
        sql,
        [modelContract],
        runMetadata.trustedContext,
      );
      const readRecord = await readClients.ScopedRecord!.get({ id: 'rec-1' });
      expect(readRecord?.spec).toMatchObject({
        id: 'rec-1',
        principalScope: 'scope-alpha',
        label: 'scheduled',
      });

      // 5. Prove fail-closed enforcement remains 100% intact when trustedContext lacks principalScope.
      const unscopedCarrier = encodeHatchetWorkflowTransportInput(
        { recordId: 'rec-unscoped', label: 'unscoped' },
        workflowHarness.authenticatedWorkflowMetadata(
          'records.periodic-check.v1',
          { recordId: 'rec-unscoped', label: 'unscoped' },
          { idempotencyKey: 'cron:records.periodic-check.v1:declared-periodic-check' },
        ),
      );
      const unscopedDelivered = workflowHarness.workflowDelivery(
        unscopedCarrier,
        { additionalMetadata: () => ({}) },
        'records.periodic-check.v1',
      );
      const unscopedMeta = workflowHarness.metadata(
        { workflowRunId: () => 'run-unscoped-1', retryCount: () => 0 },
        'task',
        unscopedDelivered.metadata,
      );
      expect(unscopedMeta.trustedContext).toBeUndefined();

      await expect(
        sql.begin((transaction) => executePostgresModelCommand({
          bindingId: 'ScopedRecord-models.ScopedRecord.create.v1',
          operation: 'create',
          model: modelContract,
          models: [modelContract],
          outbox: [],
          command: { name: 'models.ScopedRecord.create', version: 'v1' },
          transaction,
          message: {
            id: 'cmd-unscoped-1',
            idempotencyKey: 'cmd-unscoped-1',
            targetKey: 'rec-unscoped',
            input: { id: 'rec-unscoped', label: 'unscoped' },
            context: { values: {}, digest: 'c'.repeat(64) },
          },
          initialize: (cmdInput) => ({
            id: String((cmdInput as { id: string }).id),
            label: String((cmdInput as { label: string }).label),
          }),
          handler: async () => undefined,
        })),
      ).rejects.toThrow(
        'archimancy-command-trusted-context-missing: Native model ScopedRecord requires trusted context principalScope.',
      );

      const unscopedReaders = await applicationPostgresModelReadClients(
        sql,
        [modelContract],
        { values: {}, digest: 'c'.repeat(64) },
      );
      await expect(unscopedReaders.ScopedRecord!.get({ id: 'rec-1' })).rejects.toThrow(
        'archimancy-command-trusted-context-missing: Native model ScopedRecord requires trusted context principalScope.',
      );
    } finally {
      await engine.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
