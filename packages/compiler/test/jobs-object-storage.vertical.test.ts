// typecast-file-boundary: compiler test inspects emitted graph nodes and Kubernetes Deployment manifests after asserting their defining kinds.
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
  ObjectStorage,
  Queue,
  Scheduler,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { validateApplicationGraphStructure } from '@archimancy/core';
import { type } from 'arktype';
import { describe, expect, test } from 'vitest';
import { emitGeneratedApplicationJobs } from '../src/application-jobs/index.js';
import { instrumentApplicationCallbackRegistrations } from '../src/pipeline/entrypoint-discovery.js';

function createBaseApplication(name: string) {
  const application = app(name, { namespace: name });
  const cluster = KubernetesCluster.current();
  const database = application.provide(TransactionalDatabase, Database.postgres({
    name: 'catalog',
    namespace: name,
    database: 'catalog',
  }));
  const eventLog = application.provide(EventLog, {
    kind: 'nats-jetstream',
    name: 'job-events',
    namespace: name,
  });
  const registry = application.provide(ContainerRegistry, ContainerRegistry.oci({
    endpoint: ContainerRegistry.origin('https://registry.example.test'),
    repositoryPrefix: name,
  }));
  application.provide(ObjectStorage, ObjectStorage.s3({
    bucket: `${name}-objects`,
    region: 'us-east-1',
    prefix: 'jobs/',
  }));
  application.provide(JobRuntime, JobRuntime.kubernetes({
    cluster,
    namespace: name,
    maximumConcurrency: 2,
    queue: Queue.jetStream({ eventLog }),
    executionHost: FiniteExecutionHost.kubernetes({ cluster, registry }),
    results: JobResultStore.postgres({ database }),
    scheduler: Scheduler.postgres({ database }),
    events: eventLog,
  }));
  return application;
}

describe('generated Kubernetes finite Jobs with ObjectStorage handles', () => {
  test('instruments application.job object-store captures and exact operations', () => {
    const source = `
application.job('export-report.v1', Contract, { retries: 1 }, async (input) => {
  await Artifacts.put({ key: input.key, body: 'ok', contentType: 'text/plain' });
  const stored = await Artifacts.get(input.key);
  return { bytes: stored?.byteLength ?? 0 };
});
`;
    const instrumented = instrumentApplicationCallbackRegistrations(
      source,
      '/workspace/src/jobs.ts',
    );
    expect(instrumented).toContain('__generatedCalls: [Artifacts]');
    expect(instrumented).toContain('__generatedBindings: { "Artifacts": Artifacts }');
    expect(instrumented).toContain('__generatedObjectOperations: { "Artifacts": ["get", "put"] }');
    expect(instrumented).not.toContain('"delete"');
  });

  test('injects declared ObjectStorage handles into worker callbacks and keeps controller Deployment least-privilege', async () => {
    const application = createBaseApplication('job-objects-test');
    const Artifacts = application.objectStore('artifacts', {
      maxObjectBytes: 1_048_576,
      contentTypes: ['text/plain', 'application/json'],
      deletion: 'explicit',
      compression: 'zstd',
    });
    const Contract = {
      input: type({ key: 'string' }),
      output: type({ bytes: 'number' }),
    };
    const options = {
      retries: 1,
      __generatedCalls: [Artifacts],
      __generatedBindings: { Artifacts },
      __generatedObjectOperations: { Artifacts: ['get', 'put'] as const },
    };
    application.job('export-report.v1', Contract, options, async (input) => {
      await Artifacts.put({ key: input.key, body: 'report', contentType: 'text/plain' });
      const data = await Artifacts.get(input.key);
      return { bytes: data?.byteLength ?? 0 };
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected job-objects application graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
    const jobNode = graph.nodes.find((node) => node.kind === 'job');
    expect(jobNode?.kind === 'job' ? jobNode.objectStores : undefined).toEqual([
      {
        identifier: 'Artifacts',
        store: { nodeId: 'objectStore.artifacts' },
        operations: ['get', 'put'],
      },
    ]);

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-job-objects-'));
    try {
      const [artifact] = await emitGeneratedApplicationJobs({
        graph,
        outDir,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      expect(artifact).toBeDefined();
      if (!artifact) throw new Error('Expected generated Job controller artifact.');

      const generated = await readFile(join(outDir, 'job-controller.generated.ts'), 'utf8');
      expect(generated).toContain("from '@archimancy/archimancy/workflow-runtime-resolvers'");
      expect(generated).toContain("from '@archimancy/runtime-s3'");
      expect(generated).toContain('createApplicationObjectStoreRuntimeHandle(');
      expect(generated).toContain('"Artifacts": createApplicationObjectStoreRuntimeHandle(');
      expect(generated).toContain('"compression":"zstd"');
      expect(generated).toContain('installApplicationObjectStorageRuntimeResolver');
      // Lazy resolver keeps controller mode (!workerRunId) free of eager S3 env reads.
      const resolverIndex = generated.indexOf('installApplicationObjectStorageRuntimeResolver');
      const bucketEnvIndex = generated.indexOf("requiredEnv('ARCHIMANCY_OBJECT_STORAGE_BUCKET')");
      expect(resolverIndex).toBeGreaterThan(-1);
      expect(bucketEnvIndex).toBeGreaterThan(resolverIndex);

      // Worker pod environment receives ARCHIMANCY_OBJECT_STORAGE_* vars.
      expect(generated).toContain('"name":"ARCHIMANCY_OBJECT_STORAGE_BUCKET","value":"job-objects-test-objects"');
      expect(generated).toContain('"name":"ARCHIMANCY_OBJECT_STORAGE_REGION","value":"us-east-1"');
      expect(generated).toContain('"name":"ARCHIMANCY_OBJECT_STORAGE_PREFIX","value":"jobs/"');

      // Controller Deployment stays least-privilege with zero S3 env vars.
      const deployment = artifact.resources.find((resource) => resource.kind === 'Deployment');
      expect(deployment).toBeDefined();
      const podSpec = (deployment?.spec as { template: { spec: { containers: { env: { name: string }[] }[] } } }).template.spec;
      const controllerEnvNames = podSpec.containers[0]?.env.map((entry) => entry.name) ?? [];
      expect(controllerEnvNames.some((name) => name.startsWith('ARCHIMANCY_OBJECT_STORAGE_'))).toBe(false);

      // Generated callback module injects Artifacts through __archimancyBindings.
      const jobModuleName = generated.match(/from '\.\/(job-[a-f0-9]+)\.generated\.js'/u)?.[1];
      expect(jobModuleName).toBeDefined();
      const callbackSource = await readFile(join(outDir, `${jobModuleName}.generated.ts`), 'utf8');
      expect(callbackSource).toContain('__archimancyBindings');
      expect(callbackSource).toContain('Artifacts');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test('supports dotted object-store binding paths and keeps non-object jobs free of S3 emissions', async () => {
    const withDotted = createBaseApplication('job-dotted-objects');
    const Artifacts = withDotted.objectStore('artifacts', {
      maxObjectBytes: 1_048_576,
      contentTypes: ['text/plain'],
      deletion: 'retained',
    });
    withDotted.job(
      'read-report.v1',
      { input: type({ key: 'string' }), output: type({ present: 'boolean' }) },
      {
        __generatedCalls: [Artifacts],
        __generatedBindings: { 'storage.artifacts': Artifacts },
        __generatedObjectOperations: { 'storage.artifacts': ['head'] as const },
      },
      async (input) => {
        const storage = { artifacts: Artifacts };
        const metadata = await storage.artifacts.head(input.key);
        return { present: metadata !== undefined };
      },
    );
    const dottedGraph = applicationGraphFor(withDotted.composition);
    if (!dottedGraph) throw new Error('Expected dotted graph.');

    const plain = createBaseApplication('job-plain-no-objects');
    plain.job(
      'noop.v1',
      { input: type({ ok: 'boolean' }), output: type({ ok: 'boolean' }) },
      {},
      async (input) => ({ ok: input.ok }),
    );
    const plainGraph = applicationGraphFor(plain.composition);
    if (!plainGraph) throw new Error('Expected plain graph.');

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-job-objects-parity-'));
    const plainDir = await mkdtemp(join(tmpdir(), 'archimancy-job-plain-'));
    try {
      await emitGeneratedApplicationJobs({
        graph: dottedGraph,
        outDir,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      const dottedSource = await readFile(join(outDir, 'job-controller.generated.ts'), 'utf8');
      expect(dottedSource).toContain('"storage": { "artifacts": createApplicationObjectStoreRuntimeHandle(');

      await emitGeneratedApplicationJobs({
        graph: plainGraph,
        outDir: plainDir,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      const plainSource = await readFile(join(plainDir, 'job-controller.generated.ts'), 'utf8');
      expect(plainSource).not.toContain('workflow-runtime-resolvers');
      expect(plainSource).not.toContain('runtime-s3');
      expect(plainSource).not.toContain('ARCHIMANCY_OBJECT_STORAGE_');
      expect(plainSource).toContain('createJob0({})');
    } finally {
      await rm(outDir, { recursive: true, force: true });
      await rm(plainDir, { recursive: true, force: true });
    }
  });

  test('fails closed on delete against a retained store and on unobservable object operations', () => {
    const retainedApp = createBaseApplication('job-retained-delete');
    const Retained = retainedApp.objectStore('retained-artifacts', {
      maxObjectBytes: 1_048_576,
      contentTypes: ['text/plain'],
      deletion: 'retained',
    });
    expect(() =>
      retainedApp.job(
        'purge-retained.v1',
        { input: type({ key: 'string' }), output: type({ ok: 'boolean' }) },
        {
          __generatedCalls: [Retained],
          __generatedBindings: { Retained },
          __generatedObjectOperations: { Retained: ['delete'] as const },
        },
        async (input) => {
          await Retained.delete(input.key);
          return { ok: true };
        },
      ),
    ).toThrow(/cannot receive delete authority for retained store/u);

    const noOpsApp = createBaseApplication('job-no-object-ops');
    const Store = noOpsApp.objectStore('opaque-store', {
      maxObjectBytes: 1_048_576,
      contentTypes: ['text/plain'],
    });
    expect(() =>
      noOpsApp.job(
        'opaque.v1',
        { input: type({ key: 'string' }), output: type({ ok: 'boolean' }) },
        {
          __generatedCalls: [Store],
          __generatedBindings: { Store },
        },
        async () => ({ ok: true }),
      ),
    ).toThrow(/without observable object operations/u);

    // Graph structure validator also rejects retained-store delete authority directly.
    const validApp = createBaseApplication('job-structure-check');
    const Artifacts = validApp.objectStore('artifacts', {
      maxObjectBytes: 1_048_576,
      contentTypes: ['text/plain'],
      deletion: 'retained',
    });
    validApp.job(
      'read-only.v1',
      { input: type({ key: 'string' }), output: type({ ok: 'boolean' }) },
      {
        __generatedCalls: [Artifacts],
        __generatedBindings: { Artifacts },
        __generatedObjectOperations: { Artifacts: ['get'] as const },
      },
      async (input) => ({ ok: (await Artifacts.get(input.key)) !== undefined }),
    );
    const graph = applicationGraphFor(validApp.composition);
    if (!graph) throw new Error('Expected graph.');
    const tamperedGraph = {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.kind === 'job'
          ? {
              ...node,
              objectStores: [{
                identifier: 'Artifacts',
                store: { nodeId: 'objectStore.artifacts' },
                operations: ['delete' as const],
              }],
            }
          : node,
      ),
    };
    expect(validateApplicationGraphStructure(tamperedGraph).map((entry) => entry.message).join('\n'))
      .toMatch(/cannot receive delete authority for retained store/u);
  });
});
