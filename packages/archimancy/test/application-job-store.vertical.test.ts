import {
  type ApplicationAdmissionInvocationContextV1,
  applicationAdmissionContextVersion,
} from '@archimancy/core';
import { describe, expect, test } from 'vitest';
import {
  ApplicationJobLeaseLostError,
  createApplicationJobReference,
  createDeterministicApplicationJobStore,
} from '../src/application-job-store.js';

const at = (seconds: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();

const admission = {
  apiVersion: applicationAdmissionContextVersion,
  principal: {
    id: 'principal:test:job-conformance',
    identity: {
      id: 'identity:test:job-conformance',
      kind: 'service',
      issuer: 'archimancy://test',
      subject: 'job-conformance',
    },
    kind: 'service',
    authenticationMethod: 'test',
    audience: ['archimancy://jobs/reports.export.v1/operations/run'],
    trustedContextDigest: 'sha256:job-conformance',
    catalogRevision: 'catalog-v1',
    authorityRevision: 'authority-v1',
    admittedAt: at(0),
    expiresAt: at(59),
  },
  authorityRevision: 'authority-v1',
  trustedContext: { values: {}, digest: 'sha256:job-conformance' },
  operation: {
    id: 'archimancy://jobs/reports.export.v1/operations/run',
    transport: 'framework',
  },
  correlationId: 'job-conformance',
  deadline: at(59),
} satisfies ApplicationAdmissionInvocationContextV1;

function admissionFor(runId: string, input: object, scope?: string) {
  return {
    reference: createApplicationJobReference('reports.export.v1', at(0), runId),
    input,
    admission,
    maximumAttempts: 3,
    availableAt: at(0),
    ...(scope ? { idempotencyScope: scope } : {}),
  };
}

describe('durable finite Job store contract', () => {
  test('admits an idempotent input once and reports conflicting input without mutation', async () => {
    const store = createDeterministicApplicationJobStore();
    await expect(store.admit(admissionFor('run-1', { report: 1 }, 'scope-1'))).resolves.toMatchObject({ status: 'admitted' });
    await expect(store.admit(admissionFor('run-2', { report: 1 }, 'scope-1'))).resolves.toMatchObject({
      status: 'existing',
      run: { reference: { runId: 'run-1' } },
    });
    await expect(store.admit(admissionFor('run-3', { report: 2 }, 'scope-1'))).resolves.toMatchObject({
      status: 'conflict',
      run: { reference: { runId: 'run-1' } },
    });
    expect(store.snapshot()).toHaveLength(1);
  });

  test('reclaims an expired lease and fences the stale worker epoch', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('run-1', { report: 1 }));
    const first = await store.claim({ owner: 'worker-a', now: at(1), leaseSeconds: 5 });
    expect(first?.lease).toMatchObject({ owner: 'worker-a', epoch: 1 });
    const second = await store.claim({ owner: 'worker-b', now: at(7), leaseSeconds: 5 });
    expect(second?.lease).toMatchObject({ owner: 'worker-b', epoch: 2 });
    await expect(store.terminalize({
      runId: 'run-1',
      lease: { owner: 'worker-a', epoch: 1 },
      outcome: { status: 'succeeded', output: { stale: true } },
      terminalAt: at(8),
      resultExpiresAt: at(20),
    })).rejects.toBeInstanceOf(ApplicationJobLeaseLostError);
    await store.terminalize({
      runId: 'run-1',
      lease: { owner: 'worker-b', epoch: 2 },
      outcome: { status: 'succeeded', output: { current: true } },
      terminalAt: at(8),
      resultExpiresAt: at(20),
    });
    expect(await store.read('run-1')).toMatchObject({
      phase: 'terminal',
      outcome: { status: 'succeeded', output: { current: true } },
    });
    expect(store.facts()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'run-1:started:1',
        kind: 'started',
        payload: expect.objectContaining({ attempt: 1 }),
      }),
      expect.objectContaining({
        id: 'run-1:succeeded:1',
        kind: 'succeeded',
        contract: expect.objectContaining({ id: 'jobs.reports.export.succeeded.v1' }),
        payload: expect.objectContaining({ output: { current: true } }),
      }),
    ]));
    expect(store.facts().filter((fact) => fact.kind === 'started')).toHaveLength(1);
  });

  test('never reuses a fencing epoch after an authored retry clears the active lease', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('retry-fencing', { report: 1 }));
    const first = await store.claim({ owner: 'worker', now: at(1), leaseSeconds: 5, runId: 'retry-fencing' });
    if (!first?.lease) throw new Error('Expected the first attempt lease.');
    await store.retry({ runId: 'retry-fencing', lease: first.lease, availableAt: at(2) });
    const second = await store.claim({ owner: 'worker', now: at(3), leaseSeconds: 5, runId: 'retry-fencing' });
    expect(second?.lease).toMatchObject({ epoch: 2 });
    await expect(store.heartbeat('retry-fencing', first.lease, at(4), 5))
      .rejects.toBeInstanceOf(ApplicationJobLeaseLostError);
    await expect(store.recordProgress({
      runId: 'retry-fencing', lease: first.lease, value: { stale: true }, recordedAt: at(4), expiresAt: at(20),
    })).rejects.toBeInstanceOf(ApplicationJobLeaseLostError);
    await expect(store.retry({ runId: 'retry-fencing', lease: first.lease, availableAt: at(4) }))
      .rejects.toBeInstanceOf(ApplicationJobLeaseLostError);
    await expect(store.terminalize({
      runId: 'retry-fencing',
      lease: first.lease,
      outcome: { status: 'succeeded', output: { stale: true } },
      terminalAt: at(4),
      resultExpiresAt: at(20),
    })).rejects.toBeInstanceOf(ApplicationJobLeaseLostError);
  });

  test('never reuses a fencing epoch after provider recovery clears the active lease', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('recovery-fencing', { report: 1 }));
    const first = await store.claim({ owner: 'stable-worker', now: at(1), leaseSeconds: 5, runId: 'recovery-fencing' });
    if (!first?.lease) throw new Error('Expected the lost attempt lease.');
    await store.recoverAttempt({ runId: 'recovery-fencing', recoveredAt: at(7), resultExpiresAt: at(30) });
    const second = await store.claim({ owner: 'stable-worker', now: at(8), leaseSeconds: 5, runId: 'recovery-fencing' });
    expect(second?.lease).toMatchObject({ owner: 'stable-worker', epoch: 2 });
    await expect(store.terminalize({
      runId: 'recovery-fencing',
      lease: first.lease,
      outcome: { status: 'succeeded', output: { stale: true } },
      terminalAt: at(9),
      resultExpiresAt: at(30),
    })).rejects.toBeInstanceOf(ApplicationJobLeaseLostError);
  });

  test('claims an exact run only when the worker also owns its Job definition', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('run-1', { report: 1 }));
    await expect(store.claim({
      owner: 'wrong-worker',
      now: at(1),
      leaseSeconds: 5,
      runId: 'run-1',
      jobs: ['another.job.v1'],
    })).resolves.toBeUndefined();
    await expect(store.claim({
      owner: 'right-worker',
      now: at(1),
      leaseSeconds: 5,
      runId: 'run-1',
      jobs: ['reports.export.v1'],
    })).resolves.toMatchObject({
      reference: { runId: 'run-1', job: 'reports.export.v1' },
      lease: { owner: 'right-worker', epoch: 1 },
    });
  });

  test('converges cancellation and completion through one first terminal transition', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('queued', { report: 1 }));
    await store.cancel({ runId: 'queued', requestedAt: at(1), reason: 'withdrawn', resultExpiresAt: at(20) });
    expect(await store.read('queued')).toMatchObject({ phase: 'terminal', outcome: { status: 'cancelled', reason: 'withdrawn' } });

    await store.admit(admissionFor('running', { report: 2 }));
    const running = await store.claim({ owner: 'worker-a', now: at(2), leaseSeconds: 5 });
    await store.cancel({ runId: 'running', requestedAt: at(3), reason: 'stop', resultExpiresAt: at(20) });
    await store.terminalize({
      runId: 'running',
      lease: running?.lease ?? { owner: 'missing', epoch: 0 },
      outcome: { status: 'cancelled', reason: 'stop' },
      terminalAt: at(4),
      resultExpiresAt: at(20),
    });
    const terminal = await store.terminalize({
      runId: 'running',
      lease: running?.lease ?? { owner: 'missing', epoch: 0 },
      outcome: { status: 'succeeded', output: { tooLate: true } },
      terminalAt: at(5),
      resultExpiresAt: at(20),
    });
    expect(terminal.outcome).toEqual({ status: 'cancelled', reason: 'stop' });
  });

  test('recovers admitted dispatches and terminalizes cancellation only after the worker lease expires', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('queued', { report: 1 }));
    await store.admit({ ...admissionFor('future', { report: 2 }), availableAt: at(30) });
    await store.admit(admissionFor('cancelling', { report: 3 }));
    await store.admit(admissionFor('running', { report: 4 }));
    await store.claim({ owner: 'worker-b', now: at(1), leaseSeconds: 20, runId: 'running' });
    await store.claim({ owner: 'worker-a', now: at(1), leaseSeconds: 5, runId: 'cancelling' });
    await store.cancel({ runId: 'cancelling', requestedAt: at(2), reason: 'stop', resultExpiresAt: at(20) });

    const candidates = await store.recoveryCandidates({ now: at(3), limit: 10 });
    expect(candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ reference: expect.objectContaining({ runId: 'queued' }), phase: 'queued' }),
      expect.objectContaining({ reference: expect.objectContaining({ runId: 'cancelling' }), phase: 'running' }),
    ]));
    expect(candidates).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ reference: expect.objectContaining({ runId: 'running' }) }),
    ]));
    await expect(store.recoverCancellation({ runId: 'cancelling', recoveredAt: at(5) })).resolves.toMatchObject({
      phase: 'running',
    });
    await expect(store.recoverCancellation({ runId: 'cancelling', recoveredAt: at(7) })).resolves.toMatchObject({
      phase: 'terminal',
      outcome: { status: 'cancelled', reason: 'stop' },
      resultExpiresAt: at(25),
    });
    expect(store.facts()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'cancelling:cancelled:1', kind: 'cancelled' }),
    ]));
  });

  test('persists provider identity and recovers expired attempts within the authored budget', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('retryable', { report: 1 }));
    const claimed = await store.claim({ owner: 'lost-provider', now: at(1), leaseSeconds: 5, runId: 'retryable' });
    await store.recordProviderExecution({
      runId: 'retryable',
      provider: 'test',
      identity: 'provider-attempt-1',
      attempt: 1,
      dispatchedAt: at(0),
    });
    expect(claimed?.attempt).toBe(1);
    const recovered = await store.recoverAttempt({
      runId: 'retryable',
      recoveredAt: at(7),
      resultExpiresAt: at(30),
    });
    expect(recovered).toMatchObject({
      phase: 'queued',
      attempt: 1,
      availableAt: at(7),
    });
    expect(recovered.providerExecution).toBeUndefined();

    await store.admit({ ...admissionFor('exhausted', { report: 2 }), maximumAttempts: 1 });
    await store.claim({ owner: 'lost-provider', now: at(1), leaseSeconds: 5, runId: 'exhausted' });
    await store.recordProviderExecution({
      runId: 'exhausted',
      provider: 'test',
      identity: 'provider-attempt-1',
      attempt: 1,
      dispatchedAt: at(0),
    });
    await expect(store.recoverAttempt({
      runId: 'exhausted',
      recoveredAt: at(7),
      resultExpiresAt: at(30),
    })).resolves.toMatchObject({
      phase: 'terminal',
      outcome: {
        status: 'failed',
        failure: { code: 'JOB_EXECUTION_LOST', retryable: false },
      },
    });
  });

  test('charges a provider workload that terminates before its first worker claim to the retry budget', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit({ ...admissionFor('preclaim-retry', { report: 1 }), maximumAttempts: 2 });
    await store.recordProviderExecution({
      runId: 'preclaim-retry', provider: 'test', identity: 'provider-attempt-1',
      attempt: 1, dispatchedAt: at(1),
    });
    await expect(store.recoverAttempt({
      runId: 'preclaim-retry', recoveredAt: at(2), resultExpiresAt: at(30),
    })).resolves.toMatchObject({ phase: 'queued', attempt: 1 });
    await store.recordProviderExecution({
      runId: 'preclaim-retry', provider: 'test', identity: 'provider-attempt-2',
      attempt: 2, dispatchedAt: at(3),
    });
    await expect(store.recoverAttempt({
      runId: 'preclaim-retry', recoveredAt: at(4), resultExpiresAt: at(30),
    })).resolves.toMatchObject({
      phase: 'terminal', attempt: 2,
      outcome: { status: 'failed', failure: { code: 'JOB_EXECUTION_LOST' } },
    });
  });

  test('retains late provider cleanup custody after terminalization until exact completion', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('late-cleanup', { report: 1 }));
    const running = await store.claim({ owner: 'worker', now: at(1), leaseSeconds: 5, runId: 'late-cleanup' });
    if (!running?.lease) throw new Error('Expected a worker lease.');
    await store.terminalize({
      runId: 'late-cleanup', lease: running.lease,
      outcome: { status: 'failed', failure: { kind: 'execution', code: 'FAILED', message: 'failed', retryable: false } },
      terminalAt: at(2), resultExpiresAt: at(30),
    });
    const retained = await store.recordProviderCleanup({
      runId: 'late-cleanup', provider: 'test', identity: 'provider:late', attempt: 1, dispatchedAt: at(1),
    });
    expect(retained.providerCleanups).toEqual([
      expect.objectContaining({ provider: 'test', identity: 'provider:late', attempt: 1 }),
    ]);
    await expect(store.recoveryCandidates({ now: at(3), limit: 10 })).resolves.toEqual([
      expect.objectContaining({ reference: expect.objectContaining({ runId: 'late-cleanup' }), phase: 'terminal' }),
    ]);
    await store.completeProviderCleanup({ runId: 'late-cleanup', provider: 'test', identity: 'provider:late' });
    await expect(store.recoveryCandidates({ now: at(3), limit: 10 })).resolves.toEqual([]);
  });

  test('fences provider dispatch and same-identity adoption behind retained cleanup custody', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('cleanup-before-adoption', { report: 1 }));
    await store.recordProviderCleanup({
      runId: 'cleanup-before-adoption', provider: 'test', identity: 'provider:shared',
      attempt: 1, dispatchedAt: at(1),
    });
    const blocked = await store.beginProviderDispatch({
      runId: 'cleanup-before-adoption', provider: 'test', attempt: 1,
      owner: 'new-dispatch', startedAt: at(2), leaseSeconds: 30,
    });
    expect(blocked.providerDispatch).toBeUndefined();
    await expect(store.recordProviderExecution({
      runId: 'cleanup-before-adoption', provider: 'test', identity: 'provider:shared',
      attempt: 1, dispatchedAt: at(2),
    })).rejects.toThrow(/remains under cleanup custody/u);
    await store.completeProviderCleanup({
      runId: 'cleanup-before-adoption', provider: 'test', identity: 'provider:shared',
    });
    await expect(store.beginProviderDispatch({
      runId: 'cleanup-before-adoption', provider: 'test', attempt: 1,
      owner: 'new-dispatch', startedAt: at(3), leaseSeconds: 30,
    })).resolves.toMatchObject({ providerDispatch: { owner: 'new-dispatch' } });

    await store.admit(admissionFor('cleanup-during-dispatch', { report: 2 }));
    const inFlight = await store.beginProviderDispatch({
      runId: 'cleanup-during-dispatch', provider: 'test', attempt: 1,
      owner: 'in-flight-dispatch', startedAt: at(4), leaseSeconds: 30,
    });
    if (!inFlight.providerDispatch) throw new Error('Expected an in-flight provider dispatch lease.');
    await store.recordProviderCleanup({
      runId: 'cleanup-during-dispatch', provider: 'test', identity: 'provider:in-flight',
      attempt: 1, dispatchedAt: at(4),
    });
    await expect(store.recordProviderExecution({
      runId: 'cleanup-during-dispatch', provider: 'test', identity: 'provider:in-flight',
      attempt: 1, dispatchedAt: at(5),
      dispatch: { owner: inFlight.providerDispatch.owner, epoch: inFlight.providerDispatch.epoch },
    })).rejects.toThrow(/remains under cleanup custody/u);
    await expect(store.read('cleanup-during-dispatch')).resolves.toMatchObject({
      providerDispatch: { owner: 'in-flight-dispatch' },
      providerCleanups: [expect.objectContaining({ identity: 'provider:in-flight' })],
    });
  });

  test('keeps queued cancellation nonterminal while a durable provider dispatch is unresolved', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('dispatching', { report: 1 }));
    await store.beginProviderDispatch({
      runId: 'dispatching',
      provider: 'test',
      attempt: 1,
      owner: 'dispatch-test',
      startedAt: at(1),
      leaseSeconds: 30,
    });
    const cancelled = await store.cancel({
      runId: 'dispatching',
      requestedAt: at(2),
      reason: 'withdrawn',
      resultExpiresAt: at(30),
      awaitProviderConvergence: true,
    });
    expect(cancelled).toMatchObject({
      phase: 'queued',
      cancellation: { reason: 'withdrawn' },
      providerDispatch: { provider: 'test', attempt: 1 },
    });
    expect(cancelled.outcome).toBeUndefined();
    await expect(store.recoverCancellation({ runId: 'dispatching', recoveredAt: at(3) })).resolves.toMatchObject({
      phase: 'queued', providerDispatch: { owner: 'dispatch-test' },
    });
  });

  test('does not grant fresh provider custody after cancellation is already durable', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('cancelled-before-dispatch', { report: 1 }));
    await store.cancel({
      runId: 'cancelled-before-dispatch', requestedAt: at(1), resultExpiresAt: at(30),
      awaitProviderConvergence: true,
    });
    await expect(store.beginProviderDispatch({
      runId: 'cancelled-before-dispatch', provider: 'test', attempt: 1,
      owner: 'late-creator', startedAt: at(2), leaseSeconds: 10,
    })).resolves.toMatchObject({ phase: 'queued', cancellation: expect.any(Object) });
    expect((await store.read('cancelled-before-dispatch'))?.providerDispatch).toBeUndefined();
  });

  test('leases provider dispatch to one epoch and rejects a delayed creator after takeover', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('dispatch-fence', { report: 1 }));
    const first = await store.beginProviderDispatch({
      runId: 'dispatch-fence', provider: 'test', attempt: 1,
      owner: 'creator-a', startedAt: at(1), leaseSeconds: 5,
    });
    expect(first.providerDispatch).toMatchObject({ owner: 'creator-a', epoch: 1, expiresAt: at(6) });
    const blocked = await store.beginProviderDispatch({
      runId: 'dispatch-fence', provider: 'test', attempt: 1,
      owner: 'creator-b', startedAt: at(2), leaseSeconds: 5,
    });
    expect(blocked.providerDispatch).toMatchObject({ owner: 'creator-a', epoch: 1 });
    const takeover = await store.beginProviderDispatch({
      runId: 'dispatch-fence', provider: 'test', attempt: 1,
      owner: 'creator-b', startedAt: at(7), leaseSeconds: 5,
    });
    expect(takeover.providerDispatch).toMatchObject({ owner: 'creator-b', epoch: 2, expiresAt: at(12) });
    await expect(store.recordProviderExecution({
      runId: 'dispatch-fence', provider: 'test', identity: 'late-a', attempt: 1,
      dispatchedAt: at(8), dispatch: { owner: 'creator-a', epoch: 1 },
    })).rejects.toThrow(/stale provider dispatch completion/u);
    await expect(store.recordProviderExecution({
      runId: 'dispatch-fence', provider: 'test', identity: 'current-b', attempt: 1,
      dispatchedAt: at(8), dispatch: { owner: 'creator-b', epoch: 2 },
    })).resolves.toMatchObject({ providerExecution: { identity: 'current-b' } });
  });

  test('pages recovery candidates by stable admission identity', async () => {
    const store = createDeterministicApplicationJobStore();
    for (const runId of ['a', 'b', 'c', 'd']) {
      await store.admit(admissionFor(runId, { runId }));
    }
    const first = await store.recoveryCandidates({ now: at(1), limit: 2 });
    expect(first.map((run) => run.reference.runId)).toEqual(['a', 'b']);
    const boundary = first[1];
    if (!boundary) throw new Error('Expected a full first recovery page.');
    const second = await store.recoveryCandidates({
      now: at(1),
      limit: 2,
      after: { admittedAt: boundary.admittedAt, runId: boundary.reference.runId },
    });
    expect(second.map((run) => run.reference.runId)).toEqual(['c', 'd']);
  });

  test('purges retained payloads without erasing terminal and progress identity', async () => {
    const store = createDeterministicApplicationJobStore();
    await store.admit(admissionFor('run-1', { report: 1 }));
    const running = await store.claim({ owner: 'worker-a', now: at(1), leaseSeconds: 5 });
    const lease = running?.lease ?? { owner: 'missing', epoch: 0, expiresAt: at(0) };
    await store.recordProgress({ runId: 'run-1', lease, value: { rows: 4 }, recordedAt: at(2), expiresAt: at(4) });
    await store.recordProgress({ runId: 'run-1', lease, value: { rows: 8 }, recordedAt: at(3), expiresAt: at(5) });
    await store.terminalize({
      runId: 'run-1',
      lease,
      outcome: { status: 'succeeded', output: { uri: 'object://report' } },
      terminalAt: at(4),
      resultExpiresAt: at(6),
    });
    expect(store.facts()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'run-1:progressed:latest', kind: 'progressed' }),
      expect.objectContaining({ id: 'run-1:succeeded:1', kind: 'succeeded' }),
    ]));
    expect(store.facts().filter((fact) => fact.kind === 'progressed')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ sequence: 2, value: { rows: 8 } }) }),
    ]);
    await expect(store.purge({ now: at(7) })).resolves.toEqual({ outcomes: 1, progress: 1 });
    const retained = await store.read('run-1');
    expect(retained).toMatchObject({ phase: 'terminal', outcomeDigest: expect.stringMatching(/^sha256:/), progressDigest: expect.stringMatching(/^sha256:/) });
    expect(retained?.outcome).toBeUndefined();
    expect(retained?.progress).toBeUndefined();
  });
});
