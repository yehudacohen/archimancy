// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createApplicationJobBinding } from '@archimancy/archimancy/job';
import { type ApplicationJobStoredRun, createDeterministicApplicationJobStore, defaultApplicationJobLifecycleFactContracts } from '@archimancy/archimancy/job-store';
import type { V1Job, V1Status } from '@kubernetes/client-node';
import { type } from 'arktype';
import { describe, expect, test, vi } from 'vitest';
import {
  createKubernetesApplicationJobDispatcher,
  createKubernetesApplicationJobRuntime,
  KubernetesApplicationJobDispatchError,
  type KubernetesApplicationJobDispatcher,
  type KubernetesApplicationJobDispatcherOptions,
  kubernetesApplicationJobCronJob,
  kubernetesApplicationJobName,
} from '../src/job-runtime.js';

const image = `registry.example.test/archimancy/jobs@sha256:${'a'.repeat(64)}`;

function storedRun(overrides: Partial<ApplicationJobStoredRun> = {}): ApplicationJobStoredRun {
  return {
    reference: {
      protocol: 'archimancy.jobRuntime/v1alpha1',
      job: 'reports.export.v1',
      runId: 'run-1',
      admittedAt: '2026-01-01T00:00:00.000Z',
    },
    input: { report: 'monthly' },
    inputDigest: `sha256:${'b'.repeat(64)}`,
    admission: {
      apiVersion: 'archimancy.admission/v1',
      principal: {
        id: 'principal:test:kubernetes-job',
        identity: {
          id: 'identity:test:kubernetes-job',
          kind: 'service',
          issuer: 'archimancy://test',
          subject: 'kubernetes-job',
        },
        kind: 'service',
        authenticationMethod: 'test',
        audience: ['archimancy://jobs/reports.export.v1/operations/run'],
        trustedContextDigest: 'sha256:kubernetes-job',
        catalogRevision: 'catalog-v1',
        authorityRevision: 'authority-v1',
        admittedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-01-01T01:00:00.000Z',
      },
      authorityRevision: 'authority-v1',
      trustedContext: { values: {}, digest: 'sha256:kubernetes-job' },
      operation: { id: 'archimancy://jobs/reports.export.v1/operations/run', transport: 'framework' },
      correlationId: 'kubernetes-job',
      deadline: '2026-01-01T01:00:00.000Z',
    },
    events: defaultApplicationJobLifecycleFactContracts('reports.export.v1'),
    phase: 'queued',
    attempt: 0,
    maximumAttempts: 2,
    admittedAt: '2026-01-01T00:00:00.000Z',
    availableAt: '2026-01-01T00:00:00.000Z',
    deadline: '2026-01-01T00:30:00.000Z',
    ...overrides,
  };
}

function fakeBatchApi() {
  let live: V1Job | undefined;
  let deletionRequest: Parameters<NonNullable<KubernetesApplicationJobDispatcherOptions['api']>['deleteNamespacedJob']>[0] | undefined;
  const api: NonNullable<KubernetesApplicationJobDispatcherOptions['api']> = {
    async createNamespacedJob(request) {
      if (live) throw Object.assign(new Error('already exists'), { code: 409 });
      live = structuredClone(request.body);
      live.metadata = { ...live.metadata, uid: 'uid-run-1' };
      return structuredClone(live);
    },
    async readNamespacedJob() {
      if (!live) throw Object.assign(new Error('not found'), { response: { statusCode: 404 } });
      return structuredClone(live);
    },
    async deleteNamespacedJob(request) {
      deletionRequest = request;
      if (!live) throw Object.assign(new Error('not found'), { code: 404 });
      if (request.body?.preconditions?.uid !== live.metadata?.uid) {
        throw Object.assign(new Error('UID precondition failed'), { code: 409 });
      }
      live = undefined;
      return { apiVersion: 'v1', kind: 'Status', status: 'Success' } satisfies V1Status;
    },
  };
  return {
    api,
    live: () => live,
    replace(value: V1Job | undefined) { live = value; },
    deletionRequest: () => deletionRequest,
  };
}

describe('Kubernetes finite Job dispatcher', () => {
  test('fails closed instead of adopting ambient kubeconfig', async () => {
    await expect(createKubernetesApplicationJobDispatcher({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
    })).rejects.toThrow(/explicit kubeConfig or inCluster: true/u);
    await expect(createKubernetesApplicationJobRuntime({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
      store: createDeterministicApplicationJobStore(),
      dispatcher: {
        async dispatch() { throw new Error('not reached'); },
        async cancel() { throw new Error('not reached'); },
        async observe() { return undefined; },
      },
      pollIntervalMs: 0,
    })).rejects.toThrow(/pollIntervalMs must be a positive integer/u);
  });

  test('assembles controller admission and an exact-run worker over one durable authority', async () => {
    const store = createDeterministicApplicationJobStore();
    const dispatched: string[] = [];
    const cancelled: string[] = [];
    const dispatcher: KubernetesApplicationJobDispatcher = {
      async dispatch(run: ApplicationJobStoredRun) {
        dispatched.push(run.reference.runId);
        return {
          protocol: 'archimancy.kubernetes-job-dispatch/v1alpha1',
          run: run.reference,
          resource: {
            apiVersion: 'batch/v1',
            kind: 'Job',
            namespace: 'reports-system',
            name: 'job-pod',
            uid: 'uid-job-pod',
          },
          state: 'created',
          specDigest: `sha256:${'c'.repeat(64)}`,
        };
      },
      async cancel(run: ApplicationJobStoredRun) {
        cancelled.push(run.reference.runId);
        return {
          protocol: 'archimancy.kubernetes-job-dispatch/v1alpha1',
          run: run.reference,
          state: 'deletionRequested',
          resource: { namespace: 'reports-system', name: 'job-pod', uid: 'uid-job-pod' },
        };
      },
      async observe() { return undefined; },
    };
    const shared = {
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
      store,
      dispatcher,
      pollIntervalMs: 5,
    };
    const definition = {
      id: 'reports.export.v1',
      contract: { input: type({ value: 'number' }), output: type({ doubled: 'number' }) },
      options: {},
      handler: (input: { readonly value: number }) => ({ doubled: input.value * 2 }),
    };
    const controller = await createKubernetesApplicationJobRuntime(shared);
    const job = createApplicationJobBinding(definition, controller);
    const run = await job.start({ value: 6 });
    expect(dispatched).toEqual([run.reference.runId]);

    const worker = await createKubernetesApplicationJobRuntime({
      ...shared,
      workerRunId: run.reference.runId,
      workerId: 'job-pod',
    });
    createApplicationJobBinding(definition, worker);
    await expect(run.result()).resolves.toEqual({ doubled: 12 });
    expect(cancelled).toEqual([]);
    await controller.close();
    await worker.close();
  });

  test('recovers queued dispatch and an absent cancelled workload after controller restart', async () => {
    const store = createDeterministicApplicationJobStore();
    const failing = storedRun({
      reference: { ...storedRun().reference, runId: 'a-failing-after-restart' },
      input: { report: 'failing' },
    });
    const queued = storedRun({
      reference: { ...storedRun().reference, runId: 'queued-after-restart' },
    });
    const cancelling = storedRun({
      reference: { ...storedRun().reference, runId: 'cancelled-after-restart' },
      input: { report: 'cancelled' },
    });
    for (const run of [failing, queued, cancelling]) await store.admit({
      reference: run.reference,
      input: run.input,
      admission: run.admission,
      events: run.events,
      maximumAttempts: run.maximumAttempts,
      availableAt: run.availableAt,
    });
    const leaseStart = new Date(Date.now() - 10_000).toISOString();
    await store.claim({ owner: 'lost-worker', now: leaseStart, leaseSeconds: 1, runId: cancelling.reference.runId });
    const requestedAt = new Date(Date.now() - 5_000).toISOString();
    await store.cancel({
      runId: cancelling.reference.runId,
      requestedAt,
      reason: 'restart recovery',
      resultExpiresAt: new Date(Date.parse(requestedAt) + 60_000).toISOString(),
    });
    const dispatched: string[] = [];
    const dispatcher: KubernetesApplicationJobDispatcher = {
      async dispatch(run) {
        if (run.reference.runId === failing.reference.runId) throw new Error('one unrecoverable dispatch');
        dispatched.push(run.reference.runId);
        return {
          protocol: 'archimancy.kubernetes-job-dispatch/v1alpha1',
          run: run.reference,
          resource: { apiVersion: 'batch/v1', kind: 'Job', namespace: 'reports-system', name: 'recovered', uid: 'uid-recovered' },
          state: 'created',
          specDigest: `sha256:${'c'.repeat(64)}`,
        };
      },
      async cancel(run) {
        return {
          protocol: 'archimancy.kubernetes-job-dispatch/v1alpha1',
          run: run.reference,
          state: 'absent',
          resource: { namespace: 'reports-system', name: 'absent' },
        };
      },
      async observe() { return undefined; },
    };
    const recoveryErrors: string[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation((message) => { recoveryErrors.push(String(message)); });
    const controller = await createKubernetesApplicationJobRuntime({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
      store,
      dispatcher,
      pollIntervalMs: 5,
    });
    try {
      await expect.poll(() => dispatched.includes(queued.reference.runId)).toBe(true);
      await expect.poll(async () => (await store.read(cancelling.reference.runId))?.outcome).toEqual({
        status: 'cancelled',
        reason: 'restart recovery',
      });
      expect(recoveryErrors).toEqual(expect.arrayContaining([
        expect.stringContaining(`"runId":"${failing.reference.runId}"`),
      ]));
    } finally {
      await controller.close();
      error.mockRestore();
    }
  });

  test('retires a completed provider Job before dispatching a recovered logical attempt', async () => {
    const store = createDeterministicApplicationJobStore();
    const run = storedRun({ reference: { ...storedRun().reference, runId: 'completed-attempt' } });
    await store.admit({
      reference: run.reference,
      input: run.input,
      admission: run.admission,
      events: run.events,
      maximumAttempts: run.maximumAttempts,
      availableAt: run.availableAt,
    });
    const prepared = await store.beginProviderDispatch({
      runId: run.reference.runId,
      provider: 'kubernetes',
      attempt: 1,
      owner: 'lost-dispatch',
      startedAt: run.admittedAt,
      leaseSeconds: 30,
    });
    if (!prepared.providerDispatch) throw new Error('Expected a durable provider dispatch claim.');
    await store.recordProviderExecution({
      runId: run.reference.runId,
      provider: 'kubernetes',
      identity: 'uid-attempt-1',
      attempt: 1,
      dispatchedAt: run.admittedAt,
      dispatch: { owner: prepared.providerDispatch.owner, epoch: prepared.providerDispatch.epoch },
    });
    await store.claim({
      owner: 'lost-worker',
      now: new Date(Date.now() - 10_000).toISOString(),
      leaseSeconds: 1,
      runId: run.reference.runId,
    });
    let providerState: 'terminal' | 'absent' | 'active' = 'terminal';
    const calls: string[] = [];
    const dispatcher: KubernetesApplicationJobDispatcher = {
      async dispatch(candidate) {
        calls.push(`dispatch:${candidate.attempt + 1}`);
        providerState = 'active';
        return {
          protocol: 'archimancy.kubernetes-job-dispatch/v1alpha1',
          run: candidate.reference,
          resource: {
            apiVersion: 'batch/v1', kind: 'Job', namespace: 'reports-system',
            name: 'replacement', uid: 'uid-attempt-2',
          },
          state: 'created',
          specDigest: `sha256:${'c'.repeat(64)}`,
        };
      },
      async cancel(candidate) {
        calls.push(`retire:${candidate.providerExecution?.identity ?? 'unknown'}`);
        providerState = 'absent';
        const identity = candidate.providerExecution?.identity;
        if (!identity) throw new Error('Expected the provider identity during retirement.');
        return {
          protocol: 'archimancy.kubernetes-job-dispatch/v1alpha1',
          run: candidate.reference,
          state: 'deletionRequested',
          resource: { namespace: 'reports-system', name: 'completed', uid: identity },
        };
      },
      async observe(candidate) {
        if (providerState === 'absent') return undefined;
        return {
          run: candidate.reference,
          resource: {
            namespace: 'reports-system',
            name: providerState === 'terminal' ? 'completed' : 'replacement',
            uid: providerState === 'terminal' ? 'uid-attempt-1' : 'uid-attempt-2',
          },
          phase: providerState === 'terminal' ? 'failed' : 'running',
          active: providerState === 'active' ? 1 : 0,
          succeeded: 0,
          failed: providerState === 'terminal' ? 1 : 0,
        };
      },
    };
    const controller = await createKubernetesApplicationJobRuntime({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image,
      store, dispatcher, pollIntervalMs: 5,
    });
    try {
      await expect.poll(async () => (await store.read(run.reference.runId))?.providerExecution).toMatchObject({
        identity: 'uid-attempt-2', attempt: 2,
      });
      expect(calls).toEqual(['retire:uid-attempt-1', 'dispatch:2']);
    } finally {
      await controller.close();
    }
  });

  test('charges Jobs that terminate before their first worker claim to the bounded retry budget', async () => {
    const fake = fakeBatchApi();
    const store = createDeterministicApplicationJobStore();
    const seed = storedRun({ reference: { ...storedRun().reference, runId: 'preclaim-terminal' } });
    await store.admit({
      reference: seed.reference, input: seed.input, admission: seed.admission, events: seed.events,
      maximumAttempts: 2, availableAt: seed.availableAt,
    });
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image, api: fake.api,
    });
    const first = await dispatcher.dispatch(seed);
    await store.recordProviderExecution({
      runId: seed.reference.runId, provider: 'kubernetes', identity: first.resource.uid,
      attempt: 1, dispatchedAt: seed.admittedAt,
    });
    fake.replace({
      ...fake.live(),
      status: { failed: 1, conditions: [{ type: 'Failed', status: 'True' }] },
    } as V1Job);
    const controller = await createKubernetesApplicationJobRuntime({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image,
      store, dispatcher, pollIntervalMs: 5,
    });
    try {
      await expect.poll(async () => (await store.read(seed.reference.runId))?.providerExecution?.attempt).toBe(2);
      fake.replace({
        ...fake.live(),
        status: { failed: 1, conditions: [{ type: 'Failed', status: 'True' }] },
      } as V1Job);
      await expect.poll(async () => (await store.read(seed.reference.runId))?.phase).toBe('terminal');
      await expect(store.read(seed.reference.runId)).resolves.toMatchObject({
        attempt: 2,
        outcome: { status: 'failed', failure: { code: 'JOB_EXECUTION_LOST' } },
      });
    } finally {
      await controller.close();
    }
  });

  test('preserves a pre-claim Job through native Pod backoff until Kubernetes reports terminal failure', async () => {
    const fake = fakeBatchApi();
    const store = createDeterministicApplicationJobStore();
    const seed = storedRun({
      reference: { ...storedRun().reference, runId: 'preclaim-native-backoff' },
      maximumAttempts: 2,
    });
    await store.admit({
      reference: seed.reference, input: seed.input, admission: seed.admission, events: seed.events,
      maximumAttempts: 2, availableAt: seed.availableAt,
    });
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image, api: fake.api,
    });
    const first = await dispatcher.dispatch(seed);
    await store.recordProviderExecution({
      runId: seed.reference.runId, provider: 'kubernetes', identity: first.resource.uid,
      attempt: 1, dispatchedAt: seed.admittedAt,
    });
    fake.replace({
      ...fake.live(),
      status: { active: 0, failed: 1, succeeded: 0, conditions: [] },
    });
    const controller = await createKubernetesApplicationJobRuntime({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image,
      store, dispatcher, pollIntervalMs: 5,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await expect(store.read(seed.reference.runId)).resolves.toMatchObject({
        phase: 'queued', attempt: 0, providerExecution: { identity: first.resource.uid, attempt: 1 },
      });
      expect(fake.deletionRequest()).toBeUndefined();
      expect(fake.live()?.metadata?.uid).toBe(first.resource.uid);

      fake.replace({
        ...fake.live(),
        status: { active: 0, failed: 2, succeeded: 0, conditions: [{ type: 'Failed', status: 'True' }] },
      });
      await expect.poll(async () => (await store.read(seed.reference.runId))?.providerExecution?.attempt).toBe(2);
      expect(fake.deletionRequest()?.body?.preconditions?.uid).toBe(first.resource.uid);
    } finally {
      await controller.close();
    }
  });

  test('preserves a re-adopted Job UID when an older dispatch returns after attempt advance', async () => {
    const fake = fakeBatchApi();
    const actual = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image, api: fake.api,
    });
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let dispatches = 0;
    let cancellations = 0;
    const dispatcher: KubernetesApplicationJobDispatcher = {
      async dispatch(run) {
        dispatches += 1;
        const receipt = await actual.dispatch(run);
        if (dispatches === 1) await firstBlocked;
        return receipt;
      },
      async cancel(run) {
        cancellations += 1;
        return actual.cancel(run);
      },
      observe: actual.observe,
    };
    const store = createDeterministicApplicationJobStore();
    const controller = await createKubernetesApplicationJobRuntime({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image,
      store, dispatcher, leaseSeconds: 1, pollIntervalMs: 5,
    });
    const job = createApplicationJobBinding({
      id: 'reports.late-adoption.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: { retries: 1 }, handler: async (input: { value: number }) => input,
    }, controller);
    const starting = job.start({ value: 1 });
    try {
      await expect.poll(() => dispatches).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 1_050));
      await expect.poll(async () => (await store.snapshot()[0])?.providerExecution?.attempt).toBe(1);
      const runId = store.snapshot()[0]?.reference.runId;
      if (!runId) throw new Error('Expected the admitted run.');
      const claimed = await store.claim({ owner: 'attempt-one', now: new Date().toISOString(), leaseSeconds: 1, runId });
      if (!claimed?.lease) throw new Error('Expected the first worker claim.');
      await store.retry({ runId, lease: claimed.lease, availableAt: new Date().toISOString() });
      await expect.poll(async () => (await store.read(runId))?.providerExecution?.attempt).toBe(2);
      releaseFirst();
      await starting;
      expect(fake.live()?.metadata?.uid).toBe('uid-run-1');
      expect(cancellations).toBe(0);
    } finally {
      releaseFirst();
      await controller.close();
    }
  }, 10_000);

  test('does not delete a replacement Job while clearing stale exact-UID cleanup custody', async () => {
    const store = createDeterministicApplicationJobStore();
    const seed = storedRun({ reference: { ...storedRun().reference, runId: 'replacement-cleanup' } });
    await store.admit({
      reference: seed.reference, input: seed.input, admission: seed.admission, events: seed.events,
      maximumAttempts: seed.maximumAttempts, availableAt: seed.availableAt,
    });
    await store.recordProviderCleanup({
      runId: seed.reference.runId, provider: 'kubernetes', identity: 'uid-old',
      attempt: 1, dispatchedAt: seed.admittedAt,
    });
    let cancellations = 0;
    const dispatcher: KubernetesApplicationJobDispatcher = {
      async dispatch(run) {
        return {
          protocol: 'archimancy.kubernetes-job-dispatch/v1alpha1', run: run.reference,
          resource: {
            apiVersion: 'batch/v1', kind: 'Job', namespace: 'reports-system',
            name: 'replacement-cleanup', uid: 'uid-replacement',
          },
          state: 'existing', specDigest: `sha256:${'d'.repeat(64)}`,
        };
      },
      async cancel(run) {
        cancellations += 1;
        return {
          protocol: 'archimancy.kubernetes-job-dispatch/v1alpha1', run: run.reference,
          state: 'deletionRequested',
          resource: { namespace: 'reports-system', name: 'replacement-cleanup', uid: 'uid-replacement' },
        };
      },
      async observe(run) {
        return {
          run: run.reference,
          resource: { namespace: 'reports-system', name: 'replacement-cleanup', uid: 'uid-replacement' },
          phase: 'running', active: 1, succeeded: 0, failed: 0,
        };
      },
    };
    const controller = await createKubernetesApplicationJobRuntime({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image,
      store, dispatcher, pollIntervalMs: 5,
    });
    try {
      await expect.poll(async () => (await store.read(seed.reference.runId))?.providerExecution).toMatchObject({
        identity: 'uid-replacement', attempt: 1,
      });
      expect((await store.read(seed.reference.runId))?.providerCleanups).toBeUndefined();
      expect(cancellations).toBe(0);
    } finally {
      await controller.close();
    }
  });

  test('keeps an in-flight same-UID receipt under cleanup ownership instead of adopting it as current', async () => {
    const fake = fakeBatchApi();
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image, api: fake.api,
    });
    const store = createDeterministicApplicationJobStore();
    const seed = storedRun({ reference: { ...storedRun().reference, runId: 'in-flight-cleanup' } });
    await store.admit({
      reference: seed.reference, input: seed.input, admission: seed.admission, events: seed.events,
      maximumAttempts: seed.maximumAttempts, availableAt: seed.availableAt,
    });
    const inFlight = await store.beginProviderDispatch({
      runId: seed.reference.runId, provider: 'kubernetes', attempt: 1,
      owner: 'in-flight-dispatch', startedAt: seed.admittedAt, leaseSeconds: 30,
    });
    if (!inFlight.providerDispatch) throw new Error('Expected an in-flight Kubernetes dispatch lease.');
    const receipt = await dispatcher.dispatch(inFlight);
    await store.recordProviderCleanup({
      runId: seed.reference.runId, provider: 'kubernetes', identity: receipt.resource.uid,
      attempt: 1, dispatchedAt: seed.admittedAt,
    });
    await expect(store.recordProviderExecution({
      runId: seed.reference.runId, provider: 'kubernetes', identity: receipt.resource.uid,
      attempt: 1, dispatchedAt: seed.admittedAt,
      dispatch: { owner: inFlight.providerDispatch.owner, epoch: inFlight.providerDispatch.epoch },
    })).rejects.toThrow(/remains under cleanup custody/u);
    const retained = await store.read(seed.reference.runId);
    if (!retained) throw new Error('Expected retained cleanup custody.');
    const cleanupRun = {
      ...retained,
      providerExecution: {
        provider: 'kubernetes', identity: receipt.resource.uid,
        attempt: 1, dispatchedAt: seed.admittedAt,
      },
    };
    await expect(dispatcher.cancel(cleanupRun)).resolves.toMatchObject({
      state: 'deletionRequested', resource: { uid: receipt.resource.uid },
    });
    expect(fake.live()).toBeUndefined();
    expect((await store.read(seed.reference.runId))?.providerExecution).toBeUndefined();
  });

  test('converges a digest-pinned, bounded-retrying Job for one durable run', async () => {
    const fake = fakeBatchApi();
    const run = storedRun();
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
      serviceAccountName: 'reports-jobs',
      api: fake.api,
    });
    const created = await dispatcher.dispatch(run);
    expect(created).toMatchObject({
      state: 'created',
      run: run.reference,
      resource: { namespace: 'reports-system', uid: 'uid-run-1' },
      specDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
    });
    const existing = await dispatcher.dispatch(run);
    expect(existing).toMatchObject({ state: 'existing', specDigest: created.specDigest });
    expect(fake.live()).toMatchObject({
      spec: {
        backoffLimit: 1,
        activeDeadlineSeconds: 1_800,
        template: {
          spec: {
            restartPolicy: 'Never',
            serviceAccountName: 'reports-jobs',
            containers: [{
              image,
              args: ['--archimancy-job-run', 'run-1'],
              env: expect.arrayContaining([
                { name: 'ARCHIMANCY_JOB_RUN_ID', value: 'run-1' },
                { name: 'ARCHIMANCY_JOB_ID', value: 'reports.export.v1' },
              ]),
            }],
          },
        },
      },
    });
  });

  test('projects the logical attempt budget into bounded infrastructure replacement', async () => {
    const fake = fakeBatchApi();
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
      api: fake.api,
    });
    await dispatcher.dispatch(storedRun({ maximumAttempts: 4 }));
    expect(fake.live()?.spec?.backoffLimit).toBe(3);
  });

  test('reports an active replacement attempt as running despite prior pod failure', async () => {
    const fake = fakeBatchApi();
    const run = storedRun({ maximumAttempts: 2 });
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
      api: fake.api,
    });
    await dispatcher.dispatch(run);
    fake.replace({
      ...fake.live(),
      status: { active: 1, failed: 1, succeeded: 0 },
    });
    await expect(dispatcher.observe(run)).resolves.toMatchObject({
      phase: 'running',
      active: 1,
      failed: 1,
    });
  });

  test('does not treat a failed Pod count as a terminal Job before Kubernetes sets Failed=True', async () => {
    const fake = fakeBatchApi();
    const run = storedRun({ maximumAttempts: 3 });
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports', deploymentId: 'production', namespace: 'reports-system', image, api: fake.api,
    });
    await dispatcher.dispatch(run);
    fake.replace({
      ...fake.live(),
      status: { active: 0, failed: 1, succeeded: 0, conditions: [] },
    });
    await expect(dispatcher.observe(run)).resolves.toMatchObject({
      phase: 'pending', active: 0, failed: 1, succeeded: 0,
    });
    fake.replace({
      ...fake.live(),
      status: { active: 0, failed: 3, succeeded: 0, conditions: [{ type: 'Failed', status: 'True' }] },
    });
    await expect(dispatcher.observe(run)).resolves.toMatchObject({ phase: 'failed', failed: 3 });
  });

  test('refuses to adopt a colliding or drifted Job', async () => {
    const fake = fakeBatchApi();
    const run = storedRun();
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
      api: fake.api,
    });
    fake.replace({
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: {
        name: kubernetesApplicationJobName({ applicationId: 'reports', deploymentId: 'production' }, 'run-1'),
        namespace: 'reports-system',
        uid: 'foreign',
        annotations: { 'jobs.archimancy.com/run-id': 'another-run' },
      },
    });
    await expect(dispatcher.dispatch(run)).rejects.toBeInstanceOf(KubernetesApplicationJobDispatchError);
  });

  test('cancels only the observed UID and reports terminal absence idempotently', async () => {
    const fake = fakeBatchApi();
    const run = storedRun();
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
      api: fake.api,
    });
    await dispatcher.dispatch(run);
    await expect(dispatcher.cancel(run)).resolves.toMatchObject({
      state: 'deletionRequested',
      resource: { uid: 'uid-run-1' },
    });
    expect(fake.deletionRequest()?.body?.preconditions?.uid).toBe('uid-run-1');
    await expect(dispatcher.cancel(run)).resolves.toMatchObject({ state: 'absent' });
  });

  test('rejects mutable image tags and reserved environment overrides', async () => {
    await expect(createKubernetesApplicationJobDispatcher({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image: `sha256:${'f'.repeat(64)}`,
      api: fakeBatchApi().api,
    })).resolves.toBeDefined();
    await expect(createKubernetesApplicationJobDispatcher({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image: 'registry.example.test/archimancy/jobs:latest',
      api: fakeBatchApi().api,
    })).rejects.toThrow(/immutable sha256 digest/u);
    await expect(createKubernetesApplicationJobDispatcher({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      image,
      environment: [{ name: 'ARCHIMANCY_JOB_RUN_ID', value: 'forged' }],
      api: fakeBatchApi().api,
    })).rejects.toThrow(/cannot override framework variable/u);
  });

  test('renders hardened native batch/v1 CronJob manifests and validates schedule, overlap, timezone, and bounds', () => {
    const cron = kubernetesApplicationJobCronJob({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      name: 'reports-nightly-export',
      jobId: 'reports.export.v1',
      schedule: '15 3 * * *',
      image,
      serviceAccountName: 'reports-job-worker',
      timeZone: 'America/New_York',
      overlap: 'replace',
      successfulJobsHistoryLimit: 2,
      failedJobsHistoryLimit: 5,
      startingDeadlineSeconds: 300,
      backoffLimit: 1,
      activeDeadlineSeconds: 1800,
      ttlSecondsAfterFinished: 600,
      environment: [{ name: 'REPORT_FORMAT', value: 'csv' }],
    });
    expect(cron).toMatchObject({
      apiVersion: 'batch/v1',
      kind: 'CronJob',
      metadata: {
        name: 'reports-nightly-export',
        namespace: 'reports-system',
        labels: {
          'app.kubernetes.io/managed-by': 'archimancy-job-runtime',
          'app.kubernetes.io/component': 'job-cronjob',
        },
        annotations: {
          'jobs.archimancy.com/job-id': 'reports.export.v1',
        },
      },
      spec: {
        schedule: '15 3 * * *',
        timeZone: 'America/New_York',
        suspend: false,
        concurrencyPolicy: 'Replace',
        successfulJobsHistoryLimit: 2,
        failedJobsHistoryLimit: 5,
        startingDeadlineSeconds: 300,
        jobTemplate: {
          spec: {
            backoffLimit: 1,
            activeDeadlineSeconds: 1800,
            ttlSecondsAfterFinished: 600,
            template: {
              spec: {
                restartPolicy: 'Never',
                serviceAccountName: 'reports-job-worker',
                automountServiceAccountToken: false,
                securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } },
                volumes: [{ name: 'tmp', emptyDir: { sizeLimit: '256Mi' } }],
                containers: [{
                  name: 'worker',
                  image,
                  volumeMounts: [{ name: 'tmp', mountPath: '/tmp' }],
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    readOnlyRootFilesystem: true,
                    capabilities: { drop: ['ALL'] },
                  },
                }],
              },
            },
          },
        },
      },
    });
    expect(cron.spec?.jobTemplate.spec?.template.spec?.containers[0]?.env).toEqual([
      { name: 'REPORT_FORMAT', value: 'csv' },
      { name: 'ARCHIMANCY_JOB_ID', value: 'reports.export.v1' },
    ]);

    // Defaults map overlap -> Forbid, history limits -> 1 / 3, backoffLimit -> 0.
    const defaults = kubernetesApplicationJobCronJob({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      name: 'reports-default-export',
      jobId: 'reports.export.v1',
      schedule: '0 * * * *',
      image,
    });
    expect(defaults.spec?.concurrencyPolicy).toBe('Forbid');
    expect(defaults.spec?.successfulJobsHistoryLimit).toBe(1);
    expect(defaults.spec?.failedJobsHistoryLimit).toBe(3);
    expect(defaults.spec?.jobTemplate.spec?.backoffLimit).toBe(0);
    expect(defaults.spec?.timeZone).toBeUndefined();
    expect(kubernetesApplicationJobCronJob({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      name: 'reports-custom-tmp-export',
      jobId: 'reports.export.v1',
      schedule: '0 * * * *',
      tmpSizeLimit: '128Mi',
      image,
    }).spec?.jobTemplate.spec?.template.spec?.volumes).toEqual([
      { name: 'tmp', emptyDir: { sizeLimit: '128Mi' } },
    ]);
    expect(kubernetesApplicationJobCronJob({
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      name: 'reports-allow-export',
      jobId: 'reports.export.v1',
      schedule: '0 * * * *',
      overlap: 'allow',
      image,
    }).spec?.concurrencyPolicy).toBe('Allow');

    // Fail-closed validation checks.
    const base = {
      applicationId: 'reports',
      deploymentId: 'production',
      namespace: 'reports-system',
      name: 'reports-invalid',
      jobId: 'reports.export.v1',
      schedule: '0 * * * *',
      image,
    };
    expect(() => kubernetesApplicationJobCronJob({ ...base, name: 'a'.repeat(53) })).toThrow(/at most 52 characters/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, schedule: '0 * * *' })).toThrow(/exactly 5 valid cron fields/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, schedule: ' 0 * * * * ' })).toThrow(/without leading or trailing whitespace/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, timeZone: 'Mars/Olympus_Mons' })).toThrow(/valid IANA time zone/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, timeZone: '  ' })).toThrow(/non-empty IANA time zone/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, overlap: 'queue' as never })).toThrow(/must be 'skip', 'allow', or 'replace'/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, successfulJobsHistoryLimit: 101 })).toThrow(/between 0 and 100/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, failedJobsHistoryLimit: -1 })).toThrow(/between 0 and 100/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, startingDeadlineSeconds: 0 })).toThrow(/between 1 and 2147483647/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, tmpSizeLimit: '0Mi' })).toThrow(/positive Kubernetes quantity/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, image: 'registry.example.test/jobs:latest' })).toThrow(/immutable sha256 digest/u);
    expect(() => kubernetesApplicationJobCronJob({ ...base, environment: [{ name: 'ARCHIMANCY_JOB_ID', value: 'x' }] })).toThrow(/cannot override framework variable/u);
  });
});
