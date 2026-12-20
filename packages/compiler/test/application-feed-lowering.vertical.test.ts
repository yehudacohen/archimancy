// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants before assertions.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationFeedNode, ApplicationGraph, ApplicationGraphNode, ApplicationScheduleNode, JsonObject } from '@archimancy/core';
import { compileApplicationDeploymentGraph } from '@archimancy/deployment-compiler';
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationRuntimeArtifact, applicationPostgresFeedTables, applicationRuntimeEndpointEnvironmentName, type DeploymentJsonObject } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('../../../examples/feed-inbox/src/application.ts', import.meta.url).pathname;

it('lowers an exported feed onto its own worker, a framework poll schedule and a captured webhook handle', async () => {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  if (!plan) throw new Error('The local profile selected no implementation plan.');
  const feed = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
  expect(feed?.id).toBe('feed.example.entries.v1');
  if (!feed) return;
  // The handler's Model.edit is inferred: the feed depends on exactly its model, in the feed's own database.
  const model = graph.nodes.find(node => node.kind === 'model' && node.name === 'Entry');
  expect(feed.functionNativeTransaction?.mode).toBe('write');
  expect(feed.functionNativeTransaction?.models).toEqual([{ nodeId: model?.id }]);
  expect(feed.database.nodeId).not.toBe('provider.TransactionalDatabase');
  expect(graph.edges).toContainEqual({ from: { nodeId: feed.id }, to: { nodeId: model?.id }, relationship: 'dependsOn' });
  // poll.every lowers onto an ordinary framework schedule whose occurrence polls the feed.
  const schedule = graph.nodes.find((node): node is ApplicationScheduleNode => node.kind === 'schedule' && node.target?.kind === 'feedPoll');
  expect(schedule?.definition).toMatchObject({ every: '15s', overlap: 'skip', misfires: 'skip', configuration: 'fixed' });
  expect(schedule?.target).toEqual({ kind: 'feedPoll', feed: { kind: 'feed', nodeId: feed.id } });
  // The webhook and operator routes capture the feed handle rather than hydrating it.
  const server = graph.nodes.find(node => node.kind === 'server');
  const routes = server?.kind === 'server' ? server.routes : [];
  expect(routes.find(route => route.id === 'source-events')?.functionNative?.feedBindings).toEqual([{ identifier: 'Entries', feed: { nodeId: feed.id } }]);

  const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-lowering-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    const worker = artifacts.find(artifact => artifact.kind === 'feedWorker');
    if (!worker) throw new Error('No feed worker was generated.');
    expect(worker.nodeId).toBe(feed.id);
    expect(worker.databaseConsumerNodeIds).toEqual([feed.id, model?.id].sort());
    // The internal secret admits feed calls; the context secret scopes the page's model changes.
    expect(worker.frameworkCredentials.map(credential => credential.environmentName)).toEqual(expect.arrayContaining(['ARCHIMANCY_INTERNAL_OPERATION_SECRET', 'ARCHIMANCY_CONTEXT_SECRET']));
    // The schedule-control worker reaches the feed worker; it does not hydrate the feed.
    const control = artifacts.find(artifact => artifact.kind === 'scheduleControlWorker');
    expect(control?.runtimeEndpoints?.map(endpoint => endpoint.nodeId)).toContain(feed.id);
    const generated = await readFile(join(root, worker.name, 'feed-worker.generated.ts'), 'utf8');
    expect(generated).toContain(`createApplicationNativeModelHandle(${JSON.stringify(model?.kind === 'model' ? model.runtime?.name : '')})`);
    // The handler reaches Entry only through the `inboxModels` record it hands to helpers; the worker still loads it.
    expect(generated).toContain('const bindings = { "inboxModels": { "entries": { "Entry": createApplicationNativeModelHandle(');
    const workerModels = JSON.parse(/\n {2}models: (\[.*\]),\n/u.exec(generated)?.[1] ?? '[]') as { runtime: { name: string } }[];
    expect(workerModels.map(entry => entry.runtime.name)).toEqual([model?.kind === 'model' ? model.runtime?.name : undefined]);

    // The feed's workload gets exactly the feed tables plus its model, under its own role: no deferred store.
    if (!worker.digest.startsWith('sha256:')) throw new Error('The feed worker has no content digest.');
    const digest = worker.digest as `sha256:${string}`;
    const runtimeArtifact: ApplicationRuntimeArtifact = {
      name: worker.name, nodeId: worker.nodeId, role: 'reactive', source: worker.sourcePath, digest, executionNodeIds: [feed.id],
      ...(worker.databaseConsumerNodeIds ? { databaseConsumerNodeIds: worker.databaseConsumerNodeIds } : {}),
    };
    const connections = applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts: [runtimeArtifact] });
    expect(connections.flatMap(connection => connection.deferredStores)).toEqual([]);
    // Its feed slot and its model slot name one database, so both carry the same per-workload role and tables.
    expect(connections.map(connection => connection.connectionEnvName)).toContain('ARCHIMANCY_FEED_DATABASE_URL');
    for (const connection of connections) {
      const tables = connection.tables.filter(table => !table.table.startsWith('archimancy_') || applicationPostgresFeedTables.includes(table.table));
      expect(tables.map(table => `${table.table}:${table.access}`).sort()).toEqual([...applicationPostgresFeedTables.map(table => `${table}:write`), 'feed_entries:write'].sort());
    }
    expect(connections.flatMap(connection => connection.tables.map(table => table.table)).filter(table => table.startsWith('archimancy_schedule'))).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 240_000);

it('projects ARCHIMANCY_CONTEXT_SECRET and provisions the context Secret for Kubernetes feed workers with models', async () => {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const feedNode = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
  if (!feedNode) throw new Error('Expected a feed node.');
  const droppedIds = new Set(graph.nodes.filter(node => node.kind === 'server' || node.kind === 'gateway' || node.kind === 'workflowWorker').map(node => node.id));
  const feedOnlyK8sGraph: ApplicationGraph = {
    ...graph,
    nodes: graph.nodes
      .filter(node => !droppedIds.has(node.id))
      .map((node): ApplicationGraphNode =>
        node.kind === 'model' && node.runtime
          ? {
              ...node,
              runtime: {
                ...node.runtime,
                connectionKind: 'kubernetes-secret',
                secretName: 'feed-inbox-db',
                secretKey: 'uri',
              },
            }
          : node,
      ),
    edges: graph.edges.filter(edge => !droppedIds.has(edge.from.nodeId) && !droppedIds.has(edge.to.nodeId)),
  };

  const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-k8s-context-'));
  let workerName = '';
  let workerImage = '';
  let workerResources: readonly DeploymentJsonObject[] = [];
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: feedOnlyK8sGraph, outDir: root, entrypoint, executionTarget: 'kubernetes' });
    const worker = artifacts.find(artifact => artifact.kind === 'feedWorker');
    if (!worker) throw new Error('No Kubernetes feed worker was generated.');
    workerName = worker.name;
    workerResources = worker.resources as unknown as readonly DeploymentJsonObject[];
    const deployment = worker.resources.find(resource => resource.kind === 'Deployment');
    if (!deployment) throw new Error('Feed worker emitted no Kubernetes Deployment.');
    const spec = deployment.spec as { template?: { spec?: { containers?: { image?: string; env?: readonly Record<string, unknown>[] }[] } } };
    workerImage = spec.template?.spec?.containers?.[0]?.image ?? '';
    const env = spec.template?.spec?.containers?.[0]?.env ?? [];
    expect(env).toContainEqual({
      name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
      valueFrom: { secretKeyRef: { name: 'feed-inbox-internal-operation', key: 'key', optional: false } },
    });
    expect(env).toContainEqual({
      name: 'ARCHIMANCY_CONTEXT_SECRET',
      valueFrom: { secretKeyRef: { name: 'feed-inbox-context', key: 'key', optional: false } },
    });
    const generated = await readFile(join(root, worker.name, 'feed-worker.generated.ts'), 'utf8');
    expect(generated).toContain("contextSecret: requiredEnv('ARCHIMANCY_CONTEXT_SECRET')");
  } finally { await rm(root, { recursive: true, force: true }); }

  // Even a feed-only graph (no HTTP server or workflow worker) still provisions <app>-context for its feed consumer.
  const sourceGraphDigest = `sha256:${'a'.repeat(64)}`;
  const feedOnlyDeploymentGraph: ApplicationGraph = {
    ...feedOnlyK8sGraph,
    nodes: [feedNode],
    edges: [],
  };
  const compiled = compileApplicationDeploymentGraph({
    graph: feedOnlyDeploymentGraph,
    target: 'kubernetes',
    sourceGraphDigest,
    compilerVersion: '0.1.0',
    identity: {
      connection: {
        provider: 'kubernetes',
        cluster: 'staging',
        digest: `sha256:${'b'.repeat(64)}`,
      },
      application: 'feed-inbox',
      controlPlaneNamespace: 'archimancy-system',
      instance: 'feed-inbox',
      profile: 'staging',
    },
    strategy: 'kro',
    installationSpec: { name: 'feed-inbox', profile: 'staging' },
    artifacts: [{
      id: `artifact.${workerName}`,
      artifactType: 'containerImage',
      name: workerName,
      sourceDigest: sourceGraphDigest,
      sourceDescriptor: { context: `./${workerName}`, logicalReference: workerImage },
      logicalReference: workerImage,
      executionNodeIds: [feedNode.id],
      credentialProjections: [
        { target: 'kubernetes', namespace: 'feed-inbox-system', name: 'feed-inbox-db', keys: ['uri'] },
        { target: 'kubernetes', namespace: 'feed-inbox-system', name: 'feed-inbox-internal-operation', keys: ['key'] },
      ],
    }],
    materializedComposition: {
      resources: workerResources,
      status: {},
    },
  });
  const contextSecretNode = compiled.graph.nodes.find(node =>
    node.kind === 'externalProvider'
    && node.provider.interface === 'Secret'
    && (node.spec as { configuration?: { name?: string } }).configuration?.name === 'feed-inbox-context',
  );
  expect(contextSecretNode).toBeDefined();
  if (contextSecretNode?.kind === 'externalProvider') {
    expect((contextSecretNode.spec as { configuration?: { consumers?: readonly string[] } }).configuration?.consumers).toContain(feedNode.id);
  }
}, 240_000);

it('emits a Kubernetes Service for feed workers and projects ARCHIMANCY_RUNTIME_ENDPOINT_* onto schedule-control and HTTP feed callers', async () => {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const feedNode = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
  if (!feedNode) throw new Error('Expected a feed node.');
  const droppedIds = new Set(
    graph.nodes
      .filter(node => node.kind === 'gateway' || node.kind === 'workflowWorker')
      .map(node => node.id),
  );
  const k8sGraph: ApplicationGraph = {
    ...graph,
    nodes: graph.nodes
      .filter(node => !droppedIds.has(node.id))
      .map((node): ApplicationGraphNode => {
        if (node.kind === 'provider' && node.interface === 'IdentityProvider') {
          return {
            ...node,
            implementation: 'ory',
            config: {
              identity: {
                kind: 'ory',
                name: 'feed-inbox-identity',
                namespace: 'feed-inbox-system',
                authenticationSource: 'async () => undefined',
              },
            },
          };
        }
        if (node.kind === 'model' && node.runtime) {
          return {
            ...node,
            runtime: {
              ...node.runtime,
              connectionKind: 'kubernetes-secret',
              secretName: 'feed-inbox-db',
              secretKey: 'uri',
            },
          };
        }
        if (node.kind === 'server') {
          return {
            ...node,
            routes: node.routes.filter(route => route.id === 'source-events'),
          };
        }
        return node;
      }),
    edges: graph.edges.filter(edge => !droppedIds.has(edge.from.nodeId) && !droppedIds.has(edge.to.nodeId)),
  };
  const namespace = typeof k8sGraph.metadata.namespace === 'string' ? k8sGraph.metadata.namespace : 'default';
  const expectedEnvName = applicationRuntimeEndpointEnvironmentName(feedNode.id);

  const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-k8s-endpoints-'));
  try {
    const reactive = await emitGeneratedApplicationReactive({
      graph: k8sGraph,
      outDir: join(root, 'reactive'),
      entrypoint,
      executionTarget: 'kubernetes',
    });
    const worker = reactive.find(artifact => artifact.kind === 'feedWorker');
    const control = reactive.find(artifact => artifact.kind === 'scheduleControlWorker');
    if (!worker || !control) throw new Error('Expected Kubernetes feedWorker and scheduleControlWorker artifacts.');

    // Feed worker must expose a Kubernetes Service matching its internal DNS endpoint.
    const feedService = worker.resources.find(resource => resource.kind === 'Service');
    expect(feedService).toMatchObject({
      apiVersion: 'v1',
      kind: 'Service',
      metadata: { name: worker.name, namespace },
      spec: {
        selector: { 'app.kubernetes.io/name': worker.name, 'app.kubernetes.io/component': 'feed-worker' },
        ports: [{ name: 'http', port: 8080, targetPort: 'http' }],
      },
    });
    const expectedServiceUrl = `http://${worker.name}.${namespace}.svc:8080`;

    // Schedule-control compiled runtime reads ARCHIMANCY_RUNTIME_ENDPOINT_* via requiredEnv(...),
    // and its Kubernetes Deployment container env must project every referenced feed endpoint.
    const scheduleGatewaySource = await readFile(join(root, 'reactive', control.name, 'gateway.generated.ts'), 'utf8');
    const referencedEndpointEnvs = [...new Set(
      [...scheduleGatewaySource.matchAll(/requiredEnv\((?:'|")(ARCHIMANCY_RUNTIME_ENDPOINT_[A-Z0-9_]+)(?:'|")\)/gu)]
        .map((match) => match[1]),
    )];
    expect(referencedEndpointEnvs).toEqual([expectedEnvName]);
    // The occurrence continues a running resync request after request, under its own admission.
    expect(scheduleGatewaySource).toContain('async (context) => pollApplicationFeedOccurrence(createApplicationFeedRuntimeClient({');

    const controlDeployment = control.resources.find(resource => resource.kind === 'Deployment');
    const controlEnv = (controlDeployment?.spec as {
      template?: { spec?: { containers?: { env?: readonly { name: string; value?: string }[] }[] } };
    })?.template?.spec?.containers?.[0]?.env ?? [];
    expect(controlEnv).toContainEqual({ name: expectedEnvName, value: expectedServiceUrl });
    expect(new Set(controlEnv.map(entry => entry.name)).size).toBe(controlEnv.length);

    // Typed HTTP servers with feed bindings must also project the feed endpoint and internal secret on Kubernetes.
    const httpServers = await emitGeneratedApplicationHttpServers({
      graph: k8sGraph,
      outDir: join(root, 'http'),
      entrypoint,
      executionTarget: 'kubernetes',
    });
    expect(httpServers.length).toBeGreaterThan(0);
    for (const httpServer of httpServers) {
      const httpDeployment = httpServer.resources.find(resource => resource.kind === 'Deployment');
      const httpEnv = (httpDeployment?.spec as {
        template?: { spec?: { containers?: { env?: readonly { name: string; value?: string; valueFrom?: unknown }[] }[] } };
      })?.template?.spec?.containers?.[0]?.env ?? [];
      expect(httpEnv).toContainEqual({ name: expectedEnvName, value: expectedServiceUrl });
      expect(httpEnv).toContainEqual({
        name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
        valueFrom: { secretKeyRef: { name: 'feed-inbox-internal-operation', key: 'key', optional: false } },
      });
      const httpSource = await readFile(join(root, 'http', httpServer.name, 'http.generated.ts'), 'utf8');
      expect(httpSource).toContain('cancelResync: () => runtime.cancelResync()');
    }

    // Local target keeps dynamic loopback endpoint injection rather than baking Kubernetes .svc URLs into env.
    const localReactive = await emitGeneratedApplicationReactive({
      graph,
      outDir: join(root, 'local-reactive'),
      entrypoint,
      executionTarget: 'local',
    });
    const localControl = localReactive.find(artifact => artifact.kind === 'scheduleControlWorker');
    const localControlDeployment = localControl?.resources.find(resource => resource.kind === 'Deployment');
    const localControlEnv = (localControlDeployment?.spec as {
      template?: { spec?: { containers?: { env?: readonly { name: string; value?: string }[] }[] } };
    })?.template?.spec?.containers?.[0]?.env ?? [];
    expect(localControlEnv.some(entry => entry.name === expectedEnvName)).toBe(false);
    expect(localControl?.runtimeEndpoints).toContainEqual({ nodeId: feedNode.id, environmentName: expectedEnvName });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 240_000);

it('projects every scheduled feed endpoint deterministically onto schedule-control Deployment env for multi-feed applications', async () => {
  const schema = (jsonSchema: JsonObject) => ({
    kind: 'declared' as const,
    runtime: 'arktype' as const,
    jsonSchema,
  });
  const feedIds = ['alpha-feed.v1', 'beta-feed.v1'] as const;
  const multiFeedGraph: ApplicationGraph = {
    apiVersion: 'archimancy.appGraph/v1alpha1',
    kind: 'ApplicationGraph',
    metadata: { name: 'multi-feed-app', namespace: 'catalog' },
    nodes: [
      {
        id: 'provider.scheduler',
        kind: 'provider',
        name: 'Scheduler',
        stability: 'stable',
        interface: 'Scheduler',
        implementation: 'kubernetes-cronjob-scheduler',
        config: {},
      },
      {
        id: 'provider.transactional-database',
        kind: 'provider',
        name: 'TransactionalDatabase',
        stability: 'stable',
        interface: 'TransactionalDatabase',
        implementation: 'postgres',
        config: {
          transactionalDatabase: {
            clusterName: 'schedule-db',
            namespace: 'catalog',
            connectionSecret: { name: 'schedule-db-app', namespace: 'catalog' },
            connectionSecretKey: 'uri',
          },
        },
      },
      ...feedIds.map((feedId) => ({
        id: `feed.${feedId}`,
        kind: 'feed',
        name: feedId,
        stability: 'stable',
        definition: {
          id: feedId,
          item: schema({ type: 'object' }),
          handledRetentionSeconds: 86_400,
          maximumPagesPerPoll: 10,
          resyncBudget: { maximumPages: 100, maximumDurationSeconds: 600 },
        },
        database: { interface: 'TransactionalDatabase', nodeId: 'provider.transactional-database' },
        key: { source: '(item) => String(item.id)' },
        fetch: { source: 'async () => ({ items: [], nextCursor: null })' },
        resyncPage: { source: 'async () => ({ items: [], nextCursor: null })' },
        handler: { source: 'async () => {}' },
      })),
      ...feedIds.map((feedId) => ({
        id: `schedule.poll-${feedId}`,
        kind: 'schedule',
        name: `poll-${feedId}`,
        stability: 'stable',
        definition: {
          id: `poll-${feedId}`,
          configuration: 'fixed',
          every: '1m',
          timezone: 'UTC',
          overlap: 'skip',
          misfires: 'skip',
          maximumLatenessSeconds: 300,
          retry: { maxAttempts: 3, maximumAgeSeconds: 300 },
          requirements: { configuration: 'fixed', cardinality: 'bounded', precision: 'minute' },
        },
        scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
        state: { interface: 'TransactionalDatabase', nodeId: 'provider.transactional-database' },
        target: { kind: 'feedPoll', feed: { kind: 'feed', nodeId: `feed.${feedId}` } },
        functionNative: true,
      })),
    ] as unknown as ApplicationGraphNode[],
    edges: [],
    providerRequirements: [],
    providerBindings: [],
    compatibility: {
      stablePublicApis: [],
      documentedInternalContracts: [],
      experimentalSurfaces: [],
      postV3Surfaces: [],
      labels: [],
    },
  };

  const root = await mkdtemp(join(tmpdir(), 'archimancy-multi-feed-schedule-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({
      graph: multiFeedGraph,
      outDir: root,
      entrypoint: import.meta.filename,
      executionTarget: 'kubernetes',
    });
    const control = artifacts.find((artifact) => artifact.kind === 'scheduleControlWorker');
    const feedWorkers = artifacts.filter((artifact) => artifact.kind === 'feedWorker');
    expect(feedWorkers).toHaveLength(2);
    for (const worker of feedWorkers) {
      expect(worker.resources.find((resource) => resource.kind === 'Service')).toMatchObject({
        apiVersion: 'v1',
        kind: 'Service',
        metadata: { name: worker.name, namespace: 'catalog' },
        spec: { ports: [{ name: 'http', port: 8080, targetPort: 'http' }] },
      });
    }
    const deployment = control?.resources.find((resource) => resource.kind === 'Deployment');
    const env = (deployment?.spec as {
      template?: { spec?: { containers?: { env?: readonly { name: string; value?: string }[] }[] } };
    })?.template?.spec?.containers?.[0]?.env ?? [];
    for (const feedId of feedIds) {
      const nodeId = `feed.${feedId}`;
      const worker = feedWorkers.find((candidate) => candidate.nodeId === nodeId);
      expect(worker).toBeDefined();
      expect(env).toContainEqual({
        name: applicationRuntimeEndpointEnvironmentName(nodeId),
        value: `http://${worker?.name}.catalog.svc:8080`,
      });
    }
    expect(new Set(env.map((entry) => entry.name)).size).toBe(env.length);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
