// typecast-file-boundary: Teardown contract fixtures build minimal graph, declaration, and mutable nuke-client stubs.
import type {
  ApplicationDeploymentGraph,
  ApplicationKubernetesDirectDeploymentNode,
} from '@archimancy/deployment-contract';
import type {
  AdaptedTypeKroDeployment,
  TypeKroCompositionBinding,
  TypeKroDeclarationGroup,
  TypeKroDeleteSafetyOptions,
} from '@archimancy/deployment-typekro';
import { describe, expect, it, vi } from 'vitest';
import { deleteApplicationTypeKroInstances } from '../src/application.js';
import {
  assertNukeTargetNamespaceAllowed,
  assertUnsafeTeardownAcknowledged,
  declarationIsRetainedInSafeTeardown,
  groupHasStatefulOrRetainedResources,
  isProtectedSystemNamespace,
  isStatefulKubernetesResourceKind,
  type KubernetesNukeClient,
  type KubernetesNukeObjectSummary,
  nukeApplicationNamespaces,
  parseApplicationTeardownMode,
  STATEFUL_KUBERNETES_RESOURCE_KINDS,
  summarizeApplicationTeardown,
} from '../src/teardown.js';

function makeGraph(
  nodes: ApplicationDeploymentGraph['nodes'],
): ApplicationDeploymentGraph {
  return {
    apiVersion: 'archimancy.deploymentGraph/v1alpha1',
    metadata: {
      strategy: 'direct',
      identity: {
        application: 'demo-app',
        instance: 'demo-instance',
        profile: 'kubernetes',
        controlPlaneNamespace: 'demo-control',
      },
      sourceGraphDigest:
        'sha256:0000000000000000000000000000000000000000000000000000000000000000',
    },
    nodes,
    edges: [],
    artifacts: [],
  } as unknown as ApplicationDeploymentGraph;
}

function makeDirectNode(
  id: string,
  options: {
    readonly ownership: 'application' | 'shared' | 'external';
    readonly deletion: 'delete' | 'retain';
    readonly infrastructureClass?: 'namespace' | 'controller' | 'storage';
    readonly scope?: 'application' | 'cluster';
  },
): ApplicationKubernetesDirectDeploymentNode {
  return {
    id,
    kind: 'kubernetesDirect',
    contractVersion: 1,
    source: {},
    provider: { interface: 'Fixture', implementation: 'typekro', version: '1' },
    scope: { kind: 'application', namespace: 'demo-system' },
    capabilities: { strategies: ['direct'], alchemy: true },
    configurationDigest:
      'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    inputs: {},
    outputs: [],
    lifecycle: {
      ownership: options.ownership,
      deletion: options.deletion,
      adoption: 'createOrAdoptExact',
    },
    ...(options.infrastructureClass
      ? {
          infrastructure: {
            apiVersion: 'archimancy.infrastructureSemantics/v1alpha1',
            scope: options.scope ?? 'application',
            class: options.infrastructureClass,
            compatibility: { version: '1' },
          },
        }
      : {}),
    spec: {
      compositionId: 'fixture-comp',
      reason: 'Teardown unit test fixture.',
      configuration: { name: id },
    },
  } as unknown as ApplicationKubernetesDirectDeploymentNode;
}

function makeGroup(
  deploymentNodeId: string,
  resources: readonly {
    readonly id: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  }[],
): TypeKroDeclarationGroup {
  return {
    deploymentNodeId,
    strategy: 'direct',
    declarations: resources.map((resource) => ({
      id: resource.id,
      type: 'TypeKro.KroResource',
      props: {
        resource: {
          apiVersion: 'v1',
          kind: resource.kind,
          metadata: {
            name: resource.name,
            ...(resource.namespace ? { namespace: resource.namespace } : {}),
          },
        },
      },
      dependsOn: [],
    })),
    spec: {},
    outputs: {},
    declarationDigest:
      'sha256:2222222222222222222222222222222222222222222222222222222222222222',
    semanticPlan: {
      version: 1,
      composition: deploymentNodeId,
      inputDigest:
        'sha256:3333333333333333333333333333333333333333333333333333333333333333',
      semanticContentDigest:
        'sha256:4444444444444444444444444444444444444444444444444444444444444444',
      planIdentityDigest:
        'sha256:5555555555555555555555555555555555555555555555555555555555555555',
      nodeCount: resources.length,
      edgeCount: 0,
      diagnostics: [],
    },
  } as unknown as TypeKroDeclarationGroup;
}

function makeBinding(
  compositionId: string,
  onDelete: (options?: TypeKroDeleteSafetyOptions) => Promise<void>,
): TypeKroCompositionBinding {
  return {
    compositionId,
    inspect: () => ({}) as ReturnType<TypeKroCompositionBinding['inspect']>,
    plan: () => ({}) as ReturnType<TypeKroCompositionBinding['plan']>,
    declarations: async () => [],
    deleteInstance: async (_strategy, options) => {
      await onDelete(options);
    },
  };
}

describe('3-tier application teardown', () => {
  it('parses teardown modes and defaults to safe', () => {
    expect(parseApplicationTeardownMode(undefined)).toBe('safe');
    expect(parseApplicationTeardownMode('safe')).toBe('safe');
    expect(parseApplicationTeardownMode('unsafe')).toBe('unsafe');
    expect(parseApplicationTeardownMode('nuke')).toBe('nuke');
    expect(() => parseApplicationTeardownMode('force')).toThrow(
      /INVALID_TEARDOWN_MODE/u,
    );
  });

  it('classifies stateful kinds and retained nodes accurately', () => {
    for (const kind of [
      'Namespace',
      'PersistentVolume',
      'PersistentVolumeClaim',
      'Cluster',
      'Database',
      'ClickHouseInstallation',
      'ObjectBucketClaim',
      'Bucket',
      'VolumeSnapshot',
      'Backup',
      'ScheduledBackup',
    ]) {
      expect(isStatefulKubernetesResourceKind(kind)).toBe(true);
    }
    for (const kind of ['Deployment', 'Service', 'ConfigMap', 'Ingress', 'Job']) {
      expect(isStatefulKubernetesResourceKind(kind)).toBe(false);
    }

    const sharedRetained = makeDirectNode('direct.shared.nack', {
      ownership: 'shared',
      deletion: 'retain',
      infrastructureClass: 'controller',
      scope: 'cluster',
    });
    expect(
      declarationIsRetainedInSafeTeardown(
        { props: { resource: { kind: 'Deployment' } } },
        sharedRetained,
      ),
    ).toBe(true);
    expect(
      declarationIsRetainedInSafeTeardown({
        props: { resource: { kind: 'PersistentVolumeClaim' } },
      }),
    ).toBe(true);
    expect(
      declarationIsRetainedInSafeTeardown({
        props: { resource: { kind: 'Deployment' } },
      }),
    ).toBe(false);
  });

  it('summarizes deleted vs preserved resources across safe, unsafe, and nuke modes', () => {
    const sharedNode = makeDirectNode('direct.shared.nack', {
      ownership: 'shared',
      deletion: 'retain',
      infrastructureClass: 'controller',
      scope: 'cluster',
    });
    const appNsNode = makeDirectNode('direct.app.ns', {
      ownership: 'application',
      deletion: 'delete',
      infrastructureClass: 'namespace',
    });
    const graph = makeGraph([sharedNode, appNsNode]);
    const adapted: Pick<AdaptedTypeKroDeployment, 'root' | 'direct'> = {
      root: makeGroup('kubernetes.application', [
        { id: 'web', kind: 'Deployment', name: 'web', namespace: 'demo-system' },
        { id: 'svc', kind: 'Service', name: 'web', namespace: 'demo-system' },
        { id: 'db', kind: 'Cluster', name: 'app-db', namespace: 'demo-system' },
        {
          id: 'pvc',
          kind: 'PersistentVolumeClaim',
          name: 'app-data',
          namespace: 'demo-system',
        },
      ]),
      direct: [
        makeGroup('direct.shared.nack', [
          {
            id: 'nack',
            kind: 'HelmRelease',
            name: 'nack',
            namespace: 'typekro-nack-system',
          },
        ]),
        makeGroup('direct.app.ns', [
          { id: 'ns', kind: 'Namespace', name: 'demo-system' },
        ]),
      ],
    };

    const safe = summarizeApplicationTeardown(graph, adapted, 'safe');
    expect(safe.deleted).toEqual([
      'Deployment/demo-system/web',
      'Service/demo-system/web',
    ]);
    expect(safe.preserved).toEqual([
      'Cluster/demo-system/app-db',
      'HelmRelease/typekro-nack-system/nack',
      'Namespace/demo-system',
      'PersistentVolumeClaim/demo-system/app-data',
    ]);

    for (const mode of ['unsafe', 'nuke'] as const) {
      const summary = summarizeApplicationTeardown(graph, adapted, mode);
      expect(summary.deleted).toEqual([
        'Cluster/demo-system/app-db',
        'Deployment/demo-system/web',
        'Namespace/demo-system',
        'PersistentVolumeClaim/demo-system/app-data',
        'Service/demo-system/web',
      ]);
      expect(summary.preserved).toEqual([
        'HelmRelease/typekro-nack-system/nack',
      ]);
    }
  });

  it('skips deleteInstance for stateful groups in safe mode and deletes them in unsafe/nuke mode while preserving retained shared nodes', async () => {
    const sharedNode = makeDirectNode('direct.shared.nack', {
      ownership: 'shared',
      deletion: 'retain',
      infrastructureClass: 'controller',
      scope: 'cluster',
    });
    const statelessDirect = makeDirectNode('direct.stateless.worker', {
      ownership: 'application',
      deletion: 'delete',
    });
    const graph = makeGraph([sharedNode, statelessDirect]);
    const rootGroup = makeGroup('kubernetes.application', [
      { id: 'web', kind: 'Deployment', name: 'web', namespace: 'demo-system' },
      { id: 'db', kind: 'Cluster', name: 'app-db', namespace: 'demo-system' },
    ]);
    const statelessGroup = makeGroup('direct.stateless.worker', [
      { id: 'worker', kind: 'Deployment', name: 'worker', namespace: 'demo-system' },
    ]);
    const directGroups = [
      makeGroup('direct.shared.nack', [
        { id: 'nack', kind: 'HelmRelease', name: 'nack', namespace: 'typekro-nack-system' },
      ]),
      statelessGroup,
    ];
    expect(groupHasStatefulOrRetainedResources(rootGroup)).toBe(true);
    expect(groupHasStatefulOrRetainedResources(statelessGroup, statelessDirect)).toBe(false);

    const adapted = {
      adapter: { typekro: '0.51.1' as const, semanticPlanVersion: 1 as const, artifactPlanVersion: 1 as const },
      root: rootGroup,
      direct: directGroups,
      declarations: [],
      declarationCount: 0,
      materializationDigest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      evidenceDigest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      infrastructureReceipts: [],
    } as unknown as AdaptedTypeKroDeployment;

    const deletedCalls: string[] = [];
    const rootBinding = makeBinding('root', async () => {
      deletedCalls.push('root');
    });
    const directBindings = {
      'direct.shared.nack': makeBinding('nack', async () => {
        deletedCalls.push('shared');
      }),
      'direct.stateless.worker': makeBinding('worker', async () => {
        deletedCalls.push('stateless');
      }),
    };

    await deleteApplicationTypeKroInstances(
      graph,
      adapted,
      rootBinding,
      directBindings,
      async () => undefined,
      'safe',
    );
    expect(deletedCalls).toEqual(['stateless']);

    deletedCalls.length = 0;
    await deleteApplicationTypeKroInstances(
      graph,
      adapted,
      rootBinding,
      directBindings,
      async () => undefined,
      'unsafe',
    );
    expect(new Set(deletedCalls)).toEqual(new Set(['root', 'stateless']));

    deletedCalls.length = 0;
    await deleteApplicationTypeKroInstances(
      graph,
      adapted,
      rootBinding,
      directBindings,
      async () => undefined,
      'nuke',
    );
    expect(new Set(deletedCalls)).toEqual(new Set(['root', 'stateless']));
  });

  it('refuses protected system and shared namespaces before calling Kubernetes APIs during nuke', async () => {
    for (const name of [
      '',
      'default',
      'kube-system',
      'kube-custom',
      'flux-system',
      'kro-system',
      'cnpg-system',
      'typekro-system',
      'typekro-singletons',
      'typekro-nack-system',
      'clickhouse-system',
      'valkey-operator-system',
    ]) {
      expect(isProtectedSystemNamespace(name)).toBe(true);
      expect(() => assertNukeTargetNamespaceAllowed(name)).toThrow(
        /NUKE_(PROTECTED_NAMESPACE_REFUSED|TARGET_NAMESPACE_INVALID)/u,
      );
    }

    const client: KubernetesNukeClient = {
      readNamespace: vi.fn(),
      listNamespacedObjects: vi.fn(),
      stripFinalizers: vi.fn(),
      deleteNamespace: vi.fn(),
    };
    await expect(
      nukeApplicationNamespaces({
        namespaces: ['demo-ephemeral-system', 'kube-system'],
        client,
      }),
    ).rejects.toThrow(/NUKE_PROTECTED_NAMESPACE_REFUSED/u);
    expect(client.deleteNamespace).not.toHaveBeenCalled();
    expect(client.stripFinalizers).not.toHaveBeenCalled();
  });

  it('strips stuck finalizers on managed objects and namespace while skipping shared/external objects', async () => {
    let namespacePresent = true;
    let namespaceFinalizers = ['kubernetes'];
    const objects: KubernetesNukeObjectSummary[] = [
      {
        apiVersion: 'postgresql.cnpg.io/v1',
        kind: 'Cluster',
        name: 'app-db',
        namespace: 'demo-ephemeral-system',
        finalizers: ['cnpg.io/cluster-cleanup'],
      },
      {
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        name: 'shared-cache',
        namespace: 'demo-ephemeral-system',
        finalizers: ['kubernetes.io/pvc-protection'],
        labels: { 'archimancy.io/infrastructure-owner': 'shared' },
      },
    ];
    const stripped: string[] = [];
    const reports: string[] = [];
    const client: KubernetesNukeClient = {
      async readNamespace(name) {
        if (!namespacePresent) return undefined;
        return {
          apiVersion: 'v1',
          kind: 'Namespace',
          name,
          finalizers: namespaceFinalizers,
        };
      },
      async listNamespacedObjects() {
        return objects;
      },
      async deleteNamespace() {
        // Simulates namespace stuck in Terminating until finalizers are cleared.
      },
      async stripFinalizers(target) {
        stripped.push(
          target.namespace
            ? `${target.kind}/${target.namespace}/${target.name}`
            : `${target.kind}/${target.name}`,
        );
        if (target.kind === 'Namespace') {
          namespaceFinalizers = [];
          namespacePresent = false;
        } else {
          const found = objects.find(
            (candidate) =>
              candidate.kind === target.kind && candidate.name === target.name,
          );
          if (found) {
            (found as { finalizers: readonly string[] }).finalizers = [];
          }
        }
      },
    };

    const result = await nukeApplicationNamespaces({
      namespaces: ['demo-ephemeral-system'],
      client,
      pollIntervalMs: 1,
      timeoutMs: 1_000,
      report: (line) => reports.push(line),
    });

    expect(result.deletedNamespaces).toEqual(['demo-ephemeral-system']);
    expect(result.strippedFinalizers).toEqual([
      'Cluster/demo-ephemeral-system/app-db',
      'Namespace/demo-ephemeral-system',
    ]);
    expect(result.skippedProtectedObjects).toEqual([
      'PersistentVolumeClaim/demo-ephemeral-system/shared-cache',
    ]);
    expect(stripped).toEqual([
      'Cluster/demo-ephemeral-system/app-db',
      'Namespace/demo-ephemeral-system',
    ]);
    expect(reports.some((line) => line.includes('Confirmed Namespace deleted'))).toBe(true);
  });

  it('refuses to nuke a namespace labeled shared or external', async () => {
    const client: KubernetesNukeClient = {
      readNamespace: async (name) => ({
        apiVersion: 'v1',
        kind: 'Namespace',
        name,
        finalizers: ['kubernetes'],
        labels: { 'archimancy.io/infrastructure-owner': 'shared' },
      }),
      listNamespacedObjects: vi.fn(),
      stripFinalizers: vi.fn(),
      deleteNamespace: vi.fn(),
    };
    await expect(
      nukeApplicationNamespaces({
        namespaces: ['custom-shared-infra'],
        client,
      }),
    ).rejects.toThrow(/NUKE_PROTECTED_NAMESPACE_REFUSED/u);
    expect(client.deleteNamespace).not.toHaveBeenCalled();
    expect(client.stripFinalizers).not.toHaveBeenCalled();
  });

  it('times out cleanly when a managed namespace never finishes deleting', async () => {
    const client: KubernetesNukeClient = {
      readNamespace: async (name) => ({
        apiVersion: 'v1',
        kind: 'Namespace',
        name,
        finalizers: [],
      }),
      listNamespacedObjects: async () => [],
      stripFinalizers: vi.fn(),
      deleteNamespace: async () => undefined,
    };
    await expect(
      nukeApplicationNamespaces({
        namespaces: ['stuck-app-system'],
        client,
        timeoutMs: 10,
        pollIntervalMs: 5,
      }),
    ).rejects.toThrow(/NUKE_TIMEOUT.*stuck-app-system/u);
  });

  it('requires explicit acknowledgement for unsafe and nuke teardown and protects Rook/OBC kinds in safe mode', () => {
    expect(() => assertUnsafeTeardownAcknowledged('unsafe', false)).toThrow(
      /UNSAFE_TEARDOWN_ACKNOWLEDGEMENT_REQUIRED/u,
    );
    expect(() => assertUnsafeTeardownAcknowledged('unsafe', true)).not.toThrow();
    expect(() => assertUnsafeTeardownAcknowledged('nuke', false)).toThrow(
      /UNSAFE_TEARDOWN_ACKNOWLEDGEMENT_REQUIRED/u,
    );
    expect(() => assertUnsafeTeardownAcknowledged('nuke', true)).not.toThrow();
    expect(() => assertUnsafeTeardownAcknowledged('safe', false)).not.toThrow();

    for (const kind of ['CephCluster', 'CephBlockPool', 'CephFilesystem', 'CephObjectStore', 'ObjectBucket', 'ObjectBucketClaim']) {
      expect(STATEFUL_KUBERNETES_RESOURCE_KINDS.has(kind)).toBe(true);
    }
  });

  it('deletes orphaned PersistentVolumes for nuked namespaces while skipping shared volumes', async () => {
    let nsExists = true;
    const deletedClusters: string[] = [];
    const stripped: string[] = [];
    const client: KubernetesNukeClient = {
      readNamespace: async (name) =>
        nsExists ? { apiVersion: 'v1', kind: 'Namespace', name, finalizers: [] } : undefined,
      listNamespacedObjects: async () => [],
      listOrphanedPersistentVolumes: async () => [
        { apiVersion: 'v1', kind: 'PersistentVolume', name: 'pv-app-data', finalizers: ['kubernetes.io/pv-protection'] },
        { apiVersion: 'v1', kind: 'PersistentVolume', name: 'pv-shared', finalizers: ['kubernetes.io/pv-protection'], labels: { 'archimancy.io/infrastructure-owner': 'shared' } },
      ],
      deleteClusterObject: async (target) => {
        deletedClusters.push(`${target.kind}/${target.name}`);
      },
      stripFinalizers: async (target) => {
        stripped.push(`${target.kind}/${target.name}`);
      },
      deleteNamespace: async () => {
        nsExists = false;
      },
    };
    const result = await nukeApplicationNamespaces({
      namespaces: ['orphan-app-system'],
      client,
      pollIntervalMs: 1,
    });
    expect(deletedClusters).toEqual(['PersistentVolume/pv-app-data']);
    expect(stripped).toEqual(['PersistentVolume/pv-app-data']);
    expect(result.deletedOrphanedVolumes).toEqual(['PersistentVolume/pv-app-data']);
    expect(result.skippedProtectedObjects).toEqual(['PersistentVolume/pv-shared']);
  });
});
