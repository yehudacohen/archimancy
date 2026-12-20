// typecast-file-boundary: workflow fixtures inspect compiler-owned metadata and deliberately restore their declared generic binding shapes.

import { AI } from '@archimancy/ai';
import { actor, app, applicationGraphFor, applicationScheduleInvocationAdmission, createDeterministicApplicationScheduleRuntime, defineApplicationProvider, event, IndexStore, installApplicationScheduleRuntimeResolver, installApplicationTelemetryRuntimeResolver, ObjectStorage, StructuredGeneration as StructuredGenerationProvider, setApplicationWorkflowRuntimeFactory, WorkflowEngine, workflow } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { StructuredGeneration } from '@archimancy/archimancy/structured-generation';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import {
  applicationAdmissionInvocationView,
  createApplicationAdmissionContextV1,
  createApplicationTelemetryEnvelopeV1,
  validateApplicationAdmissionContextV1WithoutReceipt,
  validateApplicationGraphStructure,
} from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { testApplicationAdmission } from '../../../test-support/application-principal.js';
import { applicationWorkflowTelemetryMetadata } from '../src/workflow-runtime.js';

const ProvisionTenant = workflow('tenant.provision.v1', {
  input: type({ tenantId: 'string', requestId: 'string' }),
  output: type({ endpoint: 'string' }),
  errors: { providerUnavailable: type({ retryAfterSeconds: 'number' }) },
});

const TenantOnboarding = workflow('tenant.onboarding.v1', {
  input: type({ tenantId: 'string', requestId: 'string' }),
  output: type({ endpoint: 'string', approved: 'boolean' }),
  errors: { rejected: type({ reason: 'string' }) },
  signals: { approval: type({ approved: 'boolean' }) },
});

const ProvisionTenantWorkflow = workflow('tenant.provision-workflow.v1', {
  input: type({ tenantId: 'string', requestId: 'string' }),
  output: type({ endpoint: 'string' }),
});

describe('v0.5 durable task and workflow contracts', () => {
  it('emits narrowed function-native workflow contracts without discarding runtime predicates', () => {
    const input = type({ objectiveId: 'string', generation: 'number.integer >= 1' })
      .narrow(value => value.objectiveId.startsWith('objective_'));
    const output = type({ accepted: 'boolean', objectiveId: 'string' })
      .narrow(value => value.accepted || value.objectiveId.startsWith('rejected_'));
    const platform = app('narrowed-workflow-contracts');
    platform.workflow('objective.inspect.v1', { input, output }, async value => ({ accepted: true, objectiveId: value.objectiveId }));
    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes.find(node => node.kind === 'workflow' && node.name === 'objective.inspect.v1')).toMatchObject({
      contract: {
        input: { jsonSchema: { type: 'object', required: ['generation', 'objectiveId'] } },
        output: { jsonSchema: { type: 'object', required: ['accepted', 'objectiveId'] } },
      },
    });
    expect(input({ objectiveId: 'objective_1', generation: 1 })).toEqual({ objectiveId: 'objective_1', generation: 1 });
    expect(String(input({ objectiveId: 'other_1', generation: 1 }))).toContain('must be valid according to');
    expect(String(output({ accepted: false, objectiveId: 'objective_1' }))).toContain('must be valid according to');
  });

  it('binds a qualified native AI capability without exposing provider configuration', () => {
    const platform = app('native-ai-task');
    const Inference = AI.named('inference');
    platform.provide(Inference, AI.deterministic({ fixture: { response: 'bounded' } }));
    platform.workflow(
      'native-ai-task.v1',
      {
        input: type({ threadId: 'string' }),
        output: type({ ready: 'boolean' }),
      },
      { requires: [Inference] },
      async () => ({ ready: true }),
    );

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'provider.ai.v1alpha1.inference',
        kind: 'provider',
        interface: 'AI',
      }),
      expect.objectContaining({
        kind: 'taskHandler',
        capabilities: [{ interface: 'AI', nodeId: 'provider.ai.v1alpha1.inference' }],
      }),
    ]));
    expect(graph?.providerRequirements).toEqual(expect.arrayContaining([
      expect.objectContaining({
        interface: 'AI',
        provider: { interface: 'AI', nodeId: 'provider.ai.v1alpha1.inference' },
        purpose: 'taskCapability',
      }),
    ]));
  });

  it('keeps an explicitly task-scoped workflow single-step when its handler captures a child workflow', () => {
    const platform = app('native-ai-task-child-workflow');
    const Inference = AI.named('inference');
    platform.provide(Inference, AI.deterministic({ fixture: { response: 'bounded' } }));
    const inspect = platform.workflow(
      'source.inspect.v1',
      {
        input: type({ sourceId: 'string' }),
        output: type({ accepted: 'boolean' }),
      },
      async () => ({ accepted: true }),
    );
    const options = {
      requires: [Inference],
      retries: 2,
      __generatedCalls: [inspect],
      __generatedBindings: { inspect },
    };
    platform.workflow(
      'source.research.v1',
      {
        input: type({ sourceId: 'string' }),
        output: type({ accepted: 'boolean', recordedAt: 'string' }),
      },
      options,
      async (input) => ({
        ...(await inspect(input, { idempotencyKey: input.sourceId })),
        recordedAt: new Date().toISOString(),
      }),
    );

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'task',
        name: 'source.research.v1.step',
      }),
      expect.objectContaining({
        kind: 'taskHandler',
        name: 'source.research.v1.step',
        childWorkflowBindings: [{
          alias: 'inspect',
          workflow: { nodeId: 'workflow.source.inspect.v1' },
        }],
      }),
      expect.objectContaining({
        kind: 'workflowHandler',
        name: 'source.research.v1',
        taskBindings: [{
          alias: 'run',
          task: { nodeId: 'task.source.research.v1.step' },
        }],
      }),
    ]));
  });

  it('binds one qualified AI capability across nested profile and deployment-target selections', () => {
    const platform = app('profile-native-ai-task', {
      spec: type({ profile: "'starter' | 'dedicated'" }),
      status: type({ ready: 'boolean' }),
    });
    const Inference = AI.named('inference');
    platform
      .profile(platform.installation.spec, 'profile')
      .provide(Inference)
      .starter(() => AI.deterministic({ fixture: { response: 'starter' } }))
      .dedicated(() => platform.selectTarget({
        local: () => AI.deterministic({ fixture: { response: 'local' } }),
        aws: () => AI.deterministic({ fixture: { response: 'aws' } }),
        kubernetes: () => AI.deterministic({ fixture: { response: 'kubernetes' } }),
      }))
      .exhaustive();
    platform.inject(Inference);
    platform.workflow(
      'profile-native-ai-task.v1',
      {
        input: type({ requestId: 'string' }),
        output: type({ ready: 'boolean' }),
      },
      { requires: [Inference] },
      async () => ({ ready: true }),
    );

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'provider.ai.v1alpha1.inference',
        kind: 'provider',
        config: expect.objectContaining({
          ai: expect.objectContaining({
            kind: 'application-provider-selection',
            cases: expect.objectContaining({
              dedicated: expect.objectContaining({
                kind: 'application-target-provider-selection',
              }),
            }),
          }),
        }),
      }),
      expect.objectContaining({
        kind: 'taskHandler',
        capabilities: [{ interface: 'AI', nodeId: 'provider.ai.v1alpha1.inference' }],
      }),
    ]));
  });

  it('defaults and validates bounded root-run admission retention', () => {
    expect(WorkflowEngine.hatchet()).toMatchObject({
      admission: {
        replayWindowSeconds: 7 * 24 * 60 * 60,
        cleanupIntervalSeconds: 5 * 60,
        cleanupBatchSize: 1_000,
      },
    });
    expect(() => WorkflowEngine.hatchet({
      admission: { replayWindowSeconds: 59 },
    })).toThrow('replayWindowSeconds');
    expect(() => WorkflowEngine.hatchet({
      admission: { cleanupIntervalSeconds: 9 },
    })).toThrow('cleanupIntervalSeconds');
    expect(() => WorkflowEngine.hatchet({
      admission: { cleanupBatchSize: 10_001 },
    })).toThrow('cleanupBatchSize');
    const platform = app('explicit-root-recovery');
    const recoverable = platform.workflow(
      'recoverable.v1',
      { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      { terminalRecovery: { mode: 'explicit', replaySafeEffects: true, maxTotalAttempts: 2 } },
      async () => ({ ok: true }),
    );
    expect(applicationGraphFor(platform.composition)?.nodes).toContainEqual(
      expect.objectContaining({
        kind: 'workflowHandler',
        name: recoverable.definition.id,
        terminalRecovery: { mode: 'explicit', replaySafeEffects: true, maxTotalAttempts: 2 },
      }),
    );
    expect(() => platform.workflow(
      'invalid-recovery.v1',
      { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      { terminalRecovery: { mode: 'explicit', replaySafeEffects: true, maxTotalAttempts: 3 } } as never,
      async () => ({ ok: true }),
    )).toThrow('exactly two total root attempts');
  });

  it('fails closed on malformed WorkflowEngine token Secret references', () => {
    expect(WorkflowEngine.hatchet()).toMatchObject({ kind: 'hatchet' });
    expect(WorkflowEngine.hatchet({
      workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'workflow-worker', namespace: 'workflow-system' },
    })).toMatchObject({
      workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'workflow-worker', namespace: 'workflow-system' },
    });
    for (const reference of [
      {},
      { apiVersion: 'v1' },
      { kind: 'Secret' },
      { apiVersion: 'v1', kind: 'Secret' },
      { apiVersion: 'v1', kind: 'Secret', name: '' },
      { apiVersion: 'v1', kind: 'Secret', name: '   ' },
      { apiVersion: 'v1', kind: 'ConfigMap', name: 'workflow-worker' },
      { apiVersion: 'apps/v1', kind: 'Secret', name: 'workflow-worker' },
      { apiVersion: 'v1', kind: 'Secret', name: 'workflow-worker', namespace: '   ' },
      [],
      null,
    ]) {
      expect(() => WorkflowEngine.hatchet({ workerTokenSecret: reference as never })).toThrow('workerTokenSecret');
    }
    const throwingReference = new Proxy({}, { get() { throw new Error('private token'); } });
    expect(() => WorkflowEngine.hatchet({ workerTokenSecret: throwingReference as never })).toThrow('workerTokenSecret');

    const application = app('reconstructed-workflow-provider');
    expect(() => application.provide(WorkflowEngine, {
      kind: 'hatchet',
      workerTokenSecret: { apiVersion: 'v1', kind: 'ConfigMap', name: 'workflow-worker' },
    } as never)).toThrow('WorkflowEngine');
  });

  it('declares an optionless function-native durable workflow without placeholder options', () => {
    const platform = app('optionless-function-native-workflow');
    const greet = platform.workflow(
      'tenant.greet.v1',
      {
        input: type({ tenantId: 'string' }),
        output: type({ message: 'string' }),
      },
      async ({ tenantId }) => ({ message: `Hello, ${tenantId}` }),
    );

    expect(greet.definition.id).toBe('tenant.greet.v1');
    expect(applicationGraphFor(platform.composition)?.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'workflow',
          name: 'tenant.greet.v1',
        }),
        expect.objectContaining({
          kind: 'workflowHandler',
          name: 'tenant.greet.v1',
        }),
      ]),
    );
  });

  it('declares a function-native workflow contract and implementation once', () => {
    const platform = app('function-native-workflow');
    const provision = platform.workflow(
      'tenant.provision-native.v1',
      {
        input: type({ tenantId: 'string', requestId: 'string' }),
        output: type({ endpoint: 'string' }),
      },
      {
        retries: 3,
        idempotencyKey: ({ requestId }) => requestId,
      },
      async ({ tenantId }) => ({ endpoint: `https://${tenantId}.example.test` }),
    );

    expect(provision.definition.id).toBe('tenant.provision-native.v1');
    expect(applicationGraphFor(platform.composition)?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'workflow', name: 'tenant.provision-native.v1' }),
      expect.objectContaining({ kind: 'task', name: 'tenant.provision-native.v1.step' }),
      expect.objectContaining({ kind: 'workflowHandler', name: 'tenant.provision-native.v1' }),
    ]));
  });

  it('lowers one function-native workflow body into an internal retryable step', () => {
    const platform = app('single-step-workflow');
    const provision = platform.workflow(ProvisionTenantWorkflow, {
      retries: 3,
      idempotencyKey: ({ requestId }) => requestId,
    }, async ({ tenantId }) => ({ endpoint: `https://${tenantId}.example.test` }));

    expect(provision.kind).toBe('applicationWorkflow');
    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'workflow', name: 'tenant.provision-workflow.v1' }),
      expect.objectContaining({ kind: 'task', name: 'tenant.provision-workflow.v1.step' }),
      expect.objectContaining({
        kind: 'taskHandler',
        name: 'tenant.provision-workflow.v1.step',
        retry: expect.objectContaining({ maxAttempts: 4 }),
      }),
      expect.objectContaining({
        kind: 'workflowHandler',
        name: 'tenant.provision-workflow.v1',
        taskBindings: [{ alias: 'run', task: { nodeId: 'task.tenant.provision-workflow.v1.step' } }],
      }),
    ]));
  });

  it('preserves explicit terminal recovery on a function-native single-step workflow', () => {
    const platform = app('single-step-terminal-recovery');
    platform.workflow(
      'tenant.recoverable-provision.v1',
      {
        input: type({ tenantId: 'string' }),
        output: type({ endpoint: 'string' }),
      },
      {
        retries: 3,
        terminalRecovery: {
          mode: 'explicit',
          replaySafeEffects: true,
          maxTotalAttempts: 2,
        },
      },
      async ({ tenantId }) => ({ endpoint: `https://${tenantId}.example.test` }),
    );

    expect(applicationGraphFor(platform.composition)?.nodes).toContainEqual(
      expect.objectContaining({
        kind: 'workflowHandler',
        name: 'tenant.recoverable-provision.v1',
        terminalRecovery: {
          mode: 'explicit',
          replaySafeEffects: true,
          maxTotalAttempts: 2,
        },
      }),
    );
    expect(() => platform.workflow(
      'tenant.invalid-recoverable-provision.v1',
      {
        input: type({ tenantId: 'string' }),
        output: type({ endpoint: 'string' }),
      },
      {
        retries: 3,
        terminalRecovery: {
          mode: 'explicit',
          replaySafeEffects: true,
          maxTotalAttempts: 3,
        },
      } as never,
      async ({ tenantId }) => ({ endpoint: `https://${tenantId}.example.test` }),
    )).toThrow('exactly two total root attempts');
  });

  it('preserves an explicit step identity before compiler closure metadata is attached', () => {
    const platform = app('single-step-identity');
    const worker = platform.serviceIdentity('workspace-digest-worker');

    platform.workflow(
      'workspace.digest.v1',
      {
        input: type({ workspaceId: 'string' }),
        output: type({ workspaceId: 'string' }),
      },
      { identity: worker },
      async ({ workspaceId }) => ({ workspaceId }),
    );

    expect(applicationGraphFor(platform.composition)?.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'taskHandler',
          name: 'workspace.digest.v1.step',
          serviceIdentity: worker.identity,
        }),
      ]),
    );
  });

  it('lowers a provider-only function-native workflow into a durable task boundary', () => {
    interface AcquisitionImplementation {
      readonly kind: 'acquisition';
      acquire(input: { readonly id: string }): Promise<{ readonly value: string }>;
    }
    const AcquisitionProvider = defineApplicationProvider<AcquisitionImplementation>({
      interface: 'AcquisitionProvider',
      version: 'v1alpha1',
      runtime: {
        operations: {
          acquire: {
            module: '@fixture/acquisition/runtime',
            export: 'acquireItem',
            access: {
              kind: 'provider',
              operations: ['connection.use', 'network.connect'],
            },
          },
        },
      },
      accepts: (candidate): candidate is AcquisitionImplementation =>
        candidate !== null
        && typeof candidate === 'object'
        && Reflect.get(candidate, 'kind') === 'acquisition'
        && typeof Reflect.get(candidate, 'acquire') === 'function',
    }).named('primary');
    const platform = app('provider-only-workflow', {
      spec: type({ profile: "'starter' | 'dedicated'" }),
      status: type({ ready: 'boolean' }),
    });
    platform
      .profile(platform.installation.spec, 'profile')
      .provide(AcquisitionProvider)
      .starter(() => ({
        kind: 'acquisition',
        async acquire({ id }) {
          return { value: id };
        },
      }))
      .dedicated(() => ({
        kind: 'acquisition',
        async acquire({ id }) {
          return { value: id };
        },
      }))
      .exhaustive();
    const provider = platform.inject(AcquisitionProvider);
    platform.workflow(
      'acquisition.refresh.v1',
      {
        input: type({ id: 'string' }),
        output: type({ value: 'string' }),
      },
      {
        __generatedCalls: [provider.acquire],
        __generatedBindings: {
          'provider.acquire': provider.acquire,
        },
      },
      async ({ id }) => provider.acquire({ id }),
    );

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'taskHandler',
        name: 'acquisition.refresh.v1.step',
        providerBindings: [expect.objectContaining({
          identifier: 'provider.acquire',
          operation: expect.objectContaining({
            member: 'acquire',
            runtime: expect.objectContaining({
              module: '@fixture/acquisition/runtime',
              export: 'acquireItem',
            }),
          }),
        })],
      }),
      expect.objectContaining({
        kind: 'workflowHandler',
        name: 'acquisition.refresh.v1',
        taskBindings: [{
          alias: 'run',
          task: { nodeId: 'task.acquisition.refresh.v1.step' },
        }],
      }),
    ]));
  });

  it('captures exact actor protocol calls as durable task dependencies', () => {
    const platform = app('actor-workflow');
    const worker = platform.serviceIdentity('activity-digest-worker');
    const Activity = platform.actor('activity.v1', {
      key: type('string'),
      state: type({ count: 'number.integer >= 0' }),
      protocol: {
        snapshot: actor.command({ input: type({}), output: type({ count: 'number.integer >= 0' }) }),
        record: actor.message(type({ at: 'string' })),
        expire: actor.alarm(type({ revision: 'number.integer >= 0' })),
      },
    });
    Activity.on.initialize(() => ({ count: 0 }));
    Activity.on.snapshot(async current => current.state());
    Activity.on.record(async () => undefined);
    Activity.on.expire(async () => undefined);
    platform.workflow(
      'activity.digest.v1',
      { input: type({ id: 'string' }), output: type({ count: 'number.integer >= 0' }) },
      {
        identity: worker,
        __generatedCalls: [Activity.snapshot, Activity.record.send, Activity.alarms.expire.schedule],
        __generatedBindings: {
          'Activity.snapshot': Activity.snapshot,
          'Activity.record.send': Activity.record.send,
          'Activity.alarms.expire.schedule': Activity.alarms.expire.schedule,
        },
      },
      async () => ({ count: 0 }),
    );

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'taskHandler',
        name: 'activity.digest.v1.step',
        serviceIdentity: worker.identity,
        actors: [
          { alias: 'Activity.alarms.expire.schedule', actor: { nodeId: 'actor.activity.v1' }, member: 'expire', memberKind: 'alarm' },
          { alias: 'Activity.record.send', actor: { nodeId: 'actor.activity.v1' }, member: 'record', memberKind: 'message' },
          { alias: 'Activity.snapshot', actor: { nodeId: 'actor.activity.v1' }, member: 'snapshot', memberKind: 'command' },
        ],
      }),
    ]));
    expect(graph?.edges).toEqual(expect.arrayContaining([
      { from: { nodeId: 'task-handler.activity.digest.v1.step' }, to: { nodeId: 'actor.activity.v1' }, relationship: 'dependsOn' },
    ]));
    if (!graph) throw new Error('Expected actor workflow graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
  });

  it('infers one atomic model transaction for a durable workflow step', () => {
    const platform = app('function-native-workflow-models');
    const worker = platform.serviceIdentity('records-writer');
    const records = pgTable('workflow_native_records', {
      id: text('id').primaryKey(),
      body: text('body').notNull(),
    });
    const database = platform.database.postgres('records', {
      schema: { records },
    });
    const RecordModel = platform.model(records, {
      name: 'Record',
      database,
    });
    const RecordChanged = event('records.changed.v1', {
      payload: type({ id: 'string', body: 'string' }),
    });
    platform.workflow(
      'records.edit.v1',
      {
        input: type({ id: 'string', body: 'string' }),
        output: type({ id: 'string' }),
      },
      {
        identity: worker,
        __generatedCalls: [
          RecordModel.edit,
          RecordModel.require,
          RecordChanged.emit,
        ],
        __generatedBindings: {
          'RecordModel.edit': RecordModel.edit,
          'RecordModel.require': RecordModel.require,
          'RecordChanged.emit': RecordChanged.emit,
        },
      },
      async (input) => ({ id: input.id }),
    );

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'taskHandler',
        name: 'records.edit.v1.step',
        serviceIdentity: worker.identity,
        functionNativeTransaction: expect.objectContaining({
          primaryModel: { nodeId: 'model.record' },
          models: [{ nodeId: 'model.record' }],
          outbox: [{ nodeId: 'event.records.changed.v1' }],
          idempotency: 'durable-task-invocation',
        }),
      }),
    ]));
    expect(graph?.edges).toEqual(expect.arrayContaining([
      {
        from: { nodeId: 'task-handler.records.edit.v1.step' },
        to: { nodeId: 'model.record' },
        relationship: 'dependsOn',
      },
      {
        from: { nodeId: 'task-handler.records.edit.v1.step' },
        to: { nodeId: 'event.records.changed.v1' },
        relationship: 'emits',
      },
    ]));
    if (!graph) throw new Error('Expected function-native workflow graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
  });

  it('keeps a worker group working set when a later member of the group declares none', () => {
    const platform = app('working-set-platform', { namespace: 'working-set-system' });
    platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'working-set-hatchet', namespace: 'working-set-system' }));
    const declare = (name: string, worker?: { workingSetMiB: number }) => platform.workflow(name, {
      input: type({ id: 'string' }), output: type({ ok: 'boolean' }),
    }, worker ? { worker } : {}, async () => ({ ok: true }));
    declare('sizing.first.v1', { workingSetMiB: 900 });
    declare('sizing.second.v1');
    declare('sizing.third.v1', { workingSetMiB: 700 });
    const graph = applicationGraphFor(platform.composition);
    const workers = graph?.nodes.filter((node) => node.kind === 'workflowWorker') ?? [];
    expect(workers).toHaveLength(1);
    expect(workers[0]).toMatchObject({ deployment: { workingSetMiB: 900 } });
  });

  it('records provider-neutral contracts, Hatchet bindings, workers, and deterministic orchestration boundaries', () => {
    const platform = app('workflow-platform', { namespace: 'workflow-system' });
    platform.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'workflow-hatchet',
      namespace: 'workflow-system',
      workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'workflow-hatchet-worker', namespace: 'workflow-system' },
      worker: { replicas: 2, taskSlots: 8, durableSlots: 32 },
    }));
    const provision = platform.workflow(ProvisionTenant, {
      retries: 4,
      executionTimeoutSeconds: 120,
      idempotencyKey: (input) => input.requestId,
    }, async (input) => ({ endpoint: `https://${input.tenantId}.example.test` }));
    const onboarding = platform.workflow('tenant.onboarding.v1', {
      input: type({ tenantId: 'string', requestId: 'string' }),
      output: type({ endpoint: 'string', approved: 'boolean' }),
    }, {
      crons: [{ name: 'daily-onboarding', expression: '0 4 * * *', input: { tenantId: 'scheduled', requestId: 'daily' } }],
      worker: { replicas: 2, taskSlots: 8, durableSlots: 32, gracefulShutdownSeconds: 45, healthPort: 8081 },
      __generatedCalls: [provision],
      __generatedBindings: { provision },
    }, async (input) => ({
      endpoint: (
        await provision(input, {
          idempotencyKey: `${input.requestId}:provision`,
        })
      ).endpoint,
      approved: true,
    }));

    const graph = applicationGraphFor(platform.composition);
    expect(graph).toBeDefined();
    expect(graph?.metadata.namespace).toBe('workflow-system');
    expect(graph?.compatibility.stablePublicApis).toEqual(expect.arrayContaining(['workflow', 'app.workflow', 'provider.WorkflowEngine']));
    expect(graph?.compatibility.stablePublicApis).not.toEqual(expect.arrayContaining(['task', 'app.task']));
    expect(graph?.compatibility.postV3Surfaces).not.toContain('generic-workflow-orchestration');
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'task', name: 'tenant.provision.v1.step', contract: expect.objectContaining({ version: 'v1', errors: [expect.objectContaining({ name: 'providerUnavailable' })] }) }),
      expect.objectContaining({ kind: 'taskHandler', effectBoundary: 'externalEffectsAllowed', retry: expect.objectContaining({ mode: 'boundedExponentialBackoff', maxAttempts: 5, initialDelayMs: 1_000, factor: 2 }), idempotency: expect.objectContaining({ required: true, guarantee: 'atLeastOnceRetrySafe' }) }),
      expect.objectContaining({ kind: 'workflow', name: 'tenant.onboarding.v1', triggers: { crons: [{ name: 'daily-onboarding', expression: '0 4 * * *', input: { tenantId: 'scheduled', requestId: 'daily' } }] }, contract: expect.objectContaining({ signals: [] }) }),
      expect.objectContaining({ kind: 'workflowHandler', orchestrationBoundary: 'durableEffectsThroughTasks', childWorkflowBindings: [{ alias: 'provision', workflow: { nodeId: 'workflow.tenant.provision.v1' } }], deterministicOperations: expect.arrayContaining(['sleep', 'externalEvent', 'cancellation']) }),
      expect.objectContaining({ kind: 'workflowWorker', runtime: 'node', lifecycle: 'longLived', deployment: expect.objectContaining({ replicas: 2, taskSlots: 8, durableSlots: 32, gracefulShutdownSeconds: 45, healthPort: 8081, egress: 'allowAll' }) }),
      expect.objectContaining({ kind: 'provider', interface: 'WorkflowEngine', implementation: 'hatchet', config: expect.objectContaining({ chartVersion: '0.13.3', serverVersion: 'v0.94.10' }) }),
    ]));
    expect(graph?.providerRequirements).toEqual(expect.arrayContaining([expect.objectContaining({ interface: 'WorkflowEngine', purpose: 'workflowEngine' })]));
    expect(graph?.providerBindings).toEqual(expect.arrayContaining([expect.objectContaining({
      generatedResources: expect.arrayContaining([
        expect.objectContaining({ kind: 'Cluster', name: 'workflow-hatchet-db' }),
        expect.objectContaining({ kind: 'HelmRelease', name: 'hatchet' }),
      ]),
      runtime: expect.objectContaining({
        env: {
          HATCHET_CLIENT_API_URL: 'http://hatchet-api.workflow-system.svc:8080',
          HATCHET_CLIENT_HOST_PORT: 'hatchet-engine.workflow-system.svc:7070',
        },
        secretRefs: [expect.objectContaining({ name: 'workflow-hatchet-worker' })],
      }),
    })]));
    if (!graph) throw new Error('Expected workflow graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
    expect(onboarding.kind).toBe('applicationWorkflow');
  });

  it('delegates app-bound handles to the selected runtime and preserves invocation metadata', async () => {
    const calls: unknown[] = [];
    const telemetry = createApplicationTelemetryEnvelopeV1({
      traceparent: '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01',
      identity: {
        application: 'runtime-platform',
        environment: 'test',
        target: 'local',
        operation: 'http:workflow-start',
        execution: 'http:request-1',
        attempt: 1,
      },
    });
    const restoreTelemetry = installApplicationTelemetryRuntimeResolver(() => ({
      async run(_boundary, execute) { return execute(); },
      log() {},
      count() {},
      record() {},
      capture: () => telemetry,
    }));
    // typecast: the fake runtime returns the generic caller-selected output without coupling the fixture to one contract.
    const restore = setApplicationWorkflowRuntimeFactory(async () => ({
      async run(contract, input, metadata, result) {
        calls.push({ operation: 'run', contract, input, metadata, result });
        // typecast: the generic fake returns the caller-selected test output.
        return { endpoint: 'https://tenant-a.example.test' } as never;
      },
      async start(contract, input, metadata) {
        calls.push({ operation: 'start', contract, input, metadata });
        return { id: 'run-1', __idempotencyKey: 'request-2', async result() {
          // typecast: the generic fake returns the caller-selected test output.
          return { endpoint: 'unused' } as never;
        }, async observe() {
          return {
            phase: 'Running' as const,
            admittedAt: '2026-07-31T12:00:00.000Z',
          };
        }, async cancel() {} };
      },
      async attach(contract, runId, admittedAt) {
        calls.push({ operation: 'attach', contract, runId, admittedAt });
        return {
          id: runId,
          async result() { return { endpoint: 'attached' } as never; },
          async observe() {
            return { phase: 'Running' as const, admittedAt };
          },
          async cancel() {},
        };
      },
      async schedule() { return { id: 'scheduled-1' }; },
      async reconcileSchedule(_contract, schedule) { return { id: schedule.id, revision: schedule.revision, state: 'unchanged' }; },
      async signal(contract, runId, signal, payload, metadata) { calls.push({ operation: 'signal', contract, runId, signal, payload, metadata }); },
    }));
    try {
      const platform = app('runtime-platform');
    const provision = platform.workflow(ProvisionTenant, { idempotencyKey: (input) => input.requestId }, async () => ({ endpoint: 'unused' }));
      await provision({ tenantId: 'tenant-a', requestId: 'request-1' }, { correlationId: 'correlation-1' }, { timeoutMs: 12_000 });
      const started = await provision.start({
        tenantId: 'tenant-a',
        requestId: 'request-2',
      }, {
        correlationId: 'correlation-2',
        causationId: 'cause-2',
      });
      expect(started.reference).toEqual({
        provider: 'workflow',
        workflow: 'tenant.provision.v1',
        run: 'run-1',
      });
      expect(started.workflowRevision).toBe('v1');
      expect(started.__idempotencyKey).toBe('request-2');
      await expect(started.observe()).resolves.toEqual({
        reference: started.reference,
        workflowRevision: 'v1',
        phase: 'Running',
        admittedAt: '2026-07-31T12:00:00.000Z',
      });
      const attached = await provision.attach(
        started.reference,
        '2026-07-31T12:00:00Z',
      );
      expect(attached.reference).toEqual(started.reference);
      await expect(attached.result()).resolves.toEqual({ endpoint: 'attached' });
      expect(calls).toEqual([expect.objectContaining({
        operation: 'run',
        contract: 'tenant.provision.v1',
        metadata: expect.objectContaining({ correlationId: 'correlation-1' }),
        result: { timeoutMs: 12_000 },
      }), expect.objectContaining({
        operation: 'start',
        contract: 'tenant.provision.v1',
        metadata: expect.objectContaining({
          idempotencyKey: 'request-2',
          correlationId: 'correlation-2',
          causationId: 'cause-2',
        }),
      }), expect.objectContaining({
        operation: 'attach',
        contract: 'tenant.provision.v1',
        runId: 'run-1',
        admittedAt: '2026-07-31T12:00:00.000Z',
      })]);
      for (const call of calls.filter((candidate) => Reflect.has(candidate as object, 'metadata'))) {
        expect(Reflect.get(Reflect.get(call as object, 'metadata'), applicationWorkflowTelemetryMetadata)).toEqual(telemetry);
      }
    } finally {
      restoreTelemetry();
      restore();
    }
  });

  it('converges delayed workflow starts through Scheduler and preserves workflow-owned run admission', async () => {
    let reconcileRequest: {
      readonly definition: { readonly id: string };
      readonly instance: { readonly id: string; readonly at?: string | Date; readonly deleteAfterCompletion?: boolean };
      readonly handler: (input: { tenantId: string; requestId: string }, context: never) => Promise<{ readonly id: string }>;
      readonly management?: { readonly principalId: string; readonly authorizationReceiptId?: string };
    } | undefined;
    let removedInstance: { readonly definitionId: string; readonly instanceId: string } | undefined;
    const workflowCalls: unknown[] = [];
    const restoreSchedule = installApplicationScheduleRuntimeResolver(() => ({
      async invoke() { throw new Error('not used'); },
      async reconcile(request) {
        reconcileRequest = request as unknown as typeof reconcileRequest;
        return {
          definitionId: request.definition.id,
          instanceId: request.instance.id,
          revision: request.instance.revision,
          state: 'created',
        };
      },
      async remove(definitionId, instanceId) {
        removedInstance = { definitionId, instanceId };
        return { definitionId, instanceId, revision: 'removed', state: 'removed' };
      },
    }));
    const restoreWorkflow = setApplicationWorkflowRuntimeFactory(async () => ({
      async run() { throw new Error('not used'); },
      async start(contract, input, metadata) {
        workflowCalls.push({ contract, input, metadata });
        return {
          id: 'workflow-run-1',
          async result() { return { endpoint: 'unused' } as never; },
          async cancel() {},
        };
      },
      async attach() { throw new Error('not used'); },
      async schedule() { throw new Error('provider-native workflow scheduling must not be used'); },
      async reconcileSchedule() { throw new Error('provider-native workflow cron must not be used'); },
      async signal() {},
    }));
    const configurationAdmission = applicationAdmissionInvocationView(
      validateApplicationAdmissionContextV1WithoutReceipt(
        createApplicationAdmissionContextV1({
          admission: testApplicationAdmission('principal:configuration-admin', {
            authorityRevision: 'schedule-management-v1',
            trustedContext: { organizationId: 'organization-1' },
          }),
          operation: {
            id: 'archimancy://schedule-management/operations/configure',
            transport: 'direct',
          },
          correlationId: 'schedule-management-correlation-1',
        }),
        { now: Date.parse('2026-01-01T00:00:00.000Z') },
      ),
    );
    const restoreAdmission = installApplicationInvocationAdmissionResolver(
      () => configurationAdmission,
    );
    try {
      const platform = app('scheduled-runtime-platform');
      const provision = platform.workflow(
        ProvisionTenant,
        { idempotencyKey: (input) => input.requestId },
        async () => ({ endpoint: 'unused' }),
      );
      const at = new Date('2026-09-01T12:00:00.000Z');
      const scheduled = await provision.schedule(
        { tenantId: 'tenant-a', requestId: 'request-1' },
        at,
        { idempotencyKey: 'caller-key' },
      );
      expect(scheduled.id).toMatch(/^start-[a-f0-9]{64}$/u);
      expect(reconcileRequest).toMatchObject({
        definition: { id: 'workflow-start.tenant.provision.v1' },
        instance: {
          id: scheduled.id,
          at: at.toISOString(),
          deleteAfterCompletion: true,
        },
        management: {
          principalId: 'principal:configuration-admin',
          authorityRevision: 'schedule-management-v1',
          correlationId: 'schedule-management-correlation-1',
        },
      });
      const admission = applicationScheduleInvocationAdmission({
        applicationId: 'scheduled-runtime-platform',
        environmentId: 'test',
        definitionId: 'workflow-start.tenant.provision.v1',
        instanceId: scheduled.id,
        occurrenceId: 'occurrence-1',
        admittedAt: at.toISOString(),
        maximumAgeSeconds: 21_600,
        trigger: 'schedule',
      });
      const result = await reconcileRequest?.handler(
        { tenantId: 'tenant-a', requestId: 'request-1' },
        {
          definitionId: 'workflow-start.tenant.provision.v1',
          instanceId: scheduled.id,
          occurrenceId: 'occurrence-1',
          scheduledAt: at.toISOString(),
          admittedAt: at.toISOString(),
          startedAt: at.toISOString(),
          attempt: 1,
          trigger: 'schedule',
          admission,
          signal: new AbortController().signal,
        } as never,
      );
      expect(result).toEqual({ id: 'workflow-run-1' });
      expect(workflowCalls).toEqual([expect.objectContaining({
        contract: 'tenant.provision.v1',
        input: { tenantId: 'tenant-a', requestId: 'request-1' },
        metadata: expect.objectContaining({
          idempotencyKey: 'occurrence-1',
          correlationId: 'occurrence-1',
          causationId: 'occurrence-1',
        }),
      })]);
      await expect(provision.reconcile({
        id: 'tenant-daily',
        expression: '0 4 * * *',
        revision: 'revision-1',
        enabled: true,
        input: { tenantId: 'tenant-a', requestId: 'daily' },
      })).resolves.toEqual({
        id: 'tenant-daily',
        revision: 'revision-1',
        state: 'created',
      });
      expect(reconcileRequest).toMatchObject({
        definition: { id: 'workflow-start.tenant.provision.v1' },
        instance: {
          id: expect.stringMatching(/^recurring-[a-f0-9]{64}$/u),
          revision: 'revision-1',
          cron: '0 4 * * *',
          input: { tenantId: 'tenant-a', requestId: 'daily' },
        },
      });
      await expect(provision.reconcile({
        id: 'tenant-daily',
        expression: '0 4 * * *',
        revision: 'revision-2',
        enabled: false,
        input: { tenantId: 'tenant-a', requestId: 'daily' },
      })).resolves.toEqual({
        id: 'tenant-daily',
        revision: 'revision-2',
        state: 'removed',
      });
      expect(removedInstance).toEqual({
        definitionId: 'workflow-start.tenant.provision.v1',
        instanceId: expect.stringMatching(/^recurring-[a-f0-9]{64}$/u),
      });
    } finally {
      restoreAdmission();
      restoreWorkflow();
      restoreSchedule();
    }
  });

  it('ignores out-of-order Workflow.reconcile updates and disables with monotonic fencingRevision', async () => {
    const platform = app('fenced-workflow-reconcile');
    const provision = platform.workflow(
      ProvisionTenant,
      { idempotencyKey: (input) => input.requestId },
      async ({ tenantId }) => ({ endpoint: `https://${tenantId}.example.test` }),
    );
    const scheduleRuntime = createDeterministicApplicationScheduleRuntime({
      applicationId: 'fenced-workflow-reconcile',
      environmentId: 'test',
    });
    const restoreSchedule = installApplicationScheduleRuntimeResolver(() => scheduleRuntime);
    const configurationAdmission = applicationAdmissionInvocationView(
      validateApplicationAdmissionContextV1WithoutReceipt(
        createApplicationAdmissionContextV1({
          admission: testApplicationAdmission('principal:configuration-admin', {
            authorityRevision: 'schedule-management-v1',
            trustedContext: { organizationId: 'organization-1' },
          }),
          operation: {
            id: 'archimancy://schedule-management/operations/configure',
            transport: 'direct',
          },
          correlationId: 'fenced-reconcile-correlation-1',
        }),
        { now: Date.parse('2026-01-01T00:00:00.000Z') },
      ),
    );
    const restoreAdmission = installApplicationInvocationAdmissionResolver(
      () => configurationAdmission,
    );
    try {
      await expect(provision.reconcile({
        id: 'tenant-daily',
        expression: '0 4 * * *',
        revision: 'sha256:rev2',
        fencingRevision: 2,
        enabled: true,
        input: { tenantId: 'tenant-a', requestId: 'rev-2' },
      })).resolves.toEqual({
        id: 'tenant-daily',
        revision: 'sha256:rev2',
        fencingRevision: 2,
        state: 'created',
      });

      // Stale update (fencingRevision 1 < 2) returns stale and preserves rev 2.
      await expect(provision.reconcile({
        id: 'tenant-daily',
        expression: '0 8 * * *',
        revision: 'sha256:rev1',
        fencingRevision: 1,
        enabled: true,
        input: { tenantId: 'tenant-a', requestId: 'rev-1' },
      })).resolves.toEqual({
        id: 'tenant-daily',
        revision: 'sha256:rev2',
        fencingRevision: 2,
        state: 'stale',
      });
      expect(scheduleRuntime.instances()).toEqual([
        expect.objectContaining({ cron: '0 4 * * *', revision: 'sha256:rev2', fencingRevision: 2 }),
      ]);

      // Stale disable (enabled: false, fencingRevision 1 < 2) returns stale without removing rev 2.
      await expect(provision.reconcile({
        id: 'tenant-daily',
        expression: '0 8 * * *',
        revision: 'sha256:rev1-disable',
        fencingRevision: 1,
        enabled: false,
        input: { tenantId: 'tenant-a', requestId: 'rev-1' },
      })).resolves.toEqual({
        id: 'tenant-daily',
        revision: 'sha256:rev2',
        fencingRevision: 2,
        state: 'stale',
      });
      expect(scheduleRuntime.instances()).toHaveLength(1);

      // Newer disable (fencingRevision 3 > 2) removes cleanly and fences late rev 2.
      await expect(provision.reconcile({
        id: 'tenant-daily',
        expression: '0 4 * * *',
        revision: 'sha256:rev3-disable',
        fencingRevision: 3,
        enabled: false,
        input: { tenantId: 'tenant-a', requestId: 'rev-3' },
      })).resolves.toEqual({
        id: 'tenant-daily',
        revision: 'sha256:rev3-disable',
        fencingRevision: 3,
        state: 'removed',
      });
      expect(scheduleRuntime.instances()).toHaveLength(0);

      await expect(provision.reconcile({
        id: 'tenant-daily',
        expression: '0 4 * * *',
        revision: 'sha256:rev2',
        fencingRevision: 2,
        enabled: true,
        input: { tenantId: 'tenant-a', requestId: 'rev-2' },
      })).resolves.toEqual({
        id: 'tenant-daily',
        revision: 'sha256:rev2',
        fencingRevision: 3,
        state: 'stale',
      });
      expect(scheduleRuntime.instances()).toHaveLength(0);
    } finally {
      restoreAdmission();
      restoreSchedule();
    }
  });

  it('rejects ambient external effects in durable orchestration while allowing them in tasks', () => {
    const platform = app('unsafe-workflow');
    expect(() => platform.workflow('tenant.unsafe.v1', {
      input: type({ tenantId: 'string' }),
      output: type({ endpoint: 'string', approved: 'boolean' }),
    }, async (input) => {
      await fetch(`https://example.test/${input.tenantId}`);
      return { endpoint: 'unsafe', approved: false };
    })).toThrow(/Move external effects into context\.step/);
  });

  it('accepts runtime-serialized task handlers with multiple variable declarators', () => {
    const platform = app('multi-declarator-task');
    expect(() => platform.workflow(ProvisionTenant, {}, async (input) => {
      const endpoint = `https://${input.tenantId}.example.test`;
      const response = { endpoint };
      return response;
    })).not.toThrow();
  });

  it('injects only explicitly required schema-bound task capabilities', () => {
    const platform = app('generation-platform', { namespace: 'generation-system' });
    platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'generation-system' }));
    platform.provide(StructuredGenerationProvider, StructuredGeneration.deterministic({ output: { endpoint: 'https://generated.example.test' }, inputUnits: 4, outputUnits: 2 }));
    platform.workflow(
      ProvisionTenant,
      { requires: [StructuredGeneration] },
      async (input) => ({
        endpoint: `https://${input.tenantId}.example.test`,
      }),
    );
    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'provider', interface: 'StructuredGeneration', implementation: 'structured-generation-deterministic' }),
      expect.objectContaining({ kind: 'taskHandler', capabilities: [{ interface: 'StructuredGeneration', nodeId: 'provider.structured-generation' }] }),
    ]));
    expect(graph?.providerRequirements).toEqual(expect.arrayContaining([
      expect.objectContaining({ interface: 'StructuredGeneration', purpose: 'taskCapability', required: true }),
    ]));
    if (!graph) throw new Error('Expected generation graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
  });

  it('selects a task capability from typed installation state without changing handler code', () => {
    const platform = app('selected-generation', {
      apiVersion: 'applications.example.test/v1alpha1',
      kind: 'SelectedGenerationInstallation',
      spec: type({ profile: "'starter' | 'external'", endpoint: 'string', secretName: 'string' }),
      status: type({ ready: 'boolean' }),
      namespace: (spec) => spec.profile,
    });
    platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: platform.installation.spec.profile }));
    platform.provide(StructuredGenerationProvider, platform.selectProvider(platform.installation.spec.profile, {
      external: StructuredGeneration.http({
        endpoint: platform.installation.spec.endpoint,
        credentialSecret: { apiVersion: 'v1', kind: 'Secret', name: platform.installation.spec.secretName, namespace: platform.installation.spec.profile },
      }),
      default: StructuredGeneration.deterministic({ output: { endpoint: 'https://local.example.test' } }),
    }));
    platform.workflow(
      ProvisionTenant,
      { requires: [StructuredGeneration] },
      async (input) => ({
        endpoint: `https://${input.tenantId}.example.test`,
      }),
    );

    const graph = applicationGraphFor(platform.composition);
    const provider = graph?.nodes.find((node) => node.kind === 'provider' && node.interface === 'StructuredGeneration');
    expect(provider).toMatchObject({
      implementation: 'application-provider-selection',
      config: {
        kind: 'application-provider-selection',
        selector: 'schema.spec.profile',
        cases: { external: { kind: 'structured-generation-http', endpoint: '${schema.spec.endpoint}' } },
        default: { kind: 'structured-generation-deterministic', output: { endpoint: 'https://local.example.test' } },
      },
    });
    if (!graph) throw new Error('Expected selected generation graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
  });

  it('injects selected typed model operations and bounded views under a compiler-bound service principal', () => {
    const platform = app('task-operation-platform', { namespace: 'task-operation-system' });
    platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'task-operation-system' }));
    const records = pgTable('task_operation_records', {
      id: text('id').primaryKey(),
      body: text('body').notNull(),
      revision: text('revision').notNull().default(''),
    });
    const Database = platform.database.postgres('records', { schema: { records } });
    const RecordModel = platform.model(records, { name: 'Record', database: Database }).view('recent', {
      input: type({ limit: 'number.integer >= 1' }),
      output: type({ id: 'string', body: 'string' }).array(),
      database: Database,
      authorize: () => true,
      run: async () => [],
    });
    RecordModel.create.beforeCommit({ history: true }, async () => undefined);
    platform.gateway('task-context', {
      queries: [RecordModel.recent],
      deployment: {
        namespace: 'task-operation-system',
        cursorSecret: { name: 'task-context-authority', key: 'key' },
        authenticate: async () => testApplicationAdmission('browser', { authorityRevision: 'records-v1' }),
      },
    });
    const WriteRecord = workflow('records.write.v1', {
      input: type({ id: 'string', body: 'string' }),
      output: type({ identity: 'string' }),
    });
    platform.workflow(WriteRecord, {
      operations: { create: RecordModel.create.all() },
      queries: { recent: RecordModel.recent },
      principal: (input) => ({ id: `writer:${input.id}`, claims: { role: 'record-writer' }, authorizationVersion: 'records-v1' }),
    }, async (input, context) => {
      await context.queries.recent({ limit: 5 });
      const result = await context.operations.create(input);
      return { identity: result.identity };
    });

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'taskHandler',
        operations: [expect.objectContaining({
          alias: 'create',
          command: { nodeId: 'command.models.record.create.v1' },
          handler: { nodeId: 'command-handler.record-models.record.create.v1' },
          authority: expect.objectContaining({
            operationId: 'archimancy://models/Record/operations/create',
            restrictions: { target: { kind: 'all' }, predicates: [] },
          }),
        })],
        queries: [{ alias: 'recent', query: { nodeId: 'query.Record.recent' } }],
        operationPrincipalSource: expect.stringContaining('record-writer'),
      }),
    ]));
    expect(graph?.edges).toContainEqual({ from: { nodeId: 'task-handler.records.write.v1.step' }, to: { nodeId: 'command.models.record.create.v1' }, relationship: 'writes' });
    expect(graph?.edges).toContainEqual({ from: { nodeId: 'task-handler.records.write.v1.step' }, to: { nodeId: 'query.Record.recent' }, relationship: 'reads' });
    if (!graph) throw new Error('Expected task-operation graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
  });

  it('injects a bounded generation rebuild without exposing Valkey or S3 in task code', () => {
    const platform = app('projection-rebuild-platform', { namespace: 'rebuild-system' });
    platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'rebuild-system' }));
    platform.provide(IndexStore, IndexStore.valkey({ name: 'online', namespace: 'rebuild-system', host: 'online.rebuild-system.svc', provision: false }));
    platform.provide(ObjectStorage, ObjectStorage.s3({
      name: 'artifacts', bucket: 'projection-artifacts', region: 'us-east-1', endpoint: 'http://objects.rebuild-system.svc',
      credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'projection-artifacts', namespace: 'rebuild-system' },
    }));
    const records = pgTable('rebuild_records', { id: text('id').primaryKey() });
    const database = platform.database.postgres('records', { schema: { records } });
    const RecordModel = platform.model(records, { name: 'RebuildRecord', database });
    const Changed = event('records.changed.v1', { payload: type({ id: 'string', score: 'number' }) });
    const changes = platform.stream(Changed, { database, retention: { maxAgeSeconds: 86_400 }, partitionBy: ({ id }) => id, authorize: () => false });
    const timeline = changes.project('timeline', {
      store: IndexStore,
      output: type({ id: 'string', score: 'number' }),
      map: (payload) => payload,
      partitionBy: () => 'all', key: ({ id }) => id, score: ({ score }) => score, value: (row) => row,
      retention: { maxItemsPerPartition: 1_000 }, generationScoped: true,
      rebuild: { source: RecordModel, map: ({ id }) => ({ id, score: 0 }), checkpoint: 'durable' },
    });
    const artifacts = platform.objectStore('projection-artifacts', {
      mode: 'immutable', maxObjectBytes: 4_000_000,
      contentTypes: ['application/vnd.archimancy.projection-segment+json', 'application/vnd.archimancy.projection-rebuild+json'],
    });
    const Rebuild = workflow('records.rebuild.v1', { input: type({ generation: 'string' }), output: type({ generation: 'string', watermark: 'number.integer >= 0' }) });
    platform.workflow(Rebuild, {
      projections: { timeline: { projection: timeline, artifacts, bounds: { batchSize: 250, maxSegments: 1_000 } } },
    }, async (input, context) => {
      const rebuilt = await context.projections.timeline.rebuild({ generation: input.generation });
      return { generation: rebuilt.generation, watermark: rebuilt.publishedWatermark };
    });

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'taskHandler',
        projections: [expect.objectContaining({
          alias: 'timeline', projection: { nodeId: 'projection.timeline' }, artifacts: { nodeId: 'objectStore.projection-artifacts' },
          bounds: expect.objectContaining({ batchSize: 250, maxSegments: 1_000, maxSegmentBytes: 4_000_000 }),
        })],
      }),
    ]));
    expect(graph?.edges).toContainEqual({ from: { nodeId: 'task-handler.records.rebuild.v1.step' }, to: { nodeId: 'projection.timeline' }, relationship: 'writes' });
    expect(graph?.edges).toContainEqual({ from: { nodeId: 'task-handler.records.rebuild.v1.step' }, to: { nodeId: 'objectStore.projection-artifacts' }, relationship: 'writes' });
    expect(graph?.edges).toContainEqual({ from: { nodeId: 'projection.timeline' }, to: { nodeId: 'model.rebuild-record' }, relationship: 'reads' });
    if (!graph) throw new Error('Expected projection rebuild graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
  });

  it('infers direct projection rebuilds and framework-owned evidence storage', () => {
    const platform = app('direct-projection-rebuild', { namespace: 'rebuild-system' });
    platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'rebuild-system' }));
    platform.provide(IndexStore, IndexStore.valkey({ name: 'online', namespace: 'rebuild-system', host: 'online.rebuild-system.svc', provision: false }));
    platform.provide(ObjectStorage, ObjectStorage.s3({
      name: 'artifacts', bucket: 'projection-artifacts', region: 'us-east-1', endpoint: 'http://objects.rebuild-system.svc',
      credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'projection-artifacts', namespace: 'rebuild-system' },
    }));
    const records = pgTable('direct_rebuild_records', { id: text('id').primaryKey() });
    const database = platform.database.postgres('records', { schema: { records } });
    const RecordModel = platform.model(records, { name: 'DirectRebuildRecord', database });
    const Changed = event('direct-records.changed.v1', { payload: type({ id: 'string', score: 'number' }) });
    const changes = platform.stream(Changed, { database, retention: { maxAgeSeconds: 86_400 }, partitionBy: ({ id }) => id, authorize: () => false });
    const timeline = changes
      .project(type({ id: 'string', score: 'number' }), function directTimeline(payload, output) {
        return output.upsert({ partition: 'all', key: payload.id, score: payload.score, value: payload });
      })
      .rebuildFrom(RecordModel, ({ id }, rebuild) => rebuild.source({ id, score: 0 }))
      .retain({ maxItemsPerPartition: 1_000 });

    platform.workflow(
      'direct-records.rebuild.v1',
      {
        input: type({ generation: 'string' }),
        output: type({ generation: 'string' }),
      },
      {
        retries: 1,
        __generatedCalls: [timeline],
      },
      async ({ generation }) => ({ generation }),
    );

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'taskHandler',
        projections: [expect.objectContaining({
          alias: 'direct-timeline',
          projection: { nodeId: 'projection.direct-timeline' },
          artifacts: { nodeId: 'objectStore.direct-timeline-rebuild-artifacts' },
          bounds: expect.objectContaining({
            batchSize: 500,
            maxSegments: 20_000,
            maxSegmentBytes: 8_000_000,
            maxEvents: 10_000_000,
            maxCatchUpRounds: 32,
          }),
        })],
      }),
    ]));
    expect(graph?.edges).toContainEqual({
      from: { nodeId: 'task-handler.direct-records.rebuild.v1.step' },
      to: { nodeId: 'objectStore.direct-timeline-rebuild-artifacts' },
      relationship: 'writes',
    });
    if (!graph) throw new Error('Expected direct projection rebuild graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
    const projection = graph.nodes.find((node) => node.id === 'projection.direct-timeline');
    expect(projection?.kind).toBe('projection');
    if (!projection || projection.kind !== 'projection') throw new Error('Expected direct timeline projection.');
    expect(projection.online?.rebuild.mapSource).toMatch(/^function directTimelineRebuild\(/u);
    expect(projection.online?.rebuild.mapSource).not.toContain('async function');
  });

	it('injects only explicitly declared bounded object stores into tasks', () => {
		const platform = app('task-object-platform', { namespace: 'task-object-system' });
		platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'task-object-system' }));
		platform.provide(ObjectStorage, ObjectStorage.s3({
			name: 'media', bucket: 'media', region: 'us-east-1', endpoint: 'http://objects.task-object-system.svc',
			credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'media-credentials', namespace: 'task-object-system' },
		}));
		const attachments = platform.objectStore('attachments', {
			mode: 'immutable', maxObjectBytes: 1_000_000, contentTypes: ['image/png'], deletion: 'explicit',
		});
		const Inspect = workflow('media.inspect.v1', { input: type({ key: 'string' }), output: type({ bytes: 'number.integer >= 0' }) });
		platform.workflow(Inspect, { objects: { attachments: attachments.allow('head', 'get') } }, async ({ key }, context) => {
			const value = await context.objects.attachments.get(key);
			return { bytes: value?.byteLength ?? 0 };
		});

		const graph = applicationGraphFor(platform.composition);
		expect(graph?.nodes).toEqual(expect.arrayContaining([
			expect.objectContaining({
				kind: 'taskHandler',
				objects: [{
					alias: 'attachments',
					store: { nodeId: 'objectStore.attachments' },
					operations: ['get', 'head'],
				}],
			}),
		]));
		expect(graph?.edges).toContainEqual({ from: { nodeId: 'task-handler.media.inspect.v1.step' }, to: { nodeId: 'objectStore.attachments' }, relationship: 'reads' });
		expect(graph?.edges).not.toContainEqual({ from: { nodeId: 'task-handler.media.inspect.v1.step' }, to: { nodeId: 'objectStore.attachments' }, relationship: 'writes' });
		if (!graph) throw new Error('Expected task object graph.');
		expect(validateApplicationGraphStructure(graph)).toEqual([]);
	});

  it('preserves exact object-store authority through imported helper metadata', () => {
    const platform = app('helper-object-platform', { namespace: 'helper-object-system' });
    platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'helper-object-system' }));
    platform.provide(ObjectStorage, ObjectStorage.s3({
      name: 'media',
      bucket: 'media',
      region: 'us-east-1',
      endpoint: 'http://objects.helper-object-system.svc',
      credentialsSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'media-credentials',
        namespace: 'helper-object-system',
      },
    }));
    const attachments = platform.objectStore('attachments', {
      mode: 'immutable',
      maxObjectBytes: 1_000_000,
      contentTypes: ['image/png'],
      deletion: 'explicit',
    });
    const inspectAttachment = async (key: string) => attachments.head(key);
    Object.defineProperty(
      inspectAttachment,
      Symbol.for('archimancy.applicationCallbackDependencies'),
      {
        value: [{
          identifier: 'attachments',
          value: attachments,
          awaited: true,
          returned: false,
          objectOperations: ['head'],
        }],
      },
    );
    const Inspect = workflow('media.helper-inspect.v1', {
      input: type({ key: 'string' }),
      output: type({ found: 'boolean' }),
    });
    const handler = async ({ key }: { readonly key: string }) => ({
      found: (await inspectAttachment(key)) !== undefined,
    });
    Object.defineProperty(
      handler,
      Symbol.for('archimancy.applicationCallbackSource'),
      {
        value: {
          file: '/workspace/src/workflows.ts',
          line: 1,
          column: 1,
          source: 'async ({ key }) => ({ found: Boolean(key) })',
          generated: true,
        },
      },
    );
    platform.workflow(
      Inspect,
      {
        __generatedCalls: [inspectAttachment],
        __generatedBindings: { inspectAttachment },
      },
      handler,
    );

    const graph = applicationGraphFor(platform.composition);
    expect(graph?.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'taskHandler',
        objects: [{
          alias: 'attachments',
          store: { nodeId: 'objectStore.attachments' },
          operations: ['head'],
        }],
      }),
    ]));
    expect(graph?.edges).toContainEqual({
      from: { nodeId: 'task-handler.media.helper-inspect.v1.step' },
      to: { nodeId: 'objectStore.attachments' },
      relationship: 'reads',
    });
    expect(graph?.edges).not.toContainEqual({
      from: { nodeId: 'task-handler.media.helper-inspect.v1.step' },
      to: { nodeId: 'objectStore.attachments' },
      relationship: 'writes',
    });
  });

  it('fails at registration time when a workflow task invokes a model operation not declared in options.authority', () => {
    const platform = app('missing-authority-guard');
    const items = pgTable('guarded_items', { id: text('id').primaryKey(), title: text('title').notNull() });
    const database = platform.database.postgres('main', {
      schema: { items },
      migrations: { path: './migrations' },
    });
    const GuardedItem = platform.model(items, { name: 'GuardedItem', database });
    const service = platform.serviceIdentity('item-writer');
    const CreateItem = workflow('items.create-unguarded.v1', {
      input: type({ id: 'string', title: 'string' }),
      output: type({ created: 'boolean' }),
    });
    const unguardedHandler = async ({ id, title }: { readonly id: string; readonly title: string }) => {
      await GuardedItem.create({ id, title });
      return { created: true };
    };
    Object.defineProperty(
      unguardedHandler,
      Symbol.for('archimancy.applicationCallbackSource'),
      {
        value: {
          file: '/workspace/src/workflows.ts',
          line: 1,
          column: 1,
          source: 'async ({ id, title }) => { await createItem({ id, title }); return { created: true }; }',
          generated: true,
        },
      },
    );

    expect(() => platform.workflow(
      CreateItem,
      {
        identity: service,
        __generatedCalls: [GuardedItem.create],
        __generatedBindings: { createItem: GuardedItem.create },
      },
      unguardedHandler,
    )).toThrow(/Task items\.create-unguarded\.v1\.step invokes model operation\(s\) not declared in options\.authority:.*GuardedItem\.create/u);

    // Declaring the invoked operation in options.authority succeeds cleanly.
    const CreateItemAuthorized = workflow('items.create-authorized.v1', {
      input: type({ id: 'string', title: 'string' }),
      output: type({ created: 'boolean' }),
    });
    expect(() => platform.workflow(
      CreateItemAuthorized,
      {
        identity: service,
        authority: [GuardedItem.create.all()],
        __generatedCalls: [GuardedItem.create],
        __generatedBindings: { createItem: GuardedItem.create },
      },
      unguardedHandler,
    )).not.toThrow();
  });

  it('rejects raw database.execute/select/insert/update/delete calls in workflow task handlers while ignoring comments', () => {
    const platform = app('raw-database-task-guard');
    const worker = platform.serviceIdentity('task-guard-worker');
    const BadExecute = workflow('tasks.raw-db-execute.v1', {
      input: type({ id: 'string' }),
      output: type({ ok: 'boolean' }),
    });
    const BadSelect = workflow('tasks.raw-db-select.v1', {
      input: type({ id: 'string' }),
      output: type({ ok: 'boolean' }),
    });
    const CommentOnly = workflow('tasks.raw-db-comment.v1', {
      input: type({ id: 'string' }),
      output: type({ ok: 'boolean' }),
    });

    expect(() => platform.workflow(
      BadExecute,
      {
        identity: worker,
        __generatedBindings: { database: { execute: async () => undefined } },
      },
      async () => {
        // @ts-expect-error deliberate raw database call test
        await database.execute('select 1');
        return { ok: true };
      },
    )).toThrow(/directly calls raw database\.execute\(\.\.\.\)/u);

    expect(() => platform.workflow(
      BadSelect,
      {
        identity: worker,
        __generatedBindings: { database: { select: async () => [] } },
      },
      async () => {
        // @ts-expect-error deliberate raw database call test
        await database.select();
        return { ok: true };
      },
    )).toThrow(/directly calls raw database\.select\(\.\.\.\)/u);

    expect(() => platform.workflow(
      CommentOnly,
      { identity: worker },
      async () => {
        // Never use database.execute() in a workflow task.
        return { ok: true };
      },
    )).not.toThrow();
  });

  it('rejects direct Workflow.start(...) calls inside durable workflow orchestration bodies', () => {
    const platform = app('orchestration-workflow-start-guard');
    const worker = platform.serviceIdentity('start-guard-worker');
    const Child = platform.workflow(
      workflow('child.run.v1', {
        input: type({ id: 'string' }),
        output: type({ ok: 'boolean' }),
      }),
      { identity: worker },
      async () => ({ ok: true }),
    );
    const Parent = workflow('parent.orchestrate-start.v1', {
      input: type({ id: 'string' }),
      output: type({ ok: 'boolean' }),
    });

    expect(() => platform.workflow(
      Parent,
      { workflows: { child: Child } },
      async ({ id }) => {
        await Child.start({ id });
        return { ok: true };
      },
    )).toThrow(/orchestration calls Workflow\.start\(\.\.\.\) directly.*context\.workflow\(\.\.\.\) \/ context\.child\(\.\.\.\)/u);

    // Fire-and-forget Workflow.start(...) inside a single-step task remains valid.
    const TaskStarter = workflow('task.fire-and-forget-start.v1', {
      input: type({ id: 'string' }),
      output: type({ ok: 'boolean' }),
    });
    expect(() => platform.workflow(
      TaskStarter,
      {
        identity: worker,
        __generatedBindings: { Child },
      },
      async ({ id }) => {
        await Child.start({ id });
        return { ok: true };
      },
    )).not.toThrow();
  });
});
