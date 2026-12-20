// typecast-file-boundary: AWS Job tests use focused SDK response doubles and erased runtime fixtures to verify ownership and lifecycle rejection.
import { createApplicationJobBinding } from '@archimancy/archimancy/job';
import {
  type ApplicationJobStoredRun,
  createDeterministicApplicationJobStore,
  defaultApplicationJobLifecycleFactContracts,
} from '@archimancy/archimancy/job-store';
import {
  DescribeTasksCommand,
  ListTasksCommand,
  RunTaskCommand,
  StopTaskCommand,
  type Task,
} from '@aws-sdk/client-ecs';
import { type } from 'arktype';
import { describe, expect, test } from 'vitest';
import {
  AwsApplicationJobDispatchError,
  awsApplicationJobStartedBy,
  createAwsApplicationJobDispatcher,
  createAwsApplicationJobRuntime,
  resolveAwsApplicationJobTaskIdentity,
} from '../src/job-runtime.js';

function storedRun(overrides: Partial<ApplicationJobStoredRun> = {}): ApplicationJobStoredRun {
  const admittedAt = '2026-08-31T00:00:00.000Z';
  return {
    reference: {
      protocol: 'archimancy.jobRuntime/v1alpha1',
      job: 'reports.export.v1',
      runId: 'run-1',
      admittedAt,
    },
    input: { report: 'monthly' },
    inputDigest: `sha256:${'b'.repeat(64)}`,
    admission: {
      apiVersion: 'archimancy.admission/v1',
      principal: {
        id: 'principal:test:aws-job',
        identity: { id: 'identity:test:aws-job', kind: 'service', issuer: 'archimancy://test', subject: 'aws-job' },
        kind: 'service',
        authenticationMethod: 'test',
        audience: ['archimancy://jobs/reports.export.v1/operations/run'],
        trustedContextDigest: 'sha256:aws-job',
        catalogRevision: 'catalog-v1',
        authorityRevision: 'authority-v1',
        admittedAt,
        expiresAt: '2026-08-31T01:00:00.000Z',
      },
      authorityRevision: 'authority-v1',
      trustedContext: { values: {}, digest: 'sha256:aws-job' },
      operation: { id: 'archimancy://jobs/reports.export.v1/operations/run', transport: 'framework' },
      correlationId: 'aws-job',
      deadline: '2026-08-31T01:00:00.000Z',
    },
    events: defaultApplicationJobLifecycleFactContracts('reports.export.v1'),
    phase: 'queued',
    attempt: 0,
    maximumAttempts: 2,
    admittedAt,
    availableAt: admittedAt,
    deadline: '2026-08-31T00:30:00.000Z',
    ...overrides,
  };
}

function fakeEcs(options: { readonly pageSize?: number } = {}) {
  const tasks: Task[] = [];
  const commands: unknown[] = [];
  const client = {
    async send(command: unknown): Promise<Record<string, unknown>> {
      commands.push(command);
      if (command instanceof ListTasksCommand) {
        if (command.input.startedBy && command.input.desiredStatus
          || command.input.family
          || command.input.serviceName
          || command.input.containerInstance
          || command.input.launchType) {
          throw new Error('ECS startedBy must be the only ListTasks filter.');
        }
        const startedBy = command.input.startedBy;
        const desired = command.input.desiredStatus ?? 'RUNNING';
        const matches = tasks
          .filter((task) => startedBy ? task.startedBy === startedBy && task.lastStatus !== 'STOPPED' : task.lastStatus === desired)
          .flatMap((task) => task.taskArn ? [task.taskArn] : []);
        const offset = Number(command.input.nextToken ?? 0);
        const pageSize = options.pageSize ?? matches.length;
        const page = matches.slice(offset, offset + pageSize);
        return {
          taskArns: page,
          ...(offset + page.length < matches.length ? { nextToken: String(offset + page.length) } : {}),
        };
      }
      if (command instanceof DescribeTasksCommand) {
        const arns = new Set(command.input.tasks ?? []);
        return { tasks: tasks.filter((task) => task.taskArn && arns.has(task.taskArn)) };
      }
      if (command instanceof RunTaskCommand) {
        const task: Task = {
          taskArn: `arn:aws:ecs:us-east-1:123456789012:task/jobs/${tasks.length + 1}`,
          clusterArn: command.input.cluster,
          taskDefinitionArn: command.input.taskDefinition,
          startedBy: command.input.startedBy,
          group: command.input.group,
          lastStatus: 'RUNNING',
          createdAt: new Date(Date.UTC(2026, 7, 31, 0, 0, tasks.length)),
          tags: command.input.tags,
          containers: [{ name: 'worker', lastStatus: 'RUNNING' }],
        };
        tasks.push(task);
        return { tasks: [task] };
      }
      if (command instanceof StopTaskCommand) {
        const task = tasks.find(({ taskArn }) => taskArn === command.input.task);
        if (task) {
          task.lastStatus = 'STOPPED';
          task.stoppedReason = command.input.reason;
          task.containers = [{ name: 'worker', lastStatus: 'STOPPED', exitCode: 137 }];
        }
        return { task };
      }
      throw new Error(`Unexpected AWS command ${command?.constructor?.name}.`);
    },
  };
  return { client, tasks, commands };
}

const options = {
  applicationId: 'reports',
  deploymentId: 'production',
  cluster: 'reports-cluster',
  taskDefinition: 'reports-jobs:7',
  containerName: 'worker',
  subnets: ['subnet-private-a', 'subnet-private-b'],
  securityGroups: ['sg-jobs'],
} as const;

describe('AWS finite Job dispatcher', () => {
  test('resolves the exact running task-definition revision from ECS metadata', async () => {
    await expect(resolveAwsApplicationJobTaskIdentity({
      metadataUri: 'http://metadata/v4/container',
      fetch: async (input) => {
        expect(String(input)).toBe('http://metadata/v4/container/task');
        return Response.json({
          Cluster: 'arn:aws:ecs:us-east-1:123456789012:cluster/application',
          TaskARN: 'arn:aws:ecs:us-east-1:123456789012:task/application/controller',
          Family: 'application-jobs',
          Revision: '17',
        });
      },
    })).resolves.toEqual({
      cluster: 'arn:aws:ecs:us-east-1:123456789012:cluster/application',
      taskArn: 'arn:aws:ecs:us-east-1:123456789012:task/application/controller',
      taskDefinition: 'application-jobs:17',
    });
  });

  test('creates and adopts one identity-tagged Fargate task', async () => {
    const fake = fakeEcs();
    const run = storedRun();
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    const created = await dispatcher.dispatch(run);
    expect(created).toMatchObject({ state: 'created', task: { taskArn: expect.stringContaining(':task/jobs/1') } });
    await expect(dispatcher.dispatch(run)).resolves.toMatchObject({
      state: 'existing',
      task: { taskArn: created.task.taskArn },
    });
    const submitted = fake.commands.find((command): command is RunTaskCommand => command instanceof RunTaskCommand);
    expect(submitted?.input).toMatchObject({
      launchType: 'FARGATE',
      startedBy: awsApplicationJobStartedBy(options, run.reference.runId),
      networkConfiguration: { awsvpcConfiguration: { assignPublicIp: 'DISABLED' } },
      overrides: { containerOverrides: [{ name: 'worker', environment: expect.arrayContaining([
        { name: 'ARCHIMANCY_JOB_RUN_ID', value: 'run-1' },
      ]) }] },
    });
    expect(submitted?.input.overrides?.containerOverrides?.[0]?.command).toBeUndefined();
  });

  test('normalizes running, successful, failed, and cancellation state', async () => {
    const fake = fakeEcs();
    const run = storedRun();
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    await dispatcher.dispatch(run);
    await expect(dispatcher.observe(run)).resolves.toMatchObject({ phase: 'running', lastStatus: 'RUNNING' });
    fake.tasks[0]!.lastStatus = 'STOPPED';
    fake.tasks[0]!.containers = [{ name: 'worker', exitCode: 0 }];
    await expect(dispatcher.observe(run)).resolves.toMatchObject({ phase: 'succeeded', lastStatus: 'STOPPED' });
    fake.tasks[0]!.lastStatus = 'RUNNING';
    await expect(dispatcher.cancel(run)).resolves.toMatchObject({ state: 'stopRequested', taskArn: fake.tasks[0]!.taskArn });
    await expect(dispatcher.observe(run)).resolves.toMatchObject({ phase: 'failed', lastStatus: 'STOPPED' });
    await expect(dispatcher.cancel(run)).resolves.toMatchObject({ state: 'absent' });
  });

  test('retains stopped attempt history while advancing one durable retry', async () => {
    const fake = fakeEcs();
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    const first = storedRun({ attempt: 0 });
    const firstReceipt = await dispatcher.dispatch(first);
    fake.tasks[0]!.lastStatus = 'STOPPED';
    fake.tasks[0]!.containers = [{ name: 'worker', exitCode: 137 }];
    await expect(dispatcher.dispatch(first)).resolves.toMatchObject({
      state: 'existing',
      task: { taskArn: firstReceipt.task.taskArn },
    });
    const retry = storedRun({ attempt: 1, phase: 'queued' });
    const retried = await dispatcher.dispatch(retry);
    expect(retried).toMatchObject({ state: 'created', task: { taskArn: expect.stringContaining(':task/jobs/2') } });
    await expect(dispatcher.observe(retry)).resolves.toMatchObject({ phase: 'running', taskArn: retried.task.taskArn });
    expect(fake.tasks).toHaveLength(2);
  });

  test('paginates legacy task discovery before deciding whether to dispatch', async () => {
    const fake = fakeEcs({ pageSize: 1 });
    const run = storedRun();
    const startedBy = awsApplicationJobStartedBy(options, run.reference.runId);
    fake.tasks.push(
      {
        taskArn: 'arn:aws:ecs:us-east-1:123456789012:task/jobs/old',
        startedBy,
        lastStatus: 'STOPPED',
        createdAt: new Date('2026-08-31T00:00:00.000Z'),
        tags: [
          { key: 'archimancy.com/managed-by', value: 'archimancy-job-runtime' },
          { key: 'archimancy.com/application', value: options.applicationId },
          { key: 'archimancy.com/deployment', value: options.deploymentId },
          { key: 'archimancy.com/job', value: run.reference.job },
          { key: 'archimancy.com/run-id', value: run.reference.runId },
          { key: 'archimancy.com/attempt', value: '0' },
        ],
      },
      {
        taskArn: 'arn:aws:ecs:us-east-1:123456789012:task/jobs/current',
        startedBy,
        lastStatus: 'STOPPED',
        createdAt: new Date('2026-08-31T00:00:01.000Z'),
        tags: [
          { key: 'archimancy.com/managed-by', value: 'archimancy-job-runtime' },
          { key: 'archimancy.com/application', value: options.applicationId },
          { key: 'archimancy.com/deployment', value: options.deploymentId },
          { key: 'archimancy.com/job', value: run.reference.job },
          { key: 'archimancy.com/run-id', value: run.reference.runId },
          { key: 'archimancy.com/attempt', value: '1' },
        ],
      },
    );
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    await expect(dispatcher.dispatch(run)).resolves.toMatchObject({
      state: 'existing',
      task: { taskArn: expect.stringContaining('/current') },
    });
    expect(fake.commands.filter((command) => command instanceof RunTaskCommand)).toHaveLength(0);
  });

  test('describes more than one hundred historical tasks in service-sized batches', async () => {
    const fake = fakeEcs({ pageSize: 40 });
    const run = storedRun();
    const startedBy = awsApplicationJobStartedBy(options, run.reference.runId);
    for (let index = 0; index < 101; index += 1) {
      fake.tasks.push({
        taskArn: `arn:aws:ecs:us-east-1:123456789012:task/jobs/history-${index}`,
        startedBy,
        lastStatus: index === 100 ? 'RUNNING' : 'STOPPED',
        createdAt: new Date(Date.UTC(2026, 7, 31, 0, 0, index)),
        tags: [
          { key: 'archimancy.com/managed-by', value: 'archimancy-job-runtime' },
          { key: 'archimancy.com/application', value: options.applicationId },
          { key: 'archimancy.com/deployment', value: options.deploymentId },
          { key: 'archimancy.com/job', value: run.reference.job },
          { key: 'archimancy.com/run-id', value: run.reference.runId },
          { key: 'archimancy.com/attempt', value: index === 100 ? '1' : '0' },
        ],
      });
    }
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    await expect(dispatcher.dispatch(run)).resolves.toMatchObject({
      state: 'existing',
      task: { taskArn: expect.stringContaining('/history-100') },
    });
    const descriptions = fake.commands.filter((command): command is DescribeTasksCommand => command instanceof DescribeTasksCommand);
    expect(descriptions).toHaveLength(2);
    expect(descriptions.every((command) => (command.input.tasks?.length ?? 0) <= 100)).toBe(true);
  });

  test('fails closed when a persisted ECS execution identity cannot be proven', async () => {
    const fake = fakeEcs();
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    const run = storedRun({
      providerExecution: {
        provider: 'aws',
        identity: 'arn:aws:ecs:us-east-1:123456789012:task/jobs/missing',
        attempt: 1,
        dispatchedAt: '2026-08-31T00:00:00.000Z',
      },
    });
    await expect(dispatcher.observe(run)).rejects.toBeInstanceOf(AwsApplicationJobDispatchError);
    await expect(dispatcher.cancel(run)).rejects.toBeInstanceOf(AwsApplicationJobDispatchError);
  });

  test('fails closed for a startedBy collision without framework ownership tags', async () => {
    const fake = fakeEcs();
    const run = storedRun();
    fake.tasks.push({
      taskArn: 'arn:aws:ecs:us-east-1:123456789012:task/jobs/foreign',
      startedBy: awsApplicationJobStartedBy(options, run.reference.runId),
      lastStatus: 'RUNNING',
      tags: [{ key: 'archimancy.com/run-id', value: run.reference.runId }],
    });
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    await expect(dispatcher.dispatch(run)).rejects.toBeInstanceOf(AwsApplicationJobDispatchError);
  });

  test('assembles controller and exact-task worker over one durable authority', async () => {
    const store = createDeterministicApplicationJobStore();
    const dispatched: string[] = [];
    const dispatcher = {
      async dispatch(run: ApplicationJobStoredRun) {
        dispatched.push(run.reference.runId);
        return {
          protocol: 'archimancy.aws-job-dispatch/v1alpha1' as const,
          run: run.reference,
          state: 'created' as const,
          task: { cluster: 'cluster', taskArn: 'task', startedBy: 'started', group: 'group' },
        };
      },
      async cancel(run: ApplicationJobStoredRun) {
        return { protocol: 'archimancy.aws-job-dispatch/v1alpha1' as const, run: run.reference, state: 'absent' as const };
      },
      async observe() { return undefined; },
    };
    const definition = {
      id: 'reports.aws.v1',
      contract: { input: type({ value: 'number' }), output: type({ doubled: 'number' }) },
      options: {},
      handler: ({ value }: { readonly value: number }) => ({ doubled: value * 2 }),
    };
    const controller = await createAwsApplicationJobRuntime({ ...options, store, dispatcher });
    const job = createApplicationJobBinding(definition, controller);
    const run = await job.start({ value: 9 });
    expect(dispatched).toEqual([run.reference.runId]);
    const worker = await createAwsApplicationJobRuntime({
      ...options,
      store,
      dispatcher,
      workerRunId: run.reference.runId,
      workerId: 'ecs-task-1',
      pollIntervalMs: 5,
    });
    createApplicationJobBinding(definition, worker);
    await expect(run.result()).resolves.toEqual({ doubled: 18 });
    await controller.close();
    await worker.close();
  });

  test('recovers queued dispatch and absent cancellation after controller restart', async () => {
    const fake = fakeEcs();
    const store = createDeterministicApplicationJobStore();
    const queued = storedRun({ reference: { ...storedRun().reference, runId: 'queued-after-restart' } });
    const cancelling = storedRun({
      reference: { ...storedRun().reference, runId: 'cancelled-after-restart' },
      input: { report: 'cancelled' },
    });
    for (const run of [queued, cancelling]) await store.admit({
      reference: run.reference,
      input: run.input,
      admission: run.admission,
      events: run.events,
      maximumAttempts: run.maximumAttempts,
      availableAt: run.availableAt,
    });
    await store.claim({
      owner: 'lost-task',
      now: new Date(Date.now() - 10_000).toISOString(),
      leaseSeconds: 1,
      runId: cancelling.reference.runId,
    });
    const requestedAt = new Date(Date.now() - 5_000).toISOString();
    await store.cancel({
      runId: cancelling.reference.runId,
      requestedAt,
      reason: 'restart recovery',
      resultExpiresAt: new Date(Date.parse(requestedAt) + 60_000).toISOString(),
    });
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    await dispatcher.dispatch(cancelling);
    const controller = await createAwsApplicationJobRuntime({
      ...options,
      store,
      dispatcher,
      pollIntervalMs: 5,
    });
    try {
      await expect.poll(() => fake.tasks.some((task) => taskIdentityRunId(task) === queued.reference.runId)).toBe(true);
      await expect.poll(async () => (await store.read(cancelling.reference.runId))?.outcome).toEqual({
        status: 'cancelled',
        reason: 'restart recovery',
      });
      expect(fake.commands.some((command) => command instanceof StopTaskCommand)).toBe(true);
    } finally {
      await controller.close();
    }
  });

  test('requeues an expired stopped provider attempt and dispatches its successor', async () => {
    const fake = fakeEcs();
    const store = createDeterministicApplicationJobStore();
    const run = storedRun({ reference: { ...storedRun().reference, runId: 'lost-provider-attempt' } });
    await store.admit({
      reference: run.reference,
      input: run.input,
      admission: run.admission,
      events: run.events,
      maximumAttempts: run.maximumAttempts,
      availableAt: run.availableAt,
    });
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    const receipt = await dispatcher.dispatch(run);
    await store.recordProviderExecution({
      runId: run.reference.runId,
      provider: 'aws',
      identity: receipt.task.taskArn,
      attempt: 1,
      dispatchedAt: run.admittedAt,
    });
    await store.claim({ owner: 'lost-task', now: '2026-08-31T00:00:01.000Z', leaseSeconds: 1, runId: run.reference.runId });
    const lostTask = fake.tasks[0];
    if (!lostTask) throw new Error('Expected the first provider attempt.');
    lostTask.lastStatus = 'STOPPED';
    lostTask.containers = [{ name: 'worker', lastStatus: 'STOPPED', exitCode: 137 }];

    const controller = await createAwsApplicationJobRuntime({
      ...options,
      store,
      dispatcher,
      pollIntervalMs: 5,
    });
    try {
      await expect.poll(() => fake.tasks.length).toBe(2);
      await expect.poll(async () => (await store.read(run.reference.runId))?.providerExecution?.attempt).toBe(2);
      expect(fake.tasks[1]?.tags).toEqual(expect.arrayContaining([
        { key: 'archimancy.com/attempt', value: '2' },
      ]));
    } finally {
      await controller.close();
    }
  });

  test('charges stopped tasks that never claimed a worker lease to the retry budget', async () => {
    const fake = fakeEcs();
    const store = createDeterministicApplicationJobStore();
    const run = storedRun({ reference: { ...storedRun().reference, runId: 'preclaim-stopped-task' } });
    await store.admit({
      reference: run.reference, input: run.input, admission: run.admission, events: run.events,
      maximumAttempts: 2, availableAt: run.availableAt,
    });
    const dispatcher = createAwsApplicationJobDispatcher({ ...options, client: fake.client as never });
    const first = await dispatcher.dispatch(run);
    await store.recordProviderExecution({
      runId: run.reference.runId, provider: 'aws', identity: first.task.taskArn,
      attempt: 1, dispatchedAt: run.admittedAt,
    });
    const firstTask = fake.tasks[0];
    if (!firstTask) throw new Error('Expected the first pre-claim task.');
    firstTask.lastStatus = 'STOPPED';
    firstTask.containers = [{ name: 'worker', lastStatus: 'STOPPED', exitCode: 127 }];
    const controller = await createAwsApplicationJobRuntime({
      ...options, store, dispatcher, pollIntervalMs: 5,
    });
    try {
      await expect.poll(() => fake.tasks.length).toBe(2);
      await expect.poll(async () => (await store.read(run.reference.runId))?.providerExecution?.attempt).toBe(2);
      const secondTask = fake.tasks[1];
      if (!secondTask) throw new Error('Expected the second pre-claim task.');
      secondTask.lastStatus = 'STOPPED';
      secondTask.containers = [{ name: 'worker', lastStatus: 'STOPPED', exitCode: 127 }];
      await expect.poll(async () => (await store.read(run.reference.runId))?.phase).toBe('terminal');
      await expect(store.read(run.reference.runId)).resolves.toMatchObject({
        attempt: 2,
        outcome: { status: 'failed', failure: { code: 'JOB_EXECUTION_LOST' } },
      });
    } finally {
      await controller.close();
    }
  });
});

function taskIdentityRunId(task: Task): string | undefined {
  return task.tags?.find(({ key }) => key === 'archimancy.com/run-id')?.value;
}
