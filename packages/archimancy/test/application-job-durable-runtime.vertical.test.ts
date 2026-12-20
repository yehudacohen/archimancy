import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { type } from 'arktype';
import { describe, expect, test } from 'vitest';
import { inspectApplicationJobRuntimeConformance } from '../../testing/src/job-runtime-conformance.js';
import { createApplicationJobBinding, createDeterministicApplicationJobRuntime } from '../src/application-finite-jobs.js';
import {
  createApplicationJobProviderRecoveryLoop,
  createDurableApplicationJobRuntime,
} from '../src/application-job-durable-runtime.js';
import { type ApplicationJobStoredRun, createDeterministicApplicationJobStore } from '../src/application-job-store.js';

describe('durable finite Job runtime', () => {
  test.each(['durable', 'reference'])('%s rejects a foreign principal reusing a retained scope without changing the original run', async mode => {
    const store = createDeterministicApplicationJobStore();
    const durable = createDurableApplicationJobRuntime({ store, pollIntervalMs: 5 });
    const runtime = mode === 'durable' ? durable : createDeterministicApplicationJobRuntime();
    let effects = 0;
    const definition = { id: 'entries.analyze.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) }, options: {},
      handler: async (input: { value: number }) => { effects += 1; return input; } };
    const caller = (id: string): ApplicationAdmissionInvocationContextV1 => ({
      apiVersion: 'archimancy.admission/v1',
      principal: { id, kind: 'service', identity: { id, kind: 'service', issuer: 'test', subject: id },
        authenticationMethod: 'test', audience: ['entries'], trustedContextDigest: 'sha256:shared',
        catalogRevision: 'v1', authorityRevision: 'v1', admittedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60000).toISOString() },
      authorityRevision: 'v1', trustedContext: { values: {}, digest: 'sha256:shared' },
      operation: { id: 'entries.analyze', transport: 'framework' }, correlationId: id,
    });
    try {
      const job = createApplicationJobBinding(definition, runtime);
      const owner = caller('owner');
      const original = await job.start({ value: 7 }, { admission: owner, idempotencyKey: 'same-key' });
      await expect(original.result()).resolves.toEqual({ value: 7 });
      await expect(job.start({ value: 7 }, { admission: caller('foreign'), idempotencyKey: 'same-key' }))
        .rejects.toMatchObject({ code: 'JOB_IDEMPOTENCY_CONFLICT' });
      const replay = await job.start({ value: 7 }, { admission: owner, idempotencyKey: 'same-key' });
      expect(replay.reference).toEqual(original.reference);
      expect(effects).toBe(1);
    } finally { await durable.close(); }
  });

  test('serializes asynchronous claims while repeated admissions wake a single-slot worker', async () => {
    const underlying = createDeterministicApplicationJobStore();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let pendingClaims = 0;
    let maximumPendingClaims = 0;
    const runtime = createDurableApplicationJobRuntime({ maximumConcurrency: 1, pollIntervalMs: 5,
      store: { ...underlying, async claim(request) {
        pendingClaims += 1;
        maximumPendingClaims = Math.max(maximumPendingClaims, pendingClaims);
        try { await held; return await underlying.claim(request); }
        finally { pendingClaims -= 1; }
      } },
    });
    const job = createApplicationJobBinding({ id: 'claims.serial.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: {}, handler: async (input: { value: number }) => input,
    }, runtime);
    try {
      const first = await job.start({ value: 1 });
      const second = await job.start({ value: 2 });
      expect(maximumPendingClaims).toBe(1);
      release();
      await expect(first.result()).resolves.toEqual({ value: 1 });
      await expect(second.result()).resolves.toEqual({ value: 2 });
    } finally { release(); await runtime.close(); }
  });

  test('close waits for the store calls it started, so the caller can end the store client right after', async () => {
    const underlying = createDeterministicApplicationJobStore();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let claimStarted!: () => void;
    const claiming = new Promise<void>(resolve => { claimStarted = resolve; });
    let storeEnded = false;
    const runtime = createDurableApplicationJobRuntime({ maximumConcurrency: 1, pollIntervalMs: 5,
      store: { ...underlying, async claim(request) {
        claimStarted();
        await held;
        if (storeEnded) throw new Error('store client used after it ended');
        return underlying.claim(request);
      } },
    });
    const job = createApplicationJobBinding({ id: 'claims.close.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: {}, handler: async (input: { value: number }) => input,
    }, runtime);
    await job.start({ value: 1 });
    await claiming;
    let closed = false;
    const closing = runtime.close().then(() => { closed = true; });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    release();
    await closing;
    storeEnded = true;
    expect(closed).toBe(true);
  });

  test('passes the provider-neutral JobRuntime contract', async () => {
    const runtimes: { close(): Promise<void> }[] = [];
    const report = await inspectApplicationJobRuntimeConformance({
      name: 'durable-memory-store',
      createRuntime({ maximumConcurrency }) {
        const runtime = createDurableApplicationJobRuntime({
          store: createDeterministicApplicationJobStore(),
          maximumConcurrency,
          leaseSeconds: 1,
          pollIntervalMs: 5,
        });
        runtimes.push(runtime);
        return runtime;
      },
    });
    await Promise.all(runtimes.map((runtime) => runtime.close()));
    expect(report).toMatchObject({ ok: true });
    expect(report.checks.every((check) => check.passed)).toBe(true);
  }, 20_000);

  test('reattaches after worker loss and fences the late first attempt', async () => {
    const store = createDeterministicApplicationJobStore();
    let finishFirst!: () => void;
    const firstAttempt = new Promise<void>((resolve) => { finishFirst = resolve; });
    let attempts = 0;
    const definition = {
      id: 'exports.restart.v1',
      contract: { input: type({ value: 'number' }), output: type({ worker: 'string' }) },
      options: { retries: 1 },
      handler: async () => {
        attempts += 1;
        if (attempts === 1) await firstAttempt;
        return { worker: attempts === 1 ? 'stale' : 'recovered' };
      },
    };
    const first = createDurableApplicationJobRuntime({
      store,
      workerId: 'worker-a',
      leaseSeconds: 1,
      pollIntervalMs: 5,
    });
    const job = createApplicationJobBinding(definition, first);
    const run = await job.start({ value: 1 });
    await waitFor(() => store.read(run.reference.runId).then((stored) => stored?.attempt === 1));
    await first.close();
    await new Promise((resolve) => setTimeout(resolve, 1_050));

    const second = createDurableApplicationJobRuntime({
      store,
      workerId: 'worker-b',
      leaseSeconds: 1,
      pollIntervalMs: 5,
    });
    createApplicationJobBinding(definition, second);
    await expect(second.attach(definition.id, run.reference).then((attached) => attached.result())).resolves.toEqual({ worker: 'recovered' });
    finishFirst();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(store.read(run.reference.runId)).resolves.toMatchObject({
      attempt: 2,
      outcome: { status: 'succeeded', output: { worker: 'recovered' } },
    });
    await second.close();
  }, 10_000);

  test('separates controller admission from one exact-run worker', async () => {
    const store = createDeterministicApplicationJobStore();
    const dispatched: string[] = [];
    const cancelled: string[] = [];
    let executions = 0;
    const definition = {
      id: 'exports.controller-worker.v1',
      contract: { input: type({ value: 'number' }), output: type({ doubled: 'number' }) },
      options: { idempotencyKey: () => 'one-run' },
      handler: (input: { readonly value: number }) => {
        executions += 1;
        return { doubled: input.value * 2 };
      },
    };
    const controller = createDurableApplicationJobRuntime({
      store,
      provider: 'test',
      executeWorkers: false,
      dispatch: (run) => {
        dispatched.push(run.reference.runId);
        return { provider: 'test', identity: `dispatch:${run.reference.runId}` };
      },
      cancelDispatch: (run) => { cancelled.push(run.reference.runId); },
    });
    const job = createApplicationJobBinding(definition, controller);
    const run = await job.start({ value: 4 });
    const duplicate = await job.start({ value: 4 });
    expect(executions).toBe(0);
    expect(dispatched).toEqual([run.reference.runId]);
    expect(duplicate.reference).toEqual(run.reference);

    const cancelledRun = await job.start({ value: 5 }, { idempotencyKey: 'cancelled-run' });
    await expect(cancelledRun.cancel('not needed')).resolves.toMatchObject({ status: 'requested' });
    expect(cancelled).toEqual([cancelledRun.reference.runId]);

    const worker = createDurableApplicationJobRuntime({
      store,
      workerId: 'finite-workload',
      claimRunId: run.reference.runId,
      pollIntervalMs: 5,
    });
    createApplicationJobBinding(definition, worker);
    await expect(worker.attach(definition.id, run.reference).then((attached) => attached.result())).resolves.toEqual({ doubled: 8 });
    expect(executions).toBe(1);
    await controller.close();
    await worker.close();
  });

  test('rotates bounded recovery pages past a failing first candidate', async () => {
    const store = createDeterministicApplicationJobStore();
    const dispatched = new Set<string>();
    for (const runId of ['a-fails', 'b', 'c', 'd']) {
      await store.admit({
        reference: {
          protocol: 'archimancy.jobRuntime/v1alpha1',
          job: 'recovery.fairness.v1',
          runId,
          admittedAt: '2026-01-01T00:00:00.000Z',
        },
        input: { runId },
        admission: {
          apiVersion: 'archimancy.admission/v1',
          principal: {
            id: 'principal:test:recovery',
            identity: { id: 'identity:test:recovery', kind: 'service', issuer: 'test', subject: 'recovery' },
            kind: 'service',
            authenticationMethod: 'test',
            audience: ['recovery.fairness.v1'],
            trustedContextDigest: 'sha256:recovery',
            catalogRevision: 'v1',
            authorityRevision: 'v1',
            admittedAt: '2026-01-01T00:00:00.000Z',
            expiresAt: '2026-01-01T01:00:00.000Z',
          },
          authorityRevision: 'v1',
          trustedContext: { values: {}, digest: 'sha256:recovery' },
          operation: { id: 'recovery.fairness.v1', transport: 'framework' },
          correlationId: runId,
        },
        maximumAttempts: 2,
        availableAt: '2026-01-01T00:00:00.000Z',
      });
    }
    const loop = createApplicationJobProviderRecoveryLoop({
      provider: 'test',
      store,
      pollIntervalMs: 5,
      batchSize: 2,
      adapter: {
        async dispatch(run) {
          if (run.reference.runId === 'a-fails') throw new Error('provider unavailable');
          dispatched.add(run.reference.runId);
          return { provider: 'test', identity: `provider:${run.reference.runId}` };
        },
        async cancel() {},
        async observe() { return { state: 'unknown' }; },
      },
      onFailure() {},
    });
    try {
      await waitFor(async () => dispatched.has('d'));
      expect(dispatched).toEqual(new Set(['b', 'c', 'd']));
    } finally {
      await loop.close();
    }
  });

  test('resumes an interrupted dispatch before terminalizing queued cancellation', async () => {
    const store = createDeterministicApplicationJobStore();
    const admittedAt = new Date(Date.now() - 5_000).toISOString();
    const runId = 'cancel-during-dispatch';
    await store.admit({
      reference: {
        protocol: 'archimancy.jobRuntime/v1alpha1',
        job: 'recovery.cancel.v1',
        runId,
        admittedAt,
      },
      input: { value: 1 },
      admission: {
        apiVersion: 'archimancy.admission/v1',
        principal: {
          id: 'principal:test:recovery',
          identity: { id: 'identity:test:recovery', kind: 'service', issuer: 'test', subject: 'recovery' },
          kind: 'service', authenticationMethod: 'test', audience: ['recovery.cancel.v1'],
          trustedContextDigest: 'sha256:recovery', catalogRevision: 'v1', authorityRevision: 'v1',
          admittedAt, expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
        authorityRevision: 'v1', trustedContext: { values: {}, digest: 'sha256:recovery' },
        operation: { id: 'recovery.cancel.v1', transport: 'framework' }, correlationId: runId,
      },
      maximumAttempts: 2,
      availableAt: admittedAt,
    });
    await store.beginProviderDispatch({
      runId,
      provider: 'test',
      attempt: 1,
      owner: 'interrupted-dispatch',
      startedAt: admittedAt,
      leaseSeconds: 1,
    });
    await store.cancel({
      runId,
      requestedAt: new Date(Date.now() - 1_000).toISOString(),
      reason: 'withdrawn',
      resultExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      awaitProviderConvergence: true,
    });
    let absent = false;
    const calls: string[] = [];
    const loop = createApplicationJobProviderRecoveryLoop({
      provider: 'test', store, pollIntervalMs: 5,
      adapter: {
        async dispatch(run) {
          calls.push(`dispatch:${run.reference.runId}`);
          return { provider: 'test', identity: 'provider:cancel-during-dispatch' };
        },
        async cancel(run) {
          calls.push(`cancel:${run.reference.runId}`);
          absent = true;
        },
        async observe() {
          return absent
            ? { state: 'absent' }
            : { state: 'active', identity: 'provider:cancel-during-dispatch' };
        },
      },
    });
    try {
      await waitFor(async () => (await store.read(runId))?.phase === 'terminal');
      await expect(store.read(runId)).resolves.toMatchObject({
        phase: 'terminal',
        outcome: { status: 'cancelled', reason: 'withdrawn' },
        providerExecution: { identity: 'provider:cancel-during-dispatch' },
      });
      expect(calls).toEqual([`dispatch:${runId}`, `cancel:${runId}`]);
    } finally {
      await loop.close();
    }
  });

  test('fences a delayed provider create and cleans its late receipt after cancellation terminalizes', async () => {
    const store = createDeterministicApplicationJobStore();
    let releaseInitial!: () => void;
    const initialBlocked = new Promise<void>((resolve) => { releaseInitial = resolve; });
    const live = new Set<string>();
    let dispatches = 0;
    let lateCleanupFailures = 1;
    const dispatch = async () => {
      dispatches += 1;
      const identity = dispatches === 1 ? 'provider:late-initial' : 'provider:recovery';
      if (dispatches === 1) await initialBlocked;
      live.add(identity);
      return { provider: 'test', identity };
    };
    const cancel = async (run: ApplicationJobStoredRun) => {
      const identity = run.providerExecution?.identity;
      if (identity === 'provider:late-initial' && lateCleanupFailures > 0) {
        lateCleanupFailures -= 1;
        throw new Error('temporary late cleanup failure');
      }
      if (identity) live.delete(identity);
    };
    const controller = createDurableApplicationJobRuntime({
      store,
      provider: 'test',
      executeWorkers: false,
      leaseSeconds: 1,
      dispatch,
      cancelDispatch: cancel,
    });
    const definition = {
      id: 'recovery.dispatch-fence.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: {},
      handler: async (input: { value: number }) => input,
    };
    const job = createApplicationJobBinding(definition, controller);
    const starting = job.start({ value: 1 });
    await waitFor(async () => store.snapshot().length === 1 && dispatches === 1);
    const admitted = store.snapshot()[0];
    if (!admitted) throw new Error('Expected the run to be admitted before provider creation completed.');
    await store.cancel({
      runId: admitted.reference.runId,
      requestedAt: new Date().toISOString(),
      reason: 'withdrawn during create',
      resultExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      awaitProviderConvergence: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_050));
    const recovery = createApplicationJobProviderRecoveryLoop({
      provider: 'test',
      store,
      pollIntervalMs: 5,
      adapter: {
        dispatch,
        cancel,
        async observe(run) {
          const identity = run.providerExecution?.identity;
          return identity && live.has(identity)
            ? { state: 'active', identity }
            : { state: 'absent' };
        },
      },
    });
    try {
      await waitFor(async () => (await store.read(admitted.reference.runId))?.phase === 'terminal');
      releaseInitial();
      await expect(starting).rejects.toThrow(/temporary late cleanup failure/u);
      await waitFor(async () => live.size === 0
        && !(await store.read(admitted.reference.runId))?.providerCleanups?.length);
      await expect(store.read(admitted.reference.runId)).resolves.toMatchObject({
        phase: 'terminal',
        outcome: { status: 'cancelled', reason: 'withdrawn during create' },
      });
      expect(dispatches).toBe(2);
    } finally {
      releaseInitial();
      await recovery.close();
      await controller.close();
    }
  }, 10_000);

  test('does not delete a matching physical identity after its logical attempt advances', async () => {
    const store = createDeterministicApplicationJobStore();
    let releaseInitial!: () => void;
    const initialBlocked = new Promise<void>((resolve) => { releaseInitial = resolve; });
    let dispatches = 0;
    let cancellations = 0;
    let currentTime = Date.now();
    const dispatch = async () => {
      dispatches += 1;
      if (dispatches === 1) await initialBlocked;
      return { provider: 'test', identity: 'provider:shared-idempotent' };
    };
    const controller = createDurableApplicationJobRuntime({
      store, provider: 'test', executeWorkers: false, leaseSeconds: 1,
      now: () => new Date(currentTime), dispatch,
      cancelDispatch: async () => { cancellations += 1; },
    });
    const job = createApplicationJobBinding({
      id: 'recovery.shared-receipt.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: { retries: 1 }, handler: async (input: { value: number }) => input,
    }, controller);
    const starting = job.start({ value: 1 });
    await waitFor(async () => store.snapshot().length === 1 && dispatches === 1);
    currentTime += 2_000;
    const recovery = createApplicationJobProviderRecoveryLoop({
      provider: 'test', store, pollIntervalMs: 5, now: () => new Date(currentTime),
      adapter: {
        dispatch,
        async cancel() { cancellations += 1; },
        async observe() { return { state: 'active', identity: 'provider:shared-idempotent' }; },
      },
    });
    try {
      await waitFor(async () => Boolean(store.snapshot()[0]?.providerExecution));
      const runId = store.snapshot()[0]?.reference.runId;
      if (!runId) throw new Error('Expected the provider-backed run.');
      const claimed = await store.claim({
        owner: 'attempt-one-worker', now: new Date(currentTime).toISOString(), leaseSeconds: 1, runId,
      });
      if (!claimed?.lease) throw new Error('Expected the first attempt worker lease.');
      await store.retry({ runId, lease: claimed.lease, availableAt: new Date(currentTime).toISOString() });
      await waitFor(async () => store.snapshot()[0]?.providerExecution?.attempt === 2);
      releaseInitial();
      await starting;
      expect(store.snapshot()[0]?.providerExecution?.identity).toBe('provider:shared-idempotent');
      expect(store.snapshot()[0]?.providerExecution?.attempt).toBe(2);
      expect(dispatches).toBe(3);
      expect(cancellations).toBe(0);
    } finally {
      releaseInitial();
      await recovery.close();
      await controller.close();
    }
  }, 10_000);

  test('recovers every retained cleanup without allowing one unknown identity to starve a live workload', async () => {
    const store = createDeterministicApplicationJobStore();
    const runtime = createDurableApplicationJobRuntime({ store, pollIntervalMs: 5 });
    const job = createApplicationJobBinding({
      id: 'recovery.multiple-cleanups.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: {}, handler: async (input: { value: number }) => input,
    }, runtime);
    const run = await job.start({ value: 1 });
    await run.result();
    await runtime.close();
    await store.recordProviderCleanup({
      runId: run.reference.runId, provider: 'test', identity: 'provider:stuck',
      attempt: 1, dispatchedAt: run.reference.admittedAt,
    });
    await store.recordProviderCleanup({
      runId: run.reference.runId, provider: 'test', identity: 'provider:live',
      attempt: 2, dispatchedAt: run.reference.admittedAt,
    });
    let liveActive = true;
    const cancelled: string[] = [];
    const recovery = createApplicationJobProviderRecoveryLoop({
      provider: 'test', store, pollIntervalMs: 5,
      adapter: {
        async dispatch() { throw new Error('terminal run must not dispatch'); },
        async cancel(candidate) {
          const identity = candidate.providerExecution?.identity;
          if (identity) cancelled.push(identity);
        },
        async observe(candidate) {
          const identity = candidate.providerExecution?.identity;
          if (identity === 'provider:stuck') return { state: 'unknown' };
          if (identity === 'provider:live' && liveActive) return { state: 'active', identity };
          return { state: 'absent' };
        },
      },
    });
    try {
      await waitFor(async () => cancelled.includes('provider:live'));
      expect((await store.read(run.reference.runId))?.providerCleanups).toEqual([
        expect.objectContaining({ identity: 'provider:stuck' }),
        expect.objectContaining({ identity: 'provider:live' }),
      ]);
      liveActive = false;
      await waitFor(async () => (await store.read(run.reference.runId))?.providerCleanups?.length === 1);
      expect((await store.read(run.reference.runId))?.providerCleanups).toEqual([
        expect.objectContaining({ identity: 'provider:stuck' }),
      ]);
    } finally {
      await recovery.close();
    }
  });

  test('drops stale cleanup custody when the provider proves a different replacement identity', async () => {
    const store = createDeterministicApplicationJobStore();
    const runtime = createDurableApplicationJobRuntime({ store, pollIntervalMs: 5 });
    const job = createApplicationJobBinding({
      id: 'recovery.replaced-cleanup.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: {}, handler: async (input: { value: number }) => input,
    }, runtime);
    const run = await job.start({ value: 1 });
    await run.result();
    await runtime.close();
    await store.recordProviderCleanup({
      runId: run.reference.runId, provider: 'test', identity: 'provider:old',
      attempt: 1, dispatchedAt: run.reference.admittedAt,
    });
    let cancellations = 0;
    const recovery = createApplicationJobProviderRecoveryLoop({
      provider: 'test', store, pollIntervalMs: 5,
      adapter: {
        async dispatch() { throw new Error('terminal run must not dispatch'); },
        async cancel() { cancellations += 1; },
        async observe() { return { state: 'active', identity: 'provider:replacement' }; },
      },
    });
    try {
      await waitFor(async () => !(await store.read(run.reference.runId))?.providerCleanups?.length);
      expect(cancellations).toBe(0);
    } finally {
      await recovery.close();
    }
  });
});

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for durable Job state transition.');
}
