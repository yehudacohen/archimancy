// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash } from 'node:crypto';
import {
  type ApplicationClusterInfrastructureDiscoveryRequest,
  type ApplicationClusterInfrastructureMigration,
  type ApplicationDeploymentGraph,
  type ApplicationDeploymentNode,
  deriveApplicationClusterInfrastructureClaim,
  digestApplicationDeploymentValue,
} from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { createApplicationKubernetesInfrastructureSafetyCapabilityForTest } from '../src/cluster-infrastructure-discovery.js';
import {
  assertApplicationKubernetesInfrastructureSafetyCapability,
  bindKubernetesInfrastructureDiscoveryMetadata,
} from '../src/index.js';

const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
type ReadClient = Parameters<typeof createApplicationKubernetesInfrastructureSafetyCapabilityForTest>[0]['client'];

function fixture(resources: readonly Readonly<Record<string, unknown>>[] = [{
  apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'kube-system', name: 'cilium-config' },
}]): ApplicationClusterInfrastructureDiscoveryRequest {
  const node = {
    id: 'provider.network.cilium', kind: 'kubernetesDirect', contractVersion: 1, source: {},
    provider: { interface: 'ClusterNetwork', implementation: 'cilium', version: '1.16.0' },
    scope: { connectionDigest: digest('c'), namespace: 'kube-system' },
    capabilities: { strategies: ['direct'], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue({ name: 'cilium' }), inputs: {}, outputs: [],
    lifecycle: { ownership: 'shared', deletion: 'retain', adoption: 'createOrAdoptExact' },
    infrastructure: {
      apiVersion: 'archimancy.infrastructureSemantics/v1alpha1', scope: 'cluster', class: 'network',
      compatibility: { cidr: '10.42.0.0/16', version: '1.16.0' },
    },
    spec: { compositionId: 'renamed-without-semantic-significance', reason: 'fixture', configuration: { name: 'cilium', namespace: 'kube-system' } },
  } as ApplicationDeploymentNode;
  const claim = deriveApplicationClusterInfrastructureClaim(node);
  const graphIdentity: ApplicationDeploymentGraph['metadata']['identity'] = {
    application: 'fixture', instance: 'fixture', profile: 'fixture',
    controlPlaneNamespace: 'archimancy-system',
    connection: { provider: 'kubernetes', cluster: 'orbstack', digest: digest('c') },
  };
  return { graphIdentity, node, claim, resourceType: claim.resourceType, identity: claim.identity, compatibilityDigest: claim.compatibilityDigest, resources };
}

function absentClient(list: ReadClient['list'] = async () => []): ReadClient {
  return { async read() { throw { statusCode: 404 }; }, list };
}

function session(client: ReadClient, input: { now?: () => Date; revalidateProvenance?: () => Promise<void> } = {}) {
  return createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
    client, clusterIdentity: 'kubernetes-cluster/native-uid',
    providerBindingIdentity: 'kubernetes-api/server/native-uid',
    providerBindingDigest: digest('b'), connectionDigest: digest('c'), ...input,
  });
}

function stateIdentity(request: ApplicationClusterInfrastructureDiscoveryRequest): string {
  return `kubernetes-cluster/native-uid/state/${encodeURIComponent(request.node.id)}/${encodeURIComponent(request.identity)}`;
}

function liveDesired(request: ApplicationClusterInfrastructureDiscoveryRequest, capability: ReturnType<typeof session>) {
  const stamped = bindKubernetesInfrastructureDiscoveryMetadata(request.resources[0] ?? {}, request, capability);
  const metadata = stamped.metadata as Readonly<Record<string, unknown>>;
  return { ...stamped, metadata: { ...metadata, uid: 'uid-cilium', resourceVersion: '7' } };
}

function registryFixture(includeNamespace = false) {
  const release = {
    apiVersion: 'helm.toolkit.fluxcd.io/v2', kind: 'HelmRelease',
    metadata: { namespace: 'harbor-system', name: 'harbor' },
    spec: { releaseName: 'harbor', chart: { spec: { chart: 'harbor', version: '1.19.1' } } },
  };
  const base = fixture([release, ...(includeNamespace
    ? [{ apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'harbor-system' } }] : [])]);
  const node = { ...base.node, id: 'provider.registry.harbor',
    provider: { interface: 'HarborInstallation', implementation: 'typekro-harbor', version: '1.19.1' },
    infrastructure: { apiVersion: 'archimancy.infrastructureSemantics/v1alpha1' as const,
      scope: 'cluster' as const, class: 'registry' as const,
      compatibility: { release: 'harbor', chart: '1.19.1' } },
  } satisfies ApplicationDeploymentNode;
  const claim = deriveApplicationClusterInfrastructureClaim(node);
  const request = { ...base, node, claim, resourceType: claim.resourceType,
    identity: claim.identity, compatibilityDigest: claim.compatibilityDigest };
  return { request, release };
}

describe('provider-owned Kubernetes cluster infrastructure safety', () => {
  it('records a fresh namespace as absent when the Kubernetes client reports HTTP-Code: 404', async () => {
    const request = fixture([{
      apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'new-system' },
    }]);
    const capability = session({
      async read() { throw new Error('HTTP-Code: 404\nMessage: Unsuccessful HTTP Request'); },
      async list() { return []; },
    });
    const receipt = await capability.discover(request);
    expect(receipt.resources).toContainEqual(expect.objectContaining({
      kind: 'Namespace', name: 'new-system', presence: 'absent',
    }));
  });

  it('treats an unserved desired custom-resource kind as empty coexistence while preserving other errors', async () => {
    const request = fixture([{
      apiVersion: 'example.test/v1', kind: 'ExampleFleet',
      metadata: { namespace: 'kube-system', name: 'new-fleet' },
    }]);
    const capability = session(absentClient(async query => {
      if (query.kind === 'ExampleFleet') throw new Error('Failed to fetch resource metadata for example.test/v1/ExampleFleet: HTTP-Code: 404');
      return [];
    }));
    const receipt = await capability.discover(request);
    expect(receipt.verdict).toBe('allowed');
    expect(receipt.resources).toContainEqual(expect.objectContaining({
      kind: 'ExampleFleet', name: 'new-fleet', presence: 'absent',
    }));
    await expect(session(absentClient(async query => {
      if (query.kind === 'ExampleFleet') throw { statusCode: 403 };
      return [];
    })).discover(request)).rejects.toMatchObject({ statusCode: 403 });
    const unrecognizedReceipt = await session({
      async read(header) {
        if (header.kind === 'ExampleFleet') throw new Error('Unrecognized API version and kind: example.test/v1 ExampleFleet');
        throw { statusCode: 404 };
      },
      async list(query) {
        if (query.kind === 'ExampleFleet') throw new Error('Unrecognized API version and kind: example.test/v1 ExampleFleet');
        return [];
      },
    }).discover(request);
    expect(unrecognizedReceipt.verdict).toBe('allowed');
    expect(unrecognizedReceipt.resources).toContainEqual(expect.objectContaining({
      kind: 'ExampleFleet', name: 'new-fleet', presence: 'absent',
    }));
  });

  it('records redacted absence and rejects forged structural hosts and receipts', async () => {
    const request = fixture([{ apiVersion: 'v1', kind: 'Secret', metadata: { namespace: 'kube-system', name: 'provider' }, data: { token: 'never-in-receipt' } }]);
    const capability = session(absentClient());
    expect(() => assertApplicationKubernetesInfrastructureSafetyCapability({ discover() {}, authorize() {} })).toThrow(/provider-issued/u);
    const receipt = await capability.discover(request);
    expect(receipt).toMatchObject({ clusterIdentity: 'kubernetes-cluster/native-uid', adoption: 'none', verdict: 'allowed' });
    expect(JSON.stringify(receipt)).not.toContain('never-in-receipt');
    await expect(capability.authorize(request, { ...receipt, nonce: 'forged' })).rejects.toThrow(/authority proof/u);
  });

  it('admits exact reuse, rejects drift, and consumes every receipt once', async () => {
    const request = fixture();
    let resourceVersion = '7';
    let data = 'original';
    let capability: ReturnType<typeof session>;
    const client: ReadClient = {
      async read() {
        const live = liveDesired(request, capability);
        return { ...live, data: { value: data }, metadata: { ...(live.metadata as object), resourceVersion } };
      },
      async list() { return []; },
    };
    capability = session(client);
    const receipt = await capability.discover(request);
    const fresh = await capability.authorize(request, receipt);
    await expect(capability.authorize(request, receipt)).rejects.toThrow(/already consumed/u);
    resourceVersion = '8';
    data = 'changed';
    await expect(capability.authorize(request, fresh)).rejects.toThrow(/changed after discovery/u);
  });

  it('refreshes a changed resourceVersion only when status changed and the protected content is identical', async () => {
    const request = fixture();
    let resourceVersion = '7';
    let status = 'Pending';
    let capability: ReturnType<typeof session>;
    capability = session({
      async read() {
        const live = liveDesired(request, capability);
        return { ...live, status: { phase: status }, metadata: { ...(live.metadata as object), resourceVersion } };
      },
      async list() { return []; },
    });
    const initial = await capability.discover(request);
    resourceVersion = '8';
    status = 'Ready';
    const renewed = await capability.renew(request, initial);
    expect(renewed.resources[0]).toMatchObject({ resourceVersion: '8', protectedContentDigest: initial.resources[0]?.protectedContentDigest });
    await expect(capability.renew(request, initial)).rejects.toThrow(/already consumed/u);
  });

  it('admits one verified PVC binding and pins the PV identity afterward', async () => {
    const request = fixture([{
      apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { namespace: 'kube-system', name: 'provider-data' },
      spec: { storageClassName: 'local-path', accessModes: ['ReadWriteOnce'] },
    }]);
    let bound = false;
    let pvUid = 'pv-uid';
    let claimUid = 'pvc-uid';
    let boundVersion = '8';
    let provisioner: string | undefined;
    let prematureCompletion = false;
    let capability: ReturnType<typeof session>;
    capability = session({
      async read(header) {
        if (header.kind === 'PersistentVolume') return {
          metadata: { name: 'volume-1', uid: pvUid, resourceVersion: '11' },
          spec: { storageClassName: 'local-path', claimRef: {
            apiVersion: 'v1', kind: 'PersistentVolumeClaim',
            namespace: 'kube-system', name: 'provider-data', uid: claimUid,
          } },
        };
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(request.resources[0] ?? {}, request, capability);
        const metadata = stamped.metadata as Record<string, unknown>;
        return { ...stamped,
          metadata: { ...metadata, uid: 'pvc-uid', resourceVersion: bound ? boundVersion : '7',
            annotations: { ...(metadata.annotations as Record<string, string>),
              ...(bound ? { 'pv.kubernetes.io/bind-completed': 'yes', 'pv.kubernetes.io/bound-by-controller': 'yes' } : {}),
              ...(prematureCompletion ? { 'pv.kubernetes.io/bind-completed': 'yes' } : {}),
              ...(provisioner ? { 'volume.kubernetes.io/storage-provisioner': provisioner } : {}) } },
          spec: { storageClassName: 'local-path', accessModes: ['ReadWriteOnce'],
            ...(bound ? { volumeName: 'volume-1' } : {}) },
          status: { phase: bound ? 'Bound' : 'Pending' },
        };
      },
      async list() { return []; },
    });
    const initial = await capability.discover(request);
    prematureCompletion = true;
    await expect(capability.renew(request, initial)).rejects.toThrow(/changed after discovery/u);
    prematureCompletion = false;
    const fresh = await capability.discover(request);
    bound = true;
    const renewed = await capability.renew(request, fresh);
    expect(renewed.resources[0]).toMatchObject({ pvcVolumeName: 'volume-1', pvcVolumeUid: 'pv-uid' });
    boundVersion = '9';
    provisioner = 'example.test/provisioner';
    const completed = await capability.renew(request, renewed);
    expect(completed.resources[0]?.pvcBindingAnnotations).toMatchObject({
      'volume.kubernetes.io/storage-provisioner': 'example.test/provisioner',
    });
    boundVersion = '10';
    provisioner = 'attacker.test/provisioner';
    await expect(capability.renew(request, completed)).rejects.toThrow(
      /pvcBindingAnnotations\(volume\.kubernetes\.io\/storage-provisioner:modified\)/u,
    );
    provisioner = 'example.test/provisioner';
    const pinned = await capability.discover(request);
    pvUid = 'replacement-pv-uid';
    await expect(capability.renew(request, pinned)).rejects.toThrow(/changed after discovery/u);
    claimUid = 'wrong-claim-uid';
    await expect(capability.discover(request)).rejects.toThrow(/exact matching PV claim/u);
  });

  it('renews an authorized Deployment create through PVC annotations before verified binding', async () => {
    const deployment = {
      apiVersion: 'apps/v1', kind: 'Deployment',
      metadata: { namespace: 'kube-system', name: 'provider-service' },
      spec: { replicas: 1 },
    };
    const claim = {
      apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { namespace: 'kube-system', name: 'provider-data' },
      spec: { storageClassName: 'local-path', accessModes: ['ReadWriteOnce'] },
    };
    const request = fixture([deployment, claim]);
    let deploymentPresent = false;
    let claimPresent = false;
    let claimAnnotated = false;
    let claimBound = false;
    let capability: ReturnType<typeof session>;
    capability = session({
      async read(header) {
        if (header.kind === 'PersistentVolume') return {
          metadata: { name: 'volume-1', uid: 'pv-uid', resourceVersion: '11' },
          spec: { storageClassName: 'local-path', claimRef: {
            apiVersion: 'v1', kind: 'PersistentVolumeClaim',
            namespace: 'kube-system', name: 'provider-data', uid: 'pvc-uid',
          } },
        };
        if (header.kind === 'Deployment') {
          if (!deploymentPresent) throw { statusCode: 404 };
          const stamped = bindKubernetesInfrastructureDiscoveryMetadata(deployment, request, capability);
          return { ...stamped, metadata: { ...(stamped.metadata as object), uid: 'deployment-uid', resourceVersion: '3' } };
        }
        if (!claimPresent) throw { statusCode: 404 };
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(claim, request, capability);
        const metadata = stamped.metadata as Record<string, unknown>;
        return { ...stamped,
          metadata: { ...metadata, uid: 'pvc-uid', resourceVersion: claimBound ? '9' : claimAnnotated ? '8' : '7',
            annotations: { ...(metadata.annotations as Record<string, string>),
              ...(claimAnnotated ? {
                'volume.beta.kubernetes.io/storage-provisioner': 'example.test/provisioner',
                'volume.kubernetes.io/selected-node': 'fixture-node',
                'volume.kubernetes.io/storage-provisioner': 'example.test/provisioner',
              } : {}) } },
          spec: { ...claim.spec, ...(claimBound ? { volumeName: 'volume-1' } : {}) },
          status: { phase: claimBound ? 'Bound' : 'Pending' },
        };
      },
      async list() { return []; },
    });
    const initial = await capability.discover(request);
    const claimAuthorized = await capability.authorize(request, initial, { resources: [{
      apiVersion: 'v1', kind: 'PersistentVolumeClaim', namespace: 'kube-system',
      name: 'provider-data', expectedPresence: 'present',
    }] });
    claimPresent = true;
    const claimCreated = await capability.renew(request, claimAuthorized);
    const authorized = await capability.authorize(request, claimCreated, { resources: [{
      apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'kube-system',
      name: 'provider-service', expectedPresence: 'present',
    }] });
    expect(authorized.expectedTransition?.resources[0]).toMatchObject({ priorPresence: 'absent' });
    deploymentPresent = true;
    claimAnnotated = true;
    const annotated = await capability.renew(request, authorized);
    expect(annotated.resources.find(resource => resource.kind === 'Deployment'))
      .toMatchObject({ presence: 'present', uid: 'deployment-uid' });
    expect(annotated.resources.find(resource => resource.kind === 'PersistentVolumeClaim'))
      .toMatchObject({ presence: 'present', pvcBindingAnnotations: {
        'volume.kubernetes.io/selected-node': 'fixture-node',
      } });
    expect(annotated.resources.find(resource => resource.kind === 'PersistentVolumeClaim')?.pvcVolumeUid)
      .toBeUndefined();
    claimBound = true;
    const renewed = await capability.renew(request, annotated);
    expect(renewed.expectedTransition).toBeUndefined();
    expect(renewed.resources.find(resource => resource.kind === 'Deployment'))
      .toMatchObject({ presence: 'present', uid: 'deployment-uid' });
    expect(renewed.resources.find(resource => resource.kind === 'PersistentVolumeClaim'))
      .toMatchObject({ pvcVolumeName: 'volume-1', pvcVolumeUid: 'pv-uid' });
  });

  it('reports a missing authorized target and an unrelated PVC annotation addition without values', async () => {
    const deployment = {
      apiVersion: 'apps/v1', kind: 'Deployment',
      metadata: { namespace: 'kube-system', name: 'provider-service' },
    };
    const claim = {
      apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { namespace: 'kube-system', name: 'provider-data' },
      spec: { storageClassName: 'local-path', accessModes: ['ReadWriteOnce'] },
    };
    const request = fixture([deployment, claim]);
    let unexpectedClaim = false;
    let capability: ReturnType<typeof session>;
    capability = session({
      async read(header) {
        if (header.kind === 'Deployment' || !unexpectedClaim) throw { statusCode: 404 };
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(claim, request, capability);
        const metadata = stamped.metadata as Record<string, unknown>;
        return { ...stamped, metadata: { ...metadata, uid: 'pvc-uid', resourceVersion: '8',
          annotations: { ...(metadata.annotations as Record<string, string>),
            'volume.kubernetes.io/storage-provisioner': 'private.example/provisioner' } } };
      },
      async list() { return []; },
    });
    const initial = await capability.discover(request);
    const authorized = await capability.authorize(request, initial, { resources: [{
      apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'kube-system',
      name: 'provider-service', expectedPresence: 'present',
    }] });
    unexpectedClaim = true;
    const error = await capability.renew(request, authorized).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('signed transition: Deployment/kube-system/provider-service:absent->present');
    expect(message).toContain('volume.kubernetes.io/storage-provisioner:added');
    expect(message).not.toContain('private.example/provisioner');
  });

  it('blocks a differently named coexisting CNI when desired names are absent', async () => {
    const request = fixture();
    const capability = session(absentClient(async ({ kind }) => kind === 'DaemonSet' ? [{
      apiVersion: 'apps/v1', kind: 'DaemonSet', metadata: {
        namespace: 'calico-system', name: 'calico-node', uid: 'uid-calico', resourceVersion: '11',
        labels: { 'k8s-app': 'calico-node' },
      },
    }] : []));
    const receipt = await capability.discover(request);
    expect(receipt).toMatchObject({ verdict: 'blocked', adoption: 'none' });
    expect(receipt.resources).toContainEqual(expect.objectContaining({ name: 'calico-node', relationship: 'coexisting' }));
  });

  it('uses the list query kind and version when Kubernetes omits them from items', async () => {
    const request = fixture();
    const capability = session(absentClient(async ({ kind }) => kind === 'DaemonSet' ? [{
      metadata: {
        namespace: 'calico-system', name: 'calico-node', uid: 'uid-calico', resourceVersion: '11',
        labels: { 'k8s-app': 'calico-node' },
      },
    }] : []));
    const receipt = await capability.discover(request);
    expect(receipt.resources).toContainEqual(expect.objectContaining({
      apiVersion: 'apps/v1', kind: 'DaemonSet', name: 'calico-node', relationship: 'coexisting',
    }));
  });

  it('rejects a self-asserted migration ConfigMap without issuer authority', async () => {
    const request = fixture();
    const migration: ApplicationClusterInfrastructureMigration = {
      recordId: 'migration/cilium/1', sourceIdentity: 'old/cilium', targetIdentity: request.identity,
      sourceCompatibilityDigest: digest('d'), targetCompatibilityDigest: request.compatibilityDigest,
      sourceStateIdentity: 'kubernetes-cluster/native-uid/state/legacy/cilium', targetStateIdentity: stateIdentity(request),
      approvedBy: 'deployment-owner',
    };
    const authorityName = `archimancy-infrastructure-migration-${createHash('sha256').update(request.node.id).digest('hex').slice(0, 20)}`;
    const client: ReadClient = {
      async read(resource) {
        const metadata = resource.metadata as Readonly<Record<string, unknown>>;
        if (metadata.name === authorityName) return {
          apiVersion: 'v1', kind: 'ConfigMap', metadata: { ...metadata, uid: 'authority-uid', resourceVersion: '3',
            labels: { 'app.kubernetes.io/managed-by': 'archimancy', 'archimancy.io/infrastructure-migration-authority': 'accepted' },
            annotations: { 'archimancy.io/provider-binding-digest': digest('b') } }, data: { record: JSON.stringify(migration) },
        };
        return { ...resource, metadata: { ...metadata, uid: 'uid-cilium', resourceVersion: '1',
          labels: { 'app.kubernetes.io/managed-by': 'archimancy', 'archimancy.io/infrastructure-owner': 'shared' },
          annotations: {
            'archimancy.io/cluster-infrastructure-identity': migration.sourceIdentity,
            'archimancy.io/infrastructure-state-identity': migration.sourceStateIdentity,
            'archimancy.io/cluster-infrastructure-compatibility-digest': migration.sourceCompatibilityDigest,
            'archimancy.io/provider-binding-digest': digest('e'),
          } },
        };
      },
      async list() { return []; },
    };
    await expect(session(client).discover(request)).rejects.toThrow(/not provider-owned/u);
  });

  it('rejects expiry, request substitution, and context retargeting', async () => {
    let now = new Date('2026-09-14T00:00:00.000Z');
    let retargeted = false;
    const request = fixture();
    const capability = session(absentClient(), {
      now: () => now,
      revalidateProvenance: async () => { if (retargeted) throw new Error('Kubernetes context was retargeted'); },
    });
    const receipt = await capability.discover(request);
    now = new Date('2026-09-14T00:00:05.001Z');
    await expect(capability.authorize(request, receipt)).rejects.toThrow(/stale/u);
    await expect(capability.discover({ ...request, compatibilityDigest: digest('f') })).rejects.toThrow(/concrete graph/u);
    retargeted = true;
    await expect(capability.discover(request)).rejects.toThrow(/retargeted/u);
  });

  it('renews expired signed observations without treating them as effect authority', async () => {
    let now = new Date('2026-09-14T00:00:00.000Z');
    let present = false;
    let capability: ReturnType<typeof session>;
    const request = fixture();
    capability = session({
      async read() {
        if (!present) throw { statusCode: 404 };
        return liveDesired(request, capability);
      },
      async list() { return []; },
    }, { now: () => now });
    const initial = await capability.discover(request);
    const expected = { resources: [{
      apiVersion: 'v1', kind: 'ConfigMap', namespace: 'kube-system',
      name: 'cilium-config', expectedPresence: 'present' as const,
    }] };
    const pending = await capability.authorize(request, initial, expected);
    now = new Date('2026-09-14T00:00:06.000Z');
    await expect(capability.authorize(request, pending, expected)).rejects.toThrow(/stale/u);
    await expect(capability.renew(request, { ...pending, nonce: 'forged' }))
      .rejects.toThrow(/authority proof/u);
    const renewed = await capability.renew(request, pending);
    expect(renewed.expectedTransition).toBeUndefined();
    expect(Date.parse(renewed.expiresAt)).toBeGreaterThan(now.getTime());
    await expect(capability.renew(request, pending)).rejects.toThrow(/already consumed/u);
    const authorized = await capability.authorize(request, renewed, expected);
    expect(authorized.expectedTransition?.resources[0]).toMatchObject({ priorPresence: 'absent' });
    present = true;
    now = new Date('2026-09-14T00:00:12.000Z');
    const afterEffect = await capability.renew(request, authorized);
    expect(afterEffect.expectedTransition).toBeUndefined();
    expect(afterEffect.resources.find(resource => resource.relationship === 'desired'))
      .toMatchObject({ presence: 'present', uid: 'uid-cilium' });
  });

  it.each([
    ['storage namespace', { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'registry-harbor-storage',
      labels: { 'app.kubernetes.io/name': 'rook-ceph-cluster' } } }, false],
    ['unlabelled control namespace', { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'harbor-platform-control' } }, false],
    ['unlabelled control namespace without list headers', { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'harbor-platform-control' } }, false, true],
    ['object-store gateway', { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { namespace: 'storage-system', name: 'rook-rgw-harbor-images',
      labels: { app: 'rook-ceph-rgw', 'app.kubernetes.io/name': 'ceph-rgw' } },
      spec: { template: { spec: { containers: [{ image: 'quay.io/ceph/ceph:v20.2.2' }] } } } }, false],
    ['renamed Harbor application', { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { namespace: 'other-system', name: 'renamed-core',
      labels: { 'app.kubernetes.io/name': 'harbor' } } }, true],
    ['Harbor image with unrelated labels', { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { namespace: 'other-system', name: 'renamed-core',
      labels: { app: 'another-application' } },
      spec: { template: { spec: { containers: [{ image: 'goharbor/harbor-core:v2.15.1' }] } } } }, true],
    ['legacy unlabelled Harbor workload', { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { namespace: 'other-system', name: 'harbor-core' } }, true],
    ['Harbor namespace', { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'other-system',
      labels: { 'app.kubernetes.io/name': 'harbor' } } }, true],
    ['labelled Harbor HelmRelease', { apiVersion: 'helm.toolkit.fluxcd.io/v2', kind: 'HelmRelease',
      metadata: { namespace: 'harbor-system', name: 'harbor-existing', labels: { app: 'platform' } },
      spec: { chart: { spec: { chart: 'harbor' } } } }, true],
    ['renamed Harbor HelmRelease chart', { apiVersion: 'helm.toolkit.fluxcd.io/v2', kind: 'HelmRelease',
      metadata: { namespace: 'harbor-system', name: 'existing-platform', labels: { app: 'platform' } },
      spec: { chart: { spec: { chart: 'harbor' } } } }, true],
    ['Harbor Helm release identity', { apiVersion: 'helm.toolkit.fluxcd.io/v2', kind: 'HelmRelease',
      metadata: { namespace: 'harbor-system', name: 'existing-platform', labels: { app: 'platform' } },
      spec: { releaseName: 'harbor-existing' } }, true],
  ] as const)('classifies %s by registry family rather than incidental installation names', async (_name, object, incumbent, omitHeaders: boolean = false) => {
    const { request } = registryFixture(true);
    const live = { ...object, metadata: { ...object.metadata, uid: 'uid-existing', resourceVersion: '1' } };
    const capability = session({
      async read(resource) {
        if (resource.kind === live.kind && resource.metadata.name === live.metadata.name) return live;
        throw { statusCode: 404 };
      },
      async list(query) { return query.kind === live.kind ? [omitHeaders ? { metadata: live.metadata } : live] : []; },
    });
    const receipt = await capability.discover(request);
    expect(receipt.verdict).toBe(incumbent ? 'blocked' : 'allowed');
    expect(receipt.resources.filter(resource => resource.relationship === 'coexisting')).toHaveLength(incumbent ? 1 : 0);
  });

  it('admits only verified chart children of an authorized HelmRelease create', async () => {
    const { request, release } = registryFixture();
    let installed = false;
    let inventoryIncludesChild = true;
    let childRelease = 'harbor';
    let childUid = 'uid-core';
    let capability: ReturnType<typeof session>;
    const child = () => ({ apiVersion: 'apps/v1', kind: 'Deployment',
      metadata: { namespace: 'harbor-system', name: 'harbor-core', uid: childUid, resourceVersion: '1',
        labels: { 'app.kubernetes.io/name': 'harbor', 'app.kubernetes.io/managed-by': 'Helm' },
        annotations: { 'meta.helm.sh/release-name': childRelease,
          'meta.helm.sh/release-namespace': 'harbor-system' } }, spec: { replicas: 1 } });
    const liveRelease = () => {
      const stamped = bindKubernetesInfrastructureDiscoveryMetadata(release, request, capability);
      return { ...stamped, metadata: { ...(stamped.metadata as object), uid: 'uid-release',
        resourceVersion: '2', generation: 1 }, status: { observedGeneration: 1,
        conditions: [{ type: 'Ready', status: 'True', observedGeneration: 1 }],
        inventory: { entries: inventoryIncludesChild
          ? [{ id: 'harbor-system_harbor-core_apps_Deployment', v: 'v1' }] : [] } } };
    };
    const client: ReadClient = {
      async read(header) {
        if (!installed) throw { statusCode: 404 };
        if (header.kind === 'HelmRelease') return liveRelease();
        if (header.kind === 'Deployment') return child();
        throw { statusCode: 404 };
      },
      async list(query) { return installed && query.kind === 'Deployment' ? [child()] : []; },
    };
    capability = session(client);
    const transition = { resources: [{ apiVersion: release.apiVersion, kind: release.kind,
      namespace: 'harbor-system', name: 'harbor', expectedPresence: 'present' as const }] };
    const initial = await capability.discover(request);
    const authorized = await capability.authorize(request, initial, transition);
    installed = true;
    const renewed = await capability.renew(request, authorized);
    expect(renewed.verdict).toBe('allowed');
    expect(renewed.resources).toContainEqual(expect.objectContaining({
      name: 'harbor-core', relationship: 'coexisting', presence: 'present',
    }));
    childUid = 'replacement-core';
    await expect(capability.renew(request, renewed)).rejects.toThrow(/changed after discovery/u);
    childUid = 'uid-core';
    for (const defect of ['missing-inventory', 'foreign-release'] as const) {
      installed = false;
      inventoryIncludesChild = defect !== 'missing-inventory';
      childRelease = defect === 'foreign-release' ? 'other-release' : 'harbor';
      capability = session(client);
      const before = await capability.discover(request);
      const effect = await capability.authorize(request, before, transition);
      installed = true;
      await expect(capability.renew(request, effect)).rejects.toThrow(/changed after discovery/u);
    }
  });

  it('verifies a cluster-scoped Helm child with an empty inventory namespace', async () => {
    const release = { apiVersion: 'helm.toolkit.fluxcd.io/v2', kind: 'HelmRelease',
      metadata: { namespace: 'ingress-system', name: 'nginx' },
      spec: { releaseName: 'nginx', chart: { spec: { chart: 'ingress-nginx', version: '4.13.0' } } } };
    const base = fixture([release]);
    const node = { ...base.node, id: 'provider.ingress.nginx',
      provider: { interface: 'IngressController', implementation: 'nginx', version: '4.13.0' },
      infrastructure: { apiVersion: 'archimancy.infrastructureSemantics/v1alpha1' as const,
        scope: 'cluster' as const, class: 'ingress' as const,
        compatibility: { release: 'nginx', chart: '4.13.0' } },
    } satisfies ApplicationDeploymentNode;
    const claim = deriveApplicationClusterInfrastructureClaim(node);
    const request = { ...base, node, claim, resourceType: claim.resourceType,
      identity: claim.identity, compatibilityDigest: claim.compatibilityDigest };
    let installed = false;
    let helmOwned = true;
    let inventoryIncludesChild = true;
    let capability: ReturnType<typeof session>;
    const child = () => ({ apiVersion: 'networking.k8s.io/v1', kind: 'IngressClass',
      metadata: { name: 'nginx', uid: 'uid-ingress-class', resourceVersion: '1',
        labels: { 'app.kubernetes.io/managed-by': helmOwned ? 'Helm' : 'other' },
        annotations: { 'meta.helm.sh/release-name': 'nginx',
          'meta.helm.sh/release-namespace': 'ingress-system' } },
      spec: { controller: 'k8s.io/ingress-nginx' } });
    const client: ReadClient = {
      async read(header) {
        if (!installed) throw { statusCode: 404 };
        if (header.kind === 'IngressClass') {
          expect(header.metadata.namespace).toBeUndefined();
          return child();
        }
        if (header.kind !== 'HelmRelease') throw { statusCode: 404 };
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(release, request, capability);
        return { ...stamped, metadata: { ...(stamped.metadata as object), uid: 'uid-nginx',
          resourceVersion: '2', generation: 1 }, status: { observedGeneration: 1,
          conditions: [{ type: 'Ready', status: 'True', observedGeneration: 1 }],
          inventory: { entries: inventoryIncludesChild
            ? [{ id: '_nginx_networking.k8s.io_IngressClass', v: 'v1' }] : [] } } };
      },
      async list(query) { return installed && query.kind === 'IngressClass' ? [child()] : []; },
    };
    const transition = { resources: [{ apiVersion: release.apiVersion, kind: release.kind,
      namespace: 'ingress-system', name: 'nginx', expectedPresence: 'present' as const }] };
    capability = session(client);
    const before = await capability.discover(request);
    const effect = await capability.authorize(request, before, transition);
    installed = true;
    const renewed = await capability.renew(request, effect);
    expect(renewed.resources).toContainEqual(expect.objectContaining({
      name: 'nginx', kind: 'IngressClass', presence: 'present', relationship: 'coexisting',
    }));
    for (const defect of ['missing-inventory', 'foreign-owner'] as const) {
      installed = false;
      inventoryIncludesChild = defect !== 'missing-inventory';
      helmOwned = defect !== 'foreign-owner';
      capability = session(client);
      const beforeDefect = await capability.discover(request);
      const effectDefect = await capability.authorize(request, beforeDefect, transition);
      installed = true;
      await expect(capability.renew(request, effectDefect)).rejects.toThrow(/changed after discovery/u);
    }
  });

  it('rejects renewal when an expired receipt hides unrelated cluster drift', async () => {
    let now = new Date('2026-09-14T00:00:00.000Z');
    let resourceVersion = '7';
    let protectedLabel = 'original';
    let capability: ReturnType<typeof session>;
    const request = fixture();
    capability = session({
      async read() {
        const live = liveDesired(request, capability);
        return { ...live, metadata: { ...(live.metadata as object), resourceVersion,
          labels: { ...((live.metadata as Record<string, unknown>).labels as Record<string, string>), protected: protectedLabel } } };
      },
      async list() { return []; },
    }, { now: () => now });
    const initial = await capability.discover(request);
    now = new Date('2026-09-14T00:00:06.000Z');
    resourceVersion = '8';
    protectedLabel = 'changed';
    await expect(capability.renew(request, initial)).rejects.toThrow(/changed after discovery/u);
  });

  it('keeps a signed partial installation admitted across sequential resource effects', async () => {
    const resources = ['first', 'second'].map(name => ({
      apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'kube-system', name },
    }));
    const request = fixture(resources);
    const present = new Set<string>();
    let capability: ReturnType<typeof session>;
    capability = session({
      async read(resource) {
        const name = resource.metadata?.name;
        if (!name || !present.has(name)) throw { statusCode: 404 };
        const desired = resources.find(candidate => candidate.metadata.name === name);
        if (!desired) throw new Error(`Unexpected resource ${name}.`);
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(desired, request, capability);
        return { ...stamped, metadata: { ...(stamped.metadata as object), uid: `uid-${name}`, resourceVersion: '7' } };
      },
      async list() { return []; },
    });
    const transition = (name: string) => ({ resources: [{
      apiVersion: 'v1', kind: 'ConfigMap', namespace: 'kube-system', name,
      expectedPresence: 'present' as const,
    }] });
    const initial = await capability.discover(request);
    const first = await capability.authorize(request, initial, transition('first'));
    present.add('first');
    const partial = await capability.renew(request, first);
    expect(partial).toMatchObject({ verdict: 'allowed' });
    const second = await capability.authorize(request, partial, transition('second'));
    expect(second).toMatchObject({ verdict: 'allowed' });
    present.add('second');
    const completed = await capability.renew(request, second);
    expect(completed).toMatchObject({ verdict: 'allowed' });
    expect(completed.resources.filter(resource => resource.presence === 'present')).toHaveLength(2);
  });

  it('continues a signed PVC delete while its Deployment must drain the claim', async () => {
    const resources = [
      { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { namespace: 'kube-system', name: 'provider-data' },
        spec: { storageClassName: 'local-path', accessModes: ['ReadWriteOnce'] } },
      { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { namespace: 'kube-system', name: 'provider-workload' },
        spec: { replicas: 1 } },
    ];
    const request = fixture(resources);
    let claim: 'present' | 'deleting' | 'absent' = 'present';
    let workloadPresent = true;
    let capability: ReturnType<typeof session>;
    capability = session({
      async read(resource) {
        const desired = resources.find(candidate => candidate.kind === resource.kind && candidate.metadata.name === resource.metadata.name);
        if (!desired || (desired.kind === 'PersistentVolumeClaim' ? claim === 'absent' : !workloadPresent)) {
          throw { statusCode: 404 };
        }
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(desired, request, capability);
        return { ...stamped, metadata: { ...(stamped.metadata as object),
          uid: desired.kind === 'PersistentVolumeClaim' ? 'claim-uid' : 'workload-uid',
          resourceVersion: desired.kind === 'PersistentVolumeClaim' && claim === 'deleting' ? '8' : '7',
          ...(desired.kind === 'PersistentVolumeClaim' && claim === 'deleting'
            ? { deletionTimestamp: '2026-09-25T11:00:00Z' } : {}),
        } };
      },
      async list() { return []; },
    });
    const initial = await capability.discover(request);
    const claimAuthorized = await capability.authorize(request, initial, { resources: [{
      apiVersion: 'v1', kind: 'PersistentVolumeClaim', namespace: 'kube-system', name: 'provider-data',
      expectedPresence: 'absent',
    }] });
    claim = 'deleting';
    const pending = await capability.renew(request, claimAuthorized);
    expect(pending.pendingDeletions).toMatchObject([{
      kind: 'PersistentVolumeClaim', name: 'provider-data', priorUid: 'claim-uid', expectedPresence: 'absent',
    }]);
    await expect(capability.renew(request, claimAuthorized)).rejects.toThrow(/already consumed/u);
    await expect(capability.authorize(request, { ...pending, pendingDeletions: [] }))
      .rejects.toThrow(/authority proof/u);
    const workloadAuthorized = await capability.authorize(request, pending, { resources: [{
      apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'kube-system', name: 'provider-workload',
      expectedPresence: 'absent',
    }] });
    workloadPresent = false;
    claim = 'absent';
    const completed = await capability.renew(request, workloadAuthorized);
    expect(completed.resources.every(resource => resource.presence === 'absent')).toBe(true);
    expect(completed.pendingDeletions).toBeUndefined();
  });

  it('does not authorize a second effect on a PVC with signed deletion pending', async () => {
    const resources = [{ apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { namespace: 'kube-system', name: 'provider-data' },
      spec: { storageClassName: 'local-path', accessModes: ['ReadWriteOnce'] } }];
    const request = fixture(resources);
    let deleting = false;
    let capability: ReturnType<typeof session>;
    capability = session({
      async read(_resource) {
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(resources[0]!, request, capability);
        return { ...stamped, metadata: { ...(stamped.metadata as object),
          uid: 'claim-uid', resourceVersion: deleting ? '8' : '7',
          ...(deleting ? { deletionTimestamp: '2026-09-25T11:00:00Z' } : {}),
        } };
      },
      async list() { return []; },
    });
    const transition = { resources: [{ apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      namespace: 'kube-system', name: 'provider-data', expectedPresence: 'absent' as const }] };
    const initial = await capability.discover(request);
    const first = await capability.authorize(request, initial, transition);
    deleting = true;
    const pending = await capability.renew(request, first);
    expect(pending.pendingDeletions).toHaveLength(1);
    await expect(capability.authorize(request, pending, transition)).rejects.toThrow(/pending deletion/u);
  });

  it('fences unknown PVC changes during a signed deletion continuation', async () => {
    const resource = { apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { namespace: 'kube-system', name: 'provider-data' },
      spec: { storageClassName: 'local-path', accessModes: ['ReadWriteOnce'] } };
    for (const drift of ['no-delete', 'replacement', 'content', 'finalizer', 'protection-finalizer',
      'post-content', 'post-replacement'] as const) {
      const request = fixture([resource]);
      let deleting = false;
      let uid = 'claim-uid';
      let data: Readonly<Record<string, unknown>> = {};
      let finalizers = ['kubernetes.io/pvc-protection', 'example.test/hold'];
      let capability: ReturnType<typeof session>;
      capability = session({
        async read() {
          const stamped = bindKubernetesInfrastructureDiscoveryMetadata(resource, request, capability);
          return { ...stamped, ...data, metadata: { ...(stamped.metadata as object), uid,
            resourceVersion: deleting ? '8' : '7', finalizers,
            ...(deleting ? { deletionTimestamp: '2026-09-25T11:00:00Z' } : {}),
          } };
        },
        async list() { return []; },
      });
      const initial = await capability.discover(request);
      const authorized = await capability.authorize(request, initial, { resources: [{
        apiVersion: 'v1', kind: 'PersistentVolumeClaim', namespace: 'kube-system', name: 'provider-data',
        expectedPresence: 'absent',
      }] });
      if (drift !== 'no-delete') deleting = true;
      if (drift === 'replacement') uid = 'replacement-uid';
      if (drift === 'content') data = { unexpected: true };
      if (drift === 'finalizer') finalizers = ['kubernetes.io/pvc-protection'];
      if (drift === 'protection-finalizer') finalizers = ['example.test/hold'];
      if (drift === 'protection-finalizer') {
        await expect(capability.renew(request, authorized)).resolves.toMatchObject({ verdict: 'allowed' });
        continue;
      }
      if (drift === 'post-content' || drift === 'post-replacement') {
        const pending = await capability.renew(request, authorized);
        if (drift === 'post-content') data = { unexpected: true };
        else uid = 'replacement-uid';
        await expect(capability.renew(request, pending), drift).rejects.toThrow(/changed after discovery/u);
        continue;
      }
      await expect(capability.renew(request, authorized), drift).rejects.toThrow(
        /changed after discovery|no verified completion or in-flight progress/u,
      );
    }
  });

  it('admits async Flux-labeled CRDs of a session-created HelmRelease on subsequent renewals while blocking unowned or replaced CRDs', async () => {
    const release = {
      apiVersion: 'helm.toolkit.fluxcd.io/v2',
      kind: 'HelmRelease',
      metadata: { namespace: 'operator-system', name: 'example-operator' },
      spec: { releaseName: 'example-operator', chart: { spec: { chart: 'example-operator', version: '0.1.0' } } },
    };
    const base = fixture([release]);
    const node = {
      ...base.node,
      id: 'provider.controller.example-operator',
      provider: { interface: 'Observability', implementation: 'example-operator', version: '0.1.0' },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1' as const,
        scope: 'cluster' as const,
        class: 'controller' as const,
        compatibility: { release: 'example-operator', chart: '0.1.0' },
      },
    } satisfies ApplicationDeploymentNode;
    const claim = deriveApplicationClusterInfrastructureClaim(node);
    const request = {
      ...base,
      node,
      claim,
      resourceType: claim.resourceType,
      identity: claim.identity,
      compatibilityDigest: claim.compatibilityDigest,
    };
    let releaseInstalled = false;
    let crdInstalled = true;
    let crdUid = 'crd-uid-1';
    let capability: ReturnType<typeof session>;
    const crd = () => ({
      apiVersion: 'apiextensions.k8s.io/v1',
      kind: 'CustomResourceDefinition',
      metadata: {
        name: 'exampleoperators.example.test',
        uid: crdUid,
        resourceVersion: '10',
        labels: {
          'helm.toolkit.fluxcd.io/name': 'example-operator',
          'helm.toolkit.fluxcd.io/namespace': 'operator-system',
        },
      },
    });
    capability = session({
      async read(header) {
        if (header.kind === 'CustomResourceDefinition' && crdInstalled) return crd();
        if (header.kind === 'HelmRelease' && releaseInstalled) {
          const stamped = bindKubernetesInfrastructureDiscoveryMetadata(release, request, capability);
          return {
            ...stamped,
            metadata: { ...(stamped.metadata as object), uid: 'hr-uid-1', resourceVersion: '20', generation: 1 },
            status: {
              observedGeneration: 1,
              conditions: [{ type: 'Ready', status: 'True', observedGeneration: 1 }],
              history: [{ name: 'example-operator', namespace: 'operator-system', status: 'deployed' }],
            },
          };
        }
        throw { statusCode: 404 };
      },
      async list(query) {
        if (query.kind === 'CustomResourceDefinition' && crdInstalled) return [crd()];
        return [];
      },
    });

    // When the HelmRelease is absent, a leftover CRD with Flux labels is still blocked as an incumbent.
    expect((await capability.discover(request)).verdict).toBe('blocked');

    // Fresh cluster: authorize creation of HelmRelease.
    crdInstalled = false;
    const clean = await capability.discover(request);
    expect(clean.verdict).toBe('allowed');
    const authorized = await capability.authorize(request, clean, {
      resources: [{
        apiVersion: 'helm.toolkit.fluxcd.io/v2',
        kind: 'HelmRelease',
        namespace: 'operator-system',
        name: 'example-operator',
        expectedPresence: 'present',
      }],
    });

    // 1st renewal happens after HelmRelease is created, before Flux installs chart CRDs (clears expectedTransition).
    releaseInstalled = true;
    const afterRelease = await capability.renew(request, authorized);
    expect(afterRelease.verdict).toBe('allowed');
    expect(afterRelease.expectedTransition).toBeUndefined();

    // 2nd renewal happens after Flux asynchronously installs the chart's Flux-labeled CRD.
    crdInstalled = true;
    const afterAsyncCrd = await capability.renew(request, afterRelease);
    expect(afterAsyncCrd.verdict).toBe('allowed');
    expect(afterAsyncCrd.resources).toContainEqual(expect.objectContaining({
      kind: 'CustomResourceDefinition',
      name: 'exampleoperators.example.test',
      relationship: 'coexisting',
      presence: 'present',
    }));

    // Once pinned in the renewed receipt, replacing the CRD still fails closed.
    crdUid = 'crd-uid-replaced';
    await expect(capability.renew(request, afterAsyncCrd)).rejects.toThrow(/changed after discovery/u);
  });

  it('ignores the standard Gateway API gateway-exists finalizer added to GatewayClass when a Gateway is created', async () => {
    const gatewayClass = {
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind: 'GatewayClass',
      metadata: { name: 'example-gateway-class' },
      spec: { controllerName: 'example.test/gatewayclass-controller' },
    };
    const request = fixture([gatewayClass]);
    let hasFinalizer = false;
    let capability: ReturnType<typeof session>;
    capability = session({
      async read() {
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(gatewayClass, request, capability);
        return {
          ...stamped,
          metadata: {
            ...(stamped.metadata as object),
            uid: 'gc-uid-1',
            resourceVersion: hasFinalizer ? '2' : '1',
            ...(hasFinalizer ? { finalizers: ['gateway-exists-finalizer.gateway.networking.k8s.io'] } : {}),
          },
        };
      },
      async list() { return []; },
    });
    const initial = await capability.discover(request);
    expect(initial.verdict).toBe('allowed');
    hasFinalizer = true;
    await expect(capability.renew(request, initial)).resolves.toMatchObject({ verdict: 'allowed' });
  });

  it('ignores the controller-derived Envoy AI Gateway config-hash annotation stamped on a Gateway during reconciliation', async () => {
    const gateway = {
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind: 'Gateway',
      metadata: {
        name: 'example-gateway',
        namespace: 'example-system',
        annotations: { 'aigateway.envoyproxy.io/gateway-config': 'example-gateway' },
      },
      spec: { gatewayClassName: 'envoy-ai-gateway', listeners: [{ name: 'http', port: 8080, protocol: 'HTTP' }] },
    };
    const request = fixture([gateway]);
    let hasConfigHash = false;
    let capability: ReturnType<typeof session>;
    capability = session({
      async read() {
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(gateway, request, capability);
        const existingAnnotations = ((stamped.metadata as Record<string, unknown>).annotations ?? {}) as Record<string, string>;
        return {
          ...stamped,
          metadata: {
            ...(stamped.metadata as object),
            uid: 'gw-uid-1',
            resourceVersion: hasConfigHash ? '2' : '1',
            annotations: {
              ...existingAnnotations,
              ...(hasConfigHash ? { 'aigateway.envoyproxy.io/gateway-config-hash': 'deadbeef1234' } : {}),
            },
          },
        };
      },
      async list() { return []; },
    });
    const initial = await capability.discover(request);
    expect(initial.verdict).toBe('allowed');
    hasConfigHash = true;
    await expect(capability.renew(request, initial)).resolves.toMatchObject({ verdict: 'allowed' });
  });

  it('allows exact adoption on fresh discovery when coexisting Deployment and CRD belong to an exact-owned desired HelmRelease', async () => {
    const release = {
      apiVersion: 'helm.toolkit.fluxcd.io/v2',
      kind: 'HelmRelease',
      metadata: { namespace: 'operator-system', name: 'example-operator' },
      spec: { releaseName: 'example-operator', targetNamespace: 'operator-system' },
    };
    const base = fixture([release]);
    const node = {
      ...base.node,
      id: 'provider.controller.example-operator',
      provider: { interface: 'Observability', implementation: 'example-operator', version: '0.1.0' },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1' as const,
        scope: 'cluster' as const,
        class: 'controller' as const,
        compatibility: { release: 'example-operator', chart: '0.1.0' },
      },
    } satisfies ApplicationDeploymentNode;
    const claim = deriveApplicationClusterInfrastructureClaim(node);
    const request = {
      ...base,
      node,
      claim,
      resourceType: claim.resourceType,
      identity: claim.identity,
      compatibilityDigest: claim.compatibilityDigest,
    };
    let capability: ReturnType<typeof session>;
    let includeForeignCrd = false;
    const deployment = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        namespace: 'operator-system',
        name: 'example-operator-controller',
        uid: 'deploy-child-uid',
        resourceVersion: '11',
        labels: {
          'app.kubernetes.io/managed-by': 'Helm',
          'app.kubernetes.io/name': 'example-operator',
          'helm.toolkit.fluxcd.io/name': 'example-operator',
          'helm.toolkit.fluxcd.io/namespace': 'operator-system',
        },
        annotations: {
          'meta.helm.sh/release-name': 'example-operator',
          'meta.helm.sh/release-namespace': 'operator-system',
        },
      },
    };
    const ownedCrd = {
      apiVersion: 'apiextensions.k8s.io/v1',
      kind: 'CustomResourceDefinition',
      metadata: {
        name: 'exampleoperatorconfigs.example.test',
        uid: 'crd-child-uid',
        resourceVersion: '12',
        labels: {
          'helm.toolkit.fluxcd.io/name': 'example-operator',
          'helm.toolkit.fluxcd.io/namespace': 'operator-system',
        },
      },
    };
    const foreignCrd = {
      apiVersion: 'apiextensions.k8s.io/v1',
      kind: 'CustomResourceDefinition',
      metadata: {
        name: 'exampleoperatorforeign.example.test',
        uid: 'crd-foreign-uid',
        resourceVersion: '13',
      },
    };
    capability = session({
      async read(header) {
        if (header.kind === 'HelmRelease' && header.metadata.name === 'example-operator') {
          const stamped = bindKubernetesInfrastructureDiscoveryMetadata(release, request, capability);
          return {
            ...stamped,
            metadata: { ...(stamped.metadata as object), uid: 'hr-uid-1', resourceVersion: '10', generation: 1 },
            status: {
              observedGeneration: 1,
              conditions: [{ type: 'Ready', status: 'True', observedGeneration: 1 }],
              inventory: {
                entries: [
                  { id: 'operator-system_example-operator-controller_apps_Deployment', v: 'v1' },
                  { id: '_exampleoperatorconfigs.example.test_apiextensions.k8s.io_CustomResourceDefinition', v: 'v1' },
                ],
              },
            },
          };
        }
        if (header.kind === 'Deployment' && header.metadata.name === 'example-operator-controller') return deployment;
        if (header.kind === 'CustomResourceDefinition' && header.metadata.name === 'exampleoperatorconfigs.example.test') return ownedCrd;
        if (header.kind === 'CustomResourceDefinition' && header.metadata.name === 'exampleoperatorforeign.example.test') return foreignCrd;
        throw { statusCode: 404 };
      },
      async list(query) {
        if (query.kind === 'Deployment') return [deployment];
        if (query.kind === 'CustomResourceDefinition') return includeForeignCrd ? [ownedCrd, foreignCrd] : [ownedCrd];
        return [];
      },
    });
    const exactReceipt = await capability.discover(request);
    expect(exactReceipt.adoption).toBe('exact');
    expect(exactReceipt.verdict).toBe('allowed');
    includeForeignCrd = true;
    const blockedReceipt = await capability.discover(request);
    expect(blockedReceipt.verdict).toBe('blocked');
  });

  it('continues a signed finalized custom-resource delete while controller finalizers drain', async () => {
    const customResource = {
      apiVersion: 'example.test/v1',
      kind: 'ExampleCluster',
      metadata: { namespace: 'example-system', name: 'primary' },
      spec: { replicas: 1 },
    };
    const request = fixture([customResource]);
    let state: 'active' | 'terminating' | 'absent' = 'active';
    let capability: ReturnType<typeof session>;
    capability = session({
      async read() {
        if (state === 'absent') throw { statusCode: 404 };
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(customResource, request, capability);
        return {
          ...stamped,
          metadata: {
            ...(stamped.metadata as object),
            uid: 'cr-uid-1',
            generation: state === 'active' ? 1 : 2,
            resourceVersion: state === 'active' ? '10' : '11',
            finalizers: ['finalizer.example.test'],
            ...(state === 'terminating' ? { deletionTimestamp: '2026-12-18T02:00:00Z', deletionGracePeriodSeconds: 0 } : {}),
          },
        };
      },
      async list() { return []; },
    });
    const initial = await capability.discover(request);
    expect(initial.verdict).toBe('allowed');
    const authorized = await capability.authorize(request, initial, {
      resources: [{
        apiVersion: 'example.test/v1',
        kind: 'ExampleCluster',
        namespace: 'example-system',
        name: 'primary',
        expectedPresence: 'absent',
      }],
    });
    state = 'terminating';
    const terminating = await capability.renew(request, authorized);
    expect(terminating.verdict).toBe('allowed');
    expect(terminating.pendingDeletions).toHaveLength(1);
    state = 'absent';
    const finished = await capability.renew(request, terminating);
    expect(finished.verdict).toBe('allowed');
    expect(finished.pendingDeletions).toBeUndefined();
  });

  it('ignores ClickHouse operator finalizer attachment after ClickHouseInstallation creation', async () => {
    const chi = {
      apiVersion: 'clickhouse.altinity.com/v1',
      kind: 'ClickHouseInstallation',
      metadata: { namespace: 'example-system', name: 'example-clickhouse' },
      spec: { configuration: { clusters: [{ name: 'cluster' }] } },
    };
    const request = fixture([chi]);
    let finalizerAttached = false;
    let capability!: ReturnType<typeof session>;
    capability = session({
      async read() {
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(chi, request, capability);
        return {
          ...stamped,
          metadata: {
            ...(stamped.metadata as object),
            uid: 'chi-uid-1',
            generation: 1,
            resourceVersion: finalizerAttached ? '21' : '20',
            ...(finalizerAttached ? { finalizers: ['finalizer.clickhouseinstallation.altinity.com'] } : {}),
          },
        };
      },
      async list() { return []; },
    });
    const before = await capability.discover(request);
    expect(before.verdict).toBe('allowed');
    finalizerAttached = true;
    const after = await capability.renew(request, before);
    expect(after.verdict).toBe('allowed');
  });

  it('allows exact adoption when only retained subset resources remain after destroy while still blocking drifted subsets', async () => {
    const retained = {
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind: 'GatewayClass',
      metadata: { name: 'example-ai-gateway' },
    };
    const deleted = {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { namespace: 'example-system', name: 'example-route-config' },
    };
    const request = fixture([retained, deleted]);
    let capability!: ReturnType<typeof session>;
    let drifted = false;
    capability = session({
      async read(resource) {
        if (resource.kind === 'ConfigMap') throw { statusCode: 404 };
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(retained, request, capability);
        const metadata = stamped.metadata as Record<string, unknown>;
        const annotations = { ...(metadata.annotations as Record<string, string>) };
        if (drifted) {
          annotations['archimancy.io/cluster-infrastructure-compatibility-digest'] = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
        }
        return {
          ...stamped,
          metadata: { ...metadata, annotations, uid: 'gc-uid-1', resourceVersion: '10' },
        };
      },
      async list() { return []; },
    });
    const exactSubset = await capability.discover(request);
    expect(exactSubset).toMatchObject({ adoption: 'exact', verdict: 'allowed' });

    drifted = true;
    const driftedSubset = await capability.discover(request);
    expect(driftedSubset).toMatchObject({ adoption: 'none', verdict: 'blocked' });
  });
});
