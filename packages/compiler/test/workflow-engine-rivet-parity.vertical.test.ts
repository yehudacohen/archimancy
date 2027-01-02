import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationDurableError } from '@archimancy/archimancy/workflow-runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRivetWorkflowRuntime } from '../../runtime-rivet/src/workflow-runtime.js';
import { type LocalRivetEngine, startLocalRivetEngine } from '../../runtime-rivet/test/local-rivet-engine.js';
import { emitGeneratedApplicationManagedModels } from '../src/application-managed-models/index.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationReactive, streamProcessorWorkflowContract } from '../src/application-reactive/index.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { emitWorkflowWorker, workflowWorkerCredentialProjections } from '../src/application-workflows/emitter.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

function neutralWorkflowAppSource(engineKind: 'rivet' | 'hatchet'): string {
  const providerSetup = engineKind === 'rivet'
    ? `  const actors = ActorRuntime.rivet({
    endpoint: 'http://rivet-engine.neutral-ns.svc:6420',
    namespace: 'neutral-ns',
    pool: 'actors',
    token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-rivet-token' }, key: 'token' },
  });
  profile.provide(ActorRuntime, actors);
  profile.provide(EventLog, EventLog.rivet({ actorRuntime: actors, stream: 'NEUTRAL_EVENTS' }));
  profile.provide(WorkflowEngine, WorkflowEngine.rivet({
    actorRuntime: actors,
    pool: 'workflows',
    namespace: 'neutral-ns',
  }));
  profile.provide(WorkflowGateway, WorkflowGateway.kubernetes());`
    : `  profile.provide(EventLog, EventLog.jetStream({ namespace: 'neutral-ns' }));
  profile.provide(WorkflowEngine, WorkflowEngine.hatchet({
    namespace: 'neutral-ns',
  }));
  profile.provide(WorkflowGateway, WorkflowGateway.local());`;

  return `import {
  ActorRuntime,
  app,
  Database,
  event,
  EventLog,
  ManagedModelStore,
  OperatorRuntime,
  Scheduler,
  TransactionalDatabase,
  type,
  WorkflowEngine,
  WorkflowGateway,
} from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

const items = pgTable('neutral_items', {
  id: text('id').primaryKey(),
  state: text('state').notNull(),
});

const application = app('neutral-wf-${engineKind}', { namespace: 'neutral-ns' });
const DatabaseBinding = application.database.postgres('primary', {
  schema: { items },
});

const computeWorkflow = application.workflow(
  'neutral.compute.v1',
  {
    input: type({ value: 'number', 'reject?': 'boolean' }),
    output: type({ doubled: 'number', attempt: 'number' }),
    errors: {
      REJECTED: type({ reason: 'string' }),
    },
  },
  { retries: 2 },
  async (input, ctx) => {
    if (input.reject) {
      return ctx.fail('REJECTED', { reason: 'policy-denied' });
    }
    return { doubled: input.value * 2, attempt: ctx.attempt };
  },
);

const flakyWorkflow = application.workflow(
  'neutral.flaky.v1',
  {
    input: type({ marker: 'string' }),
    output: type({ recovered: 'boolean', attempt: 'number' }),
  },
  { retries: 2 },
  async (_input, ctx) => {
    if (ctx.attempt < 2) {
      throw new Error('transient-worker-blip');
    }
    return { recovered: true, attempt: ctx.attempt };
  },
);

const slowWorkflow = application.workflow(
  'neutral.slow.v1',
  {
    input: type({ marker: 'string' }),
    output: type({ attempt: 'number' }),
  },
  { retries: 1, executionTimeoutSeconds: 1, retryBackoff: { factor: 1, maxSeconds: 1 } },
  async (_input, ctx) => {
    if (ctx.attempt < 2) await new Promise((resolve) => setTimeout(resolve, 3_000));
    return { attempt: ctx.attempt };
  },
);

// A single-step workflow (a task-boundary option) that continues as new from inside its step.
const countdownWorkflow = application.workflow(
  'neutral.countdown.v1',
  {
    input: type({ remaining: 'number' }),
    output: type({ remaining: 'number' }),
  },
  { retries: 1 },
  async (input, ctx) => {
    if (input.remaining > 0) ctx.continueAsNew({ remaining: input.remaining - 1 });
    return { remaining: input.remaining };
  },
);

const childWorkflow = application.workflow(
  'neutral.child.v1',
  {
    input: type({ base: 'number' }),
    output: type({ result: 'number' }),
  },
  async (input) => {
    const computed = await computeWorkflow({ value: input.base });
    return { result: computed.doubled + 1 };
  },
);

const parentWorkflow = application.workflow(
  'neutral.parent.v1',
  {
    input: type({ base: 'number' }),
    output: type({ childResult: 'number', approvedBy: 'string' }),
  },
  async (input, ctx) => {
    const child = await childWorkflow({ base: input.base });
    await ctx.sleep('25ms');
    const signal = await ctx.waitFor('approved', { timeoutMs: 15_000 });
    const approver = signal && typeof signal === 'object' && typeof Reflect.get(signal, 'approver') === 'string'
      ? String(Reflect.get(signal, 'approver'))
      : 'none';
    return {
      childResult: child.result,
      approvedBy: approver,
    };
  },
);

const Item = application.model(items, {
  name: 'NeutralItem',
  database: DatabaseBinding,
}).managed({
  status: type({ observedGeneration: 'number.integer >= 0', phase: "'Pending' | 'Ready'" }),
  initialStatus: { observedGeneration: 0, phase: 'Pending' },
  resync: { interval: '2m', maximumItems: 100 },
  lease: { duration: '45s' },
});
Item.on.reconcile(async (item) => {
  await computeWorkflow({ value: 2 });
  await item.status.update({ observedGeneration: item.metadata.generation, phase: 'Ready' });
});

const ItemChanged = event('neutral.item.changed.v1', {
  payload: type({ id: 'string' }),
});
const itemStream = application.stream(ItemChanged, {
  database: DatabaseBinding,
  retention: { maxAgeSeconds: 3600 },
  partitionBy: (value) => value.id,
  authorize: () => false,
});
itemStream.process('neutral-item-dispatcher', { schedules: { compute: computeWorkflow } }, async (request, context) => {
  await context.schedules.compute.reconcile({
    id: request.id,
    expression: '0 * * * *',
    revision: 'v1',
    enabled: true,
    input: { value: 3 },
  });
});

application.profile(${JSON.stringify(engineKind === 'rivet' ? 'kubernetes' : 'local')}, (profile) => {
  const database = Database.postgres({
    name: 'primary',
    namespace: 'neutral-ns',
    database: 'primary',
  });
  profile.provide(TransactionalDatabase, database);
  const scheduler = Scheduler.postgres({ database });
  profile.provide(Scheduler, scheduler);
  profile.provide(OperatorRuntime, OperatorRuntime.distributed({ database, scheduler }));
  profile.provide(Item.store, ManagedModelStore.postgres({ database }));
${providerSetup}
});

void flakyWorkflow;
void countdownWorkflow;
void slowWorkflow;
void parentWorkflow;

export const composition = application.composition;
`;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === 'string') throw new Error('Could not allocate TCP port.');
  return address.port;
}

describe('WorkflowEngine.rivet vs WorkflowEngine.hatchet parity', () => {
  let engine: LocalRivetEngine;
  let workspaceDir: string;

  beforeAll(async () => {
    workspaceDir = await mkdtemp(join(tmpdir(), 'archimancy-wf-rivet-parity-'));
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
    await rm(workspaceDir, { recursive: true, force: true });
  }, 30_000);

  it('compiles the same neutral workflow app cleanly for both Rivet and Hatchet with zero cross-engine leakage', async () => {
    const rivetEntrypoint = join(workspaceDir, 'neutral-rivet-app.ts');
    const hatchetEntrypoint = join(workspaceDir, 'neutral-hatchet-app.ts');
    await writeFile(rivetEntrypoint, neutralWorkflowAppSource('rivet'));
    await writeFile(hatchetEntrypoint, neutralWorkflowAppSource('hatchet'));

    const rivetDiscovered = await discoverApplicationGraphWithExports(rivetEntrypoint, 'composition', { profile: 'kubernetes' });
    if (!rivetDiscovered.ok) throw new Error(`Rivet discovery failed: ${rivetDiscovered.error.message}`);
    const hatchetDiscovered = await discoverApplicationGraphWithExports(hatchetEntrypoint, 'composition', { profile: 'local' });
    if (!hatchetDiscovered.ok) throw new Error(`Hatchet discovery failed: ${hatchetDiscovered.error.message}`);

    const rivetGraph = rivetDiscovered.value.graph;
    const hatchetGraph = hatchetDiscovered.value.graph;

    const rivetWorkerNode = rivetGraph.nodes.find((node) => node.kind === 'workflowWorker');
    const hatchetWorkerNode = hatchetGraph.nodes.find((node) => node.kind === 'workflowWorker');
    if (rivetWorkerNode?.kind !== 'workflowWorker' || hatchetWorkerNode?.kind !== 'workflowWorker') {
      throw new Error('Expected workflowWorker nodes for both graphs.');
    }

    const rivetContract = workflowContract(rivetGraph, rivetWorkerNode, undefined, [], [], undefined, 'kubernetes');
    const hatchetContract = workflowContract(hatchetGraph, hatchetWorkerNode, undefined, [], [], undefined, 'local');

    // 1. Source-level parity & zero Hatchet leakage on Rivet
    const rivetSource = generatedWorkerSource(rivetContract, 'kubernetes');
    const hatchetSource = generatedWorkerSource(hatchetContract, 'kubernetes');

    expect(rivetSource).toContain("from '@archimancy/runtime-rivet/workflow-worker'");
    expect(rivetSource).toContain('startRivetWorkflowWorker');
    expect(rivetSource).toContain('resolveRivetWorkflowSharding');
    expect(rivetSource).toContain('source: "rivet-workflow-runtime"');
    expect(rivetSource).not.toContain('@hatchet-dev/typescript-sdk');
    expect(rivetSource).not.toContain('@archimancy/runtime-hatchet');
    expect(rivetSource).not.toContain('HATCHET_CLIENT_');
    // Rivet steps honour the declared backoff the way Hatchet reads it: factor ** n seconds, capped.
    expect(rivetSource).toContain('retryBackoffBaseMs: 1_000');
    expect(rivetSource).toContain('retryBackoffFactor: factor');
    // A task's one step is its whole run, so its failure names the declared workflow.
    expect(rivetSource).toContain('wholeRun: true');
    // The worker runs at most its declared task slots at once, as Hatchet's worker slots do.
    expect(rivetSource).toContain(`taskSlots: ${rivetContract.worker.deployment.taskSlots},`);

    expect(hatchetSource).toContain("from '@hatchet-dev/typescript-sdk/v1/index.js'");
    expect(hatchetSource).toContain("from '@archimancy/runtime-hatchet'");
    expect(hatchetSource).not.toContain('@archimancy/runtime-rivet/workflow-worker');

    // 2. Credential projections: Rivet needs no Hatchet worker-token Secret
    expect(workflowWorkerCredentialProjections(rivetContract)).toEqual([]);

    // 3. Full bundle + manifest emission for both engines
    const rivetArtifact = await emitWorkflowWorker(
      rivetContract,
      join(workspaceDir, 'rivet-worker'),
      false,
      rivetEntrypoint,
      'kubernetes',
    );
    const hatchetArtifact = await emitWorkflowWorker(
      hatchetContract,
      join(workspaceDir, 'hatchet-worker'),
      false,
      hatchetEntrypoint,
      'local',
    );

    const rivetManifest: unknown = JSON.parse(await readFile(rivetArtifact.manifestPath, 'utf8'));
    const hatchetManifest: unknown = JSON.parse(await readFile(hatchetArtifact.manifestPath, 'utf8'));
    expect(rivetManifest).toMatchObject({
      kind: 'GeneratedWorkflowWorker',
      spec: {
        provider: { interface: 'WorkflowEngine', implementation: 'rivet-workflows', pool: 'workflows' },
        runtime: { runtimeAdapter: '@archimancy/runtime-rivet/workflow-worker' },
        guarantees: { operationalAuthority: 'rivetActorSqlite' },
      },
    });
    expect(hatchetManifest).toMatchObject({
      kind: 'GeneratedWorkflowWorker',
      spec: {
        provider: { interface: 'WorkflowEngine', implementation: 'hatchet' },
        runtime: { hatchetHeartbeat: 'inProcessPinnedSdkAdapter' },
        guarantees: { operationalAuthority: 'hatchetPostgres' },
      },
    });

    const rivetBundle = await readFile(rivetArtifact.sourcePath, 'utf8');
    expect(rivetBundle).not.toContain('HATCHET_CLIENT_HOST_PORT');
    expect(rivetBundle).not.toContain('HATCHET_CLIENT_API_URL');

    // 4. Stream processor workflow contract + emission parity
    const rivetProcessor = rivetGraph.nodes.find((node) => node.kind === 'streamProcessor');
    const hatchetProcessor = hatchetGraph.nodes.find((node) => node.kind === 'streamProcessor');
    if (rivetProcessor?.kind !== 'streamProcessor' || hatchetProcessor?.kind !== 'streamProcessor') {
      throw new Error('Expected streamProcessor nodes for both graphs.');
    }
    expect(streamProcessorWorkflowContract(rivetGraph, rivetProcessor, 'neutral-ns', 'kubernetes')?.provider.implementation).toBe('rivet-workflows');
    expect(streamProcessorWorkflowContract(hatchetGraph, hatchetProcessor, 'neutral-ns', 'local')?.provider.implementation).toBe('hatchet');

    const rivetReactive = await emitGeneratedApplicationReactive({
      graph: rivetGraph,
      operationCatalog: compileApplicationOperationCatalog(rivetGraph),
      outDir: join(workspaceDir, 'rivet-reactive'),
      entrypoint: rivetEntrypoint,
    });
    const rivetProcessorArtifact = rivetReactive.find((item) => item.kind === 'streamProcessorWorker');
    expect(rivetProcessorArtifact).toBeDefined();
    if (!rivetProcessorArtifact) throw new Error('Expected emitted Rivet stream processor artifact.');
    const rivetProcessorBundle = await readFile(rivetProcessorArtifact.sourcePath, 'utf8');
    expect(rivetProcessorBundle).not.toContain('HATCHET_CLIENT_TLS_STRATEGY');
    expect(rivetProcessorBundle).toContain('ARCHIMANCY_RIVET_WORKFLOW_POOL');
    expect(rivetProcessorBundle).toContain('resolveRivetWorkflowSharding');

    // 5. Managed-model operator workflow parity
    const rivetManagedArtifacts = await emitGeneratedApplicationManagedModels({
      graph: rivetGraph,
      outDir: join(workspaceDir, 'rivet-managed'),
      entrypoint: rivetEntrypoint,
    });
    const rivetManaged = rivetManagedArtifacts[0];
    expect(rivetManaged).toBeDefined();
    if (!rivetManaged) throw new Error('Expected emitted Rivet managed-model artifact.');
    const rivetManagedBundle = await readFile(rivetManaged.sourcePath, 'utf8');
    expect(rivetManagedBundle).not.toContain('HATCHET_CLIENT_TLS_STRATEGY');
    expect(rivetManagedBundle).toContain('ARCHIMANCY_RIVET_WORKFLOW_POOL');
    expect(rivetManagedBundle).toContain('resolveRivetWorkflowSharding');
  }, 60_000);

  it('boots and executes a real compiler-emitted WorkflowEngine.rivet worker bundle end-to-end', async () => {
    const rivetEntrypoint = join(workspaceDir, 'live-neutral-rivet-app.ts');
    await writeFile(rivetEntrypoint, neutralWorkflowAppSource('rivet'));
    const discovered = await discoverApplicationGraphWithExports(rivetEntrypoint, 'composition', { profile: 'kubernetes' });
    if (!discovered.ok) throw new Error(`Rivet live discovery failed: ${discovered.error.message}`);

    const rivetGraph = discovered.value.graph;
    const workerNode = rivetGraph.nodes.find((node) => node.kind === 'workflowWorker');
    if (workerNode?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker node.');

    const artifact = await emitWorkflowWorker(
      workflowContract(rivetGraph, workerNode, undefined, [], [], undefined, 'local'),
      join(workspaceDir, 'live-rivet-worker'),
      false,
      rivetEntrypoint,
      'local',
    );

    const healthPort = await freePort();
    let stdout = '';
    let stderr = '';
    let lastProbe = 'none';
    const child = spawn(process.execPath, [artifact.sourcePath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '',
        ARCHIMANCY_HEALTH_PORT: String(healthPort),
        ARCHIMANCY_INTERNAL_OPERATION_SECRET: 'neutral-test-internal-secret-32-bytes-minimum',
        ARCHIMANCY_WORKFLOW_ENGINE: 'rivet',
        ARCHIMANCY_RIVET_ENDPOINT: engine.connection.endpoint,
        ARCHIMANCY_RIVET_NAMESPACE: engine.connection.namespace,
        ARCHIMANCY_RIVET_WORKFLOW_POOL: engine.connection.pool,
        ARCHIMANCY_RIVET_TOKEN: engine.connection.token,
        ARCHIMANCY_WORKFLOW_POD_NAME: 'live-compiled-rivet-worker-1',
      },
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString('utf8')).slice(-8_000);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-8_000);
    });

    const client = createRivetWorkflowRuntime(engine.connection);
    try {
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`Worker exited early with code ${child.exitCode}.`);
        }
        try {
          const response = await fetch(`http://127.0.0.1:${healthPort}/ready`);
          lastProbe = `${response.status} ${await response.text()}`;
          if (response.ok) break;
        } catch (probeError) {
          lastProbe = probeError instanceof Error ? probeError.message : String(probeError);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!lastProbe.startsWith('200 ')) {
        throw new Error(`Timed out waiting for worker ready; lastProbe=${lastProbe}`);
      }

      // 1. Direct compiled workflow execution
      const computed = await client.run<
        { readonly value: number },
        { readonly doubled: number; readonly attempt: number }
      >('neutral.compute.v1', { value: 21 }, undefined, { timeoutMs: 15_000 });
      expect(computed).toEqual({ doubled: 42, attempt: 1 });

      // 2. Compiled workflow transient retry (fails on attempt 1, succeeds on attempt 2)
      const flaky = await client.run<
        { readonly marker: string },
        { readonly recovered: boolean; readonly attempt: number }
      >('neutral.flaky.v1', { marker: 'retry-check' }, undefined, { timeoutMs: 15_000 });
      expect(flaky).toEqual({ recovered: true, attempt: 2 });

      // 2b. A compiled step whose first attempt exceeds executionTimeoutSeconds is retried
      const slow = await client.run<
        { readonly marker: string },
        { readonly attempt: number }
      >('neutral.slow.v1', { marker: 'timeout-check' }, undefined, { timeoutMs: 15_000 });
      expect(slow).toEqual({ attempt: 2 });

      // 2c. A compiled single-step workflow that continues as new completes and returns its own output
      const countdown = await client.run<
        { readonly remaining: number },
        { readonly remaining: number }
      >('neutral.countdown.v1', { remaining: 2 }, undefined, { timeoutMs: 15_000 });
      expect(countdown).toEqual({ remaining: 2 });

      // 3. Compiled workflow declared durable error (non-retryable ApplicationDurableError)
      await expect(
        client.run('neutral.compute.v1', { value: 5, reject: true }, undefined, { timeoutMs: 15_000 }),
      ).rejects.toSatisfy((error: unknown) => (
        error instanceof ApplicationDurableError
        && error.durable.name === 'REJECTED'
        && Reflect.get(error.durable.payload, 'reason') === 'policy-denied'
      ));

      // 4. Compiled parent workflow -> child workflow -> compute workflow + sleep("25ms") + waitFor("approved")
      const parentRun = await client.start<
        { readonly base: number },
        { readonly childResult: number; readonly approvedBy: string }
      >('neutral.parent.v1', { base: 10 });

      await new Promise((resolve) => setTimeout(resolve, 250));
      await client.signal('neutral.parent.v1', parentRun.id, 'approved', { approver: 'reviewer-1' });

      const parentOutput = await parentRun.result({ timeoutMs: 20_000 });
      expect(parentOutput).toEqual({ childResult: 21, approvedBy: 'reviewer-1' });
    } catch (error) {
      throw new Error(`Compiled Rivet workflow worker failed: ${error instanceof Error ? error.message : String(error)}\nexitCode=${String(child.exitCode)}\nlastProbe=${lastProbe}\nWorker stdout:\n${stdout}\nWorker stderr:\n${stderr}`, { cause: error });
    } finally {
      await client.close();
      if (child.exitCode === null) {
        const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
        child.kill('SIGTERM');
        const exitCode = await Promise.race([
          exited,
          new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 10_000)),
        ]);
        if (exitCode === 'timeout') {
          child.kill('SIGKILL');
        }
      }
    }
  }, 60_000);
});
