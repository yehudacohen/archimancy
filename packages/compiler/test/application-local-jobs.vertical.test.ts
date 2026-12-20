import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, IdentityProvider, JobRuntime } from '@archimancy/archimancy';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { validateApplicationAdmissionContextV1 } from '@archimancy/core';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';
import { type } from 'arktype';
import { expect, test } from 'vitest';
import { applicationDeploymentGraphForImplementationPlan } from '../../deployment-compiler/src/implementation-plan-graph.js';
import { emitGeneratedApplicationJobs, localJobDatabaseProvider } from '../src/application-jobs/index.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';

test('local application-database Jobs emit a maintained durable worker artifact', async () => {
  const application = app('local-title-jobs');
  application.database.postgres('entries', { schema: {} });
  application.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database' }));
  application.job('entries.count-words.v1', {
    input: type({ entryId: 'string', title: 'string' }),
    output: type({ words: 'number.integer >= 0' }),
  }, { retries: 2, timeout: '30s' }, async function countWords(input) {
    return { words: input.title.trim().split(/\s+/).filter(Boolean).length };
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected the authored application graph');
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-local-jobs-'));
  try {
    const artifacts = await emitGeneratedApplicationJobs({
      graph, outDir, entrypoint: import.meta.filename, executionTarget: 'local',
    });
    expect(artifacts).toHaveLength(1);
    const artifact = artifacts[0];
    if (!artifact) throw new Error('Local durable Job artifact missing');
    expect(artifact.jobIds).toContain('job.entries.count-words.v1');
    const source = await readFile(artifact.sourcePath, 'utf8');
    expect(source).not.toContain('createDeterministicApplicationJobRuntime');
    const manifest = JSON.parse(await readFile(artifact.manifestPath, 'utf8'));
    expect(manifest.spec.worker.durableAuthority).toBe('postgres');
    expect(manifest.spec.runtime.packageManagerAtStartup).toBe(false);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('selected assembly profile preserves durable job persistence and worker limits', async () => {
  const application = app('profile-title-jobs');
  application.database.postgres('entries', { schema: {} });
  const profile = application.profile('local', selected => {
    selected.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database', maximumConcurrency: 7, resultRetentionSeconds: 1234 }));
  });
  application.job('entries.profile.v1', {
    input: type({ title: 'string' }), output: type({ words: 'number' }),
  }, {}, async function analyze(input) { return { words: input.title.length }; });
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing authored graph');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, profile.plan());
  const provider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'JobRuntime');
  if (provider?.kind !== 'provider') throw new Error('Missing selected JobRuntime provider');
  expect(provider.config?.jobRuntime).toMatchObject({ persistence: 'application-database', maximumConcurrency: 7 });
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-profile-jobs-'));
  try {
    const artifacts = await emitGeneratedApplicationJobs({ graph, outDir, entrypoint: import.meta.filename, executionTarget: 'local' });
    expect(artifacts).toHaveLength(1);
    const generated = await readFile(join(outDir, 'job-controller.generated.ts'), 'utf8');
    expect(generated).toContain('maximumConcurrency: 7');
    expect(generated).toContain('resultRetentionSeconds: 1234');
  } finally { await rm(outDir, { recursive: true, force: true }); }
});

test('generated local Jobs reject memory-only persistence', () => {
  const application = app('memory-title-jobs');
  application.database.postgres('entries', { schema: {} });
  application.provide(JobRuntime, JobRuntime.local({ persistence: 'memory' }));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected the authored graph');
  const provider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'JobRuntime');
  if (provider?.kind !== 'provider' || provider.interface !== 'JobRuntime') throw new Error('Expected JobRuntime');
  expect(() => localJobDatabaseProvider(graph, provider)).toThrow('requires application-database persistence');
});

const livePostgres = process.env.ARCHIMANCY_JOB_POSTGRES_URL;
test.skipIf(!livePostgres)('generated local worker retries, retains results across replacement, and cancels running work', async () => {
  if (!livePostgres) throw new Error('Owned PostgreSQL URL required');
  const application = app(`local-worker-${randomUUID()}`);
  application.database.postgres('entries', { schema: {} });
  const profile = application.profile('local', selected => {
    selected.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database', maximumConcurrency: 1 }));
  });
  application.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter', application: 'job-http-startup', subject: 'test-reader', audience: ['job-http-startup'],
    catalogRevision: 'v1', authorityRevision: 'v1',
  }));
  const Analyze = application.job('entries.analyze.v1', {
    input: type({ title: 'string', mode: "'retry' | 'cancel' | 'restart'" }),
    output: type({ words: 'number', attempt: 'number' }), progress: type({ running: 'boolean' }),
  }, { retries: 2, timeout: '90s' }, async function analyzeTitle(input, execution) {
    if (input.mode === 'retry' && execution.attempt === 1) throw new Error('Controlled transient attempt failure');
    await execution.progress({ running: true });
    if (input.mode === 'cancel' || (input.mode === 'restart' && execution.attempt === 1)) {
      while (!execution.signal.aborted) await new Promise(resolve => setTimeout(resolve, 20));
      execution.throwIfCancelled();
    }
    return { words: input.title.trim().split(/\s+/).filter(Boolean).length, attempt: execution.attempt };
  });
  application.http('job-api').post('analyze-title', '/analyze', {
    input: type({ title: 'string', mode: "'retry' | 'cancel' | 'restart'" }),
    output: type({ words: 'number', attempt: 'number' }),
    __generatedCalls: [Analyze], __generatedBindings: { Analyze },
  }, async ({ input }) => Analyze(input)).public();
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Expected application graph');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, profile.plan());
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-live-local-job-'));
  const secret = randomBytes(32).toString('hex');
  const codec = createSignedEnvelopeCodec({ purpose: 'archimancy.job-controller-admission/v1',
    keys: staticSignedEnvelopeKeyProvider({ current: { id: 'application-internal-operation', key: signedEnvelopeUtf8Key(secret) } }),
    validatePayload: value => validateApplicationAdmissionContextV1(value), maximumLifetimeMs: 60000,
  });
  const now = new Date().toISOString();
  const deadline = new Date(Date.now() + 120000).toISOString();
  const admission = validateApplicationAdmissionContextV1({ apiVersion: 'archimancy.admission/v1',
    principal: { id: 'test-owner', identity: { id: 'test-owner', kind: 'service', issuer: 'test', subject: 'owner' },
      kind: 'service', authenticationMethod: 'test', audience: [graph.metadata.name], trustedContextDigest: 'sha256:owner',
      catalogRevision: 'v1', authorityRevision: 'v1', admittedAt: now, expiresAt: deadline },
    authorityRevision: 'v1', trustedContext: { values: {}, digest: 'sha256:owner' },
    operation: { id: 'archimancy://jobs/entries.analyze.v1/operations/run', transport: 'framework' }, correlationId: 'test-owner', deadline,
  });
  let child: ChildProcess | undefined;
  let httpChild: ChildProcess | undefined;
  let output = '';
  let origin = '';
  const wait = async (check: () => Promise<boolean>, label: string, timeout = 15000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await check()) return;
      if (child && (child.exitCode !== null || child.signalCode !== null)) throw new Error(`Worker exited: ${output.replaceAll(secret, '[redacted]').replaceAll(livePostgres, '[database]')}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out: ${label}`);
  };
  const stop = async () => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  };
  try {
    const [artifact] = await emitGeneratedApplicationJobs({ graph, outDir, entrypoint: import.meta.filename, executionTarget: 'local' });
    if (!artifact) throw new Error('Missing worker artifact');
    const start = async () => {
      const reservation = createServer();
      reservation.listen(0, '127.0.0.1');
      await once(reservation, 'listening');
      const address = reservation.address();
      if (!address || typeof address === 'string') throw new Error('Missing test port');
      const port = address.port;
      await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
      origin = `http://127.0.0.1:${port}`;
      child = spawn('node', [artifact.sourcePath], { cwd: outDir, env: { ...process.env,
        DATABASE_URL: livePostgres, PORT: String(port), ARCHIMANCY_DEPLOYMENT_ID: 'retained-test-deployment',
        ARCHIMANCY_INTERNAL_OPERATION_SECRET: secret }, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout?.on('data', chunk => { output = (output + String(chunk)).slice(-16000); });
      child.stderr?.on('data', chunk => { output = (output + String(chunk)).slice(-16000); });
      await wait(async () => { try { return (await fetch(origin + '/readyz')).ok; } catch { return false; } }, 'worker readiness');
    };
    const invoke = async (body: Record<string, unknown>, key?: string, caller = admission, expectedStatus = 200) => {
      const response = await fetch(origin + '/v1/jobs', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ apiVersion: 'archimancy.jobControllerRequest/v1alpha1', ...body,
          invocation: { admissionEnvelope: await codec.sign(caller, { expiresInMs: 60000 }), ...(key ? { idempotencyKey: key } : {}) } }),
        signal: AbortSignal.timeout(10000) });
      expect(response.status).toBe(expectedStatus);
      const payload = await response.json();
      return expectedStatus === 200 ? payload.result : payload;
    };
    await start();
    const [httpArtifact] = await emitGeneratedApplicationHttpServers({ graph, outDir: join(outDir, 'http'), entrypoint: import.meta.filename, executionTarget: 'local' });
    if (!httpArtifact) throw new Error('Missing HTTP artifact');
    const reservation = createServer();
    reservation.listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const address = reservation.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    const httpOrigin = `http://127.0.0.1:${address.port}`;
    let httpOutput = '';
    httpChild = spawn('node', [httpArtifact.sourcePath], { cwd: outDir, env: { ...process.env,
      ARCHIMANCY_DATABASE_ENTRIES_URL: livePostgres, ARCHIMANCY_JOB_DATABASE_URL: livePostgres,
      ARCHIMANCY_HTTP_PORT: String(address.port),
      ARCHIMANCY_INTERNAL_OPERATION_SECRET: secret, ARCHIMANCY_HTTP_CONTEXT_SECRET: secret,
      [applicationRuntimeEndpointEnvironmentName(artifact.providerId)]: origin,
    }, stdio: ['ignore', 'pipe', 'pipe'] });
    const captureHttp = (chunk: unknown) => { httpOutput = (httpOutput + String(chunk)).slice(-16000); };
    httpChild.stdout?.on('data', captureHttp);
    httpChild.stderr?.on('data', captureHttp);
    await wait(async () => {
      if (httpChild && (httpChild.exitCode !== null || httpChild.signalCode !== null)) {
        throw new Error(`HTTP worker exited: ${httpOutput.replaceAll(secret, '[redacted]').replaceAll(livePostgres, '[database]')}`);
      }
      try { return (await fetch(`${httpOrigin}/readyz`)).ok; } catch { return false; }
    }, 'HTTP job route initialization');
    expect((await fetch(`${httpOrigin}/healthz`)).status).toBe(200);
    // Keep the HTTP process alive through the worker campaign: handles must bind
    // at startup without capturing a caller outside an admitted request.
    const body = { action: 'start', job: 'entries.analyze.v1', input: { title: 'Two words', mode: 'retry' } };
    const reference = await invoke(body, 'first');
    let outcome: unknown;
    await wait(async () => { const observed = await invoke({ action: 'outcome', reference }); outcome = observed; return observed.status === 'terminal'; }, 'retry terminal outcome');
    expect(outcome).toEqual({ status: 'terminal', outcome: { status: 'succeeded', output: { words: 2, attempt: 2 } } });
    await stop();
    await start();
    expect(await invoke(body, 'first')).toEqual(reference);
    expect(await invoke({ action: 'outcome', reference })).toEqual(outcome);
    for (const rotation of ['context', 'authority', 'both']) {
      const digest = rotation === 'authority' ? admission.trustedContext.digest : 'sha256:rotated';
      const revision = rotation === 'context' ? admission.authorityRevision : 'authority-v2';
      const rotated = validateApplicationAdmissionContextV1({ ...admission,
        principal: { ...admission.principal, trustedContextDigest: digest, authorityRevision: revision },
        trustedContext: { ...admission.trustedContext, digest }, authorityRevision: revision });
      expect(await invoke(body, 'first', rotated, 409)).toEqual({ error: 'JOB_IDEMPOTENCY_CONFLICT' });
      expect(await invoke({ action: 'outcome', reference }, undefined, rotated, 403)).toEqual({ error: 'run_access_denied' });
      expect(await invoke(body, 'first')).toEqual(reference);
      expect(await invoke({ action: 'outcome', reference })).toEqual(outcome);
    }
    const interrupted = await invoke({ ...body, input: { title: 'Restart work', mode: 'restart' } }, 'restart');
    await wait(async () => Boolean((await invoke({ action: 'progress', reference: interrupted }))?.value.running), 'first attempt running');
    await stop();
    await start();
    let recovered: unknown;
    await wait(async () => { const observed = await invoke({ action: 'outcome', reference: interrupted }); recovered = observed; return observed.status === 'terminal'; }, 'expired lease reclaimed by replacement', 45000);
    expect(recovered).toEqual({ status: 'terminal', outcome: { status: 'succeeded', output: { words: 2, attempt: 2 } } });
    expect(await invoke({ ...body, input: { title: 'Restart work', mode: 'restart' } }, 'restart')).toEqual(interrupted);
    const cancellable = await invoke({ ...body, input: { title: 'Cancel work', mode: 'cancel' } }, 'cancel');
    await wait(async () => Boolean((await invoke({ action: 'progress', reference: cancellable }))?.value.running), 'running progress');
    expect(await invoke({ action: 'cancel', reference: cancellable })).toMatchObject({ status: 'requested' });
    await wait(async () => (await invoke({ action: 'outcome', reference: cancellable })).status === 'terminal', 'cancel terminal outcome');
    expect(await invoke({ action: 'outcome', reference: cancellable })).toMatchObject({ status: 'terminal', outcome: { status: 'cancelled' } });
    expect(httpChild.exitCode).toBeNull();
    expect(httpChild.signalCode).toBeNull();
    expect((await fetch(`${httpOrigin}/healthz`)).status).toBe(200);
  } finally {
    if (httpChild && httpChild.exitCode === null && httpChild.signalCode === null) {
      const exited = once(httpChild, 'exit');
      httpChild.kill('SIGKILL');
      await exited;
    }
    await stop();
    await rm(outDir, { recursive: true, force: true });
  }
}, 60000);
