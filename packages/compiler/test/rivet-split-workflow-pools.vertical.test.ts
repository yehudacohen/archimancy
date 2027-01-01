import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ActorRuntime, WorkflowEngine, app, applicationGraphFor, event, type, workflow } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import {
  applicationWorkflowDeliveryProofMetadata,
  authenticateApplicationWorkflowInvocation,
  createPostgresWorkflowScheduleStore,
  deserializeWorkflowScheduleMetadata,
  rehydrateDurableWorkflowSchedules,
  withDurableWorkflowScheduleRegistry,
} from '@archimancy/archimancy/workflow-runtime';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { frameworkWorkflowScheduleStatements } from '../src/application-migrations/script.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { applicationWorkflowCompilationEntries } from '../src/application-workflows/index.js';
import {
  generatedRivetWorkflowContractPoolsOption,
  workflowRivetEngineEnvironmentFromGraph,
  workflowRivetPoolRoutingFromGraph,
} from '../src/application-workflows/resources.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

describe('Rivet split workflow worker pool compilation', () => {
  it('assigns distinct Rivet runner pools per split workflow worker and emits ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS', () => {
    const actors = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-staging',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });
    const workflows = WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-staging',
      actorRuntime: actors,
    });

    const application = app('sample-split');
    application.provide(ActorRuntime, actors);
    application.provide(WorkflowEngine, workflows);

    application.workflow(
      'sample.default.v1',
      { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );
    application.workflow(
      'sample.alpha.v1',
      {
        input: type({ id: 'string' }),
        output: type({ ok: 'boolean' }),
      },
      { worker: { group: 'alpha-pipeline' } },
      async () => ({ ok: true }),
    );
    application.workflow(
      'sample.beta.v1',
      {
        input: type({ id: 'string' }),
        output: type({ ok: 'boolean' }),
      },
      { worker: { group: 'beta-pipeline' } },
      async () => ({ ok: true }),
    );

    const graph = applicationGraphFor(application);
    expect(graph).toBeDefined();
    if (!graph) throw new Error('Expected application graph.');

    const providerConfig = { kind: 'rivet-workflows', pool: 'workflows', namespace: 'sample-staging' };
    const routing = workflowRivetPoolRoutingFromGraph(graph, providerConfig);

    expect(routing.isSplit).toBe(true);
    expect(routing.defaultPool).toBe('workflows');
    expect(routing.contractPools).toEqual({
      'sample.alpha.v1': 'workflows-alpha-pipeline',
      'sample.beta.v1': 'workflows-beta-pipeline',
      'sample.default.v1': 'workflows',
    });

    const workers = graph.nodes.filter((node) => node.kind === 'workflowWorker');
    expect(workers).toHaveLength(3);

    for (const worker of workers) {
      const env = workflowRivetEngineEnvironmentFromGraph(graph, providerConfig, worker);
      const poolEnv = env.find((entry) => entry.name === 'ARCHIMANCY_RIVET_WORKFLOW_POOL');
      const mapEnv = env.find((entry) => entry.name === 'ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS');
      expect(poolEnv?.value).toBe(routing.workerPools[worker.id]);
      expect(JSON.parse(String(mapEnv?.value))).toEqual(routing.contractPools);
    }
  });

  it('compiles the contract routing into workflow callers, so a split worker set is reachable without routing environment', () => {
    const actors = ActorRuntime.rivet({ endpoint: 'http://127.0.0.1:6420', namespace: 'sample-local', pool: 'actors' });
    const workflows = WorkflowEngine.rivet({ pool: 'workflows', namespace: 'sample-local', actorRuntime: actors });
    const split = app('sample-caller-split');
    split.provide(ActorRuntime, actors);
    split.provide(WorkflowEngine, workflows);
    for (const group of ['alpha-pipeline', 'beta-pipeline']) {
      split.workflow(`sample.${group}.v1`, { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) }, { worker: { group } }, async () => ({ ok: true }));
    }
    const single = app('sample-caller-single');
    single.provide(ActorRuntime, actors);
    single.provide(WorkflowEngine, workflows);
    single.workflow('sample.only.v1', { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) }, async () => ({ ok: true }));
    const providerConfig = { kind: 'rivet-workflows', pool: 'workflows', namespace: 'sample-local' };
    // The option is emitted into the caller's client options; evaluate it as the generated module does, with the
    // runtime's parser reduced to its contract (an absent or empty map is no routing).
    const parseRivetWorkflowContractPools = (value: string | undefined) => {
      // typecast: test harness parses synthetic JSON routing map string.
      const parsed = value ? JSON.parse(value) as Record<string, string> : undefined;
      return parsed && Object.keys(parsed).length > 0 ? parsed : undefined;
    };
    const options = (graph: NonNullable<ReturnType<typeof applicationGraphFor>>, environment: Record<string, string | undefined>) =>
      // typecast: evaluated generated option snippet returns optional contractPools map.
      new Function('parseRivetWorkflowContractPools', 'process', `return { ${generatedRivetWorkflowContractPoolsOption(graph, providerConfig)} };`)(
        parseRivetWorkflowContractPools, { env: environment }) as { contractPools?: Record<string, string> };
    const splitGraph = applicationGraphFor(split);
    const singleGraph = applicationGraphFor(single);
    if (!splitGraph || !singleGraph) throw new Error('Expected application graphs.');
    const routing = workflowRivetPoolRoutingFromGraph(splitGraph, providerConfig);
    // No routing environment (Local): each contract still routes to its worker's pool.
    expect(options(splitGraph, {}).contractPools).toEqual(routing.contractPools);
    expect(options(splitGraph, {}).contractPools?.['sample.alpha-pipeline.v1']).toBe('workflows-alpha-pipeline');
    // A routing environment (Kubernetes) is used as issued.
    const issued = { 'sample.alpha-pipeline.v1': 'issued-alpha', 'sample.beta-pipeline.v1': 'issued-beta' };
    expect(options(splitGraph, { ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS: JSON.stringify(issued) }).contractPools).toEqual(issued);
    // One worker: callers keep the base pool and carry no routing.
    expect(options(singleGraph, {}).contractPools).toBeUndefined();
  });

  it('keeps single-worker apps on the base pool without emitting extra routing env vars', () => {
    const actors = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-staging',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });
    const workflows = WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-staging',
      actorRuntime: actors,
    });

    const application = app('sample-single');
    application.provide(ActorRuntime, actors);
    application.provide(WorkflowEngine, workflows);
    application.workflow(
      'sample.only.v1',
      { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );

    const graph = applicationGraphFor(application);
    expect(graph).toBeDefined();
    if (!graph) throw new Error('Expected application graph.');

    const providerConfig = { kind: 'rivet-workflows', pool: 'workflows', namespace: 'sample-staging' };
    const routing = workflowRivetPoolRoutingFromGraph(graph, providerConfig);
    expect(routing.isSplit).toBe(false);
    expect(routing.defaultPool).toBe('workflows');

    const env = workflowRivetEngineEnvironmentFromGraph(graph, providerConfig);
    expect(env.find((entry) => entry.name === 'ARCHIMANCY_RIVET_WORKFLOW_POOL')?.value).toBe('workflows');
    expect(env.find((entry) => entry.name === 'ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS')).toBeUndefined();
  });

  it('wires durable workflow schedule persistence into stream processors and startup rehydration into split Rivet workflow workers', async () => {
    const actors = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-staging',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });
    const workflows = WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-staging',
      actorRuntime: actors,
    });

    const application = app('sample-durable-schedules');
    application.provide(ActorRuntime, actors);
    application.provide(WorkflowEngine, workflows);

    const items = model('items', {
      id: field.text('id').primaryKey(),
      cron: field.text('cron').notNull(),
    }, { name: 'Item' });
    const database = application.database.postgres('sample-db', { schema: { items } });
    const ItemModel = application.model(items, { name: 'Item', database });
    const WorkerIdentity = application.serviceIdentity('alpha-writer');
    WorkerIdentity.can(ItemModel.create);

    const alphaWorkflow = application.workflow(
      workflow('sample.alpha.v1', { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) }),
      { worker: { group: 'alpha-pipeline' }, identity: WorkerIdentity, operations: { createItem: ItemModel.create.all() }, executionTimeoutSeconds: 300 },
      async (input, context) => {
        await context.operations.createItem({ id: input.id, cron: '*/5 * * * *' });
        return { ok: true };
      },
    );
    application.workflow(
      'sample.beta.v1',
      { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      { worker: { group: 'beta-pipeline' } },
      async () => ({ ok: true }),
    );

    const ItemChanged = event('sample.item-changed.v1', {
      payload: type({ id: 'string > 0', cron: 'string > 0', revision: 'string > 0' }),
    });
    const ItemStream = application.stream(ItemChanged, {
      database,
      retention: { maxAgeSeconds: 3_600 },
      partitionBy: (payload) => payload.id,
      authorize: () => false,
    });

    ItemStream.process(
      'item-schedule-sync',
      { schedules: { alpha: alphaWorkflow } },
      async (payload, context) => {
        await context.schedules.alpha.reconcile({
          id: `item-${payload.id}`,
          expression: payload.cron,
          revision: payload.revision,
          enabled: true,
          input: { id: payload.id },
        });
      },
    );

    const graph = applicationGraphFor(application.composition);
    expect(graph).toBeDefined();
    if (!graph) throw new Error('Expected application graph.');

    const entries = applicationWorkflowCompilationEntries({ graph });
    const alphaEntry = entries.find((entry) => entry.contract.worker.name.includes('alpha-pipeline'));
    expect(alphaEntry).toBeDefined();
    if (!alphaEntry) throw new Error('Expected alpha-pipeline workflow compilation entry.');

    const alphaSource = generatedWorkerSource(alphaEntry.contract);
    expect(alphaSource).toContain('parseRivetWorkflowTimeoutMs(spec.executionTimeout)');
    expect(alphaSource).toContain('executionTimeout: "300s"');
    expect(alphaSource).toContain('rehydrateDurableWorkflowSchedules');
    expect(alphaSource).toContain('startRivetWorkflowScheduleWatchdog');
    expect(alphaSource).toContain('concurrency: defaultRivetWorkflowScheduleWatchdogConcurrency');
    expect(alphaSource).toContain('if (workflowScheduleWatchdog) workflowScheduleWatchdog.stop();');
    expect(alphaSource).toContain('createPostgresWorkflowScheduleStore');
    expect(alphaSource).toContain('contracts: ["sample.alpha.v1.step","sample.alpha.v1"]');

    const directory = await mkdtemp(join(tmpdir(), 'archimancy-durable-wf-sched-'));
    try {
      const entrypoint = join(directory, 'app.ts');
      await writeFile(entrypoint, 'export {};\n');
      const reactiveArtifacts = await emitGeneratedApplicationReactive({
        graph,
        outDir: join(directory, 'dist'),
        entrypoint,
      });
      const processorArtifact = reactiveArtifacts.find((artifact) => artifact.kind === 'streamProcessorWorker');
      if (!processorArtifact) throw new Error('Expected generated stream processor artifact.');
      const processorSource = await readFile(
        join(dirname(processorArtifact.sourcePath), 'stream-processor.generated.ts'),
        'utf8',
      );
      expect(processorSource).toContain('withDurableWorkflowScheduleRegistry');
      expect(processorSource).toContain('createPostgresWorkflowScheduleStore');
      expect(processorSource).toContain('sql: processorAuthoritySql');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    // Exercise the real DDL + PostgreSQL store SQL against PGlite.
    const pg = new PGlite();
    try {
      for (const statement of frameworkWorkflowScheduleStatements) {
        await pg.exec(`${statement};`);
      }
      const sql = {
        async unsafe(query: string, parameters: readonly unknown[] = []) {
          const result = await pg.query(query, [...parameters]);
          return result.rows as Record<string, unknown>[]; // typecast: PGlite returns record rows.
        },
      };
      const store = createPostgresWorkflowScheduleStore({
        sql,
        applicationId: 'sample-durable-schedules',
      });
      const signed = authenticateApplicationWorkflowInvocation({
        application: 'sample-durable-schedules',
        contract: 'sample.alpha.v1',
        input: { id: 'item-1' },
        secret: 'neutral-pglite-workflow-schedule-secret-32-chars',
        metadata: { idempotencyKey: 'evt-1' },
      });
      const wrapped = withDurableWorkflowScheduleRegistry(
        {
          async run() { throw new Error('unused'); },
          async start() { throw new Error('unused'); },
          async attach() { throw new Error('unused'); },
          async schedule() { throw new Error('unused'); },
          async signal() { throw new Error('unused'); },
          async reconcileSchedule(_contract, spec, _metadata) {
            return {
              id: spec.id,
              revision: spec.revision,
              ...(spec.fencingRevision !== undefined ? { fencingRevision: spec.fencingRevision } : {}),
              state: spec.enabled ? 'created' : 'removed',
            };
          },
        },
        { applicationId: 'sample-durable-schedules', store },
      );

      await wrapped.reconcileSchedule('sample.alpha.v1', {
        id: 'item-1',
        expression: '*/5 * * * *',
        revision: 'rev-2',
        fencingRevision: 2,
        enabled: true,
        input: { id: 'item-1' },
      }, signed);

      // Lower fencingRevision must be ignored by the SQL WHERE clause.
      await store.record({
        applicationId: 'sample-durable-schedules',
        contract: 'sample.alpha.v1',
        scheduleId: 'item-1',
        expression: '0 * * * *',
        revision: 'rev-1',
        fencingRevision: 1,
        enabled: false,
        input: { id: 'stale' },
        metadata: {},
      });

      const active = await store.listActiveForContracts(['sample.alpha.v1']);
      expect(active).toHaveLength(1);
      expect(active[0]?.revision).toBe('rev-2');
      expect(active[0]?.fencingRevision).toBe(2);
      expect(active[0]?.input).toEqual({ id: 'item-1' });
      expect(deserializeWorkflowScheduleMetadata(active[0]?.metadata)?.[applicationWorkflowDeliveryProofMetadata])
        .toBe(signed[applicationWorkflowDeliveryProofMetadata]);

      // Verify Postgres stored native JSONB objects (never double-encoded JSON strings).
      const types = await sql.unsafe(
        "SELECT jsonb_typeof(input) AS input_type, jsonb_typeof(metadata) AS meta_type FROM archimancy_workflow_schedules WHERE schedule_id = 'item-1'",
      );
      expect(types).toEqual([{ input_type: 'object', meta_type: 'object' }]);

      // Verify legacy double-encoded JSONB string rows still decode cleanly on read.
      await sql.unsafe(
        `INSERT INTO archimancy_workflow_schedules (
          application_id, contract, schedule_id, expression, revision, fencing_revision, enabled, input, metadata
        ) VALUES ($1, $2, $3, $4, $5, $6, true, to_jsonb($7::text), to_jsonb($8::text))`,
        [
          'sample-durable-schedules',
          'sample.alpha.v1',
          'item-legacy-stringified',
          '*/5 * * * *',
          'rev-1',
          1,
          JSON.stringify({ id: 'legacy-1' }),
          JSON.stringify({ idempotencyKey: 'legacy-key' }),
        ],
      );
      const withLegacy = await store.listActiveForContracts(['sample.alpha.v1']);
      const legacy = withLegacy.find((entry) => entry.scheduleId === 'item-legacy-stringified');
      expect(legacy?.input).toEqual({ id: 'legacy-1' });
      expect(legacy?.metadata).toEqual({ idempotencyKey: 'legacy-key' });

      const rehydrated = await rehydrateDurableWorkflowSchedules({
        runtime: {
          async reconcileSchedule(_contract, spec, _metadata) {
            return { id: spec.id, revision: spec.revision, state: 'created' };
          },
        },
        store,
        contracts: ['sample.alpha.v1'],
      });
      expect(rehydrated).toEqual({ total: 2, rehydrated: 2, unchanged: 0, stale: 0 });
    } finally {
      await pg.close();
    }
  });
});
