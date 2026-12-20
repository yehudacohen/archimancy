// typecast-file-boundary: provider fixtures deliberately erase schedule input/result generics at the runtime registry boundary.
import {
  type ApplicationScheduleAdmission,
  type ApplicationScheduleHandle,
  type ApplicationScheduleOccurrenceReceipt,
  createDeterministicApplicationScheduleStateAuthority,
  Scheduler,
  type,
} from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import {
  createHatchetApplicationScheduleRuntimeFromClient,
  type HatchetApplicationScheduleClient,
} from '../src/application-schedule.js';
import { encodeHatchetWorkflowTransportInput } from '../src/workflow-runtime-hatchet-transport.js';

describe('Hatchet function-native Scheduler adapter', () => {
  it('projects canonical fixed and dynamic state and delivers one canonical occurrence', async () => {
    const fixed = Scheduler.named('hosted').schedule(
      { id: 'maintenance.v1', cron: '* * * * *', timezone: 'UTC' },
      async (context) => ({ occurrenceId: context.occurrenceId }),
    );
    const dynamic = Scheduler.named('hosted').schedule(
      {
        id: 'poll-source.v1',
        input: type({ sourceId: 'string' }),
        overlapBy: ({ sourceId }) => sourceId,
      },
      async ({ sourceId }, context) => ({ sourceId, occurrenceId: context.occurrenceId }),
    );
    const provider = fakeHatchetScheduleClient();
    const delivered: ApplicationScheduleAdmission[] = [];
    const runtime = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      {
        applicationId: 'schedule-proof',
        environmentId: 'test',
        schedulerNodeId: 'provider.scheduler.v1alpha1.hosted',
        databaseUrl: 'postgres://unused',
        stateAuthority: createDeterministicApplicationScheduleStateAuthority(),
        occurrenceExecutor: async (request) => {
          delivered.push(request.admission);
          return {
            occurrenceId: 'occurrence-1',
            definitionId: request.admission.definitionId,
            instanceId: request.admission.instanceId,
            scheduledAt: request.admission.scheduledAt,
            state: 'succeeded',
            attempts: request.admission.attempt,
          };
        },
      },
      [
        fixed as unknown as ApplicationScheduleHandle<object, unknown>,
        dynamic as unknown as ApplicationScheduleHandle<object, unknown>,
      ],
    );

    expect(provider.crons).toHaveLength(1);
    expect(provider.crons[0]).toMatchObject({
      cron: '* * * * *',
      enabled: true,
    });
    await expect(runtime.reconcile({
      definition: dynamic.definition,
      instance: {
        id: 'source-a',
        revision: '1',
        input: { sourceId: 'source-a' },
        cron: '*/5 * * * *',
        timezone: 'UTC',
        enabled: true,
      },
      handler: async () => undefined,
    })).resolves.toMatchObject({ state: 'created' });
    expect(provider.crons).toHaveLength(2);
    await expect(runtime.reconcile({
      definition: dynamic.definition,
      instance: {
        id: 'source-a',
        revision: '2',
        input: { sourceId: 'source-a' },
        cron: '*/10 * * * *',
        timezone: 'UTC',
        enabled: true,
      },
      handler: async () => undefined,
    })).resolves.toMatchObject({ state: 'updated' });
    expect(provider.crons).toHaveLength(2);

    const delivery = provider.tasks[1];
    if (!delivery) throw new Error('Expected the dynamic Hatchet delivery task.');
    const receipt = await delivery.fn(
      encodeHatchetWorkflowTransportInput({
        schemaVersion: 'archimancy.hatchetScheduleDelivery/v1alpha1',
        definitionId: 'poll-source.v1',
        instanceId: 'source-a',
        input: { sourceId: 'source-a' },
      }),
      {
        workflowRunId: () => 'hatchet-run-1',
        retryCount: () => 1,
        abortController: new AbortController(),
      },
    );
    expect(receipt).toMatchObject({ state: 'succeeded', attempts: 2 });
    expect(delivered).toEqual([
      expect.objectContaining({
        definitionId: 'poll-source.v1',
        instanceId: 'source-a',
        scheduledAt: '2026-08-24T12:34:00.000Z',
        admittedAt: expect.any(String),
        attempt: 2,
        schedulerExecutionId: 'hatchet-run-1',
      }),
    ]);

    await runtime.remove('poll-source.v1', 'source-a');
    expect(provider.crons).toHaveLength(1);
    await runtime.close();
    expect(provider.stopped).toBe(true);
  });

  it('reconciles one-time revisions without duplicating provider schedules', async () => {
    const dynamic = Scheduler.named('hosted').schedule(
      { id: 'one-time.v1', input: type({ key: 'string' }) },
      async ({ key }) => ({ key }),
    );
    const provider = fakeHatchetScheduleClient();
    const runtime = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      {
        applicationId: 'schedule-proof',
        environmentId: 'test',
        schedulerNodeId: 'provider.scheduler.v1alpha1.hosted',
        databaseUrl: 'postgres://unused',
        stateAuthority: createDeterministicApplicationScheduleStateAuthority(),
        occurrenceExecutor: async <_TInput extends object, TResult>() => successReceipt<TResult>(),
      },
      [dynamic as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    const first = {
      id: 'reminder',
      revision: '1',
      input: { key: 'a' },
      at: '2026-09-01T10:00:00.000Z',
      timezone: 'UTC',
      enabled: true,
    } as const;
    await runtime.reconcile({
      definition: dynamic.definition,
      instance: first,
      handler: async () => undefined,
    });
    await runtime.reconcile({
      definition: dynamic.definition,
      instance: first,
      handler: async () => undefined,
    });
    expect(provider.scheduled).toHaveLength(1);
    await runtime.reconcile({
      definition: dynamic.definition,
      instance: { ...first, revision: '2', at: '2026-09-01T11:00:00.000Z' },
      handler: async () => undefined,
    });
    expect(provider.scheduled).toHaveLength(1);
    expect(provider.scheduled[0]?.triggerAt).toBe('2026-09-01T11:00:00.000Z');
    await runtime.close();
  });

  it('recovers canonical desired state after an interrupted provider projection', async () => {
    const dynamic = Scheduler.named('hosted').schedule(
      { id: 'recover.v1', input: type({ key: 'string' }) },
      async ({ key }) => ({ key }),
    );
    const provider = fakeHatchetScheduleClient();
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const options = {
      applicationId: 'schedule-proof',
      environmentId: 'test',
      schedulerNodeId: 'provider.scheduler.v1alpha1.hosted',
      databaseUrl: 'postgres://unused',
      stateAuthority,
      occurrenceExecutor: async <_TInput extends object, TResult>() => successReceipt<TResult>(),
    } as const;
    const runtime = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      options,
      [dynamic as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    provider.failNextCronCreate();
    await expect(runtime.reconcile({
      definition: dynamic.definition,
      instance: {
        id: 'recover-me', revision: '1', input: { key: 'value' }, every: '1h', enabled: true,
      },
      handler: async () => undefined,
    })).rejects.toThrow('Hatchet provider request failed');
    expect(await stateAuthority.pending()).toHaveLength(1);
    await runtime.close();

    const recovered = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      options,
      [dynamic as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    expect(await stateAuthority.pending()).toHaveLength(0);
    expect(provider.crons).toHaveLength(1);
    await recovered.close();

    provider.crons.length = 0;
    const driftRecovered = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      options,
      [dynamic as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    expect(provider.crons).toHaveLength(1);
    await driftRecovered.close();
  });

  it('stops its worker when fixed-schedule initialization fails closed', async () => {
    const fixed = Scheduler.named('hosted').schedule(
      { id: 'failed-initialization.v1', cron: '* * * * *', timezone: 'UTC' },
      async () => undefined,
    );
    const provider = fakeHatchetScheduleClient();
    provider.failNextCronCreate();
    await expect(createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      {
        applicationId: 'schedule-proof',
        environmentId: 'test',
        schedulerNodeId: 'provider.scheduler.v1alpha1.hosted',
        databaseUrl: 'postgres://unused',
        stateAuthority: createDeterministicApplicationScheduleStateAuthority(),
      },
      [fixed as unknown as ApplicationScheduleHandle<object, unknown>],
    )).rejects.toThrow('Hatchet provider request failed');
    expect(provider.stopped).toBe(true);
  });

  it('rejects non-UTC calendar cron before creating a provider schedule', async () => {
    const fixed = Scheduler.named('hosted').schedule(
      { id: 'zoned-calendar.v1', cron: '0 9 * * *', timezone: 'America/New_York' },
      async () => undefined,
    );
    const provider = fakeHatchetScheduleClient();
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    await expect(createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      {
        applicationId: 'schedule-proof',
        environmentId: 'test',
        schedulerNodeId: 'provider.scheduler.v1alpha1.hosted',
        databaseUrl: 'postgres://unused',
        stateAuthority,
      },
      [fixed as unknown as ApplicationScheduleHandle<object, unknown>],
    )).rejects.toThrow('cannot preserve calendar cron timezone America/New_York');
    expect(provider.crons).toHaveLength(0);
    expect(await stateAuthority.pending()).toHaveLength(0);
    expect(provider.stopped).toBe(true);
  });

  it('short-circuits Hatchet provider mutations when monotonic fencingRevision is stale', async () => {
    const dynamic = Scheduler.named('hosted').schedule(
      { id: 'fenced-poll.v1', input: type({ sourceId: 'string' }) },
      async ({ sourceId }) => ({ sourceId }),
    );
    const provider = fakeHatchetScheduleClient();
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const runtime = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      {
        applicationId: 'schedule-fencing-proof',
        environmentId: 'test',
        schedulerNodeId: 'provider.scheduler.v1alpha1.hosted',
        databaseUrl: 'postgres://unused',
        stateAuthority,
        occurrenceExecutor: async <_TInput extends object, TResult>() => successReceipt<TResult>(),
      },
      [dynamic as unknown as ApplicationScheduleHandle<object, unknown>],
    );

    await expect(runtime.reconcile({
      definition: dynamic.definition,
      instance: {
        id: 'source-a',
        revision: 'rev-2',
        fencingRevision: 2,
        input: { sourceId: 'source-a' },
        cron: '*/5 * * * *',
        timezone: 'UTC',
        enabled: true,
      },
      handler: async () => undefined,
    })).resolves.toMatchObject({ state: 'created', revision: 'rev-2', fencingRevision: 2 });
    expect(provider.crons).toHaveLength(1);
    const activeCronId = provider.crons[0]?.metadata.id;

    // Out-of-order lower fencingRevision must return stale without mutating Hatchet crons.
    await expect(runtime.reconcile({
      definition: dynamic.definition,
      instance: {
        id: 'source-a',
        revision: 'rev-1',
        fencingRevision: 1,
        input: { sourceId: 'source-a' },
        cron: '*/15 * * * *',
        timezone: 'UTC',
        enabled: true,
      },
      handler: async () => undefined,
    })).resolves.toMatchObject({ state: 'stale', revision: 'rev-2', fencingRevision: 2 });
    expect(provider.crons).toHaveLength(1);
    expect(provider.crons[0]?.metadata.id).toBe(activeCronId);
    expect(provider.crons[0]?.cron).toBe('*/5 * * * *');

    // Out-of-order lower fencingRevision remove must also be ignored without deleting the Hatchet cron.
    await expect(
      runtime.remove('fenced-poll.v1', 'source-a', undefined, { fencingRevision: 1 }),
    ).resolves.toMatchObject({ state: 'stale', revision: 'rev-2', fencingRevision: 2 });
    expect(provider.crons).toHaveLength(1);
    expect(provider.crons[0]?.metadata.id).toBe(activeCronId);

    // Higher fencingRevision remove deletes the cron cleanly.
    await expect(
      runtime.remove('fenced-poll.v1', 'source-a', undefined, { fencingRevision: 3 }),
    ).resolves.toMatchObject({ state: 'removed', fencingRevision: 3 });
    expect(provider.crons).toHaveLength(0);
    await runtime.close();
  });

  it('retires removed schedule definitions on startup recovery instead of re-projecting orphaned crons', async () => {
    const activeFixed = Scheduler.named('hosted').schedule(
      { id: 'active.maintenance.v1', cron: '0 * * * *', timezone: 'UTC' },
      async (context) => ({ occurrenceId: context.occurrenceId }),
    );
    const retiredFixed = Scheduler.named('hosted').schedule(
      { id: 'retired.periodic.v1', cron: '*/15 * * * *', timezone: 'UTC' },
      async (context) => ({ occurrenceId: context.occurrenceId }),
    );
    const provider = fakeHatchetScheduleClient();
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const baseOptions = {
      applicationId: 'schedule-retire-proof',
      environmentId: 'staging',
      schedulerNodeId: 'provider.scheduler',
      databaseUrl: 'postgres://unused',
      stateAuthority,
      occurrenceExecutor: async <_TInput extends object, TResult>() => successReceipt<TResult>(),
    };

    const initial = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      baseOptions,
      [
        activeFixed as unknown as ApplicationScheduleHandle<object, unknown>,
        retiredFixed as unknown as ApplicationScheduleHandle<object, unknown>,
      ],
    );
    expect(provider.crons).toHaveLength(2);
    await initial.close();

    // New release drops retiredFixed: startup recovery must remove both its Hatchet cron
    // and its active canonical state row rather than re-projecting it.
    const nextRelease = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      baseOptions,
      [activeFixed as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    expect(provider.crons).toHaveLength(1);
    expect(provider.crons[0]?.cron).toBe('0 * * * *');
    const remainingCandidates = await stateAuthority.recoveryCandidates();
    expect(remainingCandidates.map((row) => row.definitionId)).toEqual(['active.maintenance.v1']);
    await nextRelease.close();

    // A subsequent restart still keeps only the active cron and never re-creates the retired one.
    const restarted = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      baseOptions,
      [activeFixed as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    expect(provider.crons).toHaveLength(1);
    await restarted.close();
  });

  it('leaves definitions owned by sibling schedulers untouched when listed in knownDefinitionIds', async () => {
    const localFixed = Scheduler.named('hosted').schedule(
      { id: 'hosted.maintenance.v1', cron: '0 * * * *', timezone: 'UTC' },
      async (context) => ({ occurrenceId: context.occurrenceId }),
    );
    const siblingFixed = Scheduler.named('sibling').schedule(
      { id: 'sibling.maintenance.v1', cron: '*/5 * * * *', timezone: 'UTC' },
      async (context) => ({ occurrenceId: context.occurrenceId }),
    );
    const provider = fakeHatchetScheduleClient();
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    await stateAuthority.reconcile({
      definition: siblingFixed.definition as unknown as ApplicationScheduleHandle<object, unknown>['definition'],
      instance: {
        id: 'fixed',
        revision: '1',
        input: {},
        cron: '*/5 * * * *',
        timezone: 'UTC',
        enabled: true,
      },
    });
    await stateAuthority.markProjected('sibling.maintenance.v1', 'fixed', '1', 'active');

    const runtime = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      {
        applicationId: 'sibling-scheduler-proof',
        environmentId: 'staging',
        schedulerNodeId: 'provider.scheduler.hosted',
        knownDefinitionIds: ['hosted.maintenance.v1', 'sibling.maintenance.v1'],
        databaseUrl: 'postgres://unused',
        stateAuthority,
        occurrenceExecutor: async <_TInput extends object, TResult>() => successReceipt<TResult>(),
      },
      [localFixed as unknown as ApplicationScheduleHandle<object, unknown>],
    );

    // Only hosted.maintenance.v1 is projected onto this Hatchet scheduler.
    expect(provider.crons).toHaveLength(1);
    expect(provider.crons[0]?.cron).toBe('0 * * * *');
    // sibling.maintenance.v1 remains active in canonical state for its own scheduler.
    const candidates = await stateAuthority.recoveryCandidates();
    expect(candidates.map((row) => row.definitionId).sort()).toEqual([
      'hosted.maintenance.v1',
      'sibling.maintenance.v1',
    ]);
    await runtime.close();
  });

  it('sweeps orphaned Hatchet crons for this environment while preserving sibling environments on the same tenant', async () => {
    const activeFixed = Scheduler.named('hosted').schedule(
      { id: 'active.job.v1', cron: '0 * * * *', timezone: 'UTC' },
      async (context) => ({ occurrenceId: context.occurrenceId }),
    );
    const removedFixed = Scheduler.named('hosted').schedule(
      { id: 'removed.job.v1', cron: '*/5 * * * *', timezone: 'UTC' },
      async (context) => ({ occurrenceId: context.occurrenceId }),
    );
    const sharedProvider = fakeHatchetScheduleClient();

    // Seed staging with the removed definition, then discard staging's DB state to simulate
    // an orphaned Hatchet cron whose canonical row no longer exists.
    const oldStaging = await createHatchetApplicationScheduleRuntimeFromClient(
      sharedProvider.client,
      {
        applicationId: 'shared-tenant-app',
        environmentId: 'staging',
        schedulerNodeId: 'provider.scheduler',
        databaseUrl: 'postgres://unused',
        stateAuthority: createDeterministicApplicationScheduleStateAuthority(),
        occurrenceExecutor: async <_TInput extends object, TResult>() => successReceipt<TResult>(),
      },
      [removedFixed as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    await oldStaging.close();

    // Seed production on the EXACT SAME Hatchet tenant and SAME workflow name.
    const prod = await createHatchetApplicationScheduleRuntimeFromClient(
      sharedProvider.client,
      {
        applicationId: 'shared-tenant-app',
        environmentId: 'production',
        schedulerNodeId: 'provider.scheduler',
        databaseUrl: 'postgres://unused',
        stateAuthority: createDeterministicApplicationScheduleStateAuthority(),
        occurrenceExecutor: async <_TInput extends object, TResult>() => successReceipt<TResult>(),
      },
      [removedFixed as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    await prod.close();

    // Also add an unrelated non-Archimancy cron on the same tenant.
    sharedProvider.crons.push({
      metadata: { id: 'cron-external' },
      name: 'external-cron',
      workflowName: 'external-workflow',
      input: { external: true },
      cron: '0 0 * * *',
      enabled: true,
      additionalMetadata: {},
    });
    expect(sharedProvider.crons).toHaveLength(3);

    // Boot staging on the new release (only activeFixed) with a fresh DB authority:
    // staging's orphaned cron must be pruned, while production's identical workflowName
    // cron and the external cron remain strictly untouched.
    const newStaging = await createHatchetApplicationScheduleRuntimeFromClient(
      sharedProvider.client,
      {
        applicationId: 'shared-tenant-app',
        environmentId: 'staging',
        schedulerNodeId: 'provider.scheduler',
        databaseUrl: 'postgres://unused',
        stateAuthority: createDeterministicApplicationScheduleStateAuthority(),
        occurrenceExecutor: async <_TInput extends object, TResult>() => successReceipt<TResult>(),
      },
      [activeFixed as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    expect(sharedProvider.crons).toHaveLength(3);
    const remainingIds = sharedProvider.crons.map((row) => row.metadata.id);
    // cron-1 (old staging removed.job.v1) was deleted; cron-2 (prod), cron-external, and cron-3 (new staging active.job.v1) remain.
    expect(remainingIds).not.toContain('cron-1');
    expect(remainingIds).toContain('cron-2');
    expect(remainingIds).toContain('cron-external');
    await newStaging.close();
  });

  it('treats HTTP 404 deletes on already-removed Hatchet crons and one-time schedules as idempotent while still failing on non-404 errors', async () => {
    const activeFixed = Scheduler.named('hosted').schedule(
      { id: 'active.keep.v1', cron: '0 * * * *', timezone: 'UTC' },
      async (context) => ({ occurrenceId: context.occurrenceId }),
    );
    const retiredFixed = Scheduler.named('hosted').schedule(
      { id: 'retired.prune404.v1', cron: '*/15 * * * *', timezone: 'UTC' },
      async (context) => ({ occurrenceId: context.occurrenceId }),
    );
    const dynamicOneTime = Scheduler.named('hosted').schedule(
      { id: 'one-time.delete404.v1', input: type({ key: 'string' }) },
      async ({ key }) => ({ key }),
    );
    const provider = fakeHatchetScheduleClient();
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const baseOptions = {
      applicationId: 'prune-404-app',
      environmentId: 'staging',
      schedulerNodeId: 'provider.scheduler',
      databaseUrl: 'postgres://unused',
      stateAuthority,
      occurrenceExecutor: async <_TInput extends object, TResult>() => successReceipt<TResult>(),
    };

    const initial = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      baseOptions,
      [
        activeFixed as unknown as ApplicationScheduleHandle<object, unknown>,
        retiredFixed as unknown as ApplicationScheduleHandle<object, unknown>,
        dynamicOneTime as unknown as ApplicationScheduleHandle<object, unknown>,
      ],
    );
    await initial.reconcile({
      definition: dynamicOneTime.definition,
      instance: {
        id: 'item-1',
        revision: '1',
        input: { key: 'a' },
        at: '2026-09-01T10:00:00.000Z',
        timezone: 'UTC',
        enabled: true,
      },
      handler: async () => undefined,
    });
    expect(provider.crons).toHaveLength(2);
    expect(provider.scheduled).toHaveLength(1);

    // Simulate concurrent deletion returning Axios-style HTTP 404 on scheduled.delete during remove().
    const originalScheduledDelete = provider.client.scheduled.delete;
    provider.client.scheduled.delete = async () => {
      const error = new Error('Request failed with status code 404') as Error & { response?: { status: number } };
      error.response = { status: 404 };
      throw error;
    };
    await expect(initial.remove('one-time.delete404.v1', 'item-1')).resolves.toMatchObject({ state: 'removed' });
    provider.client.scheduled.delete = originalScheduledDelete;
    await initial.close();

    // Simulate concurrent deletion returning HTTP 404 on cron.delete during startup orphan prune.
    const originalCronDelete = provider.client.cron.delete;
    let cronDeleteCalls = 0;
    provider.client.cron.delete = async (candidate) => {
      cronDeleteCalls += 1;
      await originalCronDelete(candidate);
      const error = new Error('Cron trigger not found') as Error & { response?: { status: number } };
      error.response = { status: 404 };
      throw error;
    };
    const nextRelease = await createHatchetApplicationScheduleRuntimeFromClient(
      provider.client,
      baseOptions,
      [activeFixed as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    expect(cronDeleteCalls).toBeGreaterThanOrEqual(1);
    await nextRelease.close();

    // Non-404 errors (e.g. HTTP 500) must still fail closed.
    const retiredCron = {
      metadata: { id: 'cron-500' },
      name: provider.crons[0]!.name,
      ...(provider.crons[0]!.workflowName === undefined ? {} : { workflowName: provider.crons[0]!.workflowName }),
      input: provider.crons[0]!.input,
      cron: '0 * * * *',
      enabled: true,
      additionalMetadata: {},
    };
    provider.crons.push(retiredCron);
    provider.client.cron.delete = async () => {
      const error = new Error('Internal server error') as Error & { response?: { status: number } };
      error.response = { status: 500 };
      throw error;
    };
    await expect(
      createHatchetApplicationScheduleRuntimeFromClient(
        provider.client,
        {
          ...baseOptions,
          stateAuthority: createDeterministicApplicationScheduleStateAuthority(),
        },
        [],
      ),
    ).rejects.toThrow(/Internal server error/u);
    provider.client.cron.delete = originalCronDelete;
  });
});

function fakeHatchetScheduleClient(): {
  readonly client: HatchetApplicationScheduleClient;
  readonly crons: Array<{
    metadata: { id: string };
    name: string;
    workflowName?: string;
    input?: unknown;
    cron: string;
    enabled: boolean;
    additionalMetadata: Readonly<Record<string, unknown>>;
  }>;
  readonly scheduled: Array<{
    metadata: { id: string };
    triggerAt: string;
    additionalMetadata: Readonly<Record<string, unknown>>;
  }>;
  readonly tasks: Array<{
    readonly name: string;
    readonly fn: (
      input: unknown,
      context: {
        workflowRunId(): string;
        retryCount(): number;
        readonly abortController?: AbortController;
      },
    ) => Promise<ApplicationScheduleOccurrenceReceipt>;
  }>;
  readonly stopped: boolean;
  failNextCronCreate(): void;
} {
  const crons: Array<{
    metadata: { id: string };
    name: string;
    workflowName?: string;
    input?: unknown;
    cron: string;
    enabled: boolean;
    additionalMetadata: Readonly<Record<string, unknown>>;
  }> = [];
  const scheduled: Array<{
    metadata: { id: string };
    triggerAt: string;
    additionalMetadata: Readonly<Record<string, unknown>>;
  }> = [];
  const tasks: Array<{
    readonly name: string;
    readonly fn: (
      input: unknown,
      context: {
        workflowRunId(): string;
        retryCount(): number;
        readonly abortController?: AbortController;
      },
    ) => Promise<ApplicationScheduleOccurrenceReceipt>;
  }> = [];
  let stop: (() => void) | undefined;
  let stopped = false;
  let nextId = 1;
  let failCronCreate = false;
  const client: HatchetApplicationScheduleClient = {
    cron: {
      async list(query) {
        const filtered = crons.filter((row) =>
          (!query.cronName || row.name === query.cronName)
          && (!query.workflow || row.workflowName === query.workflow));
        const offset = query.offset ?? 0;
        const limit = query.limit ?? filtered.length;
        return {
          rows: filtered.slice(offset, offset + limit),
        };
      },
      async create(workflow, input) {
        if (failCronCreate) {
          failCronCreate = false;
          throw new Error('simulated Hatchet projection interruption');
        }
        const row = {
          metadata: { id: `cron-${nextId++}` },
          name: input.name,
          workflowName: workflow,
          input: input.input,
          cron: input.expression,
          enabled: true,
          additionalMetadata: input.additionalMetadata ?? {},
        };
        crons.push(row);
        return row;
      },
      async delete(candidate) {
        const id = typeof candidate === 'string' ? candidate : candidate.metadata.id;
        const index = crons.findIndex((row) => row.metadata.id === id);
        if (index >= 0) crons.splice(index, 1);
      },
    },
    scheduled: {
      async list(query) {
        const identity = query.additionalMetadata?.[0]?.split(':').slice(1).join(':');
        return {
          rows: scheduled.filter((row) =>
            !identity || row.additionalMetadata['archimancy.schedule.identity'] === identity),
        };
      },
      async create(_workflow, input) {
        const row = {
          metadata: { id: `scheduled-${nextId++}` },
          triggerAt: input.triggerAt.toISOString(),
          additionalMetadata: input.additionalMetadata ?? {},
        };
        scheduled.push(row);
        return row;
      },
      async delete(candidate) {
        const id = typeof candidate === 'string' ? candidate : candidate.metadata.id;
        const index = scheduled.findIndex((row) => row.metadata.id === id);
        if (index >= 0) scheduled.splice(index, 1);
      },
    },
    runs: {
      async get() {
        return { run: { createdAt: '2026-08-24T12:34:56.000Z' } };
      },
    },
    task(options) {
      tasks.push({ name: options.name, fn: options.fn });
      return {};
    },
    async worker() {
      return {
        async registerWorkflows() {},
        async start() {
          await new Promise<void>((resolve) => { stop = resolve; });
        },
        async waitUntilReady() {},
        async stop() {
          stopped = true;
          stop?.();
        },
      };
    },
  };
  return {
    client,
    crons,
    scheduled,
    tasks,
    get stopped() { return stopped; },
    failNextCronCreate() { failCronCreate = true; },
  };
}

function successReceipt<TResult>(): ApplicationScheduleOccurrenceReceipt<TResult> {
  return {
    occurrenceId: 'occurrence',
    definitionId: 'one-time.v1',
    instanceId: 'reminder',
    scheduledAt: '2026-09-01T10:00:00.000Z',
    state: 'succeeded',
    attempts: 1,
  };
}
