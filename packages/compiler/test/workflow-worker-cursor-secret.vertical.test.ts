import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActorRuntime, ApplicationHost, app, applicationGraphFor, IdentityProvider, type, WorkflowEngine } from '@archimancy/archimancy';
import type { ApplicationGraphNode } from '@archimancy/core';
import { validateKubernetesManifestLinks } from '@archimancy/deployment-compiler';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it } from 'vitest';
import { applicationGraphWithEntrypointPublicSurface } from '../src/application-facade/public-surface.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { emitGeneratedApplicationWorkflows } from '../src/application-workflows/index.js';
import { workflowResources } from '../src/application-workflows/resources.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function deploymentContainerEnv(resources: readonly { readonly kind?: string; readonly spec?: unknown }[]): readonly unknown[] {
  const deployment = resources.find((resource) => resource.kind === 'Deployment');
  const spec: unknown = deployment && 'spec' in deployment ? Reflect.get(deployment, 'spec') : undefined;
  const template: unknown = spec && typeof spec === 'object' ? Reflect.get(spec, 'template') : undefined;
  const podSpec: unknown = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
  const containers: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'containers') : undefined;
  const env: unknown = Array.isArray(containers) && containers[0] && typeof containers[0] === 'object'
    ? Reflect.get(containers[0], 'env')
    : [];
  return Array.isArray(env) ? env : [];
}

function buildWorkflowAppWithGateway(engine: 'hatchet' | 'rivet') {
  const sample = app('cursor-secret-app', { namespace: 'sample-ns' });
  sample.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter',
    application: 'cursor-secret-app',
    subject: 'reader',
    audience: ['cursor-secret-app'],
    catalogRevision: 'catalog-v1',
    authorityRevision: 'authority-v1',
  }));
  if (engine === 'rivet') {
    const actorRuntime = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-ns',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-rivet-token' }, key: 'token' },
    });
    sample.provide(ActorRuntime, actorRuntime);
    sample.provide(WorkflowEngine, WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-ns',
      actorRuntime,
    }));
  } else {
    sample.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'sample-workflows',
      namespace: 'sample-ns',
    }));
  }
  const records = pgTable('cursor_secret_records', { id: text('id').primaryKey() });
  const database = sample.database.postgres('main', { schema: { records } });
  const RecordModel = sample.model(records, { name: 'RecordModel', database });
  const ReadRecords = RecordModel.query(
    {
      input: type({ id: 'string' }),
      output: RecordModel.schema.select.array(),
      database,
      authorize: ({ principal }) => principal.id === 'reader',
      budgets: { maxRows: 10 },
    },
    function readRecords(input, context) {
      return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
    },
  );
  sample.gateway('public', {
    queries: [ReadRecords],
    deployment: {
      namespace: 'sample-ns',
      cursorSecret: { name: 'sample-gateway-cursor', key: 'signing-key' },
    },
  });
  sample.workflow(
    'sample.snapshot.v1',
    { input: type({ token: 'string' }), output: type({ ok: 'boolean' }) },
    async () => ({ ok: true }),
  );
  const graph = applicationGraphFor(sample.composition);
  if (!graph) throw new Error('Expected application graph.');
  return graph;
}

describe('Workflow worker ARCHIMANCY_CURSOR_SECRET projection', () => {
  it('projects ARCHIMANCY_CURSOR_SECRET onto both Hatchet and Rivet Kubernetes workflow worker Deployments and local frameworkCredentials', async () => {
    for (const engine of ['hatchet', 'rivet'] as const) {
      const graph = buildWorkflowAppWithGateway(engine);
      const outDir = await mkdtemp(join(tmpdir(), `archimancy-workflow-cursor-${engine}-`));
      directories.push(outDir);
      const artifacts = await emitGeneratedApplicationWorkflows({
        graph,
        outDir,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      expect(artifacts).toHaveLength(1);
      const artifact = artifacts[0];
      if (!artifact) throw new Error(`Expected ${engine} workflow artifact.`);

      const env = deploymentContainerEnv(artifact.resources);
      expect(env).toContainEqual({
        name: 'ARCHIMANCY_CURSOR_SECRET',
        valueFrom: {
          secretKeyRef: {
            name: 'sample-gateway-cursor',
            key: 'signing-key',
          },
        },
      });
      expect(artifact.frameworkCredentials).toContainEqual({
        kind: 'cursor',
        environmentName: 'ARCHIMANCY_CURSOR_SECRET',
      });
      expect(artifact.credentialProjections).toContainEqual({
        target: 'kubernetes',
        namespace: 'sample-ns',
        name: 'sample-gateway-cursor',
        keys: ['signing-key'],
      });
    }
  });

  it('binds workflow workers and multiple inferred HTTP query receivers to the exact same shared cursor Secret', async () => {
    const sample = app('shared-cursor-app', { namespace: 'sample-ns' });
    sample.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'shared-cursor-app',
      subject: 'reader',
      audience: ['shared-cursor-app'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    sample.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'shared-workflows',
      namespace: 'sample-ns',
    }));
    const records = pgTable('shared_cursor_records', { id: text('id').primaryKey() });
    const database = sample.database.postgres('main', { schema: { records } });
    const RecordModel = sample.model(records, { name: 'RecordModel', database });
    const ReadAlpha = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function readAlpha(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );
    const ReadBeta = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function readBeta(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );
    sample.http('alpha', { namespace: 'sample-ns' }).post(
      'readAlpha',
      '/alpha',
      { input: type({ id: 'string' }), output: type({ count: 'number' }), __generatedBindings: { ReadAlpha } },
      async ({ input }) => ({ count: (await ReadAlpha(input)).length }),
    ).public();
    sample.http('beta', { namespace: 'sample-ns' }).post(
      'readBeta',
      '/beta',
      { input: type({ id: 'string' }), output: type({ count: 'number' }), __generatedBindings: { ReadBeta } },
      async ({ input }) => ({ count: (await ReadBeta(input)).length }),
    ).public();
    sample.workflow(
      'sample.snapshot.v1',
      { input: type({ token: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );

    const graph = applicationGraphFor(sample.composition);
    if (!graph) throw new Error('Expected application graph.');

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-shared-cursor-parity-'));
    directories.push(outDir);
    const [workflowArtifacts, reactiveArtifacts] = await Promise.all([
      emitGeneratedApplicationWorkflows({
        graph,
        outDir: join(outDir, 'workflows'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      }),
      emitGeneratedApplicationReactive({
        graph,
        outDir: join(outDir, 'reactive'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      }),
    ]);

    expect(workflowArtifacts).toHaveLength(1);
    const receivers = reactiveArtifacts.filter((artifact) => artifact.name.endsWith('-http-query-receiver'));
    expect(receivers).toHaveLength(1);

    const cursorSecretRefOf = (resources: readonly { readonly kind?: string; readonly spec?: unknown }[]) =>
      deploymentContainerEnv(resources).find(
        (entry) => entry && typeof entry === 'object' && Reflect.get(entry, 'name') === 'ARCHIMANCY_CURSOR_SECRET',
      );

    const expectedSecret = {
      name: 'ARCHIMANCY_CURSOR_SECRET',
      valueFrom: {
        secretKeyRef: {
          name: 'shared-cursor-app-cursor',
          key: 'key',
        },
      },
    };

    expect(cursorSecretRefOf(workflowArtifacts[0]?.resources ?? [])).toEqual(expectedSecret);
    for (const receiver of receivers) {
      expect(cursorSecretRefOf(receiver.resources)).toEqual(expectedSecret);
    }
  });

  it('projects ARCHIMANCY_CURSOR_SECRET from ApplicationHost config when no standalone gateway is present', () => {
    const sample = app('host-cursor-app', { namespace: 'sample-ns' });
    sample.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'host-workflows',
      namespace: 'sample-ns',
    }));
    sample.workflow(
      'sample.host-snapshot.v1',
      { input: type({ token: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );
    const baseGraph = applicationGraphFor(sample.composition);
    if (!baseGraph) throw new Error('Expected base graph.');

    // Without ApplicationHost or gateway, no dangling cursor secret env var is projected.
    const baseWorker = baseGraph.nodes.find((node) => node.kind === 'workflowWorker');
    if (baseWorker?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker.');
    const baseEnv = deploymentContainerEnv(
      workflowResources(workflowContract(baseGraph, baseWorker), 'host-workflows', 'sample:test', 'sha256:test', false),
    );
    expect(baseEnv.some((entry) => entry && typeof entry === 'object' && Reflect.get(entry, 'name') === 'ARCHIMANCY_CURSOR_SECRET')).toBe(false);

    // With ApplicationHost in the same namespace, the host cursor secret is projected consistently.
    const hostNode: ApplicationGraphNode = {
      id: 'provider.ApplicationHost',
      kind: 'provider',
      name: 'ApplicationHost',
      stability: 'stable',
      interface: 'ApplicationHost',
      implementation: 'managed-application-host',
      config: {
        host: {
          kind: 'managed-application-host',
          name: 'host-cursor-app-web',
          namespace: 'sample-ns',
          cursorSecret: { name: 'host-explicit-cursor', key: 'secret' },
        },
      },
    };
    const hostedGraph = { ...baseGraph, nodes: [...baseGraph.nodes, hostNode] };
    const hostedEnv = deploymentContainerEnv(
      workflowResources(workflowContract(hostedGraph, baseWorker), 'host-workflows', 'sample:test', 'sha256:test', false),
    );
    expect(hostedEnv).toContainEqual({
      name: 'ARCHIMANCY_CURSOR_SECRET',
      valueFrom: {
        secretKeyRef: {
          name: 'host-explicit-cursor',
          key: 'secret',
        },
      },
    });
  });

  it('aligns ApplicationHost, workflow workers, and synthesized HTTP query receivers onto the same web gateway cursor Secret when entrypoint publication synthesizes gateway.web', async () => {
    const sample = app('catalog-svc', { namespace: 'catalog-ns' });
    sample.provide(ApplicationHost, ApplicationHost.managed({
      name: 'catalog-svc-app',
      namespace: 'catalog-ns',
    }));
    sample.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'catalog-svc',
      subject: 'reader',
      audience: ['catalog-svc'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    sample.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'catalog-workflows',
      namespace: 'catalog-ns',
    }));
    const records = pgTable('catalog_svc_records', { id: text('id').primaryKey() });
    const database = sample.database.postgres('main', { schema: { records } });
    const RecordModel = sample.model(records, { name: 'RecordModel', database });
    const PublicList = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function publicList(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );
    const PrivateAlpha = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function privateAlpha(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );
    const PrivateBeta = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function privateBeta(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );
    sample.http('alpha', { namespace: 'catalog-ns' }).post(
      'readAlpha',
      '/alpha',
      { input: type({ id: 'string' }), output: type({ count: 'number' }), __generatedBindings: { PrivateAlpha } },
      async ({ input }) => ({ count: (await PrivateAlpha(input)).length }),
    ).public();
    sample.http('beta', { namespace: 'catalog-ns' }).post(
      'readBeta',
      '/beta',
      { input: type({ id: 'string' }), output: type({ count: 'number' }), __generatedBindings: { PrivateBeta } },
      async ({ input }) => ({ count: (await PrivateBeta(input)).length }),
    ).public();
    sample.workflow(
      'catalog.snapshot.v1',
      { input: type({ token: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );

    const authoredGraph = applicationGraphFor(sample.composition);
    if (!authoredGraph) throw new Error('Expected authored application graph.');

    const publicQueryNode = authoredGraph.nodes.find(
      (node) => node.kind === 'query' && node.id.includes('publicList'),
    );
    if (publicQueryNode?.kind !== 'query') throw new Error('Expected publicList query node.');
    void PublicList;

    // Entrypoint publication synthesizes gateway.web with cursorSecret catalog-svc-web-cursor.
    // Every already-synthesized *-http-query-receiver must align to that exact same cursor Secret.
    const publishedGraph = applicationGraphWithEntrypointPublicSurface(authoredGraph, {
      hosted: true,
      operationIds: [
        publicQueryNode.publicId ?? `${publicQueryNode.name}.${publicQueryNode.version}`,
        'archimancy://http/alpha/operations/readAlpha',
        'archimancy://http/beta/operations/readBeta',
      ],
      modelNames: [],
    });

    const webGateway = publishedGraph.nodes.find((node) => node.kind === 'gateway' && node.id === 'gateway.web');
    expect(webGateway?.kind === 'gateway' ? webGateway.cursorSecret : undefined).toMatchObject({
      name: 'catalog-svc-web-cursor',
      key: 'key',
    });

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-m102-web-cursor-align-'));
    directories.push(outDir);
    const [workflowArtifacts, reactiveArtifacts] = await Promise.all([
      emitGeneratedApplicationWorkflows({
        graph: publishedGraph,
        outDir: join(outDir, 'workflows'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      }),
      emitGeneratedApplicationReactive({
        graph: publishedGraph,
        outDir: join(outDir, 'reactive'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      }),
    ]);

    const receivers = reactiveArtifacts.filter((artifact) => artifact.name.endsWith('-http-query-receiver'));
    expect(receivers).toHaveLength(1);
    expect(workflowArtifacts).toHaveLength(1);

    const cursorSecretRefOf = (resources: readonly { readonly kind?: string; readonly spec?: unknown }[]) =>
      deploymentContainerEnv(resources).find(
        (entry) => entry && typeof entry === 'object' && Reflect.get(entry, 'name') === 'ARCHIMANCY_CURSOR_SECRET',
      );
    const expectedSecret = {
      name: 'ARCHIMANCY_CURSOR_SECRET',
      valueFrom: {
        secretKeyRef: {
          name: 'catalog-svc-web-cursor',
          key: 'key',
        },
      },
    };
    expect(cursorSecretRefOf(workflowArtifacts[0]?.resources ?? [])).toEqual(expectedSecret);
    for (const receiver of receivers) {
      expect(cursorSecretRefOf(receiver.resources)).toEqual(expectedSecret);
    }

    // Combined with a matching ApplicationHost Deployment, the cross-workload manifest linker passes cleanly.
    const hostDeployment = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'catalog-svc-app',
        namespace: 'catalog-ns',
        labels: { 'archimancy.com/graph': 'catalog-svc' },
      },
      spec: {
        template: {
          spec: {
            containers: [{
              name: 'app',
              env: [expectedSecret],
            }],
          },
        },
      },
    };
    const combinedManifests = [
      hostDeployment,
      ...(workflowArtifacts[0]?.resources ?? []),
      ...reactiveArtifacts.flatMap((artifact) => artifact.resources),
    ];
    expect(validateKubernetesManifestLinks(combinedManifests)).toEqual([]);
  });

  it('matches an explicit public gateway cursorSecret even when ApplicationHost has a separate deployment name', () => {
    const installationNamespace = `\${schema.spec.namespace}`;
    const sample = app('explicit-gw-app', {
      namespace: installationNamespace,
    });
    sample.provide(ApplicationHost, ApplicationHost.managed({
      name: 'explicit-gw-app-host',
      namespace: installationNamespace,
    }));
    sample.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'explicit-gw-app',
      subject: 'reader',
      audience: ['explicit-gw-app'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    const records = pgTable('explicit_gw_records', { id: text('id').primaryKey() });
    const database = sample.database.postgres('main', { schema: { records } });
    const RecordModel = sample.model(records, { name: 'RecordModel', database });
    const PublicRead = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function publicRead(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );
    const PrivateRead = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function privateRead(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );
    sample.gateway('web', {
      queries: [PublicRead],
      deployment: {
        namespace: installationNamespace,
        cursorSecret: { name: 'explicit-web-cursor', key: 'signing-key' },
      },
    });
    sample.http('internal-api', { namespace: installationNamespace }).post(
      'readPrivate',
      '/private',
      { input: type({ id: 'string' }), output: type({ count: 'number' }), __generatedBindings: { PrivateRead } },
      async ({ input }) => ({ count: (await PrivateRead(input)).length }),
    ).public();

    const graph = applicationGraphFor(sample.composition);
    if (!graph) throw new Error('Expected application graph.');
    const receiver = graph.nodes.find(
      (node) => node.kind === 'gateway' && node.id === 'gateway.internal-api-http-query-receiver',
    );
    expect(receiver?.kind === 'gateway' ? receiver.cursorSecret : undefined).toMatchObject({
      name: 'explicit-web-cursor',
      key: 'signing-key',
    });
  });

  it('unifies default-cursor secondary/retention gateways, HTTP receivers, host, and workflows onto the canonical cursor Secret with 0 manifest-linker diagnostics', async () => {
    const sample = app('multi-gw-app', { namespace: 'multi-ns' });
    sample.provide(ApplicationHost, ApplicationHost.managed({
      name: 'multi-gw-app-web',
      namespace: 'multi-ns',
    }));
    sample.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'multi-gw-app',
      subject: 'reader',
      audience: ['multi-gw-app'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    sample.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'multi-gw-workflows',
      namespace: 'multi-ns',
    }));
    const records = pgTable('multi_gw_records', { id: text('id').primaryKey() });
    const database = sample.database.postgres('main', { schema: { records } });
    const RecordModel = sample.model(records, { name: 'RecordModel', database });
    const RetentionRead = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function retentionRead(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );
    const PublicRead = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function publicRead(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );
    const ReceiverRead = RecordModel.query(
      {
        input: type({ id: 'string' }),
        output: RecordModel.schema.select.array(),
        database,
        authorize: ({ principal }) => principal.id === 'reader',
        budgets: { maxRows: 10 },
      },
      function receiverRead(input, context) {
        return context.select(RecordModel).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
      },
    );

    // Register internal secondary gateway BEFORE the explicit public gateway without cursorSecret
    // (mirrors maintained modules such as analytics retention).
    sample.gateway('retention', {
      visibility: 'internal',
      queries: [RetentionRead],
      deployment: {
        namespace: 'multi-ns',
        authenticate: () => { throw new Error('Internal retention requires signed admission.'); },
      },
    });
    sample.http('alpha', { namespace: 'multi-ns' }).post(
      'readAlpha',
      '/alpha',
      { input: type({ id: 'string' }), output: type({ count: 'number' }), __generatedBindings: { ReceiverRead } },
      async ({ input }) => ({ count: (await ReceiverRead(input)).length }),
    ).public();
    sample.workflow(
      'multi.snapshot.v1',
      { input: type({ token: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );
    // Register the canonical explicit public gateway LAST.
    sample.gateway('public', {
      queries: [PublicRead],
      deployment: {
        namespace: 'multi-ns',
        cursorSecret: { name: 'multi-public-query-cursor', key: 'key' },
      },
    });

    const graph = applicationGraphFor(sample.composition);
    if (!graph) throw new Error('Expected multi-gateway application graph.');

    for (const gatewayId of ['gateway.retention', 'gateway.public', 'gateway.alpha-http-query-receiver']) {
      const node = graph.nodes.find((candidate) => candidate.kind === 'gateway' && candidate.id === gatewayId);
      expect(node?.kind === 'gateway' ? node.cursorSecret : undefined).toMatchObject({
        name: 'multi-public-query-cursor',
        key: 'key',
      });
    }

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-m108-multi-gw-cursor-'));
    directories.push(outDir);
    const [workflowArtifacts, reactiveArtifacts] = await Promise.all([
      emitGeneratedApplicationWorkflows({
        graph,
        outDir: join(outDir, 'workflows'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      }),
      emitGeneratedApplicationReactive({
        graph,
        outDir: join(outDir, 'reactive'),
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      }),
    ]);

    const expectedSecret = {
      name: 'ARCHIMANCY_CURSOR_SECRET',
      valueFrom: {
        secretKeyRef: {
          name: 'multi-public-query-cursor',
          key: 'key',
        },
      },
    };
    const cursorSecretRefOf = (resources: readonly { readonly kind?: string; readonly spec?: unknown }[]) =>
      deploymentContainerEnv(resources).find(
        (entry) => entry && typeof entry === 'object' && Reflect.get(entry, 'name') === 'ARCHIMANCY_CURSOR_SECRET',
      );
    expect(cursorSecretRefOf(workflowArtifacts[0]?.resources ?? [])).toEqual(expectedSecret);
    expect(reactiveArtifacts.length).toBeGreaterThanOrEqual(3);
    for (const artifact of reactiveArtifacts) {
      expect(cursorSecretRefOf(artifact.resources)).toEqual(expectedSecret);
    }

    const hostDeployment = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'multi-gw-app-web',
        namespace: 'multi-ns',
        labels: { 'archimancy.com/graph': 'multi-gw-app' },
      },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'app', env: [expectedSecret] }],
          },
        },
      },
    };
    const combinedManifests = [
      hostDeployment,
      ...(workflowArtifacts[0]?.resources ?? []),
      ...reactiveArtifacts.flatMap((artifact) => artifact.resources),
    ];
    expect(validateKubernetesManifestLinks(combinedManifests)).toEqual([]);
  });
});
