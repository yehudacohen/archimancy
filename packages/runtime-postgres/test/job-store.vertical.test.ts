// typecast-file-boundary: Job-store tests inspect intentionally partial PostgreSQL records after schema and fence validation.
import { readFile } from 'node:fs/promises';
import { type } from 'arktype';
import postgres from 'postgres';
import { afterAll, describe, expect, test } from 'vitest';
import { createApplicationJobBinding } from '../../archimancy/src/application-finite-jobs.js';
import { createApplicationJobProviderRecoveryLoop, createDurableApplicationJobRuntime } from '../../archimancy/src/application-job-durable-runtime.js';
import { type ApplicationJobStoreAdmission, type ApplicationJobStoredRun, applicationJobHistoricalScope } from '../../archimancy/src/application-job-store.js';
import { inspectApplicationJobRuntimeConformance } from '../../testing/src/job-runtime-conformance.js';
import { createPostgresApplicationJobStore } from '../src/job-store.js';

const databaseUrl = process.env.ARCHIMANCY_JOB_POSTGRES_URL;
const live = databaseUrl ? describe : describe.skip;

live('PostgreSQL finite Job store', () => {
  const applicationId = `job-live-${crypto.randomUUID()}`;
  const stores: { close(): Promise<void> }[] = [];
  const runtimes: { close(): Promise<void> }[] = [];

  afterAll(async () => {
    await Promise.all(runtimes.map((runtime) => runtime.close()));
    await Promise.all(stores.map((store) => store.close()));
    if (!databaseUrl) return;
    const sql = postgres(databaseUrl, { max: 1 });
    try {
      await sql`DELETE FROM archimancy_public_stream_events WHERE envelope->'authority'->>'applicationId' = ${applicationId}`;
      await sql`DELETE FROM archimancy_job_runs WHERE application_id = ${applicationId}`;
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  test('keeps a retained job private when another principal reuses its context and key', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const store = createPostgresApplicationJobStore({ databaseUrl, applicationId, deploymentId: 'owner-replay' });
    stores.push(store);
    const runtime = createDurableApplicationJobRuntime({ store, pollIntervalMs: 10 });
    runtimes.push(runtime);
    let effects = 0;
    const job = createApplicationJobBinding({ id: 'entries.owner-replay.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) }, options: {},
      handler: async (input: { value: number }) => { effects += 1; return input; },
    }, runtime);
    const original = await job.start({ value: 9 }, { idempotencyKey: 'retained-key' });
    await expect(original.result()).resolves.toEqual({ value: 9 });
    const retained = await store.read(original.reference.runId);
    if (!retained || retained.admission.principal.kind === 'execution') throw new Error('Expected original local service admission');
    const foreign = { ...retained.admission, principal: { ...retained.admission.principal,
      id: 'foreign-job-caller', identity: { ...retained.admission.principal.identity, id: 'foreign-identity', subject: 'foreign' } } };
    await expect(job.start({ value: 9 }, { idempotencyKey: 'retained-key', admission: foreign }))
      .rejects.toMatchObject({ code: 'JOB_IDEMPOTENCY_CONFLICT' });
    const replay = await job.start({ value: 9 }, { idempotencyKey: 'retained-key', admission: retained.admission });
    expect(replay.reference).toEqual(original.reference);
    expect(effects).toBe(1);
    expect((await store.read(original.reference.runId))?.inputDigest).toBe(retained.inputDigest);
  });

  test.each(['context', 'authority', 'both'].flatMap(rotation => [false, true].map(legacy => ({ rotation, legacy }))))(
    'preserves retained intent across $rotation rotation (legacy=$legacy)', async ({ rotation, legacy }) => {
      if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
      const deploymentId = `rotation-${rotation}-${legacy}`;
      const store = createPostgresApplicationJobStore({ databaseUrl, applicationId, deploymentId });
      const peer = createPostgresApplicationJobStore({ databaseUrl, applicationId, deploymentId });
      stores.push(store, peer);
      const runtime = createDurableApplicationJobRuntime({ store, application: applicationId, deployment: deploymentId, pollIntervalMs: 5 });
      const peerRuntime = createDurableApplicationJobRuntime({ store: peer, application: applicationId, deployment: deploymentId, pollIntervalMs: 5 });
      runtimes.push(runtime, peerRuntime);
      let effects = 0;
      const definition = { id: 'entries.rotation.v1',
        contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) }, options: {},
        handler: async (input: { value: number }) => { effects += 1; return input; },
      };
      const job = createApplicationJobBinding(definition, runtime);
      const peerJob = createApplicationJobBinding(definition, peerRuntime);
      const original = await job.start({ value: 9 }, { idempotencyKey: 'retained-key' });
      await expect(original.result()).resolves.toEqual({ value: 9 });
      const retained = await store.read(original.reference.runId);
      if (!retained) throw new Error('Missing retained run');
      expect(retained.intentKey).toBeTruthy();
      const sql = postgres(databaseUrl, { max: 1 });
      try {
        if (legacy) {
          // Simulate the pre-upgrade row shape without altering its scope or result.
          await sql`UPDATE archimancy_job_runs SET intent_key = NULL
            WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}`;
        }
        const paginated = legacy && rotation === 'both';
        if (paginated) {
          await sql`INSERT INTO archimancy_job_runs (
            application_id, deployment_id, run_id, job_id, admitted_at, input, input_digest,
            admission, events, phase, attempt, maximum_attempts, available_at, idempotency_scope,
            outcome, outcome_digest, terminal_at, result_expires_at
          ) SELECT application_id, deployment_id, '!legacy-' || n, job_id, admitted_at, input, input_digest,
            admission, events, 'terminal', attempt, maximum_attempts, available_at, 'unrelated-legacy-' || n,
            outcome, outcome_digest, terminal_at, result_expires_at
            FROM archimancy_job_runs CROSS JOIN generate_series(1, 501) n
            WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}
              AND run_id = ${original.reference.runId}`;
        }
        const digest = rotation === 'authority' ? retained.admission.trustedContext.digest : 'sha256:rotated';
        const revision = rotation === 'context' ? retained.admission.authorityRevision : 'authority-v2';
        const rotated = { ...retained.admission,
          principal: { ...retained.admission.principal, trustedContextDigest: digest, authorityRevision: revision },
          trustedContext: { ...retained.admission.trustedContext, digest }, authorityRevision: revision };
        // Check legacy reconstruction before a same-scope replay can backfill it.
        await expect(peerJob.start({ value: 9 }, { admission: rotated, idempotencyKey: 'retained-key' }))
          .rejects.toMatchObject({ code: 'JOB_IDEMPOTENCY_CONFLICT' });
        const [replay, conflicting] = await Promise.allSettled([
          job.start({ value: 9 }, { admission: retained.admission, idempotencyKey: 'retained-key' }),
          peerJob.start({ value: 9 }, { admission: rotated, idempotencyKey: 'retained-key' }),
        ]);
        expect(replay.status).toBe('fulfilled');
        if (replay.status === 'fulfilled') expect(replay.value.reference).toEqual(original.reference);
        expect(conflicting).toMatchObject({ status: 'rejected', reason: { code: 'JOB_IDEMPOTENCY_CONFLICT' } });
        await expect(job.start({ value: 10 }, { admission: retained.admission, idempotencyKey: 'retained-key' }))
          .rejects.toMatchObject({ code: 'JOB_IDEMPOTENCY_CONFLICT' });
        const after = await store.read(original.reference.runId);
        expect(after?.idempotencyScope).toBe(retained.idempotencyScope);
        expect(after?.outcomeDigest).toBe(retained.outcomeDigest);
        expect(after?.intentKey).toBe(retained.intentKey);
        expect(effects).toBe(1);
        const rows = await sql`SELECT run_id FROM archimancy_job_runs
          WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}`;
        expect(rows).toHaveLength(paginated ? 502 : 1);
        if (paginated) {
          // Reconstruct an upgrade where two old scoped runs already represent
          // one intent. Neither can be silently selected as the canonical run.
          await sql`UPDATE archimancy_job_runs SET intent_key = NULL
            WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}`;
          const historical: ApplicationJobStoreAdmission = {
            reference: { ...original.reference, runId: 'historical-duplicate' }, input: { value: 9 },
            admission: rotated, maximumAttempts: 1, availableAt: new Date(Date.now() + 86_400_000).toISOString(),
            idempotencyIdentity: { application: applicationId, deployment: deploymentId, key: 'retained-key' },
          };
          const oldScope = applicationJobHistoricalScope(historical, rotated);
          if (!oldScope) throw new Error('Missing historical scope');
          const { idempotencyIdentity: _basis, ...oldWriterAdmission } = historical;
          await expect(store.admit({ ...oldWriterAdmission, idempotencyScope: oldScope }))
            .resolves.toMatchObject({ status: 'admitted' });
          await expect(job.start({ value: 9 }, { admission: retained.admission, idempotencyKey: 'retained-key' }))
            .rejects.toMatchObject({ code: 'JOB_IDEMPOTENCY_CONFLICT' });
          const ambiguous = await store.read(original.reference.runId);
          expect(ambiguous?.intentKey).toBeUndefined();
          expect(ambiguous?.outcomeDigest).toBe(retained.outcomeDigest);
          expect(await store.read('historical-duplicate')).toBeDefined();
          expect(effects).toBe(1);
        }
        // Neither scope has reserved this second logical key yet. Exactly one
        // independently connected runtime may admit it; the other must conflict.
        const competing = await Promise.allSettled([
          job.start({ value: 11 }, { admission: retained.admission, idempotencyKey: 'new-intent' }),
          peerJob.start({ value: 11 }, { admission: rotated, idempotencyKey: 'new-intent' }),
        ]);
        expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        expect(competing.filter(result => result.status === 'rejected')).toEqual([
          expect.objectContaining({ reason: expect.objectContaining({ code: 'JOB_IDEMPOTENCY_CONFLICT' }) }),
        ]);
        for (const result of competing) if (result.status === 'fulfilled') {
          await expect(result.value.result()).resolves.toEqual({ value: 11 });
        }
        expect(effects).toBe(2);
      } finally { await sql.end({ timeout: 5 }); }
    }, 15_000,
  );

  test.each(['fresh', 'legacy'])('serializes concurrent %s schema initialization and preserves retained rows', async mode => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const deploymentId = `schema-${mode}`;
    const seedStore = createPostgresApplicationJobStore({ databaseUrl, applicationId, deploymentId });
    stores.push(seedStore);
    const seedRuntime = createDurableApplicationJobRuntime({ store: seedStore, executeWorkers: false });
    runtimes.push(seedRuntime);
    const job = createApplicationJobBinding({ id: 'schema.retained.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: {}, handler: async (input: { value: number }) => input,
    }, seedRuntime);
    const retained = await job.start({ value: 9 }, { idempotencyKey: 'retained' });
    const schema = `job_upgrade_${crypto.randomUUID().replaceAll('-', '')}`;
    const admin = postgres(databaseUrl, { max: 1 });
    const scopedUrl = new URL(databaseUrl);
    scopedUrl.searchParams.set('search_path', schema);
    const scoped = postgres(scopedUrl.toString(), { max: 1 });
    const clients: ReturnType<typeof createPostgresApplicationJobStore>[] = [];
    try {
      await admin`CREATE SCHEMA ${admin(schema)}`;
      let before: unknown;
      let legacyColumns: string[] = [];
      if (mode === 'legacy') {
        await scoped.unsafe(await readFile(new URL('./fixtures/job-store-pre-intent.sql', import.meta.url), 'utf8'));
        const columns = await scoped<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns
          WHERE table_schema = ${schema} AND table_name = 'archimancy_job_runs' ORDER BY ordinal_position`;
        const names = columns.map(row => row.column_name);
        legacyColumns = names;
        expect(names).not.toContain('intent_key');
        await scoped`INSERT INTO archimancy_job_runs (${scoped(names)})
          SELECT ${scoped(names)} FROM public.archimancy_job_runs
          WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}`;
        before = await scoped`SELECT to_jsonb(r) AS retained FROM archimancy_job_runs r`;
        expect(before).toHaveLength(1);
      }
      for (let index = 0; index < 6; index += 1) {
        clients.push(createPostgresApplicationJobStore({ databaseUrl: scopedUrl.toString(), applicationId, deploymentId }));
      }
      const results = await Promise.all(clients.map(client => client.read(retained.reference.runId)));
      if (mode === 'legacy') {
        expect(results.every(run => run?.reference.runId === retained.reference.runId)).toBe(true);
        // Initialization only adds columns: every retained value of the legacy columns is unchanged.
        const current = await scoped<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns
          WHERE table_schema = ${schema} AND table_name = 'archimancy_job_runs'`;
        const added = current.map(row => row.column_name).filter(name => !legacyColumns.includes(name));
        const after = await scoped`SELECT to_jsonb(r) - ${added}::text[] AS retained FROM archimancy_job_runs r`;
        expect(after).toEqual(before);
      } else expect(results.every(run => run === undefined)).toBe(true);
      const columns = await scoped`SELECT column_name FROM information_schema.columns
        WHERE table_schema = ${schema} AND table_name = 'archimancy_job_runs' AND column_name = 'intent_key'`;
      expect(columns).toHaveLength(1);
    } finally {
      await Promise.allSettled(clients.map(client => client.close()));
      await scoped.end({ timeout: 5 });
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`;
      await admin.end({ timeout: 5 });
    }
  }, 15_000);

  test('passes the same provider-neutral runtime contract against transactional storage', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    let sequence = 0;
    const report = await inspectApplicationJobRuntimeConformance({
      name: 'postgres-job-store',
      createRuntime({ maximumConcurrency }) {
        sequence += 1;
        const store = createPostgresApplicationJobStore({
          databaseUrl,
          applicationId,
          deploymentId: `contract-${sequence}`,
        });
        stores.push(store);
        const runtime = createDurableApplicationJobRuntime({
          store,
          maximumConcurrency,
          leaseSeconds: 1,
          pollIntervalMs: 10,
        });
        runtimes.push(runtime);
        return runtime;
      },
    });
    expect(report.ok, report.checks.filter((check) => !check.passed).map((check) => check.message).join('\n')).toBe(true);
    const sql = postgres(databaseUrl, { max: 1 });
    try {
      const facts = await sql<{ readonly contract_name: string; readonly payload: object }[]>`
        SELECT contract_name, payload
        FROM archimancy_public_stream_events
        WHERE envelope->'authority'->>'applicationId' = ${applicationId}
        ORDER BY sequence
      `;
      expect(facts).toEqual(expect.arrayContaining([
        expect.objectContaining({ contract_name: expect.stringMatching(/\.started$/u) }),
        expect.objectContaining({ contract_name: expect.stringMatching(/\.(?:succeeded|failed|cancelled|timedOut)$/u) }),
      ]));
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, 30_000);

  test('fences and cleans a late provider receipt after transactional cancellation recovery', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const store = createPostgresApplicationJobStore({ databaseUrl, applicationId, deploymentId: 'dispatch-fence' });
    stores.push(store);
    let releaseInitial!: () => void;
    const initialBlocked = new Promise<void>((resolve) => { releaseInitial = resolve; });
    const live = new Set<string>();
    let dispatches = 0;
    let lateCleanupFailures = 1;
    let currentTime = Date.now();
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
        throw new Error('temporary transactional late cleanup failure');
      }
      if (identity) live.delete(identity);
    };
    const controller = createDurableApplicationJobRuntime({
      store, provider: 'test', executeWorkers: false, leaseSeconds: 1,
      now: () => new Date(currentTime), dispatch, cancelDispatch: cancel,
    });
    runtimes.push(controller);
    const job = createApplicationJobBinding({
      id: 'postgres.dispatch-fence.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: {}, handler: async (input: { value: number }) => input,
    }, controller);
    const starting = job.start({ value: 1 });
    await expect.poll(async () => (await store.recoveryCandidates({
      now: new Date(currentTime).toISOString(), limit: 10,
    })).length).toBe(1);
    const [admitted] = await store.recoveryCandidates({ now: new Date(currentTime).toISOString(), limit: 10 });
    if (!admitted) throw new Error('Expected the admitted transactional run.');
    await store.cancel({
      runId: admitted.reference.runId,
      requestedAt: new Date(currentTime).toISOString(),
      reason: 'withdrawn during create',
      resultExpiresAt: new Date(currentTime + 60_000).toISOString(),
      awaitProviderConvergence: true,
    });
    await expect(store.recoverCancellation({
      runId: admitted.reference.runId,
      recoveredAt: new Date(currentTime).toISOString(),
    })).resolves.toMatchObject({ phase: 'queued', providerDispatch: expect.any(Object) });
    currentTime += 2_000;
    const recovery = createApplicationJobProviderRecoveryLoop({
      provider: 'test', store, pollIntervalMs: 5, now: () => new Date(currentTime),
      adapter: {
        dispatch, cancel,
        async observe(run) {
          const identity = run.providerExecution?.identity;
          return identity && live.has(identity) ? { state: 'active', identity } : { state: 'absent' };
        },
      },
    });
    runtimes.push(recovery);
    await expect.poll(async () => (await store.read(admitted.reference.runId))?.phase).toBe('terminal');
    releaseInitial();
    await expect(starting).rejects.toThrow(/temporary transactional late cleanup failure/u);
    await expect.poll(async () => ({
      live: live.size,
      cleanups: (await store.read(admitted.reference.runId))?.providerCleanups?.length ?? 0,
    })).toEqual({ live: 0, cleanups: 0 });
    await expect(store.read(admitted.reference.runId)).resolves.toMatchObject({
      outcome: { status: 'cancelled', reason: 'withdrawn during create' },
    });
    expect(dispatches).toBe(2);
  }, 20_000);

  test('transactionally fences same-identity adoption behind retained provider cleanup', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const store = createPostgresApplicationJobStore({
      databaseUrl, applicationId, deploymentId: 'cleanup-before-adoption',
    });
    stores.push(store);
    const runtime = createDurableApplicationJobRuntime({
      store, executeWorkers: false, pollIntervalMs: 5,
    });
    runtimes.push(runtime);
    const job = createApplicationJobBinding({
      id: 'postgres.cleanup-before-adoption.v1',
      contract: { input: type({ value: 'number' }), output: type({ value: 'number' }) },
      options: {}, handler: async (input: { value: number }) => input,
    }, runtime);
    const run = await job.start({ value: 1 });
    await store.recordProviderCleanup({
      runId: run.reference.runId, provider: 'test', identity: 'provider:shared',
      attempt: 1, dispatchedAt: run.reference.admittedAt,
    });
    const blocked = await store.beginProviderDispatch({
      runId: run.reference.runId, provider: 'test', attempt: 1,
      owner: 'new-dispatch', startedAt: new Date().toISOString(), leaseSeconds: 30,
    });
    expect(blocked.providerDispatch).toBeUndefined();
    await expect(store.recordProviderExecution({
      runId: run.reference.runId, provider: 'test', identity: 'provider:shared',
      attempt: 1, dispatchedAt: new Date().toISOString(),
    })).rejects.toThrow(/remains under cleanup custody/u);
    await store.completeProviderCleanup({
      runId: run.reference.runId, provider: 'test', identity: 'provider:shared',
    });
    await expect(store.beginProviderDispatch({
      runId: run.reference.runId, provider: 'test', attempt: 1,
      owner: 'new-dispatch', startedAt: new Date().toISOString(), leaseSeconds: 30,
    })).resolves.toMatchObject({ providerDispatch: { owner: 'new-dispatch' } });

    const second = await job.start({ value: 2 });
    const inFlight = await store.beginProviderDispatch({
      runId: second.reference.runId, provider: 'test', attempt: 1,
      owner: 'in-flight-dispatch', startedAt: new Date().toISOString(), leaseSeconds: 30,
    });
    if (!inFlight.providerDispatch) throw new Error('Expected a transactional provider dispatch lease.');
    await store.recordProviderCleanup({
      runId: second.reference.runId, provider: 'test', identity: 'provider:in-flight',
      attempt: 1, dispatchedAt: second.reference.admittedAt,
    });
    await expect(store.recordProviderExecution({
      runId: second.reference.runId, provider: 'test', identity: 'provider:in-flight',
      attempt: 1, dispatchedAt: new Date().toISOString(),
      dispatch: { owner: inFlight.providerDispatch.owner, epoch: inFlight.providerDispatch.epoch },
    })).rejects.toThrow(/remains under cleanup custody/u);
    await expect(store.read(second.reference.runId)).resolves.toMatchObject({
      providerDispatch: { owner: 'in-flight-dispatch' },
      providerCleanups: [expect.objectContaining({ identity: 'provider:in-flight' })],
    });
  }, 20_000);

  test('serializes concurrent idempotent admission across independent runtime processes', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const deploymentId = 'concurrent-admission';
    const leftStore = createPostgresApplicationJobStore({ databaseUrl, applicationId, deploymentId });
    const rightStore = createPostgresApplicationJobStore({ databaseUrl, applicationId, deploymentId });
    stores.push(leftStore, rightStore);
    const leftRuntime = createDurableApplicationJobRuntime({ store: leftStore, workerId: 'left', pollIntervalMs: 5 });
    const rightRuntime = createDurableApplicationJobRuntime({ store: rightStore, workerId: 'right', pollIntervalMs: 5 });
    runtimes.push(leftRuntime, rightRuntime);
    let executions = 0;
    const definition = {
      id: 'reports.concurrent.v1',
      contract: { input: type({ report: 'string' }), output: type({ accepted: 'boolean' }) },
      options: { idempotencyKey: (input: { readonly report: string }) => input.report },
      handler: () => {
        executions += 1;
        return { accepted: true };
      },
    };
    const left = createApplicationJobBinding(definition, leftRuntime);
    const right = createApplicationJobBinding(definition, rightRuntime);
    const [first, duplicate] = await Promise.all([
      left.start({ report: 'monthly' }),
      right.start({ report: 'monthly' }),
    ]);
    expect(duplicate.reference).toEqual(first.reference);
    await expect(first.result()).resolves.toEqual({ accepted: true });
    await expect(duplicate.result()).resolves.toEqual({ accepted: true });
    expect(executions).toBe(1);
  }, 15_000);

  test('does not let an exact-run worker claim a Job definition it does not contain', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const store = createPostgresApplicationJobStore({ databaseUrl, applicationId, deploymentId: 'exact-worker' });
    stores.push(store);
    await store.admit({
      reference: {
        protocol: 'archimancy.jobRuntime/v1alpha1',
        job: 'reports.export.v1',
        runId: 'exact-run',
        admittedAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
      },
      input: { report: 'monthly' },
      admission: {
        apiVersion: 'archimancy.admission/v1',
        principal: {
          id: 'principal:test:postgres-job',
          identity: { id: 'identity:test:postgres-job', kind: 'service', issuer: 'archimancy://test', subject: 'postgres-job' },
          kind: 'service',
          authenticationMethod: 'test',
          audience: ['archimancy://jobs/reports.export.v1/operations/run'],
          trustedContextDigest: 'sha256:postgres-job',
          catalogRevision: 'catalog-v1',
          authorityRevision: 'authority-v1',
          admittedAt: '2026-01-01T00:00:00.000Z',
          expiresAt: '2026-01-01T00:01:00.000Z',
        },
        authorityRevision: 'authority-v1',
        trustedContext: { values: {}, digest: 'sha256:postgres-job' },
        operation: { id: 'archimancy://jobs/reports.export.v1/operations/run', transport: 'framework' },
        correlationId: 'postgres-job',
        deadline: '2026-01-01T00:01:00.000Z',
      },
      maximumAttempts: 1,
      availableAt: '2026-01-01T00:00:00.000Z',
    });
    await expect(store.claim({
      owner: 'wrong-worker',
      now: '2026-01-01T00:00:01.000Z',
      leaseSeconds: 5,
      runId: 'exact-run',
      jobs: ['another.job.v1'],
    })).resolves.toBeUndefined();
    await expect(store.claim({
      owner: 'right-worker',
      now: '2026-01-01T00:00:01.000Z',
      leaseSeconds: 5,
      runId: 'exact-run',
      jobs: ['reports.export.v1'],
    })).resolves.toMatchObject({ reference: { runId: 'exact-run' }, lease: { owner: 'right-worker' } });
  });

  test('scopes public lifecycle-fact identity across deployments sharing a run ID', async () => {
    if (!databaseUrl) throw new Error('ARCHIMANCY_JOB_POSTGRES_URL is required.');
    const left = createPostgresApplicationJobStore({
      databaseUrl,
      applicationId,
      deploymentId: 'fact-scope-left',
    });
    const right = createPostgresApplicationJobStore({
      databaseUrl,
      applicationId,
      deploymentId: 'fact-scope-right',
    });
    stores.push(left, right);
    const admittedAt = '2026-01-01T00:00:00.000Z';
    const admission = {
      reference: {
        protocol: 'archimancy.jobRuntime/v1alpha1' as const,
        job: 'reports.scoped.v1',
        runId: 'shared-run-id',
        admittedAt,
      },
      input: { report: 'monthly' },
      admission: {
        apiVersion: 'archimancy.admission/v1' as const,
        principal: {
          id: 'principal:test:postgres-job-scope',
          identity: {
            id: 'identity:test:postgres-job-scope',
            // typecast: preserve the service discriminator in the admitted identity fixture.
            kind: 'service' as const,
            issuer: 'archimancy://test',
            subject: 'postgres-job-scope',
          },
          // typecast: preserve the principal-kind discriminator for the admission fixture.
          kind: 'service' as const,
          authenticationMethod: 'test',
          audience: ['archimancy://jobs/reports.scoped.v1/operations/run'],
          trustedContextDigest: 'sha256:postgres-job-scope',
          catalogRevision: 'catalog-v1',
          authorityRevision: 'authority-v1',
          admittedAt,
          expiresAt: '2026-01-01T00:01:00.000Z',
        },
        authorityRevision: 'authority-v1',
        trustedContext: { values: {}, digest: 'sha256:postgres-job-scope' },
        operation: {
          id: 'archimancy://jobs/reports.scoped.v1/operations/run',
          transport: 'framework' as const,
        },
        correlationId: 'postgres-job-scope',
      },
      maximumAttempts: 1,
      availableAt: admittedAt,
    };
    await left.admit(admission);
    await right.admit(admission);
    await left.claim({ owner: 'left', now: admittedAt, leaseSeconds: 5 });
    await right.claim({ owner: 'right', now: admittedAt, leaseSeconds: 5 });

    const sql = postgres(databaseUrl, { max: 1 });
    try {
      const facts = await sql<{ readonly id: string; readonly deployment_id: string }[]>`
        SELECT id, envelope->'authority'->>'deploymentId' AS deployment_id
        FROM archimancy_public_stream_events
        WHERE envelope->'authority'->>'applicationId' = ${applicationId}
          AND payload->'run'->>'runId' = 'shared-run-id'
        ORDER BY deployment_id
      `;
      expect(facts).toHaveLength(2);
      expect(new Set(facts.map((fact) => fact.id)).size).toBe(2);
      expect(facts.map((fact) => fact.deployment_id)).toEqual([
        'fact-scope-left',
        'fact-scope-right',
      ]);
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
});
