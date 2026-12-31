// typecast-file-boundary: compiler vertical test builds minimal plan/binding envelopes to verify least-privilege finite Job PostgreSQL role wiring end-to-end.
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
  JobResultStore,
  JobRuntime,
  KubernetesCluster,
  QueryConsistency,
  Queue,
  Scheduler,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import {
  type ApplicationEksProductBindings,
  type ApplicationRuntimeArtifact,
  applicationEksProductWorkloadSecretName,
  applicationLocalConnectionRoleWorkload,
  applicationPostgresFrameworkFunctions,
  applicationPostgresFrameworkTables,
  applicationPostgresJobTables,
  applicationPostgresQueryBatchTables,
  applicationPostgresWorkloadRoleName,
} from '@archimancy/deployment-contract';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import { emitGeneratedApplicationJobs } from '../src/application-jobs/index.js';
import { bindEksProductWorkloads } from '../src/pipeline/eks-product-workloads.js';
import type { TypeKroCompositionResource } from '../src/pipeline/index.js';

function sha256Digest(value: string): `sha256:${string}` {
  if (!/^sha256:[0-9a-f]{64}$/u.test(value)) {
    throw new Error(`Expected sha256 digest, received ${value}`);
  }
  return value as `sha256:${string}`;
}

function baseBindings(application: string, namespace: string, databaseSecret: string): ApplicationEksProductBindings {
  return {
    apiVersion: 'archimancy.eksProductBindings/v1alpha1',
    application,
    environment: 'staging',
    namespace,
    hostname: `${application}.example.test`,
    gateway: { namespace: 'envoy-gateway-system', name: 'internal', listener: 'https' },
    placement: { stateless: { topologySpreadConstraints: [] }, stateful: { tolerations: [], nodeSelector: {} } },
    secrets: [],
    databases: [{
      id: 'main',
      host: 'main-rw.neutral.svc',
      port: 5432,
      database: 'neutral',
      connectionSecret: { name: databaseSecret, key: 'uri' },
      workloads: [],
    }],
  };
}

describe('finite Job least-privilege archimancy_w_* PostgreSQL roles', () => {
  test('scopes a pure Kubernetes Job controller and worker pods to archimancy_job_runs + public stream only', async () => {
    const application = app('scoped-jobs', { namespace: 'scoped-jobs-staging' });
    const cluster = KubernetesCluster.current();
    const dbProvider = Database.postgres({
      name: 'job-state', namespace: 'scoped-jobs-staging', database: 'jobs',
    });
    const database = application.provide(TransactionalDatabase, dbProvider);
    const documents = pgTable('business_documents', { id: text('id').primaryKey(), body: text('body').notNull() });
    const dbBinding = application.database.bind('main', { provider: database, schema: { documents } });
    application.model(documents, { name: 'BusinessDocument', database: dbBinding });
    const eventLog = application.provide(EventLog, {
      kind: 'nats-jetstream', name: 'job-events', namespace: 'scoped-jobs-staging',
    });
    const registry = application.provide(ContainerRegistry, ContainerRegistry.oci({
      endpoint: ContainerRegistry.origin('https://registry.example.test'),
      repositoryPrefix: 'scoped-jobs',
    }));
    application.provide(JobRuntime, JobRuntime.kubernetes({
      cluster,
      namespace: 'scoped-jobs-staging',
      queue: Queue.jetStream({ eventLog }),
      executionHost: FiniteExecutionHost.kubernetes({ cluster, registry }),
      results: JobResultStore.postgres({ database }),
      scheduler: Scheduler.postgres({ database }),
      events: eventLog,
    }));
    application.job(
      'images.resize.v1',
      { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      { retries: 1, timeout: '5m', retention: { result: '1h', progress: '1h' } },
      async () => ({ ok: true }),
    );
    application.profile('aws-platform', (profile) => {
      profile.provide(TransactionalDatabase, dbProvider);
    });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected scoped-jobs application graph.');
    const plan = application.implementationPlan('aws-platform');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-scoped-jobs-'));
    try {
      const [emitted] = await emitGeneratedApplicationJobs({
        graph,
        outDir,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      if (!emitted) throw new Error('Expected emitted Kubernetes Job artifact.');
      expect(emitted.databaseConsumerNodeIds).toEqual(expect.arrayContaining([
        expect.stringContaining('images.resize.v1'),
      ]));

      const artifact: ApplicationRuntimeArtifact = {
        nodeId: emitted.providerId,
        name: emitted.name,
        role: 'job',
        source: emitted.sourcePath,
        digest: sha256Digest(emitted.digest),
        executionNodeIds: emitted.jobIds,
        databaseConsumerNodeIds: emitted.databaseConsumerNodeIds ?? [],
      };
      const connections = applicationLocalWorkloadDatabaseConnections({
        graph,
        plan,
        artifacts: [artifact],
      });
      expect(connections).toHaveLength(1);
      const connection = connections[0];
      if (!connection) throw new Error('Expected single Job database connection.');
      expect(connection.deferredStores).toEqual([]);
      expect(connection.connectionEnvName).toBe('DATABASE_URL');
      expect(connection.functions).toEqual([]);
      expect(connection.tables.map((table) => `${table.table}:${table.access}`).sort()).toEqual([
        ...applicationPostgresJobTables.map((table) => `${table}:write`),
        'archimancy_public_stream_events:write',
      ].sort());

      const expectedRole = applicationPostgresWorkloadRoleName(
        'scoped-jobs',
        'staging',
        applicationLocalConnectionRoleWorkload(connection),
        connection.implementationId,
      );
      const expectedSecret = applicationEksProductWorkloadSecretName('job-state-app', expectedRole);

      const generated = await readFile(join(outDir, 'job-controller.generated.ts'), 'utf8');
      expect(generated).toContain('process.env.ARCHIMANCY_JOB_DATABASE_SECRET_NAME || "job-state-app"');

      const bound = bindEksProductWorkloads(
        emitted.resources as unknown as readonly TypeKroCompositionResource[],
        baseBindings('scoped-jobs', 'scoped-jobs-staging', 'job-state-app'),
        graph,
        plan,
        [artifact],
      );
      const deployment = bound.find((resource) => resource.kind === 'Deployment');
      const spec = deployment?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string; valueFrom?: { secretKeyRef?: { name: string } } }> }> } } } | undefined;
      const env = spec?.template?.spec?.containers?.[0]?.env ?? [];
      expect(env.find((entry) => entry.name === 'DATABASE_URL')?.valueFrom?.secretKeyRef?.name).toBe(expectedSecret);
      expect(env.find((entry) => entry.name === 'DATABASE_URL')?.valueFrom?.secretKeyRef?.name).not.toBe('job-state-app');
      expect(env.find((entry) => entry.name === 'ARCHIMANCY_JOB_DATABASE_SECRET_NAME')?.value).toBe(expectedSecret);
      expect(JSON.parse(env.find((entry) => entry.name === 'ARCHIMANCY_JOB_DATABASE_SECRET_NAMES')?.value ?? '{}')).toEqual({
        DATABASE_URL: expectedSecret,
      });
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 60_000);

  test('grants query-batch Jobs write on job/query-batch tables and read-only on declared source models', async () => {
    const application = app('batch-scoped-jobs', { namespace: 'batch-scoped-jobs-staging' });
    const cluster = KubernetesCluster.current();
    const dbProvider = Database.postgres({
      name: 'catalog', namespace: 'batch-scoped-jobs-staging', database: 'catalog',
    });
    const database = application.provide(TransactionalDatabase, dbProvider);
    const rows = pgTable('batch_documents', {
      id: text('id').primaryKey(),
      workspaceId: text('workspace_id').notNull(),
      body: text('body').notNull(),
    });
    const dbBinding = application.database.bind('catalog', { provider: database, schema: { rows } });
    const Document = application.model(rows, { name: 'Document', database: dbBinding });
    const eventLog = application.provide(EventLog, {
      kind: 'nats-jetstream', name: 'job-events', namespace: 'batch-scoped-jobs-staging',
    });
    const registry = application.provide(ContainerRegistry, ContainerRegistry.oci({
      endpoint: ContainerRegistry.origin('https://registry.example.test'),
      repositoryPrefix: 'batch-scoped-jobs',
    }));
    application.provide(JobRuntime, JobRuntime.kubernetes({
      cluster,
      namespace: 'batch-scoped-jobs-staging',
      queue: Queue.jetStream({ eventLog }),
      executionHost: FiniteExecutionHost.kubernetes({ cluster, registry }),
      results: JobResultStore.postgres({ database }),
      scheduler: Scheduler.postgres({ database }),
      events: eventLog,
    }));
    const DocumentsForWorkspace = Document.query(
      {
        input: type({ workspaceId: 'string' }),
        output: Document.schema.select.array(),
        database: dbBinding,
        authorize: () => true,
      },
      function documentsForWorkspace(input, context) {
        return context.select(Document)
          .where((document) => document.workspaceId.eq(input.workspaceId))
          .orderBy((document) => document.id.asc());
      },
    );
    DocumentsForWorkspace.onBatch(
      { batch: { maxItems: 100 }, concurrency: 2, consistency: QueryConsistency.repeatableSnapshot, retries: 1 },
      async function indexDocumentBatch(batch) {
        void batch.items.map((document) => document.id);
      },
    );
    application.profile('aws-platform', (profile) => {
      profile.provide(TransactionalDatabase, dbProvider);
    });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected batch-scoped-jobs application graph.');
    const plan = application.implementationPlan('aws-platform');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-batch-scoped-jobs-'));
    try {
      const [emitted] = await emitGeneratedApplicationJobs({
        graph,
        outDir,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      if (!emitted) throw new Error('Expected emitted query-batch Job artifact.');
      const artifact: ApplicationRuntimeArtifact = {
        nodeId: emitted.providerId,
        name: emitted.name,
        role: 'job',
        source: emitted.sourcePath,
        digest: sha256Digest(emitted.digest),
        executionNodeIds: emitted.jobIds,
        databaseConsumerNodeIds: emitted.databaseConsumerNodeIds ?? [],
      };
      const connections = applicationLocalWorkloadDatabaseConnections({
        graph,
        plan,
        artifacts: [artifact],
      });
      const tableAccess = connections.flatMap((connection) =>
        connection.tables.map((table) => `${table.table}:${table.access}`));
      expect(connections.flatMap((connection) => connection.deferredStores)).toEqual([]);
      expect(tableAccess).toEqual(expect.arrayContaining([
        ...applicationPostgresJobTables.map((table) => `${table}:write`),
        ...applicationPostgresQueryBatchTables.map((table) => `${table}:write`),
        'archimancy_public_stream_events:write',
        'batch_documents:read',
      ]));
      expect(tableAccess).not.toContain('batch_documents:write');
      expect(tableAccess).not.toContain('archimancy_command_inbox:write');
      expect(tableAccess).not.toContain('archimancy_model_history:write');

      const generated = await readFile(join(outDir, 'job-controller.generated.ts'), 'utf8');
      const environmentBlock = generated.match(/environment:\s*\[([\s\S]*?)\n\s*\],/)?.[1] ?? '';
      expect(environmentBlock.match(/name:\s*'DATABASE_URL'/g) ?? []).toHaveLength(1);
      expect(environmentBlock).toContain('process.env.ARCHIMANCY_JOB_DATABASE_SECRET_NAME || "catalog-app"');
      expect(environmentBlock).not.toMatch(/secretKeyRef:\s*\{\s*name:\s*"catalog-app"/);

      const queryNode = graph.nodes.find((node) => node.kind === 'query');
      const queryEnvName = queryNode?.kind === 'query' ? queryNode.database?.connectionEnvName : undefined;
      if (!queryEnvName) throw new Error('Expected query connectionEnvName.');
      if (queryEnvName !== 'DATABASE_URL') {
        expect(environmentBlock).toContain(`jobDatabaseSecretName(${JSON.stringify(queryEnvName)}, "catalog-app")`);
        expect(generated).toContain('ARCHIMANCY_JOB_DATABASE_SECRET_NAMES');
      }

      const bound = bindEksProductWorkloads(
        emitted.resources as unknown as readonly TypeKroCompositionResource[],
        baseBindings('batch-scoped-jobs', 'batch-scoped-jobs-staging', 'catalog-app'),
        graph,
        plan,
        [artifact],
      );
      const deployment = bound.find((resource) => resource.kind === 'Deployment');
      const spec = deployment?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string; valueFrom?: { secretKeyRef?: { name: string } } }> }> } } } | undefined;
      const env = spec?.template?.spec?.containers?.[0]?.env ?? [];
      const dbEnv = env.find((entry) => entry.name === 'DATABASE_URL')?.valueFrom?.secretKeyRef?.name;
      expect(dbEnv).toMatch(/^catalog-app-w-[0-9a-f]{24}$/u);
      expect(dbEnv).not.toBe('catalog-app');
      expect(env.filter((entry) => entry.name === 'DATABASE_URL')).toHaveLength(1);
      expect(env.find((entry) => entry.name === 'ARCHIMANCY_JOB_DATABASE_SECRET_NAME')?.value).toBe(dbEnv);
      const secretNamesMap = JSON.parse(
        env.find((entry) => entry.name === 'ARCHIMANCY_JOB_DATABASE_SECRET_NAMES')?.value ?? '{}',
      ) as Record<string, string>;
      expect(secretNamesMap.DATABASE_URL).toBe(dbEnv);
      if (queryEnvName !== 'DATABASE_URL') {
        const querySecret = env.find((entry) => entry.name === queryEnvName)?.valueFrom?.secretKeyRef?.name;
        expect(querySecret).toMatch(/^catalog-app-w-[0-9a-f]{24}$/u);
        expect(querySecret).not.toBe('catalog-app');
        expect(secretNamesMap[queryEnvName]).toBe(querySecret);
      }
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 60_000);

  test('narrows grants for a job workload declaring a model-write consumer without leaking undeclared models', async () => {
    // Note: application.job(...) currently emits only job node IDs (plus queryBatch query IDs)
    // into databaseConsumerNodeIds; it does not emit direct model-write or command bindings.
    // This test locks in the role-narrowing contract when a role='job' workload explicitly
    // declares a model consumer alongside its job node.
    const application = app('model-writing-job', { namespace: 'model-writing-job-staging' });
    const cluster = KubernetesCluster.current();
    const dbProvider = Database.postgres({
      name: 'appdb', namespace: 'model-writing-job-staging', database: 'appdb',
    });
    const database = application.provide(TransactionalDatabase, dbProvider);
    const reports = pgTable('exported_reports', { id: text('id').primaryKey(), status: text('status').notNull() });
    const secrets = pgTable('unrelated_records', { id: text('id').primaryKey(), note: text('note').notNull() });
    const dbBinding = application.database.bind('appdb', { provider: database, schema: { reports, secrets } });
    application.model(reports, { name: 'ExportedReport', database: dbBinding });
    application.model(secrets, { name: 'UnrelatedRecord', database: dbBinding });
    const eventLog = application.provide(EventLog, {
      kind: 'nats-jetstream', name: 'job-events', namespace: 'model-writing-job-staging',
    });
    const registry = application.provide(ContainerRegistry, ContainerRegistry.oci({
      endpoint: ContainerRegistry.origin('https://registry.example.test'),
      repositoryPrefix: 'model-writing-job',
    }));
    application.provide(JobRuntime, JobRuntime.kubernetes({
      cluster,
      namespace: 'model-writing-job-staging',
      queue: Queue.jetStream({ eventLog }),
      executionHost: FiniteExecutionHost.kubernetes({ cluster, registry }),
      results: JobResultStore.postgres({ database }),
      scheduler: Scheduler.postgres({ database }),
      events: eventLog,
    }));
    application.job(
      'reports.write.v1',
      { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      {},
      async () => ({ ok: true }),
    );
    application.profile('aws-platform', (profile) => {
      profile.provide(TransactionalDatabase, dbProvider);
    });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected model-writing-job graph.');
    const plan = application.implementationPlan('aws-platform');
    const reportModel = graph.nodes.find((node) => node.kind === 'model' && node.name === 'ExportedReport');
    const jobNode = graph.nodes.find((node) => node.kind === 'job');
    if (!reportModel || !jobNode) throw new Error('Expected model and job nodes.');

    const artifact: ApplicationRuntimeArtifact = {
      nodeId: jobNode.id,
      name: 'model-writing-job-jobs',
      role: 'job',
      source: '/tmp/job-controller.mjs',
      digest: sha256Digest(`sha256:${'c'.repeat(64)}`),
      executionNodeIds: [jobNode.id],
      databaseConsumerNodeIds: [jobNode.id, reportModel.id],
    };
    const connections = applicationLocalWorkloadDatabaseConnections({
      graph,
      plan,
      artifacts: [artifact],
    });
    expect(connections.length).toBeGreaterThanOrEqual(1);
    const tableAccess = [...new Set(connections.flatMap((connection) =>
      connection.tables.map((table) => `${table.table}:${table.access}`)))];
    const grantedFunctions = [...new Set(connections.flatMap((connection) => connection.functions))].sort();
    expect(connections.flatMap((connection) => connection.deferredStores)).toEqual([]);
    expect(tableAccess).toEqual(expect.arrayContaining([
      ...applicationPostgresJobTables.map((table) => `${table}:write`),
      ...applicationPostgresFrameworkTables.map((table) => `${table}:write`),
      'exported_reports:write',
    ]));
    expect(grantedFunctions).toEqual([...applicationPostgresFrameworkFunctions].sort());
    expect(tableAccess).not.toContain('unrelated_records:read');
    expect(tableAccess).not.toContain('unrelated_records:write');
  });
});
