// typecast-file-boundary: Alchemy lifecycle fixtures reconstruct partial Outputs and persisted provider state to test resolution, migration, and fail-closed behavior.
import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from 'node:http';
import { join } from "node:path";
import { celldFleetCustomResourceDefinitionManifest } from '@archimancy/celld-operator/typekro';
import {
  type ApplicationArtifactDeploymentNode,
  type ApplicationClusterInfrastructureDiscoveryRequest,
  type ApplicationDeploymentGraph,
  type ApplicationKubernetesDirectDeploymentNode,
  type ApplicationPostgresMigrationArtifact,
  type ApplicationRuntimeAccessPlan,
  applicationOperationCatalogActivationIntentNode,
  applicationOperationCatalogActivationIntentOutput,
  applicationRuntimeAccessPlanDigest,
  deriveApplicationClusterInfrastructureClaim,
  digestApplicationDeploymentGraph,
  digestApplicationDeploymentValue,
  digestApplicationPostgresDrizzleHistoryDescriptor,
  digestApplicationPostgresMigrationArtifact,
} from "@archimancy/deployment-contract";
import {
  adaptApplicationDeploymentToTypeKro,
  bindTypeKroComposition,
  typeKroArtifactRequirements,
} from "@archimancy/deployment-typekro";
import type * as Plan from "alchemy/Plan";
import * as Output from "alchemy/Output";
import { State } from "alchemy/State";
import { type } from "arktype";
import { KubeConfig } from '@kubernetes/client-node';
import * as Effect from 'effect/Effect';
import { kubernetesComposition, simple } from "typekro";
import { KroResource } from "typekro/alchemy";
import { artifactOutput } from "typekro/experimental/planning";
import { namespace as kubernetesNamespace } from "typekro/kubernetes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applicationObjectStoreRemoteState, createApplicationMemoryObjectStore } from '../src/index.js';
import { parse as parseYaml } from 'yaml';
import {
  bindKubernetesInfrastructureDiscoveryMetadata,
  createApplicationKubernetesInfrastructureSafetyCapabilityForTest,
} from '../../deployment-provider-kubernetes/src/cluster-infrastructure-discovery.js';
import { deleteApplicationTypeKroInstances } from "../src/application.js";
import {
  authorizeInfrastructureMutationForTest,
  createInfrastructureReceiptLockForTest,
  selectPublishedBuildReference,
  selectPublishedImmutableReference,
  verifyInfrastructureReceiptsForTest,
} from "../src/backend.js";
import { assertApplicationAlchemyDestroyState } from "../src/destroy-state.js";
import { deploymentApplicationRevision } from '../src/deployment-application-revision.js';
import { applicationAlchemyStateService } from '../src/state.js';
import {
  createApplicationAlchemyDeployment,
  createApplicationAlchemyGraphDeployment,
} from "../src/index.js";
import { typeKroMaterializationComponents } from "../src/typekro-components.js";
import {
  typeKroGroupPrerequisites,
  ignoreUnchangedTypeKroOrdering,
  typeKroProviderForRevision,
  withOrderingOnlyPrerequisites,
} from "../src/typekro-ordering.js";

const planCapture = vi.hoisted(() => ({ last: undefined as Plan.Plan | undefined }));
vi.mock("alchemy/Plan", async (importOriginal) => {
  const original = await importOriginal<typeof import("alchemy/Plan")>();
  return {
    ...original,
    make: (...args: Parameters<typeof original.make>) =>
      Effect.tap(original.make(...args), (result) =>
        Effect.sync(() => { planCapture.last = result; })),
  };
});

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const path of temporaryDirectories.splice(0)) {
    await rm(path, { recursive: true, force: true });
  }
});

describe("Alchemy deployment backend", () => {
  it('restores prior workload specs after one cloud update succeeds and another refuses', async () => {
    const stateRoot = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'neutral-cloud-rollback-'));
    temporaryDirectories.push(stateRoot);
    const executable = join(stateRoot, 'fixture.mjs');
    await writeFile(executable, `import { createServer } from 'node:http';
      const server = createServer((_request, response) => response.end(process.argv[2]));
      server.listen(0, '127.0.0.1', () => process.send(server.address().port));
      process.on('disconnect', () => server.close(() => process.exit(0)));`);
    type Deployment = { apiVersion: string; kind: string; metadata: {
      name: string; namespace: string; uid?: string; resourceVersion?: string;
    }; spec: { template: { spec: { containers: Array<{ image: string }> } } } };
    const live = new Map<string, { deployment: Deployment; child: ChildProcess; pid: number; port: number }>();
    const children = new Set<ChildProcess>();
    const writes: string[] = [];
    const cluster = createServer(async (request, response) => {
      const reply = (status: number, object: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(object));
      };
      const url = new URL(request.url ?? '/', 'http://neutral.invalid');
      if (url.pathname === '/apis/apps/v1') {
        reply(200, { kind: 'APIResourceList', apiVersion: 'v1', groupVersion: 'apps/v1',
          resources: [{ name: 'deployments', namespaced: true, kind: 'Deployment', verbs: ['get', 'create', 'patch'] }] });
        return;
      }
      if (url.pathname === '/api/v1') {
        reply(200, { kind: 'APIResourceList', apiVersion: 'v1', groupVersion: 'v1',
          resources: [{ name: 'namespaces', namespaced: false, kind: 'Namespace', verbs: ['get'] }] });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/namespaces/neutral') {
        reply(200, { kind: 'Namespace', apiVersion: 'v1', metadata: { name: 'neutral', uid: 'neutral-namespace' } });
        return;
      }
      const missing = () => reply(404, { kind: 'Status', apiVersion: 'v1', status: 'Failure', reason: 'NotFound', code: 404 });
      const name = url.pathname.match(/^\/apis\/apps\/v1\/namespaces\/neutral\/deployments\/([^/]+)$/u)?.[1];
      if (request.method === 'GET') {
        const existing = name && live.get(name);
        if (existing) reply(200, existing.deployment);
        else missing();
        return;
      }
      if (request.method !== 'PATCH' && request.method !== 'POST') { missing(); return; }
      try {
        let body = '';
        for await (const chunk of request) body += chunk;
        const value = parseYaml(body) as Deployment;
        const key = value.metadata.name;
        const image = value.spec.template.spec.containers[0]?.image;
        if (!image) throw new Error('Missing neutral image');
        const revision = image.split(':').at(-1) ?? '';
        const before = live.get(key);
        if (before && revision.startsWith('initial')
          && (value.metadata.uid !== before.deployment.metadata.uid || value.metadata.resourceVersion !== before.deployment.metadata.resourceVersion)) {
          reply(409, { kind: 'Status', status: 'Failure', reason: 'Conflict', code: 409 });
          return;
        }
        writes.push(`${key}:${revision}`);
        if (key === 'beta' && revision === 'refused') {
          reply(422, { kind: 'Status', status: 'Failure', reason: 'Invalid', code: 422 });
          return;
        }
        const version = 1 + Number(before?.deployment.metadata.resourceVersion ?? 0);
        const deployment = { ...value, metadata: { ...value.metadata, namespace: 'neutral',
          uid: `neutral-${key}`, resourceVersion: String(version), generation: version },
          status: { observedGeneration: version, replicas: 1, readyReplicas: 1, availableReplicas: 1, updatedReplicas: 1 } };
        if (before?.deployment.spec.template.spec.containers[0]?.image === image) {
          live.set(key, { ...before, deployment });
          reply(200, deployment);
          return;
        }
        const child = fork(executable, [revision], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [] });
        children.add(child);
        const [port] = await once(child, 'message');
        if (typeof port !== 'number' || !child.pid) throw new Error('Missing neutral child listener');
        live.set(key, { deployment, child, pid: child.pid, port });
        if (before?.child.connected) before.child.disconnect();
        reply(200, deployment);
      } catch {
        reply(500, { kind: 'Status', status: 'Failure', reason: 'InternalError', code: 500 });
      }
    });
    await new Promise<void>(resolve => cluster.listen(0, '127.0.0.1', resolve));
    try {
      const address = cluster.address();
      if (!address || typeof address === 'string') throw new Error('Missing neutral cluster listener');
      const server = `http://127.0.0.1:${address.port}`;
      const config = new KubeConfig();
      config.loadFromOptions({ clusters: [{ name: 'neutral', server, skipTLSVerify: true }], users: [{ name: 'neutral' }],
        contexts: [{ name: 'neutral', cluster: 'neutral', user: 'neutral' }], currentContext: 'neutral' });
      async function deployment(alpha: string, beta: string) {
        const base = deploymentGraph();
        const node = base.nodes[0];
        if (!node) throw new Error('Missing neutral deployment node');
        const graph = { ...base, nodes: [{ ...node, configurationDigest: digestApplicationDeploymentValue([alpha, beta]) }] };
        const composition = kubernetesComposition({ name: 'alchemy-plan', apiVersion: 'testing.archimancy.com/v1alpha1',
          kind: 'AlchemyPlan', spec: type({ alpha: 'string', beta: 'string' }), status: type({ ready: 'boolean' }) }, spec => {
          const upstream = simple.Deployment({ id: 'alpha', name: 'alpha', namespace: 'neutral', image: spec.alpha });
          simple.Deployment({ id: 'beta', name: 'beta', namespace: 'neutral', image: spec.beta }).dependsOn(upstream);
          simple.Deployment({ id: 'sibling', name: 'sibling', namespace: 'neutral', image: 'example.test/workload:stable' });
          return { ready: true };
        });
        const adapted = await adaptApplicationDeploymentToTypeKro({ graph, root: bindTypeKroComposition(composition,
          { alpha: `example.test/workload:${alpha}`, beta: `example.test/workload:${beta}` },
          { instanceNameOverride: 'neutral', factory: { namespace: 'neutral', waitForReady: true, kubeConfig: config } }) });
        return createApplicationAlchemyDeployment({ graph, adapted, stateRoot, externalControllerKubeConfig: config });
      }
      await (await deployment('initial-alpha', 'initial-beta')).apply();
      const sibling = live.get('sibling');
      if (!sibling) throw new Error('Missing neutral serving sibling');
      const beta = live.get('beta');
      for (const candidateRevision of ['updated', 'updated-again']) {
        writes.length = 0;
        const candidate = await deployment(candidateRevision, 'refused');
        await expect(candidate.apply()).rejects.toThrow('KUBERNETES_APPLY_WORKLOAD_REVISIONS_RESTORED');
        expect(writes).toContain(`alpha:${candidateRevision}`);
        expect(writes).toContain('alpha:initial-alpha');
        expect(writes).not.toContain('sibling:stable');
        expect(live.get('sibling')?.pid).toBe(sibling.pid);
        expect(live.get('beta')?.pid).toBe(beta?.pid);
      }
      for (const [name, expected] of [['alpha', 'initial-alpha'], ['beta', 'initial-beta'], ['sibling', 'stable']]) {
        const current = live.get(name ?? '');
        if (!current) throw new Error('Missing restored serving process');
        expect(await (await fetch(`http://127.0.0.1:${current.port}`)).text()).toBe(expected);
      }
    } finally {
      const closed = new Promise<void>(resolve => cluster.close(() => resolve()));
      cluster.closeAllConnections();
      await closed;
      await Promise.all([...children].map(async child => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exit = once(child, 'exit');
        if (child.connected) child.disconnect();
        await exit;
      }));
    }
  }, 45_000);

  it('plans a retained migration as a readiness gate through the actual adapter and backend path', async () => {
    const stateRoot = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-retained-gate-'));
    temporaryDirectories.push(stateRoot);
    const base = deploymentGraph();
    const root = base.nodes[0];
    if (!root) throw new Error('Expected root deployment node.');
    const artifact = retainedMigrationDeploymentNode(root.scope.connectionDigest);
    const graph: ApplicationDeploymentGraph = {
      ...base,
      nodes: [artifact, root],
      edges: [{ from: artifact.id, to: root.id, relationship: 'requiresReady' }],
    };
    const composition = kubernetesComposition(
      { name: 'alchemy-plan', apiVersion: 'testing.archimancy.com/v1alpha1', kind: 'AlchemyPlan',
        spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) },
      spec => { simple.ConfigMap({ id: 'application', name: spec.name, data: {} }); return { ready: true }; },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({ graph,
      root: bindTypeKroComposition(composition, { name: 'alchemy-plan' }, {
        factory: { namespace: 'alchemy-plan', waitForReady: false },
      }),
    });
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromOptions({
      clusters: [{ name: 'cluster', server: 'https://cluster.example.test', skipTLSVerify: true }],
      users: [{ name: 'user', token: 'not-read-during-plan' }],
      contexts: [{ name: 'context', user: 'user', cluster: 'cluster' }],
      currentContext: 'context',
    });
    const deployment = createApplicationAlchemyDeployment({
      graph,
      adapted,
      stateRoot,
      externalControllerKubeConfig: kubeConfig,
    });
    const plan = await deployment.plan();
    expect(plan.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'Archimancy.RetainedMigrationArtifactBinding' }),
      expect.objectContaining({ type: 'TypeKro.KroResource' }),
    ]));
    expect(planCapture.last?.resources[artifact.id]?.downstream).toContain('configmapAlchemyPlan');
  });

  it('plans from shared state without a lock, even while another host holds the writer lock, and writes nothing locally', async () => {
    const stateRoot = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-shared-plan-'));
    temporaryDirectories.push(stateRoot);
    const base = deploymentGraph();
    const root = base.nodes[0];
    if (!root) throw new Error('Expected root deployment node.');
    const artifact = retainedMigrationDeploymentNode(root.scope.connectionDigest);
    const graph: ApplicationDeploymentGraph = { ...base, nodes: [artifact, root], edges: [{ from: artifact.id, to: root.id, relationship: 'requiresReady' }] };
    const composition = kubernetesComposition(
      { name: 'alchemy-plan', apiVersion: 'testing.archimancy.com/v1alpha1', kind: 'AlchemyPlan',
        spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) },
      spec => { simple.ConfigMap({ id: 'application', name: spec.name, data: {} }); return { ready: true }; },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({ graph,
      root: bindTypeKroComposition(composition, { name: 'alchemy-plan' }, { factory: { namespace: 'alchemy-plan', waitForReady: false } }) });
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromOptions({
      clusters: [{ name: 'cluster', server: 'https://cluster.example.test', skipTLSVerify: true }],
      users: [{ name: 'user', token: 'not-read-during-plan' }],
      contexts: [{ name: 'context', user: 'user', cluster: 'cluster' }],
      currentContext: 'context',
    });
    const store = createApplicationMemoryObjectStore();
    const remoteState = applicationObjectStoreRemoteState({ store, prefix: 'products/notes/prod' });
    const deployment = createApplicationAlchemyDeployment({ graph, adapted, stateRoot, externalControllerKubeConfig: kubeConfig, remoteState });
    await remoteState.leaseProvider.acquire(deployment.stack, { owner: 'other-host:1', ttlMs: 60_000 });
    const plan = await deployment.plan();
    expect(plan.changes.length).toBeGreaterThan(0);
    expect([...store.objects.keys()]).toEqual([`products/notes/prod/leases/${deployment.stack.key}.json`]);
    expect(await readdir(stateRoot)).toEqual([]);
    // An apply, unlike a plan, refuses while the other host holds the lock.
    await expect(deployment.apply()).rejects.toThrow(/held by other-host:1/);
  });

  it('plans an injected Celld operator by observing its exact live CRD and Deployment before the fleet', async () => {
    const stateRoot = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-external-celld-'));
    temporaryDirectories.push(stateRoot);
    const base = deploymentGraph();
    const root = base.nodes[0];
    if (!root) throw new Error('Expected root deployment node.');
    const crd = celldFleetCustomResourceDefinitionManifest();
    const image = `registry.example.test:32080/celld/operator@sha256:${'a'.repeat(64)}`;
    const external = {
      id: 'external.celld.operator', kind: 'externalProvider' as const, contractVersion: 1 as const,
      source: {}, provider: { interface: 'CelldOperator', implementation: 'external-celld-operator-readiness', version: '1' },
      scope: root.scope, capabilities: { strategies: ['direct'] as const, alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ image }), inputs: {},
      outputs: [{ name: 'ready', type: 'boolean' as const, sensitivity: 'public' as const, persistence: 'state' as const }],
      lifecycle: { ownership: 'external' as const, deletion: 'none' as const, adoption: 'externalOnly' as const },
      spec: { resourceType: 'celldOperatorReadiness', controller: 'archimancy-alchemy-external-controller/v1',
        configuration: { context: 'orbstack', crd: { name: crd.metadata.name, uid: 'crd-uid' },
          controller: { namespace: 'celld-system', name: 'celld-operator', uid: 'deployment-uid',
            image, replicas: 2, serviceAccountName: 'celld-operator' } } },
    };
    const fleet: ApplicationKubernetesDirectDeploymentNode = {
      id: 'direct.celld.fleet', kind: 'kubernetesDirect', contractVersion: 1, source: {},
      provider: { interface: 'ActorRuntime', implementation: 'archimancy-celld-fleet-installation', version: '1' },
      scope: root.scope, capabilities: { strategies: ['direct'], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ name: 'fleet' }), inputs: {}, outputs: [],
      lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOrAdoptExact' },
      infrastructure: { apiVersion: 'archimancy.infrastructureSemantics/v1alpha1', scope: 'application',
        class: 'controller', compatibility: { version: '1' } },
      spec: { compositionId: 'fixture-fleet', reason: 'Test external operator ordering.', configuration: { name: 'fleet' } },
    };
    const graph: ApplicationDeploymentGraph = { ...base, nodes: [root, fleet, external], edges: [
      { from: external.id, to: fleet.id, relationship: 'requiresReady' },
      { from: fleet.id, to: root.id, relationship: 'requiresReady' },
    ] };
    const composition = kubernetesComposition(
      { name: 'alchemy-plan', apiVersion: 'testing.archimancy.com/v1alpha1', kind: 'AlchemyPlan',
        spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) },
      spec => { simple.ConfigMap({ id: 'application', name: spec.name, data: {} }); return { ready: true }; },
    );
    const fleetComposition = kubernetesComposition(
      { name: 'fixture-fleet', apiVersion: 'testing.archimancy.com/v1alpha1', kind: 'FixtureFleet',
        spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) },
      spec => { simple.ConfigMap({ id: 'fleet', name: spec.name, data: {} }); return { ready: true }; },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({ graph,
      root: bindTypeKroComposition(composition, { name: 'alchemy-plan' }, { factory: { namespace: 'alchemy-plan', waitForReady: false } }),
      direct: { [fleet.id]: bindTypeKroComposition(fleetComposition, { name: 'fleet' }, { factory: { namespace: 'alchemy-plan', waitForReady: false } }) },
    });
    expect(() => createApplicationAlchemyDeployment({ graph, adapted, stateRoot }))
      .toThrow(/requires the selected operation-host Kubernetes connection/u);
    const reads: string[] = [];
    const deployment = createApplicationAlchemyDeployment({ graph, adapted, stateRoot,
      externalControllerRead: async (_context, resource) => {
        reads.push(resource.kind);
        return resource.kind === 'CustomResourceDefinition'
          ? { ...crd, metadata: { ...crd.metadata, uid: 'crd-uid' }, status: { conditions: [
            { type: 'Established', status: 'True' }, { type: 'NamesAccepted', status: 'True' },
          ] } }
          : { apiVersion: 'apps/v1', kind: 'Deployment',
            metadata: { name: 'celld-operator', namespace: 'celld-system', uid: 'deployment-uid', generation: 3 },
            spec: { replicas: 2, template: { spec: { serviceAccountName: 'celld-operator',
              containers: [{ name: 'operator', image }] } } },
            status: { observedGeneration: 3, updatedReplicas: 2, readyReplicas: 2, availableReplicas: 2 } };
      },
    });
    const plan = await deployment.plan();
    expect(plan.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'Archimancy.ExternalKubernetesController' }),
    ]));
    expect(reads).toEqual(expect.arrayContaining(['CustomResourceDefinition', 'Deployment']));
    expect(planCapture.last?.resources['external.celld.operator']?.downstream).toContain('configmapFleet');
    expect(planCapture.last?.resources.configmapFleet?.downstream).toContain('configmapAlchemyPlan');
  });

  it('holds the operation lease and receipt lock through each infrastructure write', async () => {
    const calls: string[] = [];
    const declarations = new Map([
      ['first', { nodeId: 'provider.controller', executionRecord: 'record-first', resource: { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'system', name: 'first' } } }],
      ['second', { nodeId: 'provider.controller', executionRecord: 'record-second', resource: { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'system', name: 'second' } } }],
    ]);
    const lock = createInfrastructureReceiptLockForTest();
    const lease = {
      identity: { key: 'fixture', digest: digestApplicationDeploymentValue({ fixture: true }) },
      owner: 'fixture', token: 'fixture', acquiredAt: new Date().toISOString(),
      async heartbeat() { calls.push('lease'); },
      async assertCurrent() { calls.push('current'); },
      async release() {},
    };
    const gate = (name: 'first' | 'second') => authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'apply', name,
      { resource: simple.ConfigMap({ id: name, name, namespace: 'system', data: {} }), resourceId: name, artifactExecutionRecord: `record-${name}`, namespace: 'system', deploymentStrategy: 'direct' },
      { method: 'create', resource: { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name, namespace: 'system' } } },
      async (expectation) => {
        calls.push(`authorize:${expectation.transition.resources[0]?.name}`);
        return { resources: [{
          apiVersion: 'v1', kind: 'ConfigMap', name, namespace: 'system',
          expectedPresence: 'present', priorPresence: 'absent',
        }] };
      },
    );
    const first = await gate('first');
    expect(first).toMatchObject({ precondition: { operation: 'create' } });
    const pendingSecond = gate('second');
    await Promise.resolve();
    expect(calls).toEqual(['lease', 'current', 'authorize:first']);
    if (!first || !('release' in first)) throw new Error('Expected a held infrastructure permit.');
    await first.release?.();
    const second = await pendingSecond;
    expect(second).toMatchObject({ precondition: { operation: 'create' } });
    if (!second || !('release' in second)) throw new Error('Expected a second infrastructure permit.');
    await second.release?.();
    expect(calls).toEqual([
      'lease', 'current', 'authorize:first',
      'lease', 'current', 'authorize:second',
    ]);
  });

  it('preserves the first receipt failure across concurrent effects and later safety checks', async () => {
    const calls: string[] = [];
    const declarations = new Map([
      ['first', { nodeId: 'provider.controller', executionRecord: 'record-first', resource: { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'system', name: 'first' } } }],
      ['second', { nodeId: 'provider.controller', executionRecord: 'record-second', resource: { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'system', name: 'second' } } }],
    ]);
    const lock = createInfrastructureReceiptLockForTest();
    const lease = {
      identity: { key: 'fixture', digest: digestApplicationDeploymentValue({ fixture: true }) },
      owner: 'fixture', token: 'fixture', acquiredAt: new Date().toISOString(),
      async heartbeat() { calls.push('lease'); },
      async assertCurrent() { calls.push('current'); },
      async release() {},
    };
    let enterFirst = () => {};
    const firstEntered = new Promise<void>((resolve) => { enterFirst = resolve; });
    let failFirst = (_cause: Error) => {};
    const firstAdmission = new Promise<never>((_resolve, reject) => { failFirst = reject; });
    const gate = (name: 'first' | 'second') => authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'apply', name,
      { resource: simple.ConfigMap({ id: name, name, namespace: 'system', data: {} }), resourceId: name, artifactExecutionRecord: `record-${name}`, namespace: 'system', deploymentStrategy: 'direct' },
      { method: 'create', resource: { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name, namespace: 'system' } } },
      async () => {
        calls.push(`authorize:${name}`);
        if (name === 'first') {
          enterFirst();
          return firstAdmission;
        }
        throw new Error('A sibling must not renew after the first safety failure.');
      },
    );
    const first = gate('first');
    await firstEntered;
    const second = gate('second');
    const cause = new Error('Protected cluster content changed after discovery.');
    failFirst(cause);
    await expect(first).rejects.toBe(cause);
    await expect(second).rejects.toBe(cause);
    await expect(lock.run(async () => { calls.push('later safety check'); })).rejects.toBe(cause);
    expect(calls).toEqual(['lease', 'current', 'authorize:first']);
  });

  it('lets a declared Namespace teardown remove its own unclaimed contents, and nothing else', async () => {
    const namespace = { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'workloads' } };
    const claimedVolume = { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name: 'claimed', namespace: 'workloads' } };
    const declarations = new Map([
      ['namespace', { nodeId: 'provider.controller', executionRecord: 'record-namespace', resource: namespace }],
      ['claimed', { nodeId: 'provider.controller', executionRecord: 'record-claimed', resource: claimedVolume }],
    ]);
    const props = {
      resource: kubernetesNamespace({ id: 'namespace', metadata: { name: 'workloads' } }),
      artifactExecutionRecord: 'record-namespace', namespace: 'workloads', deploymentStrategy: 'direct' as const,
    };
    const lease = {
      identity: { key: 'fixture', digest: digestApplicationDeploymentValue({ fixture: true }) },
      owner: 'fixture', token: 'fixture', acquiredAt: new Date().toISOString(),
      async heartbeat() {}, async release() {},
    };
    const volume = (name: string, inNamespace = 'workloads') =>
      ({ method: 'delete' as const, resource: { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name, namespace: inNamespace } } });
    const refuse = async () => { throw new Error('Contained cleanup must not need its own transition.'); };
    const liveVolumes = new Map([['data-0', { metadata: { name: 'data-0', namespace: 'workloads', uid: 'volume-uid', resourceVersion: '17' } }]]);
    const readLive = async (resource: { readonly name: string; readonly namespace?: string }) =>
      resource.namespace === 'workloads' ? liveVolumes.get(resource.name) : undefined;
    const lock = createInfrastructureReceiptLockForTest();
    // Before the Namespace's own teardown is admitted, its contents are not TypeKro's to delete.
    await expect(authorizeInfrastructureMutationForTest(declarations, createInfrastructureReceiptLockForTest(), lease, 'destroy', 'namespace', props,
      volume('data-0'), refuse)).rejects.toThrow(/changed an infrastructure resource identity/u);
    const teardown = await authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'destroy', 'namespace', props,
      { method: 'delete', resource: namespace },
      async () => ({ resources: [{ apiVersion: 'v1', kind: 'Namespace', name: 'workloads',
        expectedPresence: 'absent', priorPresence: 'present', priorUid: 'namespace-uid', priorResourceVersion: '4' }] }),
    );
    expect(teardown).toMatchObject({ precondition: { operation: 'update', uid: 'namespace-uid', resourceVersion: '4' } });
    if (!teardown || !('release' in teardown)) throw new Error('Expected a Namespace teardown permit.');
    await teardown.release?.();
    // TypeKro then deletes the Namespace's volumes. The Namespace declaration is guarded, and TypeKro refuses a
    // guarded effect that gets no decision, so each contained delete is bound to its live incumbent.
    const contained = await authorizeInfrastructureMutationForTest(declarations, lock, lease, 'destroy', 'namespace', props,
      volume('data-0'), refuse, readLive);
    expect(contained).toMatchObject({ precondition: { operation: 'update', uid: 'volume-uid', resourceVersion: '17' } });
    if (!contained || !('release' in contained)) throw new Error('Expected a contained teardown permit.');
    await contained.release?.();
    const gone = await authorizeInfrastructureMutationForTest(declarations, lock, lease, 'destroy', 'namespace', props,
      volume('data-1'), refuse, readLive);
    expect(gone).toMatchObject({ skip: 'already-absent' });
    if (!gone || !('release' in gone)) throw new Error('Expected an already-absent permit.');
    await gone.release?.();
    // A claimed resource keeps its own transition, another Namespace is not contained, and apply never cascades.
    await expect(authorizeInfrastructureMutationForTest(declarations, lock, lease, 'destroy', 'namespace', props,
      volume('claimed'), refuse)).rejects.toThrow(/changed an infrastructure resource identity/u);
    await expect(authorizeInfrastructureMutationForTest(declarations, lock, lease, 'destroy', 'namespace', props,
      volume('data-0', 'elsewhere'), refuse)).rejects.toThrow(/changed an infrastructure resource identity/u);
    await expect(authorizeInfrastructureMutationForTest(declarations, lock, lease, 'apply', 'namespace', props,
      volume('data-0'), refuse)).rejects.toThrow(/changed an infrastructure resource identity/u);
    // Without a live reader the contents cannot be bound, so the teardown fails closed.
    const unread = createInfrastructureReceiptLockForTest();
    const unreadTeardown = await authorizeInfrastructureMutationForTest(
      declarations, unread, lease, 'destroy', 'namespace', props,
      { method: 'delete', resource: namespace },
      async () => ({ resources: [{ apiVersion: 'v1', kind: 'Namespace', name: 'workloads',
        expectedPresence: 'absent', priorPresence: 'present', priorUid: 'namespace-uid', priorResourceVersion: '4' }] }),
    );
    if (!unreadTeardown || !('release' in unreadTeardown)) throw new Error('Expected a Namespace teardown permit.');
    await unreadTeardown.release?.();
    await expect(authorizeInfrastructureMutationForTest(declarations, unread, lease, 'destroy', 'namespace', props,
      volume('data-0'), refuse)).rejects.toThrow(/no live Kubernetes reader/u);
  });

  it('uses the signed incumbent for update and skips a proven absent teardown', async () => {
    const resource = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'guarded', namespace: 'system' } };
    const declarations = new Map([
      ['guarded', { nodeId: 'provider.controller', executionRecord: 'record-guarded', resource }],
    ]);
    const props = {
      resource: simple.ConfigMap({ id: 'guarded', name: 'guarded', namespace: 'system', data: {} }),
      artifactExecutionRecord: 'record-guarded', namespace: 'system', deploymentStrategy: 'direct' as const,
    };
    const lease = {
      identity: { key: 'fixture', digest: digestApplicationDeploymentValue({ fixture: true }) },
      owner: 'fixture', token: 'fixture', acquiredAt: new Date().toISOString(),
      async heartbeat() {}, async release() {},
    };
    const lock = createInfrastructureReceiptLockForTest();
    const updated = await authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'apply', 'guarded', props,
      { method: 'patch', resource },
      async () => ({ resources: [{ apiVersion: 'v1', kind: 'ConfigMap', name: 'guarded', namespace: 'system',
        expectedPresence: 'present', priorPresence: 'present', priorUid: 'incumbent', priorResourceVersion: '9' }] }),
    );
    expect(updated).toMatchObject({ precondition: { operation: 'update', uid: 'incumbent', resourceVersion: '9' } });
    if (!updated || !('release' in updated)) throw new Error('Expected an update permit.');
    await updated.release?.();
    const absentApply = await authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'apply', 'guarded', props,
      { method: 'patch', resource },
      async () => ({ resources: [{ apiVersion: 'v1', kind: 'ConfigMap', name: 'guarded', namespace: 'system',
        expectedPresence: 'present', priorPresence: 'absent' }] }),
    );
    expect(absentApply).toMatchObject({ precondition: { operation: 'create' } });
    if (!absentApply || !('release' in absentApply)) throw new Error('Expected a create permit.');
    await absentApply.release?.();
    const presentDelete = await authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'destroy', 'guarded', props,
      { method: 'delete', resource },
      async () => ({ resources: [{ apiVersion: 'v1', kind: 'ConfigMap', name: 'guarded', namespace: 'system',
        expectedPresence: 'absent', priorPresence: 'present', priorUid: 'incumbent', priorResourceVersion: '10' }] }),
    );
    expect(presentDelete).toMatchObject({
      precondition: { operation: 'update', uid: 'incumbent', resourceVersion: '10' },
    });
    if (!presentDelete || !('release' in presentDelete)) throw new Error('Expected a present delete permit.');
    await presentDelete.release?.();
    const absent = await authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'destroy', 'guarded', props,
      { method: 'delete', resource },
      async () => ({ resources: [{ apiVersion: 'v1', kind: 'ConfigMap', name: 'guarded', namespace: 'system',
        expectedPresence: 'absent', priorPresence: 'absent' }] }),
    );
    expect(absent).toMatchObject({ skip: 'already-absent' });
    if (!absent || !('release' in absent)) throw new Error('Expected an absent delete permit.');
    await absent.release?.();
    await expect(authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'apply', 'guarded', props,
      { method: 'create', resource: { ...resource, metadata: { ...resource.metadata, name: 'other' } } },
      async () => { throw new Error('A drifted resource must not reach admission.'); },
    )).rejects.toThrow(/changed an infrastructure resource identity/u);
  });

  it('fences a claimed declaration after both its record and Kubernetes identity drift', async () => {
    const resource = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'guarded', namespace: 'system' } };
    const declarations = new Map([
      ['guarded', { nodeId: 'provider.controller', executionRecord: 'record-guarded', resource }],
    ]);
    const lock = createInfrastructureReceiptLockForTest();
    const lease = {
      identity: { key: 'fixture', digest: digestApplicationDeploymentValue({ fixture: true }) },
      owner: 'fixture', token: 'fixture', acquiredAt: new Date().toISOString(),
      async heartbeat() {}, async release() {},
    };
    const drifted = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'changed', namespace: 'system' } };
    let authorizations = 0;
    const first = authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'apply', 'guarded',
      { resource: simple.ConfigMap({ id: 'changed', name: 'changed', namespace: 'system', data: {} }), artifactExecutionRecord: 'record-changed', namespace: 'system', deploymentStrategy: 'direct' },
      { method: 'create', resource: drifted },
      async () => { authorizations += 1; throw new Error('Drifted claim reached authority.'); },
    );
    await expect(first).rejects.toThrow(/changed an infrastructure resource identity/u);
    await expect(lock.run(async () => { authorizations += 1; })).rejects.toThrow(/changed an infrastructure resource identity/u);
    expect(authorizations).toBe(0);
  });

  it('fences an unclaimed direct effect that overlaps a claimed Kubernetes identity', async () => {
    const resource = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'guarded', namespace: 'system' } };
    const declarations = new Map([
      ['guarded', { nodeId: 'provider.controller', executionRecord: 'record-guarded', resource }],
    ]);
    const lease = {
      identity: { key: 'fixture', digest: digestApplicationDeploymentValue({ fixture: true }) },
      owner: 'fixture', token: 'fixture', acquiredAt: new Date().toISOString(),
      async heartbeat() {}, async release() {},
    };
    const lock = createInfrastructureReceiptLockForTest();
    let authorizations = 0;
    await expect(authorizeInfrastructureMutationForTest(
      declarations, lock, lease, 'apply', 'unclaimed',
      { resource: simple.ConfigMap({ id: 'collider', name: 'guarded', namespace: 'system', data: {} }), artifactExecutionRecord: 'record-other', namespace: 'system', deploymentStrategy: 'direct' },
      { method: 'patch', resource },
      async () => { authorizations += 1; return undefined; },
    )).rejects.toThrow(/overlaps claimed Kubernetes infrastructure/u);
    await expect(lock.run(async () => { authorizations += 1; })).rejects.toThrow(/overlaps claimed Kubernetes infrastructure/u);
    expect(authorizations).toBe(0);

    const ordinary = await authorizeInfrastructureMutationForTest(
      declarations, createInfrastructureReceiptLockForTest(), lease, 'apply', 'ordinary',
      { resource: simple.ConfigMap({ id: 'ordinary', name: 'ordinary', namespace: 'system', data: {} }), artifactExecutionRecord: 'record-ordinary', namespace: 'system', deploymentStrategy: 'direct' },
      { method: 'patch', resource: { ...resource, metadata: { ...resource.metadata, name: 'ordinary' } } },
      async () => { authorizations += 1; return undefined; },
    );
    expect(ordinary).toBeUndefined();
    expect(authorizations).toBe(0);
  });

  it('rejects a forged provider discovery receipt before low-level Alchemy effects', async () => {
    const stateRoot = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-alchemy-discovery-'));
    temporaryDirectories.push(stateRoot);
    const base = deploymentGraph();
    const directBase: ApplicationKubernetesDirectDeploymentNode = {
      id: 'direct.infrastructure.fixture', kind: 'kubernetesDirect', contractVersion: 1, source: {},
      provider: { interface: 'ClusterFixture', implementation: 'typekro', version: '1' },
      scope: base.nodes[0]!.scope,
      capabilities: { strategies: ['direct'], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ name: 'fixture' }),
      inputs: {}, outputs: [],
      lifecycle: { ownership: 'shared', deletion: 'retain', adoption: 'createOrAdoptExact' },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1', scope: 'cluster', class: 'controller',
        compatibility: { version: '1' },
      },
      spec: { compositionId: 'fixture-provider', reason: 'Test provider discovery fencing.', configuration: { name: 'fixture', namespace: 'archimancy-system' } },
    };
    const direct = { ...directBase, clusterInfrastructure: [deriveApplicationClusterInfrastructureClaim(directBase)] };
    const graph: ApplicationDeploymentGraph = {
      ...base, nodes: [direct, ...base.nodes],
      edges: [{ from: direct.id, to: 'kubernetes.application', relationship: 'requiresReady' }],
    };
    let now = new Date('2026-09-24T00:00:00.000Z');
    const discovery = createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
      client: { async read(): Promise<Readonly<Record<string, unknown>>> { throw { statusCode: 404 }; }, async list() { return []; } },
      clusterIdentity: 'kubernetes-cluster/alchemy-fixture', providerBindingIdentity: 'provider-binding/alchemy-test',
      providerBindingDigest: digestApplicationDeploymentValue({ binding: 'alchemy-test' }),
      connectionDigest: graph.metadata.identity.connection.digest,
      now: () => now,
    });
    const provider = kubernetesComposition(
      { name: 'fixture-provider', apiVersion: 'testing.archimancy.com/v1alpha1', kind: 'FixtureProvider', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) },
      (spec) => { simple.ConfigMap({ id: 'fixture', name: spec.name, data: {} }); return { ready: true }; },
    );
    const root = kubernetesComposition(
      { name: 'alchemy-plan', apiVersion: 'testing.archimancy.com/v1alpha1', kind: 'AlchemyPlan', spec: type({ name: 'string' }), status: type({ ready: 'boolean' }) },
      (spec) => { simple.ConfigMap({ id: 'application', name: spec.name, data: {} }); return { ready: true }; },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph,
      root: bindTypeKroComposition(root, { name: 'alchemy-plan' }, { factory: { namespace: 'archimancy-system', waitForReady: false } }),
      direct: { [direct.id]: bindTypeKroComposition(provider, { name: 'fixture' }, { factory: { namespace: 'archimancy-system', waitForReady: false } }) },
      infrastructureSafety: discovery,
    });
    const receipt = adapted.infrastructureReceipts[0];
    if (!receipt) throw new Error('Expected provider discovery receipt.');
    now = new Date('2026-09-24T00:00:06.000Z');
    const renewed = new Map([[receipt.nodeId, receipt]]);
    await verifyInfrastructureReceiptsForTest({
      graph, adapted, infrastructureSafety: discovery, stateRoot,
    }, renewed);
    expect(Date.parse(renewed.get(receipt.nodeId)?.expiresAt ?? '')).toBeGreaterThan(now.getTime());
    expect(() => createApplicationAlchemyDeployment({
      graph,
      adapted,
      infrastructureSafety: { discover: async () => receipt, authorize: async () => receipt } as never,
      stateRoot,
    })).toThrow(/provider-issued Kubernetes infrastructure safety capability is required/u);
    let cleanupCalls = 0;
    const deployment = createApplicationAlchemyDeployment({
      graph,
      adapted: { ...adapted, infrastructureReceipts: [{ ...receipt, nonce: 'forged' }] },
      infrastructureSafety: discovery,
      stateRoot,
      beforeDestroy: async () => { cleanupCalls += 1; },
    });
    await expect(deployment.plan()).rejects.toThrow(/authority proof is invalid/u);
    await expect(deployment.apply()).rejects.toThrow(/authority proof is invalid/u);
    await expect(deployment.destroy()).rejects.toThrow(/authority proof is invalid/u);
    expect(cleanupCalls).toBe(0);
  });

  it('renews the operation-host receipt across PVC creation, Deployment creation and controller binding', async () => {
    const base = deploymentGraph();
    const baseNode = base.nodes[0];
    if (!baseNode) throw new Error('Expected a base deployment node.');
    const directBase: ApplicationKubernetesDirectDeploymentNode = {
      id: 'direct.infrastructure.fixture', kind: 'kubernetesDirect', contractVersion: 1, source: {},
      provider: { interface: 'ClusterFixture', implementation: 'typekro', version: '1' },
      scope: baseNode.scope,
      capabilities: { strategies: ['direct'], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ name: 'fixture' }),
      inputs: {}, outputs: [],
      lifecycle: { ownership: 'shared', deletion: 'retain', adoption: 'createOrAdoptExact' },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1', scope: 'cluster', class: 'storage',
        compatibility: { version: '1' },
      },
      spec: { compositionId: 'fixture-provider', reason: 'Receipt renewal fixture.', configuration: { name: 'fixture' } },
    };
    const infrastructureClaim = deriveApplicationClusterInfrastructureClaim(directBase);
    const node = { ...directBase, clusterInfrastructure: [infrastructureClaim] };
    const graph: ApplicationDeploymentGraph = { ...base, nodes: [node, ...base.nodes] };
    const claim = {
      apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { namespace: 'archimancy-system', name: 'fixture-data' },
      spec: { storageClassName: 'local-path', accessModes: ['ReadWriteOnce'] },
    };
    const workload = {
      apiVersion: 'apps/v1', kind: 'Deployment',
      metadata: { namespace: 'archimancy-system', name: 'fixture-service' },
      spec: { replicas: 1 },
    };
    const request: ApplicationClusterInfrastructureDiscoveryRequest = {
      graphIdentity: graph.metadata.identity, node, claim: infrastructureClaim,
      resourceType: infrastructureClaim.resourceType,
      identity: infrastructureClaim.identity,
      compatibilityDigest: infrastructureClaim.compatibilityDigest,
      resources: [claim, workload],
    };
    let claimPresent = false;
    let workloadPresent = false;
    let claimBound = false;
    let discovery: ReturnType<typeof createApplicationKubernetesInfrastructureSafetyCapabilityForTest>;
    discovery = createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
      client: {
        async read(header) {
          if (header.kind === 'PersistentVolume') return {
            metadata: { name: 'fixture-volume', uid: 'volume-uid', resourceVersion: '11' },
            spec: { storageClassName: 'local-path', claimRef: {
              apiVersion: 'v1', kind: 'PersistentVolumeClaim', namespace: 'archimancy-system',
              name: 'fixture-data', uid: 'claim-uid',
            } },
          };
          if (header.kind === 'Deployment' && !workloadPresent) throw { statusCode: 404 };
          if (header.kind === 'PersistentVolumeClaim' && !claimPresent) throw { statusCode: 404 };
          const resource = header.kind === 'Deployment' ? workload : claim;
          const stamped = bindKubernetesInfrastructureDiscoveryMetadata(resource, request, discovery);
          const metadata = stamped.metadata as Record<string, unknown>;
          return { ...stamped,
            metadata: { ...metadata, uid: header.kind === 'Deployment' ? 'workload-uid' : 'claim-uid',
              resourceVersion: claimBound ? '8' : '7',
              annotations: { ...(metadata.annotations as Record<string, string>),
                ...(header.kind === 'PersistentVolumeClaim' && claimBound
                  ? { 'volume.kubernetes.io/storage-provisioner': 'fixture.test/provisioner' } : {}) } },
            ...(header.kind === 'PersistentVolumeClaim'
              ? { spec: { ...claim.spec, ...(claimBound ? { volumeName: 'fixture-volume' } : {}) } } : {}),
          };
        },
        async list() { return []; },
      },
      clusterIdentity: 'kubernetes-cluster/alchemy-fixture', providerBindingIdentity: 'provider-binding/alchemy-test',
      providerBindingDigest: digestApplicationDeploymentValue({ binding: 'alchemy-test' }),
      connectionDigest: graph.metadata.identity.connection.digest,
    });
    const initial = await discovery.discover(request);
    const receipts = new Map([[node.id, initial]]);
    const options = {
      graph, infrastructureSafety: discovery,
      adapted: { direct: [{ deploymentNodeId: node.id,
        declarations: [{ props: { resource: claim } }, { props: { resource: workload } }] }],
        infrastructureReceipts: [initial] },
    } as never;
    const authorize = (resource: typeof claim | typeof workload) => verifyInfrastructureReceiptsForTest(
      options, receipts, { nodeId: node.id, transition: { resources: [{
        apiVersion: resource.apiVersion, kind: resource.kind,
        namespace: 'archimancy-system', name: resource.metadata.name, expectedPresence: 'present',
      }] } },
    );
    expect((await authorize(claim))?.resources[0]?.priorPresence).toBe('absent');
    claimPresent = true;
    await verifyInfrastructureReceiptsForTest(options, receipts);
    expect((await authorize(workload))?.resources[0]?.priorPresence).toBe('absent');
    workloadPresent = true;
    claimBound = true;
    await verifyInfrastructureReceiptsForTest(options, receipts);
    expect(receipts.get(node.id)?.expectedTransition).toBeUndefined();
    expect(receipts.get(node.id)?.resources.find(resource => resource.kind === 'PersistentVolumeClaim'))
      .toMatchObject({ pvcVolumeName: 'fixture-volume', pvcVolumeUid: 'volume-uid' });
  });

  it('authorizes the target after a slow later infrastructure renewal', async () => {
    const base = deploymentGraph();
    const scope = base.nodes[0]?.scope;
    if (!scope) throw new Error('Expected a base deployment scope.');
    const makeNode = (name: string): ApplicationKubernetesDirectDeploymentNode => ({
      id: `direct.infrastructure.${name}`, kind: 'kubernetesDirect', contractVersion: 1, source: {},
      provider: { interface: 'ClusterFixture', implementation: 'typekro', version: '1' },
      scope, capabilities: { strategies: ['direct'], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ name }), inputs: {}, outputs: [],
      lifecycle: { ownership: 'shared', deletion: 'retain', adoption: 'createOrAdoptExact' },
      infrastructure: { apiVersion: 'archimancy.infrastructureSemantics/v1alpha1', scope: 'cluster',
        class: 'controller', compatibility: { version: '1' } },
      spec: { compositionId: `fixture-${name}`, reason: 'Fresh target authority fixture.', configuration: { name } },
    });
    const firstBase = makeNode('first');
    const laterBase = makeNode('later');
    const first = { ...firstBase, clusterInfrastructure: [deriveApplicationClusterInfrastructureClaim(firstBase)] };
    const later = { ...laterBase, clusterInfrastructure: [deriveApplicationClusterInfrastructureClaim(laterBase)] };
    const graph: ApplicationDeploymentGraph = { ...base, nodes: [first, later, ...base.nodes] };
    const resource = (name: string) => ({ apiVersion: 'v1', kind: 'ConfigMap',
      metadata: { namespace: 'system', name }, data: { value: name } });
    let now = new Date('2026-09-25T00:00:00.000Z');
    let delayLaterRead = false;
    const safety = createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
      client: {
        async read(header) {
          if (delayLaterRead && header.metadata.name === 'later') {
            now = new Date(now.getTime() + 6_000);
            delayLaterRead = false;
          }
          throw { statusCode: 404 };
        },
        async list() { return []; },
      },
      clusterIdentity: 'kubernetes-cluster/fresh-target',
      providerBindingIdentity: 'kubernetes-api/fresh-target',
      providerBindingDigest: digestApplicationDeploymentValue({ binding: 'fresh-target' }),
      connectionDigest: graph.metadata.identity.connection.digest,
      now: () => now,
    });
    const request = (node: typeof first, name: string): ApplicationClusterInfrastructureDiscoveryRequest => {
      const claim = node.clusterInfrastructure[0];
      if (!claim) throw new Error('Expected an infrastructure claim.');
      return { graphIdentity: graph.metadata.identity, node, claim,
        resourceType: claim.resourceType, identity: claim.identity,
        compatibilityDigest: claim.compatibilityDigest, resources: [resource(name)] };
    };
    const firstRequest = request(first, 'first');
    const laterRequest = request(later, 'later');
    const firstReceipt = await safety.discover(firstRequest);
    const laterReceipt = await safety.discover(laterRequest);
    const receipts = new Map([[first.id, firstReceipt], [later.id, laterReceipt]]);
    const adapted = { direct: [
      { deploymentNodeId: first.id, declarations: [{ props: { resource: resource('first') } }] },
      { deploymentNodeId: later.id, declarations: [{ props: { resource: resource('later') } }] },
    ], infrastructureReceipts: [firstReceipt, laterReceipt] };
    delayLaterRead = true;
    const transition = await verifyInfrastructureReceiptsForTest({ graph, adapted, infrastructureSafety: safety } as never,
      receipts, { nodeId: first.id, transition: { resources: [{ apiVersion: 'v1', kind: 'ConfigMap',
        namespace: 'system', name: 'first', expectedPresence: 'present' }] } });
    expect(transition?.resources[0]?.priorPresence).toBe('absent');
    expect(Date.parse(receipts.get(first.id)?.expiresAt ?? '')).toBeGreaterThan(now.getTime());
    expect(receipts.get(first.id)?.observedAt).toBe(now.toISOString());
  });

  it("retains external lifecycle prerequisites for TypeKro consumers", () => {
    const graph = deploymentGraph();
    const providerNode = graph.nodes.find(
      (node) => node.id === "kubernetes.application",
    );
    if (!providerNode) throw new Error("Expected the application deployment node.");
    const external = {
      id: "external.actor-runtime.authorization",
      kind: "externalProvider",
      contractVersion: 1,
      source: {},
      provider: { interface: "Secret", implementation: "generated", version: "1" },
      scope: providerNode.scope,
      capabilities: { strategies: ["direct"], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ name: "actor-runtime" }),
      inputs: {},
      outputs: [],
      lifecycle: { ownership: "application", deletion: "delete", adoption: "createOrAdoptExact" },
      spec: { resourceType: "secret", controller: "test", referenceMode: "staticIdentity", configuration: {} },
    } as const;
    const withSecret: ApplicationDeploymentGraph = {
      ...graph,
      nodes: [...graph.nodes, external],
      edges: [{
        from: external.id,
        to: "kubernetes.application",
        relationship: "requiresReady",
      }],
    };

    expect(typeKroGroupPrerequisites(withSecret, "kubernetes.application"))
      .toEqual([external.id]);
  });

  it("preflights TypeKro instance deletion in reverse graph dependency order", async () => {
    const calls: string[] = [];
    const graph = deploymentGraph();
    const providerNode: ApplicationKubernetesDirectDeploymentNode = {
      id: "direct.provider",
      kind: "kubernetesDirect",
      contractVersion: 1,
      source: {},
      provider: { interface: "Test", implementation: "typekro", version: "1" },
      scope: graph.nodes[0]!.scope,
      capabilities: { strategies: ["direct"], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ name: "provider" }),
      inputs: {},
      outputs: [],
      lifecycle: {
        ownership: "application",
        deletion: "delete",
        adoption: "createOrAdoptExact",
      },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1',
        scope: 'application',
        class: 'application',
        compatibility: { composition: 'test-gateway' },
      },
      spec: {
        compositionId: "provider",
        reason: "Verify reverse dependency teardown.",
        configuration: { name: "provider" },
        ownership: "application",
        deletion: "delete",
      },
    };
    const orderedGraph: ApplicationDeploymentGraph = {
      ...graph,
      nodes: [...graph.nodes, providerNode],
      edges: [{ from: providerNode.id, to: "kubernetes.application", relationship: "requiresReady" }],
    };
    const binding = (id: string) => ({
      compositionId: id,
      inspect: () => ({}) as never,
      plan: () => ({}) as never,
      declarations: async () => [],
      deleteInstance: async (strategy: "direct" | "kro") => { calls.push(`${id}:${strategy}`); },
    });

    await deleteApplicationTypeKroInstances(
      orderedGraph,
      {
        root: { deploymentNodeId: "kubernetes.application", strategy: "direct" },
        direct: [{ deploymentNodeId: providerNode.id, strategy: "direct" }],
      } as never,
      binding("root"),
      { [providerNode.id]: binding("provider") },
      async () => { calls.push('gate'); return undefined; },
    );

    expect(calls).toEqual([
      "root:direct", "gate",
      "provider:direct", "gate",
    ]);
  });

  it('accepts state-changing TypeKro cleanup and fences unrelated cleanup drift', async () => {
    const base = deploymentGraph();
    const scope = base.nodes[0]?.scope;
    if (!scope) throw new Error('Deployment graph fixture is missing its root scope.');
    const resources = [
      { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'archimancy-system', name: 'first' } },
      { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'archimancy-system', name: 'second' } },
    ];
    const nodeBase: ApplicationKubernetesDirectDeploymentNode = {
      id: 'direct.infrastructure.cleanup', kind: 'kubernetesDirect', contractVersion: 1, source: {},
      provider: { interface: 'ClusterController', implementation: 'fixture', version: '1' },
      scope,
      capabilities: { strategies: ['direct'], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ name: 'cleanup' }), inputs: {}, outputs: [],
      lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOrAdoptExact' },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1', scope: 'cluster', class: 'controller', compatibility: { version: '1' },
      },
      spec: { compositionId: 'cleanup', reason: 'State-changing cleanup fixture.', configuration: {} },
    };
    const claim = deriveApplicationClusterInfrastructureClaim(nodeBase);
    const node = { ...nodeBase, clusterInfrastructure: [claim] };
    const graph: ApplicationDeploymentGraph = {
      ...base,
      nodes: [node, ...base.nodes],
      edges: [{ from: node.id, to: 'kubernetes.application', relationship: 'requiresReady' }],
    };
    const adapted = {
      root: { deploymentNodeId: 'kubernetes.application', strategy: 'direct', declarations: [] },
      direct: [{
        deploymentNodeId: node.id,
        strategy: 'direct',
        declarations: resources.map((resource, index) => ({ id: `cleanup-${index}`, props: { resource } })),
      }],
    } as never;
    const request: ApplicationClusterInfrastructureDiscoveryRequest = {
      graphIdentity: graph.metadata.identity,
      node,
      claim,
      resourceType: claim.resourceType,
      identity: claim.identity,
      compatibilityDigest: claim.compatibilityDigest,
      resources,
    };

    let latestTrace: string[] = [];
    const run = async (drift: boolean) => {
      const present = [true, true];
      let secondVersion = '1';
      let secondData = 'original';
      const trace: string[] = [];
      latestTrace = trace;
      let safety: ReturnType<typeof createApplicationKubernetesInfrastructureSafetyCapabilityForTest>;
      const client = {
        async read(resource: { metadata: { name: string } }) {
          const index = resource.metadata.name === 'first' ? 0 : 1;
          if (!present[index]) throw { statusCode: 404 };
          const desired = resources[index];
          if (!desired) throw new Error(`Missing desired resource ${index}.`);
          const stamped = bindKubernetesInfrastructureDiscoveryMetadata(desired, request, safety);
          return { ...stamped, ...(index === 1 ? { data: { value: secondData } } : {}),
            metadata: { ...(stamped.metadata as object), uid: `uid-${index}`, resourceVersion: index === 1 ? secondVersion : '1' } };
        },
        async list() { return []; },
      };
      safety = createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
        client,
        clusterIdentity: 'kubernetes-cluster/alchemy-cleanup',
        providerBindingIdentity: 'kubernetes-api/alchemy-cleanup',
        providerBindingDigest: digestApplicationDeploymentValue({ binding: 'alchemy-cleanup' }),
        connectionDigest: graph.metadata.identity.connection.digest,
      });
      let receipt = await safety.discover(request);
      const binding = (id: string, cleanup = false) => ({
        compositionId: id,
        inspect: () => ({}) as never,
        plan: () => ({}) as never,
        declarations: async () => [],
        deleteInstance: async (_strategy: 'direct' | 'kro', options?: {
          beforeDeleteResource: (resource: { apiVersion: string; kind: string; name: string; namespace?: string }) => Promise<{ presence: 'absent' } | { presence: 'present'; uid: string; resourceVersion: string }>;
        }) => {
          if (cleanup && options) {
            for (const [index, desired] of resources.entries()) {
              const metadata = desired.metadata as { name: string; namespace?: string };
              trace.push(`authorize:${metadata.name}`);
              const authorization = await options.beforeDeleteResource({
                apiVersion: desired.apiVersion,
                kind: desired.kind,
                name: metadata.name,
                ...(metadata.namespace ? { namespace: metadata.namespace } : {}),
              });
              if (authorization.presence === 'absent') continue;
              trace.push(`delete:${metadata.name}:${authorization.uid}:${authorization.resourceVersion}`);
              present[index] = false;
              if (index === 0 && drift) {
                secondVersion = '2';
                secondData = 'changed';
              }
            }
          }
        },
      });
      await deleteApplicationTypeKroInstances(
        graph,
        adapted,
        binding('root'),
        { [node.id]: binding('provider', true) },
        async (expectation) => {
          receipt = await safety.authorize(
            request,
            receipt,
            expectation?.nodeId === node.id ? expectation.transition : undefined,
          );
          return receipt.expectedTransition;
        },
      );
      return { present, trace };
    };

    await expect(run(false)).resolves.toEqual({
      present: [false, false],
      trace: [
        'authorize:first', 'delete:first:uid-0:1',
        'authorize:second', 'delete:second:uid-1:1',
      ],
    });
    await expect(run(true)).rejects.toThrow(/changed after discovery/u);
    expect(latestTrace).toEqual([
      'authorize:first', 'delete:first:uid-0:1', 'authorize:second',
    ]);
  });

  it("leaves application-owned Namespace teardown to Alchemy after external dependents", async () => {
    const calls: string[] = [];
    const graph = deploymentGraph();
    const scope = graph.nodes[0]?.scope;
    if (!scope) throw new Error("Deployment graph fixture is missing its root.");
    const namespaceNode: ApplicationKubernetesDirectDeploymentNode = {
      id: "direct.namespace.workload",
      kind: "kubernetesDirect",
      contractVersion: 1,
      source: {},
      provider: { interface: "Namespace", implementation: "typekro", version: "1" },
      scope,
      capabilities: { strategies: ["direct"], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ name: "workload" }),
      inputs: {},
      outputs: [],
      lifecycle: {
        ownership: "application",
        deletion: "delete",
        adoption: "createOrAdoptExact",
      },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1',
        scope: 'cluster',
        class: 'namespace',
        compatibility: { name: 'workload' },
      },
      spec: {
        compositionId: "archimancy-namespace",
        reason: "Contain application and external-provider resources.",
        configuration: { name: "workload" },
        ownership: "application",
        deletion: "delete",
      },
    };
    const orderedGraph: ApplicationDeploymentGraph = {
      ...graph,
      nodes: [...graph.nodes, namespaceNode],
      edges: [{
        from: namespaceNode.id,
        to: "kubernetes.application",
        relationship: "requiresReady",
      }],
    };
    const binding = (id: string) => ({
      compositionId: id,
      inspect: () => ({}) as never,
      plan: () => ({}) as never,
      declarations: async () => [],
      deleteInstance: async (strategy: "direct" | "kro") => { calls.push(`${id}:${strategy}`); },
    });

    await deleteApplicationTypeKroInstances(
      orderedGraph,
      {
        root: { deploymentNodeId: "kubernetes.application", strategy: "direct" },
        direct: [{ deploymentNodeId: namespaceNode.id, strategy: "direct" }],
      } as never,
      binding("root"),
      { [namespaceNode.id]: binding("namespace") },
    );

    expect(calls).toEqual(["root:direct"]);

    const retainedControllerNode: ApplicationKubernetesDirectDeploymentNode = {
      ...namespaceNode,
      id: "direct.shared.nack-controller",
      provider: { interface: "EventLog", implementation: "nack-controller-bootstrap", version: "1" },
      lifecycle: {
        ownership: "shared",
        deletion: "retain",
        adoption: "createOrAdoptExact",
      },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1',
        scope: 'cluster',
        class: 'controller',
        compatibility: { name: 'nack', namespace: 'typekro-nack-system' },
      },
      spec: {
        compositionId: "nack-controller-bootstrap",
        reason: "Retain shared cluster controller across app teardowns.",
        configuration: { name: "nack", namespace: "typekro-nack-system" },
        ownership: "shared",
        deletion: "retain",
      },
    };
    calls.length = 0;
    await deleteApplicationTypeKroInstances(
      {
        ...orderedGraph,
        nodes: [...orderedGraph.nodes, retainedControllerNode],
        edges: [
          ...orderedGraph.edges,
          { from: retainedControllerNode.id, to: "kubernetes.application", relationship: "installsApi" },
        ],
      },
      {
        root: { deploymentNodeId: "kubernetes.application", strategy: "direct" },
        direct: [
          { deploymentNodeId: namespaceNode.id, strategy: "direct" },
          { deploymentNodeId: retainedControllerNode.id, strategy: "direct" },
        ],
      } as never,
      binding("root"),
      {
        [namespaceNode.id]: binding("namespace"),
        [retainedControllerNode.id]: binding("nack-controller"),
      },
    );
    expect(calls).toEqual(["root:direct"]);
  });

  it("fails closed when a destroy transaction leaves resumable state behind", () => {
    expect(() => assertApplicationAlchemyDestroyState([])).not.toThrow();
    expect(() =>
      assertApplicationAlchemyDestroyState([
        "helmreleaseEvents",
        "objectbucketclaimMedia",
      ]),
    ).toThrow(
      /returned before 2 persisted resources reached a terminal state.*Resume the same destroy command/,
    );
  });

  it("upgrades legacy artifact state without losing its immutable base image", () => {
    expect(
      selectPublishedImmutableReference(
        undefined,
        "registry.example.test/archimancy/operator-host@sha256:legacy",
      ),
    ).toBe("registry.example.test/archimancy/operator-host@sha256:legacy");
    expect(
      selectPublishedImmutableReference(
        "127.0.0.1:32080/archimancy/operator-host@sha256:published",
        "harbor.registry.svc/archimancy/operator-host@sha256:published",
      ),
    ).toBe(
      "127.0.0.1:32080/archimancy/operator-host@sha256:published",
    );
    expect(() =>
      selectPublishedImmutableReference(undefined, undefined),
    ).toThrow(/neither a published nor deployment immutable reference/);
  });

  it("uses a tagged local address to build from a digest-identified OrbStack base", () => {
    const digest = `sha256:${"a".repeat(64)}`;
    expect(
      selectPublishedBuildReference(
        digest,
        "archimancy/operator-host:sha-local",
        digest,
        "archimancy/operator-host:sha-local",
      ),
    ).toBe("archimancy/operator-host:sha-local");
    expect(
      selectPublishedBuildReference(
        "registry.example/archimancy/operator-host@sha256:published",
        "registry.example/archimancy/operator-host:sha-published",
        "harbor.internal/archimancy/operator-host@sha256:published",
        "harbor.internal/archimancy/operator-host:sha-published",
      ),
    ).toBe("registry.example/archimancy/operator-host@sha256:published");
    expect(() =>
      selectPublishedBuildReference(digest, undefined, digest, undefined),
    ).toThrow(/no tagged build address/);
  });

  it("previews TypeKro declarations through Alchemy without mutating Kubernetes", async () => {
    const stateRoot = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-alchemy-plan-"),
    );
    temporaryDirectories.push(stateRoot);
    const graph = deploymentGraph();
    const composition = kubernetesComposition(
      {
        name: "alchemy-plan",
        apiVersion: "testing.archimancy.com/v1alpha1",
        kind: "AlchemyPlan",
        spec: type({ name: "string" }),
        status: type({ ready: "boolean" }),
      },
      (spec) => {
        simple.ConfigMap({
          id: "applicationConfig",
          name: spec.name,
          data: { planned: "true" },
        });
        return { ready: true };
      },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph,
      root: bindTypeKroComposition(
        composition,
        { name: "alchemy-plan" },
        {
          factory: {
            namespace: "alchemy-plan",
            waitForReady: false,
          },
          instanceNameOverride: "alchemy-plan",
        },
      ),
    });
    const deployment = createApplicationAlchemyDeployment({
      graph,
      adapted,
      stateRoot,
      stage: "test",
      owner: "vertical-test",
    });

    const plan = await deployment.plan();
    expect(plan.stack.key).toMatch(/^archimancy-alchemy-plan-/);
    expect(plan.changes).toEqual([
      expect.objectContaining({
        type: "TypeKro.KroResource",
        action: "create",
      }),
    ]);
    expect(plan.declarationCount).toBe(1);
    expect(plan.planIdentityDigest).toBe(
      digestApplicationDeploymentGraph(graph),
    );
    expect(plan.revisionChanges).toBeUndefined();

    const current = deploymentApplicationRevision(graph);
    await Effect.runPromise(applicationAlchemyStateService({ root: stateRoot }).setOutput({
      stack: deployment.stack.key, stage: deployment.stage,
      value: { revision: { ...current, nodes: current.nodes.map(node => ({ ...node, digest: `sha256:${'0'.repeat(64)}` })) } },
    }));
    const next = await deployment.plan();
    expect(next.revisionChanges).toEqual(current.nodes.map(node => ({ id: node.id, action: 'update' })));
    // The desired delta cannot suppress the provider's live create decision.
    expect(next.changes).toEqual(plan.changes);
  });

  it("plans a root composition that consumes a direct composition output", async () => {
    const stateRoot = await mkdtemp(
      join(
        process.env.TMPDIR ?? "/tmp",
        "archimancy-alchemy-composition-output-",
      ),
    );
    temporaryDirectories.push(stateRoot);
    const base = deploymentGraph();
    const rootNode = base.nodes[0];
    if (!rootNode || rootNode.kind !== "kubernetesComposition") {
      throw new Error("Deployment graph fixture is missing its root.");
    }
    const providerNode: ApplicationKubernetesDirectDeploymentNode = {
      id: "direct.provider.gateway",
      kind: "kubernetesDirect",
      contractVersion: 1,
      source: {},
      provider: {
        interface: "AI",
        implementation: "test-gateway",
        version: "1",
      },
      scope: rootNode.scope,
      capabilities: {
        strategies: ["direct"],
        alchemy: true,
      },
      configurationDigest: digestApplicationDeploymentValue({
        composition: "test-gateway",
      }),
      inputs: {},
      outputs: [
        {
          name: "endpoint",
          type: "string",
          sensitivity: "public",
          persistence: "state",
        },
      ],
      lifecycle: {
        ownership: "application",
        deletion: "delete",
        adoption: "createOrAdoptExact",
      },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1',
        scope: 'application',
        class: 'application',
        compatibility: { composition: 'test-gateway' },
      },
      spec: {
        compositionId: "test-gateway",
        reason: "Exercise a direct provider output dependency.",
        configuration: { name: "test-gateway" },
      },
    };
    const graph: ApplicationDeploymentGraph = {
      ...base,
      nodes: [providerNode, rootNode],
      edges: [
        {
          from: providerNode.id,
          to: rootNode.id,
          relationship: "requiresReady",
        },
        {
          from: providerNode.id,
          to: rootNode.id,
          relationship: "requiresOutput",
          output: "endpoint",
        },
      ],
    };
    const provider = kubernetesComposition(
      {
        name: "test-gateway",
        apiVersion: "testing.archimancy.com/v1alpha1",
        kind: "TestGateway",
        spec: type({ name: "string" }),
        status: type({ endpoint: "string" }),
      },
      (spec) => {
        const config = simple.ConfigMap({
          id: "gatewayConfig",
          name: spec.name,
          data: { endpoint: `http://${spec.name}.default.svc:8080` },
        });
        return { endpoint: config.data?.endpoint ?? "" };
      },
    );
    const root = kubernetesComposition(
      {
        name: "alchemy-plan",
        apiVersion: "testing.archimancy.com/v1alpha1",
        kind: "AlchemyPlan",
        spec: type({ name: "string" }),
        status: type({ ready: "boolean" }),
      },
      (spec) => {
        simple.ConfigMap({
          id: "applicationConfig",
          name: spec.name,
          data: {
            gatewayEndpoint: artifactOutput(
              providerNode.id,
              "endpoint",
            ),
          },
        });
        return { ready: true };
      },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph,
      root: bindTypeKroComposition(
        root,
        { name: "alchemy-plan" },
        {
          factory: {
            namespace: "alchemy-plan",
            waitForReady: false,
          },
          artifacts: typeKroArtifactRequirements(graph, rootNode.id),
        },
      ),
      direct: {
        [providerNode.id]: bindTypeKroComposition(
          provider,
          { name: "test-gateway" },
          {
            factory: {
              namespace: "alchemy-plan",
              waitForReady: false,
            },
          },
        ),
      },
    });
    const deployment = createApplicationAlchemyDeployment({
      graph,
      adapted,
      stateRoot,
      stage: "test",
      owner: "vertical-test",
    });

    const plan = await deployment.plan();
    expect(plan.declarationCount).toBe(2);
    expect(plan.changes).toHaveLength(2);
    expect(plan.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "TypeKro.KroResource",
          action: "create",
        }),
      ]),
    );
  });

  it("plans a deploy-owned catalog activation intent whose sequence the root composition consumes", async () => {
    const stateRoot = await mkdtemp(join(process.env.TMPDIR ?? "/tmp", "archimancy-alchemy-activation-intent-"));
    temporaryDirectories.push(stateRoot);
    const base = deploymentGraph();
    const rootNode = base.nodes[0];
    if (!rootNode || rootNode.kind !== "kubernetesComposition") {
      throw new Error("Deployment graph fixture is missing its root.");
    }
    const intentNode = applicationOperationCatalogActivationIntentNode({
      revision: "sha256:catalog-r1",
      connectionDigest: rootNode.scope.connectionDigest,
    });
    const graph: ApplicationDeploymentGraph = {
      ...base,
      nodes: [intentNode, rootNode],
      edges: [{
        from: intentNode.id,
        to: rootNode.id,
        relationship: "requiresOutput",
        output: applicationOperationCatalogActivationIntentOutput,
      }],
    };
    const root = kubernetesComposition(
      {
        name: "alchemy-plan",
        apiVersion: "testing.archimancy.com/v1alpha1",
        kind: "AlchemyPlan",
        spec: type({ name: "string" }),
        status: type({ ready: "boolean" }),
      },
      (spec) => {
        simple.ConfigMap({
          id: "applicationConfig",
          name: spec.name,
          data: { intent: artifactOutput(intentNode.id, applicationOperationCatalogActivationIntentOutput) },
        });
        return { ready: true };
      },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph,
      root: bindTypeKroComposition(root, { name: "alchemy-plan" }, {
        factory: { namespace: "alchemy-plan", waitForReady: false },
        artifacts: typeKroArtifactRequirements(graph, rootNode.id),
      }),
    });
    const deployment = createApplicationAlchemyDeployment({
      graph, adapted, stateRoot, stage: "test", owner: "vertical-test",
    });

    const plan = await deployment.plan();
    expect(plan.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "Archimancy.OperationCatalogActivationIntent", action: "create" }),
      expect.objectContaining({ type: "TypeKro.KroResource", action: "create" }),
    ]));
  });

  it("adds outer graph prerequisites to declarations with native TypeKro dependencies", async () => {
    const graph = deploymentGraph();
    const composition = kubernetesComposition(
      {
        name: "alchemy-plan",
        apiVersion: "testing.archimancy.com/v1alpha1",
        kind: "AlchemyOrdering",
        spec: type({ name: "string" }),
        status: type({ ready: "boolean" }),
      },
      (spec) => {
        simple.ConfigMap({
          id: "applicationConfig",
          name: spec.name,
          data: { planned: "true" },
        });
        return { ready: true };
      },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph,
      root: bindTypeKroComposition(
        composition,
        { name: "alchemy-ordering" },
        {
          factory: {
            namespace: "alchemy-ordering",
            waitForReady: false,
          },
          instanceNameOverride: "alchemy-ordering",
        },
      ),
    });
    const base = adapted.root.declarations[0];
    if (!base) throw new Error("Expected one TypeKro declaration.");
    const declaration = {
      ...base,
      dependsOn: ["native-typekro-prerequisite"],
    };

    const prerequisite = { FQN: 'fixture::ready-provider' };
    const [ordered] = withOrderingOnlyPrerequisites(
      [declaration],
      [prerequisite],
    );

    expect(ordered?.dependsOn).toEqual(["native-typekro-prerequisite"]);
    expect(ordered?.props).toHaveProperty(
      "archimancyOrderingPrerequisites",
    );
    expect(ordered?.props.dependencies).toBe(base.props.dependencies);
    const ordering = Reflect.get(ordered?.props ?? {}, 'archimancyOrderingPrerequisites');
    expect(Object.keys(Output.upstreamAny(ordering))).toEqual([prerequisite.FQN]);
    const evaluate = (upstream: Record<string, unknown>) => Effect.runPromise(
      Output.evaluate(ordering, upstream).pipe(
        Effect.provideService(State, Effect.succeed(applicationAlchemyStateService({ root: '.' }))),
      ),
    );
    await expect(evaluate({})).rejects.toThrow(/not found/u);
    expect(await evaluate({ [prerequisite.FQN]: { ready: true, providerRevision: 3 } })).toBe(true);
    expect(await evaluate({ [prerequisite.FQN]: { ready: true, providerRevision: 4 } })).toBe(true);
    const olds = { ...base.props, archimancyOrderingPrerequisites: [{ providerRevision: 2 }] };
    const news = { ...base.props, archimancyOrderingPrerequisites: ordering };
    const input = { olds, news, oldBindings: [], newBindings: [] };
    expect(ignoreUnchangedTypeKroOrdering(input, undefined)).toEqual({ action: 'noop' });
    expect(ignoreUnchangedTypeKroOrdering(input, { action: 'update' })).toEqual({ action: 'update' });
    expect(ignoreUnchangedTypeKroOrdering(input, { action: 'replace', deleteFirst: true }))
      .toEqual({ action: 'replace', deleteFirst: true });
    expect(ignoreUnchangedTypeKroOrdering({ ...input, news: { ...news, namespace: 'successor' } }, undefined))
      .toBeUndefined();
    expect(ignoreUnchangedTypeKroOrdering({ ...input, news: base.props }, undefined)).toBeUndefined();
    const deployedResource = {
      ...base.props.resource,
      metadata: {
        ...base.props.resource.metadata,
        namespace: base.props.resource.metadata?.namespace ?? base.props.namespace,
        uid: 'uid-ordering-1',
      },
    };
    const seenUrls: string[] = [];
    const server = createServer((request, response) => {
      const url = request.url ?? '';
      seenUrls.push(url);
      response.writeHead(200, { 'content-type': 'application/json' });
      if (url === '/api/v1') {
        response.end(JSON.stringify({
          kind: 'APIResourceList',
          apiVersion: 'v1',
          groupVersion: 'v1',
          resources: [{ name: 'configmaps', singularName: 'configmap', namespaced: true, kind: 'ConfigMap', verbs: ['get'] }],
        }));
        return;
      }
      response.end(JSON.stringify(deployedResource));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address.');
      const kubeConfigOptions = {
        cluster: { name: 'local', server: `http://127.0.0.1:${address.port}`, skipTLSVerify: true },
        user: { name: 'local' },
        skipTLSVerify: true,
      };
      const liveOlds = { ...olds, kubeConfigOptions };
      const liveNews = { ...news, kubeConfigOptions };
      const runDiff = (candidateNews: typeof liveNews) => Effect.runPromise(Effect.gen(function* () {
        const provider = yield* KroResource.Provider;
        return yield* provider.diff!({
          id: 'root',
          fqn: 'fixture::root',
          instanceId: 'fixture',
          olds: liveOlds,
          news: candidateNews,
          output: { deployedResource: deployedResource as never } as never,
          oldBindings: [],
          newBindings: [],
        });
      }).pipe(Effect.provide(typeKroProviderForRevision({}))) as Effect.Effect<unknown, unknown, never>);
      expect(await runDiff(liveNews)).toEqual({ action: 'noop' });
      expect(seenUrls.length).toBeGreaterThan(0);
      expect(await runDiff({
        ...liveNews,
        resource: { ...liveNews.resource, data: { planned: 'changed' } },
      })).toBeUndefined();
      expect(await runDiff({ ...liveNews, namespace: 'successor' })).toEqual({ action: 'replace' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const artifactRef = new Output.ResourceExpr({
      FQN: 'fixture::artifact.http.api',
      LogicalId: 'artifact.http.api',
    } as never) as unknown as { readonly immutableReference: unknown };
    const activationRef = new Output.ResourceExpr({
      FQN: 'fixture::operations.catalog-activation',
      LogicalId: 'operations.catalog-activation',
    } as never) as unknown as { readonly sequence: unknown };
    const artifactOutputsExpr = Output.map(
      Output.all(
        artifactRef as never,
        Output.asOutput(artifactRef.immutableReference as never),
        activationRef as never,
        Output.asOutput(activationRef.sequence as never),
      ),
      (resolved: unknown) => {
        const values = resolved as readonly unknown[];
        return {
          'artifact.http.api': { immutableReference: values[1] },
          'operations.catalog-activation': { sequence: values[3] },
        };
      },
    );
    const stableRegistry = new Map<string, Readonly<Record<string, unknown>>>([
      ['fixture::artifact.http.api', { immutableReference: 'registry/api@sha256:aaa' }],
      ['fixture::operations.catalog-activation', { revision: 'r1', sequence: '1' }],
    ]);
    const oldArtifactOutputs = {
      'artifact.http.api': { immutableReference: 'registry/api@sha256:aaa' },
      'operations.catalog-activation': { sequence: '1' },
    };
    const artifactDiffInput = {
      olds: { ...olds, artifactOutputs: oldArtifactOutputs },
      news: { ...news, artifactOutputs: artifactOutputsExpr },
      oldBindings: [],
      newBindings: [],
    };
    expect(ignoreUnchangedTypeKroOrdering(artifactDiffInput, undefined, stableRegistry)).toEqual({ action: 'noop' });
    expect(ignoreUnchangedTypeKroOrdering(
      artifactDiffInput,
      undefined,
      new Map([
        ['fixture::artifact.http.api', { immutableReference: 'registry/api@sha256:aaa' }],
        ['fixture::operations.catalog-activation', { revision: 'r2', sequence: '2' }],
      ]),
    )).toBeUndefined();
    expect(ignoreUnchangedTypeKroOrdering(
      artifactDiffInput,
      undefined,
      new Map([['fixture::operations.catalog-activation', { revision: 'r1', sequence: '1' }]]),
    )).toBeUndefined();

    // Nested ApplyExpr matching typeKroCompositionOutputBinding (e.g., clickstack.otlpHttpEndpoint)
    const clickstackExpr = new Output.ResourceExpr(
      { FQN: 'fixture::direct.provider.observability.clickstack' } as never,
      undefined,
    );
    const hydratedClickstack = Output.map(
      Output.all(clickstackExpr as never),
      (resolved: unknown) => ({
        otlpHttpEndpoint: ((resolved as readonly unknown[])[0] as { readonly otlpHttpEndpoint: string }).otlpHttpEndpoint,
      }),
    );
    const clickstackEndpointExpr = Output.map(hydratedClickstack, (values) => values.otlpHttpEndpoint);
    const nestedArtifactOutputsExpr = Output.map(
      Output.all(
        clickstackExpr as never,
        clickstackEndpointExpr as never,
        activationRef as never,
        Output.asOutput(activationRef.sequence as never),
      ),
      (resolved: unknown) => {
        const values = resolved as readonly unknown[];
        return {
          'direct.provider.observability.clickstack': { otlpHttpEndpoint: values[1] },
          'operations.catalog-activation': { sequence: values[3] },
        };
      },
    );
    const nestedDiffInput = {
      olds: {
        ...olds,
        artifactOutputs: {
          'direct.provider.observability.clickstack': { otlpHttpEndpoint: 'http://clickstack:4318' },
          'operations.catalog-activation': { sequence: '1' },
        },
      },
      news: { ...news, artifactOutputs: nestedArtifactOutputsExpr },
      oldBindings: [],
      newBindings: [],
    };
    expect(ignoreUnchangedTypeKroOrdering(
      nestedDiffInput,
      undefined,
      new Map<string, Readonly<Record<string, unknown>>>([
        ['fixture::direct.provider.observability.clickstack', { otlpHttpEndpoint: 'http://clickstack:4318' }],
        ['fixture::operations.catalog-activation', { revision: 'r1', sequence: '1' }],
      ]),
    )).toEqual({ action: 'noop' });
    expect(ignoreUnchangedTypeKroOrdering(
      nestedDiffInput,
      undefined,
      new Map<string, Readonly<Record<string, unknown>>>([
        ['fixture::direct.provider.observability.clickstack', { otlpHttpEndpoint: 'http://clickstack:9999' }],
        ['fixture::operations.catalog-activation', { revision: 'r1', sequence: '1' }],
      ]),
    )).toBeUndefined();
    expect(ignoreUnchangedTypeKroOrdering(
      nestedDiffInput,
      undefined,
      new Map<string, Readonly<Record<string, unknown>>>([
        ['fixture::operations.catalog-activation', { revision: 'r1', sequence: '1' }],
      ]),
    )).toBeUndefined();
  });

  it("materializes host-ordered bundles separately without changing canonical dependencies", async () => {
    const graph = deploymentGraph();
    const composition = kubernetesComposition(
      {
        name: "alchemy-plan",
        apiVersion: "testing.archimancy.com/v1alpha1",
        kind: "AlchemyOrdering",
        spec: type({ name: "string" }),
        status: type({ ready: "boolean" }),
      },
      (spec) => {
        simple.ConfigMap({
          id: "applicationConfig",
          name: spec.name,
          data: { planned: "true" },
        });
        return { ready: true };
      },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph,
      root: bindTypeKroComposition(
        composition,
        { name: "alchemy-ordering" },
        {
          factory: { namespace: "alchemy-plan", waitForReady: false },
          instanceNameOverride: "alchemy-ordering",
        },
      ),
    });
    const [base] = adapted.root.declarations;
    if (!base) throw new Error("Expected one canonical declaration.");
    const supportingRgd = { ...base, id: "supporting-rgd", dependsOn: [] };
    const supportingInstance = {
      ...base,
      id: "supporting-instance",
      dependsOn: ["supporting-rgd"],
    };
    const supportingNamespace = {
      ...base,
      id: "supporting-namespace",
      dependsOn: [],
      schedulingDependsOn: ["supporting-instance"],
    };
    const rootRgd = {
      ...base,
      id: "root-rgd",
      dependsOn: [],
      orderingOnlyDependsOn: ["supporting-instance"],
    };
    const rootInstance = {
      ...base,
      id: "root-instance",
      dependsOn: ["root-rgd"],
    };

    const components = typeKroMaterializationComponents([
      supportingRgd,
      supportingInstance,
      supportingNamespace,
      rootRgd,
      rootInstance,
    ]);

    expect(components.map((component) => component.declarations.map(({ id }) => id))).toEqual([
      ["supporting-rgd", "supporting-instance", "supporting-namespace"],
      ["root-rgd", "root-instance"],
    ]);
    expect(components[1]?.orderingOnlyDeclarationIds).toEqual([
      "supporting-instance",
    ]);
    expect(rootRgd.dependsOn).toEqual([]);
    expect(rootInstance.dependsOn).toEqual(["root-rgd"]);
    expect(supportingNamespace.schedulingDependsOn).toEqual([
      "supporting-instance",
    ]);
  });

  it("fails closed instead of silently ignoring an unmaterialized provider node", () => {
    const graph = deploymentGraph();
    const root = graph.nodes[0];
    if (!root) throw new Error("Deployment graph fixture is missing.");
    expect(() =>
      createApplicationAlchemyDeployment({
        graph: {
          ...graph,
          nodes: [
            root,
            {
              ...root,
              id: "external.dns",
              kind: "externalProvider",
              provider: {
                interface: "DnsPublication",
                implementation: "external-api",
                version: "1",
              },
              lifecycle: {
                ownership: "application",
                deletion: "delete",
                adoption: "createOrAdoptExact",
              },
              spec: {
                resourceType: "dns-record",
                controller: "alchemy",
              },
            },
          ],
        },
        adapted: {
          adapter: {
            typekro: "0.54.0",
            semanticPlanVersion: 1,
            artifactPlanVersion: 1,
          },
          root: {
            deploymentNodeId: "kubernetes.application",
            strategy: "direct",
            declarations: [],
            spec: { kind: "object", entries: [] },
            outputs: {},
            declarationDigest: digestApplicationDeploymentValue([]),
            semanticPlan: {
              version: 1,
              composition: "alchemy-plan",
              inputDigest: "a",
              semanticContentDigest: "b",
              planIdentityDigest: "c",
              nodeCount: 0,
              edgeCount: 0,
              diagnostics: [],
            },
          },
          direct: [],
          infrastructureReceipts: [],
          declarations: [],
          declarationCount: 0,
          materializationDigest: digestApplicationDeploymentValue([]),
          evidenceDigest: digestApplicationDeploymentValue([]),
        },
        stateRoot: "/tmp/unused",
      }),
    ).toThrow(/no registered materializer.*external\.dns/);
  });

  it("plans an owned Harbor installation before its managed project", async () => {
    const stateRoot = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-alchemy-harbor-"),
    );
    temporaryDirectories.push(stateRoot);
    const base = deploymentGraph();
    const root = base.nodes[0];
    if (!root) throw new Error("Deployment graph fixture is missing.");
    const installation: ApplicationKubernetesDirectDeploymentNode = {
      id: "direct.registry.installation",
      kind: "kubernetesDirect",
      contractVersion: 1,
      source: {},
      provider: { interface: "HarborInstallation", implementation: "typekro-harbor-installation", version: "1" },
      scope: root.scope,
      capabilities: { strategies: ["direct"], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({ name: "registry-installation" }),
      inputs: {},
      outputs: [],
      lifecycle: { ownership: "application", deletion: "retain", adoption: "createOrAdoptExact" },
      infrastructure: {
        apiVersion: "archimancy.infrastructureSemantics/v1alpha1",
        scope: "application",
        class: "application",
        compatibility: { composition: "registry-installation" },
      },
      spec: { compositionId: "registry-installation", reason: "Provide the selected registry.", configuration: {} },
    };
    const graph: ApplicationDeploymentGraph = {
      ...base,
      nodes: [
        {
          ...root,
          id: "external.registry.harbor",
          kind: "externalProvider",
          provider: {
            interface: "ContainerRegistry",
            implementation: "typekro-harbor-project",
            version: "1",
          },
          scope: {
            ...root.scope,
            namespace: "alchemy-plan",
          },
          outputs: [
            {
              name: "ready",
              type: "boolean",
              sensitivity: "public",
              persistence: "state",
            },
          ],
          lifecycle: {
            ownership: "application",
            deletion: "retain",
            adoption: "createOrAdoptExact",
          },
          spec: {
            resourceType: "harborProject",
            controller: "typekro-harbor",
            configuration: {
              kind: "harbor-container-registry",
              pushCredentials: {
                apiVersion: "v1",
                kind: "Secret",
                namespace: "alchemy-plan",
                name: "registry-push",
              },
              pullSecret: {
                apiVersion: "v1",
                kind: "Secret",
                namespace: "alchemy-plan",
                name: "registry-pull",
              },
              management: {
                secretNamespace: "alchemy-plan",
                adminCredentials: {
                  apiVersion: "v1",
                  kind: "Secret",
                  namespace: "harbor",
                  name: "harbor-admin",
                  username: "admin",
                  passwordKey: "password",
                },
              },
            },
          },
        },
        installation,
        root,
      ],
      edges: [
        {
          from: installation.id,
          to: "external.registry.harbor",
          relationship: "requiresReady",
        },
        {
          from: "external.registry.harbor",
          to: root.id,
          relationship: "requiresReady",
        },
      ],
    };
    const composition = kubernetesComposition(
      {
        name: "alchemy-plan",
        apiVersion: "testing.archimancy.com/v1alpha1",
        kind: "AlchemyPlan",
        spec: type({ name: "string" }),
        status: type({ ready: "boolean" }),
      },
      () => {
        simple.ConfigMap({
          id: "applicationConfig",
          name: "alchemy-plan",
          data: { planned: "true" },
        });
        return { ready: true };
      },
    );
    const installationComposition = kubernetesComposition(
      {
        name: "registry-installation",
        apiVersion: "testing.archimancy.com/v1alpha1",
        kind: "RegistryInstallation",
        spec: type({ name: "string" }),
        status: type({ ready: "boolean" }),
      },
      (spec) => {
        simple.ConfigMap({ id: "registryConfig", name: spec.name, data: { installed: "true" } });
        return { ready: true };
      },
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph,
      root: bindTypeKroComposition(composition, { name: "alchemy-plan" }, {
        factory: { namespace: "alchemy-plan", waitForReady: false },
      }),
      direct: {
        [installation.id]: bindTypeKroComposition(installationComposition, { name: "registry-installation" }, {
          factory: { namespace: "alchemy-plan", waitForReady: false },
        }),
      },
    });
    const deployment = createApplicationAlchemyDeployment({
      graph,
      adapted,
      stateRoot,
      artifactRegistry: {
        type: "harbor",
        registry: "http://127.0.0.1:32080",
        project: "alchemy-plan",
        tls: { plainHttp: true },
      },
      harborProvider: {
        resolveCredential: async () => ({
          username: "unused-during-plan",
          password: "unused-during-plan",
        }),
      },
    });
    const plan = await deployment.plan();
    expect(plan.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "Archimancy.HarborProject" }),
        expect.objectContaining({ type: "TypeKro.KroResource" }),
      ]),
    );
    expect(planCapture.last?.resources.configmapRegistryInstallation?.downstream)
      .toContain("external.registry.harbor");

    const missingInstallation = createApplicationAlchemyDeployment({
      graph,
      adapted: {
        ...adapted,
        direct: adapted.direct.filter((group) => group.deploymentNodeId !== installation.id),
      },
      stateRoot,
      artifactRegistry: {
        type: "harbor",
        registry: "http://127.0.0.1:32080",
        project: "alchemy-plan",
        tls: { plainHttp: true },
      },
    });
    await expect(missingInstallation.plan()).rejects.toThrow(
      `Harbor project external.registry.harbor requires its owned installation ${installation.id} to materialize before the project.`,
    );

    const emptyInstallation = createApplicationAlchemyDeployment({
      graph,
      adapted: {
        ...adapted,
        direct: adapted.direct.map((group) => group.deploymentNodeId === installation.id
          ? { ...group, declarations: [] }
          : group),
      },
      stateRoot,
      artifactRegistry: {
        type: "harbor",
        registry: "http://127.0.0.1:32080",
        project: "alchemy-plan",
        tls: { plainHttp: true },
      },
    });
    await expect(emptyInstallation.plan()).rejects.toThrow(
      `Harbor project external.registry.harbor requires its owned installation ${installation.id} to materialize before the project.`,
    );

    const externalInstallationId = 'external.registry.installation';
    const harborProject = graph.nodes[0];
    if (harborProject?.kind !== 'externalProvider') {
      throw new Error('Deployment graph fixture has no Harbor project.');
    }
    const externalReference = {
      kind: 'external-harbor-installation', endpoint: { kind: 'origin', origin: 'http://127.0.0.1:32080' },
      adminCredentials: { apiVersion: 'v1', kind: 'Secret', namespace: 'harbor', name: 'harbor-admin',
        username: 'admin', passwordKey: 'password' },
    };
    const externalGraph: ApplicationDeploymentGraph = {
      ...graph,
      nodes: [{ ...harborProject, spec: { ...harborProject.spec, configuration: {
        ...harborProject.spec.configuration,
        installation: externalReference,
        endpoint: externalReference.endpoint,
      } } }, {
        id: externalInstallationId,
        kind: 'externalReference',
        contractVersion: 1,
        source: {},
        provider: { interface: 'HarborInstallation', implementation: 'external-harbor-installation', version: '1' },
        scope: root.scope,
        capabilities: { strategies: ['direct', 'kro'], alchemy: false },
        configurationDigest: digestApplicationDeploymentValue({ endpoint: 'http://127.0.0.1:32080' }),
        inputs: {}, outputs: [],
        lifecycle: { ownership: 'external', deletion: 'none', adoption: 'externalOnly' },
        spec: { referenceType: 'harbor-installation', reference: externalReference },
      }, root],
      edges: graph.edges.map((edge) => edge.from === installation.id
        ? { ...edge, from: externalInstallationId }
        : edge),
    };
    const externalAdapted = await adaptApplicationDeploymentToTypeKro({
      graph: externalGraph,
      root: bindTypeKroComposition(composition, { name: 'alchemy-plan' }, {
        factory: { namespace: 'alchemy-plan', waitForReady: false },
      }),
    });
    const externalDeployment = createApplicationAlchemyDeployment({
      graph: externalGraph,
      adapted: externalAdapted,
      stateRoot,
      artifactRegistry: { type: 'harbor', registry: 'http://127.0.0.1:32080', project: 'alchemy-plan',
        tls: { plainHttp: true } },
    });
    const externalPlan = await externalDeployment.plan();
    expect(externalPlan.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'Archimancy.HarborProject' }),
    ]));
    expect(planCapture.last?.resources.configmapRegistryInstallation).toBeUndefined();
  });

  it("prepares a complete materialized application without exposing adapter sequencing", async () => {
    const stateRoot = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-alchemy-application-"),
    );
    temporaryDirectories.push(stateRoot);
    const graph = deploymentGraph();
    const root = graph.nodes[0];
    if (!root || root.kind !== "kubernetesComposition") {
      throw new Error("Deployment graph fixture is missing its root.");
    }
    const materialized = {
      ...graph,
      nodes: [
        {
          ...root,
          spec: {
            ...root.spec,
            materialized: {
              resources: [
                {
                  id: "applicationConfig",
                  template: {
                    apiVersion: "v1",
                    kind: "ConfigMap",
                    metadata: {
                      name: "${schema.spec.name}",
                      namespace: "alchemy-plan",
                    },
                    data: { planned: "true" },
                  },
                },
              ],
              status: { ready: "${true}" },
            },
          },
        },
      ],
    } satisfies ApplicationDeploymentGraph;
    const definition = {
      name: "alchemy-plan",
      apiVersion: "testing.archimancy.com/v1alpha1",
      kind: "AlchemyPlan",
      spec: type({ name: "string" }),
      status: type({ ready: "boolean" }),
    };
    const source = kubernetesComposition(definition, () => ({ ready: true }));
    Object.defineProperty(source, "__archimancyTypeKroDefinition", {
      value: definition,
      enumerable: false,
    });

    const deployment = await createApplicationAlchemyGraphDeployment({
      graph: materialized,
      source,
      spec: { name: "alchemy-plan" },
      stateRoot,
      stage: "test",
      owner: "application-vertical-test",
      factory: {
        namespace: "alchemy-plan",
        waitForReady: false,
      },
    });
    const plan = await deployment.plan();
    expect(plan.declarationCount).toBe(1);
    expect(plan.changes).toEqual([
      expect.objectContaining({
        type: "TypeKro.KroResource",
        action: "create",
      }),
    ]);
  });
});

function deploymentGraph(): ApplicationDeploymentGraph {
  const connectionDigest = digestApplicationDeploymentValue({
    provider: "kubernetes",
    cluster: "orbstack",
  });
  const sourceGraphDigest = digestApplicationDeploymentValue({ app: "alchemy-plan" }) as `sha256:${string}`;
  return {
    apiVersion: "archimancy.deploymentGraph/v1alpha1",
    kind: "ApplicationDeploymentGraph",
    metadata: {
      identity: {
        connection: {
          provider: "kubernetes",
          cluster: "orbstack",
          digest: connectionDigest,
        },
        application: "alchemy-plan",
        controlPlaneNamespace: "archimancy-system",
        instance: "alchemy-plan",
        profile: "test",
      },
      mode: "fresh",
      strategy: "direct",
      sourceGraphDigest,
      compilerVersion: "test",
    },
    runtimeAccess: emptyRuntimeAccessPlan('alchemy-plan', 'kubernetes', sourceGraphDigest),
    nodes: [
      {
        id: "kubernetes.application",
        kind: "kubernetesComposition",
        contractVersion: 1,
        source: {},
        provider: {
          interface: "KubernetesApplication",
          implementation: "typekro",
          version: "1",
        },
        scope: { connectionDigest, namespace: "archimancy-system" },
        capabilities: { strategies: ["direct", "kro"], alchemy: true },
        configurationDigest: digestApplicationDeploymentValue({
          composition: "alchemy-plan",
        }),
        inputs: {},
        outputs: [
          {
            name: "status",
            type: "json",
            sensitivity: "public",
            persistence: "state",
          },
        ],
        lifecycle: {
          ownership: "application",
          deletion: "delete",
          adoption: "createOrAdoptExact",
        },
        infrastructure: {
          apiVersion: 'archimancy.infrastructureSemantics/v1alpha1',
          scope: 'application',
          class: 'application',
          compatibility: { composition: 'alchemy-plan' },
        },
        spec: {
          compositionId: "alchemy-plan",
          fragmentIds: [],
        },
      },
    ],
    edges: [],
  };
}

function retainedMigrationDeploymentNode(connectionDigest: string): ApplicationArtifactDeploymentNode {
  const digest = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
  const entry = {
    key: '0000_records.sql', digest: digest('source'), hash: digest('sql').slice('sha256:'.length),
    createdAt: 1_700_000_000_000, breakpoints: true,
  };
  const descriptor = {
    protocol: 'drizzle-orm/postgres-journal-v7' as const,
    owner: 'drizzle-orm/postgres@0.45.2' as const,
    journalDigest: digest('journal'),
    entries: [entry],
  };
  const sourceHistory = {
    ...descriptor,
    descriptorDigest: digestApplicationPostgresDrizzleHistoryDescriptor(descriptor),
    adoption: { mode: 'explicit-exact-complete-prefix/v1' as const,
      headerTable: 'archimancy_migration_adoptions' as const,
      sourceTable: 'archimancy_migration_adoption_sources' as const },
  };
  const frameworkDigest = digest('framework');
  const migration: ApplicationPostgresMigrationArtifact = {
    schemaVersion: 'archimancy.postgresMigration/v1alpha5', application: 'alchemy-plan',
    databaseAuthority: { providerNodeId: 'provider.database', authorityName: 'records',
      implementationId: 'implementation.database', configurationDigest: digest('configuration'),
      runtimeAdapter: 'postgres.local' },
    databaseConsumerNodeIds: ['model.records'],
    contentDigest: digest(JSON.stringify({ application: [{ key: entry.key, digest: entry.digest }],
      framework: frameworkDigest, sourceHistory: { protocol: sourceHistory.protocol, owner: sourceHistory.owner,
        journalDigest: sourceHistory.journalDigest, descriptorDigest: sourceHistory.descriptorDigest,
        entries: sourceHistory.entries } })),
    frameworkDigest,
    sqlDigest: digest('framework-sql'),
    sources: [{ key: entry.key, digest: entry.digest }],
    sourceHistory,
    retainedExecution: { adoptionSqlDigest: digest('adoption-sql'), reobserveBetweenPhases: true },
    history: { lockScope: 'alchemy-plan:records', receiptName: 'native-migration' },
    execution: { format: 'drizzle-v7-then-psql/v1', onErrorStop: true,
      transactionPolicy: 'drizzle-journal-v7-then-archimancy-framework/v1',
      frameworkPlacement: 'after-adopted-source-history/v1' },
  };
  const artifactDigest = digestApplicationPostgresMigrationArtifact(migration);
  return {
    id: 'artifact.retained', kind: 'artifact', contractVersion: 1, source: {},
    provider: { interface: 'Artifact', implementation: 'retained-postgres', version: '1' },
    scope: { connectionDigest }, capabilities: { strategies: ['direct', 'kro'], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue('artifact'), inputs: {}, outputs: [
      { name: 'immutableReference', type: 'artifactReference', sensitivity: 'public', persistence: 'state' },
      { name: 'digest', type: 'artifactDigest', sensitivity: 'public', persistence: 'state' },
    ],
    lifecycle: { ownership: 'application', deletion: 'retain', adoption: 'createOrAdoptExact' },
    spec: {
      artifactType: 'migration', postgresMigration: migration, postgresMigrationDigest: artifactDigest,
      databaseConsumerNodeIds: ['model.records'], executionNodeIds: [],
      credentialProjections: [{ target: 'kubernetes', namespace: 'application-system', name: 'records-app', keys: ['uri'] }],
      sourceDescriptor: { format: 'drizzlePostgresV7', migrationsPath: '/workspace/drizzle',
        descriptorDigest: sourceHistory.descriptorDigest,
        adoptionSqlPath: '/workspace/adopt.sql', adoptionSqlDigest: migration.retainedExecution!.adoptionSqlDigest,
        frameworkSqlPath: '/workspace/framework.sql', frameworkSqlDigest: migration.sqlDigest,
        logicalReference: `drizzle-postgres-v7:${artifactDigest}` },
    },
  };
}

function emptyRuntimeAccessPlan(
  application: string,
  target: ApplicationRuntimeAccessPlan['target'],
  sourceGraphDigest: `sha256:${string}`,
): ApplicationRuntimeAccessPlan {
  const content = { apiVersion: 'archimancy.runtimeAccessPlan/v1alpha1' as const, application, target, sourceGraphDigest, executions: [], workloads: [], diagnostics: [] };
  return { ...content, digest: applicationRuntimeAccessPlanDigest(content) };
}
// typecast-file-boundary: Alchemy lifecycle fixtures reconstruct partial Outputs and persisted provider state to test resolution, migration, and fail-closed behavior.
