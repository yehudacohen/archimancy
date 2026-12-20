// typecast-file-boundary: real ECS responses are validated through the
// framework's exact run identity before they become qualification evidence.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApplicationJobBinding } from '@archimancy/archimancy/job';
import {
  type ApplicationJobStoredRun,
  createDeterministicApplicationJobStore,
} from '@archimancy/archimancy/job-store';
import {
  awsApplicationJobStartedBy,
  createAwsApplicationJobDispatcher,
  createAwsApplicationJobRuntime,
} from '../src/job-runtime.js';
import {
  DescribeTasksCommand,
  ECSClient,
  ListTasksCommand,
  StopTaskCommand,
  type Task,
} from '@aws-sdk/client-ecs';
import { type } from 'arktype';
import { describe, expect, test } from 'vitest';

const describeAws = process.env.ARCHIMANCY_E2E_AWS_JOB === '1' ? describe : describe.skip;
const runCommand = promisify(execFile);

describeAws('v0.9 AWS finite Job provider', () => {
  test('recovers one stopped attempt and converges cancellation of its successor', async () => {
    const startedAt = Date.now();
    const accountId = requiredEnvironment('ARCHIMANCY_E2E_AWS_ACCOUNT_ID');
    const expectedArn = requiredEnvironment('ARCHIMANCY_E2E_AWS_EXPECTED_ARN');
    const region = requiredEnvironment('ARCHIMANCY_E2E_AWS_REGION');
    const confirmation = requiredEnvironment('ARCHIMANCY_E2E_AWS_CONFIRM');
    const expiresAt = requiredEnvironment('ARCHIMANCY_E2E_AWS_EXPIRES_AT');
    if (confirmation !== `${accountId}/${region}`) {
      throw new Error(`AWS Job qualification requires ARCHIMANCY_E2E_AWS_CONFIRM=${accountId}/${region}.`);
    }
    const expiry = Date.parse(expiresAt);
    if (!Number.isFinite(expiry) || expiry <= startedAt || expiry > startedAt + 2 * 60 * 60 * 1_000) {
      throw new Error('ARCHIMANCY_E2E_AWS_EXPIRES_AT must be a future ISO timestamp no more than two hours after test start.');
    }
    const caller = JSON.parse(await aws(['sts', 'get-caller-identity'], region)) as {
      readonly Account?: string;
      readonly Arn?: string;
    };
    expect(caller).toMatchObject({ Account: accountId, Arn: expectedArn });

    const runScope = requiredEnvironment('ARCHIMANCY_E2E_AWS_RUN_ID');
    if (!/^[a-z0-9][a-z0-9-]{2,40}$/u.test(runScope)) {
      throw new Error('ARCHIMANCY_E2E_AWS_RUN_ID must be a bounded lowercase AWS-safe identifier.');
    }
    const dispatcherOptions = {
      applicationId: `v09-job-${runScope}`,
      deploymentId: 'qualification',
      cluster: requiredEnvironment('ARCHIMANCY_E2E_AWS_JOB_CLUSTER'),
      taskDefinition: requiredEnvironment('ARCHIMANCY_E2E_AWS_JOB_TASK_DEFINITION'),
      containerName: requiredEnvironment('ARCHIMANCY_E2E_AWS_JOB_CONTAINER'),
      subnets: environmentList('ARCHIMANCY_E2E_AWS_JOB_SUBNETS'),
      securityGroups: environmentList('ARCHIMANCY_E2E_AWS_JOB_SECURITY_GROUPS'),
      assignPublicIp: process.env.ARCHIMANCY_E2E_AWS_JOB_ASSIGN_PUBLIC_IP === 'ENABLED'
        ? 'ENABLED' as const
        : 'DISABLED' as const,
      region,
    };
    const client = new ECSClient({ region });
    const dispatcher = createAwsApplicationJobDispatcher({ ...dispatcherOptions, client });
    const store = createDeterministicApplicationJobStore();
    const controller = await createAwsApplicationJobRuntime({
      ...dispatcherOptions,
      store,
      dispatcher,
      leaseSeconds: 1,
      pollIntervalMs: 250,
      resultRetentionSeconds: 600,
    });
    const definition = {
      id: 'qualification.aws-recovery.v1',
      contract: { input: type({ value: 'number.integer' }), output: type({ value: 'number.integer' }) },
      options: { retries: 1 },
      handler: async (input: { readonly value: number }) => input,
    };
    const job = createApplicationJobBinding(definition, controller);
    let run: Awaited<ReturnType<typeof job.start>> | undefined;
    try {
      run = await job.start({ value: 1 }, { idempotencyKey: `aws-recovery:${runScope}` });
      const first = await waitForRun(store, run.reference.runId, (candidate) =>
        candidate.providerExecution?.attempt === 1 ? candidate : undefined);
      const firstTaskArn = first.providerExecution?.identity;
      if (!firstTaskArn) throw new Error('AWS Job did not persist its first ECS task identity.');

      await store.claim({
        owner: 'qualification-lost-worker',
        now: new Date().toISOString(),
        leaseSeconds: 1,
        runId: run.reference.runId,
      });
      await dispatcher.cancel(first);
      await waitForTaskState(client, dispatcherOptions.cluster, firstTaskArn, 'STOPPED');

      const second = await waitForRun(store, run.reference.runId, (candidate) =>
        candidate.providerExecution?.attempt === 2
          && candidate.providerExecution.identity !== firstTaskArn
          ? candidate
          : undefined);
      expect(second).toMatchObject({ phase: 'queued', providerExecution: { provider: 'aws', attempt: 2 } });
      await expect(run.cancel('qualification cleanup')).resolves.toMatchObject({ status: 'requested' });
      await expect(run.outcome()).resolves.toMatchObject({
        status: 'cancelled',
        reason: 'qualification cleanup',
      });
      await assertRunTasksStopped(client, dispatcherOptions, run.reference.runId);
    } finally {
      await controller.close();
      if (run) await stopRunTasks(client, dispatcherOptions, run.reference.runId);
      client.destroy();
    }
  }, 300_000);
});

async function waitForRun<T>(
  store: ReturnType<typeof createDeterministicApplicationJobStore>,
  runId: string,
  select: (run: ApplicationJobStoredRun) => T | undefined,
  timeoutMs = 90_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = await store.read(runId);
    if (run) {
      const selected = select(run);
      if (selected !== undefined) return selected;
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for AWS Job run ${runId}.`);
}

async function waitForTaskState(
  client: ECSClient,
  cluster: string,
  taskArn: string,
  desired: string,
  timeoutMs = 90_000,
): Promise<Task> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await client.send(new DescribeTasksCommand({ cluster, tasks: [taskArn], include: ['TAGS'] }));
    const task = response.tasks?.[0];
    if (task?.lastStatus === desired) return task;
    await delay(500);
  }
  throw new Error(`Timed out waiting for ECS task ${taskArn} to reach ${desired}.`);
}

async function assertRunTasksStopped(
  client: ECSClient,
  options: { readonly applicationId: string; readonly deploymentId: string; readonly cluster: string },
  runId: string,
): Promise<void> {
  const tasks = await runTasks(client, options, runId);
  expect(tasks).toHaveLength(2);
  expect(tasks.every(({ lastStatus }) => lastStatus === 'STOPPED')).toBe(true);
}

async function stopRunTasks(
  client: ECSClient,
  options: { readonly applicationId: string; readonly deploymentId: string; readonly cluster: string },
  runId: string,
): Promise<void> {
  const tasks = await runTasks(client, options, runId);
  for (const task of tasks) {
    if (task.taskArn && task.lastStatus !== 'STOPPED') {
      await client.send(new StopTaskCommand({
        cluster: options.cluster,
        task: task.taskArn,
        reason: `Archimancy v0.9 qualification cleanup for ${runId}`,
      }));
      await waitForTaskState(client, options.cluster, task.taskArn, 'STOPPED');
    }
  }
}

async function runTasks(
  client: ECSClient,
  options: { readonly applicationId: string; readonly deploymentId: string; readonly cluster: string },
  runId: string,
): Promise<readonly Task[]> {
  const startedBy = awsApplicationJobStartedBy(options, runId);
  const arns = new Set<string>();
  for (const filter of [{ startedBy }, { desiredStatus: 'STOPPED' as const }]) {
    let nextToken: string | undefined;
    do {
      const page = await client.send(new ListTasksCommand({
        cluster: options.cluster,
        ...filter,
        ...(nextToken ? { nextToken } : {}),
      }));
      for (const arn of page.taskArns ?? []) if (arn) arns.add(arn);
      nextToken = page.nextToken;
    } while (nextToken);
  }
  if (arns.size === 0) return [];
  const tasks: Task[] = [];
  const taskArns = [...arns];
  for (let offset = 0; offset < taskArns.length; offset += 100) {
    const requested = taskArns.slice(offset, offset + 100);
    const response = await client.send(new DescribeTasksCommand({
      cluster: options.cluster,
      tasks: requested,
      include: ['TAGS'],
    }));
    if ((response.failures?.length ?? 0) > 0 || response.tasks?.length !== requested.length) {
      throw new Error(`Could not describe every run-scoped ECS task for ${runId}.`);
    }
    tasks.push(...(response.tasks ?? []));
  }
  return tasks.filter((task) => task.startedBy === startedBy);
}

async function aws(args: readonly string[], region: string): Promise<string> {
  const { stdout } = await runCommand('aws', [...args, '--region', region, '--output', 'json'], {
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

function environmentList(name: string): readonly string[] {
  const values = requiredEnvironment(name).split(',').map((value) => value.trim()).filter(Boolean);
  if (values.length === 0) throw new Error(`${name} must contain at least one value.`);
  return values;
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required for real AWS Job qualification.`);
  return value;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
