// typecast-file-boundary: this compiler test narrows optional emitted artifacts
// and decoded manifest metadata only after asserting their defining shape.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  app,
  applicationGraphFor,
  ContainerRegistry,
  Database,
  EventLog,
  FiniteExecutionHost,
  IdentityProvider,
  JobResultStore,
  JobRuntime,
  KubernetesCluster,
  QueryConsistency,
  Queue,
  Scheduler,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { deriveApplicationGraphFoundation } from '@archimancy/core';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { emitGeneratedApplicationJobs } from '../src/application-jobs/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';

describe('generated Kubernetes finite Job controller', () => {
  test('lowers Query.onBatch through the durable PostgreSQL scan runtime', async () => {
    const rows = pgTable('batch_documents', {
      id: text('id').primaryKey(),
      workspaceId: text('workspace_id').notNull(),
      body: text('body').notNull(),
    });
    const application = app('query-batch-jobs', { namespace: 'query-batch-jobs' });
    const cluster = KubernetesCluster.current();
    const database = application.provide(TransactionalDatabase, Database.postgres({
      name: 'catalog', namespace: 'query-batch-jobs', database: 'catalog',
    }));
    const DatabaseBinding = application.database.bind('catalog', {
      provider: database, schema: { rows },
    });
    const eventLog = application.provide(EventLog, {
      kind: 'nats-jetstream', name: 'job-events', namespace: 'query-batch-jobs',
    });
    const registry = application.provide(ContainerRegistry, ContainerRegistry.oci({
      endpoint: ContainerRegistry.origin('https://registry.example.test'),
      repositoryPrefix: 'query-batch-jobs',
    }));
    application.provide(JobRuntime, JobRuntime.kubernetes({
      cluster,
      namespace: 'query-batch-jobs',
      maximumConcurrency: 4,
      queue: Queue.jetStream({ eventLog }),
      executionHost: FiniteExecutionHost.kubernetes({ cluster, registry }),
      results: JobResultStore.postgres({ database }),
      scheduler: Scheduler.postgres({ database }),
      events: eventLog,
    }));
    const Document = application.model(rows, { name: 'Document', database: DatabaseBinding });
    const DocumentsForWorkspace = Document.query(
      {
        input: type({ workspaceId: 'string' }),
        output: Document.schema.select.array(),
        database: DatabaseBinding,
        authorize: () => true,
      },
      function documentsForWorkspace(input, context) {
        return context.select(Document)
          .where(document => document.workspaceId.eq(input.workspaceId))
          .orderBy(document => document.id.asc());
      },
    );
    DocumentsForWorkspace.onBatch(
      {
        batch: { maxItems: 250 },
        concurrency: 4,
        consistency: QueryConsistency.repeatableSnapshot,
        retries: 2,
      },
      async function indexDocumentBatch(batch) {
        void batch.items.map(document => document.id);
      },
    );
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected query-batch application graph.');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-query-batch-jobs-'));
    try {
      const [artifact] = await emitGeneratedApplicationJobs({
        graph, outDir, entrypoint: import.meta.filename, executionTarget: 'kubernetes',
      });
      expect(artifact).toBeDefined();
      if (!artifact) throw new Error('Expected generated query-batch Job artifact.');
      expect(artifact.databaseConsumerNodeIds).toEqual(graph.nodes.filter(node => node.kind === 'query').map(node => node.id).sort());
      const generated = await readFile(join(outDir, 'job-controller.generated.ts'), 'utf8');
      expect(generated).toContain("from '@archimancy/archimancy/query-batch-runtime'");
      expect(generated).toContain("from '@archimancy/runtime-postgres/query-batch'");
      expect(generated).toContain('executeApplicationQueryBatch({ selection:');
      expect(generated).toContain('"sourceModel":"Document"');
      expect(generated).not.toContain('"sourceModel":{"nodeId"');
      expect(generated).toContain('installApplicationQueryBatchRuntimeResolver');
      expect(generated).toContain('ARCHIMANCY_DATABASE_CATALOG_URL');
      expect(generated).not.toContain('executeQueryBatchJob');
      expect(JSON.stringify(artifact.resources)).toContain('catalog-app');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 60_000);

  test('bundles immutable definitions and emits controller, RBAC, service, and worker configuration', async () => {
    const application = app('finite-jobs', {
      namespace: 'finite-jobs',
      spec: type({}),
      status: type({ ready: 'boolean' }),
    });
    const cluster = KubernetesCluster.current();
    const database = application.provide(TransactionalDatabase, Database.postgres({
      name: 'job-state',
      namespace: 'finite-jobs',
      database: 'jobs',
    }));
    const eventLog = application.provide(EventLog, {
      kind: 'nats-jetstream',
      name: 'job-events',
      namespace: 'finite-jobs',
    });
    const registry = application.provide(ContainerRegistry, ContainerRegistry.oci({
      endpoint: ContainerRegistry.origin('https://registry.example.test'),
      repositoryPrefix: 'finite-jobs',
    }));
    application.provide(JobRuntime, JobRuntime.kubernetes({
      cluster,
      namespace: 'finite-jobs',
      maximumConcurrency: 7,
      queue: Queue.jetStream({ eventLog }),
      executionHost: FiniteExecutionHost.kubernetes({ cluster, registry }),
      results: JobResultStore.postgres({ database }),
      scheduler: Scheduler.postgres({ database }),
      events: eventLog,
    }));
    application.provide(
      IdentityProvider,
      IdentityProvider.deterministic({
        mode: 'starter',
        application: 'finite-jobs',
        subject: 'alice',
        audience: ['finite-jobs'],
        catalogRevision: 'catalog-v1',
        authorityRevision: 'authority-v1',
      }),
    );
    const Double = application.job(
      'numbers.double.v1',
      {
        input: type({ value: 'number.integer' }),
        output: type({ doubled: 'number.integer' }),
        progress: type({ completed: 'number.integer' }),
      },
      { retries: 2, timeout: '5m', retention: { result: '2d', progress: '1h' } },
      async (input, execution) => {
        await execution.progress({ completed: 1 });
        return { doubled: input.value * 2 };
      },
    );
    application.events.of(Double.events.succeeded).onEvent(
      async function observeCompletedDouble(fact) {
        void fact.detail.output.doubled;
      },
    );
    application.http('job-api').post(
      'double-number',
      '/numbers/double',
      {
        input: type({ value: 'number.integer' }),
        output: type({ doubled: 'number.integer' }),
        __generatedCalls: [Double],
        __generatedBindings: { Double },
      },
      async ({ input }) => Double(input),
    ).public();
    const graph = applicationGraphFor(application.composition);
    expect(graph).toBeDefined();
    expect(deriveApplicationGraphFoundation(graph!, { workspaceRoot: process.cwd() }).runtimeAccess).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: expect.objectContaining({ operation: 'job.attempt.start' }) }),
      expect.objectContaining({ target: expect.objectContaining({ operation: 'job.attempt.cancel' }) }),
    ]));
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-jobs-'));
    try {
      const [artifact] = await emitGeneratedApplicationJobs({
        graph: graph!,
        outDir,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      expect(artifact).toBeDefined();
      expect(artifact?.jobIds).toEqual(['job.numbers.double.v1']);
      expect(artifact?.frameworkCredentials).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'internal-operation' }),
      ]));
      expect(artifact?.resources.map(({ kind }) => kind)).toEqual([
        'ServiceAccount',
        'ServiceAccount',
        'Role',
        'RoleBinding',
        'Service',
        'NetworkPolicy',
        'Deployment',
      ]);
      const serviceAccounts = artifact?.resources.filter(({ kind }) => kind === 'ServiceAccount') ?? [];
      const submitterSa = serviceAccounts.find((entry) => entry.metadata?.name === 'finite-jobs-jobs');
      const workerSa = serviceAccounts.find((entry) => entry.metadata?.name === 'finite-jobs-jobs-worker');
      expect(submitterSa).toBeDefined();
      expect(workerSa).toMatchObject({ automountServiceAccountToken: false });
      const roleBinding = artifact?.resources.find(({ kind }) => kind === 'RoleBinding');
      expect(roleBinding?.subjects).toEqual([
        { kind: 'ServiceAccount', name: 'finite-jobs-jobs', namespace: 'finite-jobs' },
      ]);
      const role = artifact?.resources.find(({ kind }) => kind === 'Role');
      expect(role?.rules).toEqual([
        { apiGroups: ['batch'], resources: ['jobs'], verbs: ['create', 'get', 'delete'] },
      ]);
      const deployment = artifact?.resources.find(({ kind }) => kind === 'Deployment');
      expect(JSON.stringify(deployment)).toContain('job-state-app');
      expect(JSON.stringify(deployment)).toContain('ARCHIMANCY_JOB_IMAGE');
      const source = await readFile(artifact!.sourcePath, 'utf8');
      expect(source).toContain('archimancy-job-run');
      expect(source).toContain('batch/v1');
      expect(source).not.toContain('npm install');
      const generatedSource = await readFile(join(outDir, 'job-controller.generated.ts'), 'utf8');
      expect(generatedSource).toContain('serviceAccountName: "finite-jobs-jobs-worker"');
      expect(generatedSource).toContain('submitterServiceAccountName: "finite-jobs-jobs"');
      expect(generatedSource).toContain("workerCommand: ['node', '/app/job-controller.mjs']");
      expect(generatedSource).toContain("await retryTransientPostgresStartup(() => store.read('__archimancy_job_store_readiness__'), { label: 'job-store-readiness' })");
      expect(generatedSource).toContain("throw new Error('The --archimancy-job-run worker flag requires a durable run ID.')");
      expect(generatedSource.indexOf("await retryTransientPostgresStartup(() => store.read('__archimancy_job_store_readiness__'), { label: 'job-store-readiness' })"))
        .toBeLessThan(generatedSource.indexOf('const runtime = await createKubernetesApplicationJobRuntime'));
      expect(artifact?.container.baseImage).toMatch(/@sha256:/);
      const [http] = await emitGeneratedApplicationHttpServers({
        graph: graph!,
        outDir: join(outDir, 'http'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      expect(http).toBeDefined();
      const httpSource = await readFile(http!.sourcePath, 'utf8');
      const normalizedHttpSource = httpSource.replaceAll(/\\\r?\n/g, '');
      expect(normalizedHttpSource).toContain('numbers.double.v1');
      expect(normalizedHttpSource).toContain('finite-jobs-jobs.finite-jobs.svc:8091/v1/jobs');
      expect(normalizedHttpSource).not.toContain('completed:1');
      const httpMetafile = JSON.parse(
        await readFile(http!.metafilePath, 'utf8'),
      ) as { readonly inputs?: Readonly<Record<string, unknown>> };
      expect(
        Object.keys(httpMetafile.inputs ?? {}).some((path) =>
          path.endsWith('/application-job-remote-runtime.ts')),
      ).toBe(true);
      expect(JSON.stringify(http?.resources)).toContain('ARCHIMANCY_INTERNAL_OPERATION_SECRET');
      expect(JSON.stringify(http?.resources)).toContain('job-state-app');
      const awsGraph = {
        ...graph!,
        nodes: graph!.nodes.map((node) =>
          node.kind === 'provider' && node.interface === 'JobRuntime'
            ? { ...node, implementation: 'aws-job-runtime' as const }
            : node),
      };
      const [awsArtifact] = await emitGeneratedApplicationJobs({
        graph: awsGraph,
        outDir: join(outDir, 'aws-jobs'),
        entrypoint: import.meta.filename,
        executionTarget: 'aws',
      });
      expect(awsArtifact?.resources).toEqual([]);
      expect(JSON.parse(await readFile(awsArtifact!.manifestPath, 'utf8'))).toMatchObject({
        spec: { worker: { physicalResource: 'AWS ECS Fargate task' } },
      });
      const awsSource = await readFile(join(outDir, 'aws-jobs', 'job-controller.generated.ts'), 'utf8');
      expect(awsSource).toContain("from '@archimancy/runtime-aws/job-runtime'");
      expect(awsSource).toContain('resolveAwsApplicationJobTaskIdentity()');
      expect(awsSource).toContain("jsonStringArrayEnv('ARCHIMANCY_AWS_JOB_SUBNETS')");
      expect(awsSource).not.toContain('createKubernetesApplicationJobRuntime');
      const [awsHttp] = await emitGeneratedApplicationHttpServers({
        graph: awsGraph,
        outDir: join(outDir, 'aws-http'),
        entrypoint: import.meta.filename,
        executionTarget: 'aws',
      });
      expect(awsHttp?.runtimeEndpoints).toEqual([expect.objectContaining({
        nodeId: expect.stringContaining('provider.job-runtime'),
      })]);
      // esbuild's lineLimit breaks lines inside strings (with a continuation) and after property dots.
      expect((await readFile(awsHttp!.sourcePath, 'utf8')).replace(/\\?\n/gu, '')).toContain('ARCHIMANCY_RUNTIME_ENDPOINT_');
      const reactive = await emitGeneratedApplicationReactive({
        graph: graph!,
        outDir: join(outDir, 'reactive'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      const lifecycleProcessor = reactive.find((candidate) => candidate.kind === 'streamProcessorWorker');
      expect(lifecycleProcessor).toBeDefined();
      const lifecycleSource = await readFile(lifecycleProcessor!.sourcePath, 'utf8');
      expect(lifecycleSource).toContain('jobs.numbers.double.succeeded');
      expect(lifecycleSource).toContain('createPostgresApplicationCatalogStream');
      expect(JSON.stringify(lifecycleProcessor!.resources)).toContain('job-state-app');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 60_000);
});
