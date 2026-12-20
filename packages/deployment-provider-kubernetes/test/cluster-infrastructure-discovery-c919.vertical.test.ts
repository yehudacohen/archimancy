// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ApplicationClusterInfrastructureDiscoveryRequest,
  type ApplicationDeploymentGraph,
  type ApplicationDeploymentInfrastructureSemantics,
  type ApplicationDeploymentNode,
  deriveApplicationClusterInfrastructureClaim,
  digestApplicationDeploymentValue,
} from '@archimancy/deployment-contract';
import { KubeConfig } from '@kubernetes/client-node';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createApplicationKubernetesInfrastructureSafetyCapabilityForTest,
  kubeConfigFingerprintForTest,
} from '../src/cluster-infrastructure-discovery.js';
import { bindKubernetesInfrastructureDiscoveryMetadata } from '../src/index.js';

const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
type ReadClient = Parameters<typeof createApplicationKubernetesInfrastructureSafetyCapabilityForTest>[0]['client'];
type InfrastructureClass = ApplicationDeploymentInfrastructureSemantics['class'];
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function fixture(
  infrastructureClass: InfrastructureClass = 'network',
  resources: readonly Readonly<Record<string, unknown>>[] = [
    { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'archimancy-system', name: 'desired-infrastructure' } },
  ],
): ApplicationClusterInfrastructureDiscoveryRequest {
  const node = {
    id: `provider.${infrastructureClass}.fixture`, kind: 'kubernetesDirect', contractVersion: 1, source: {},
    provider: { interface: 'Infrastructure', implementation: `fixture-${infrastructureClass}`, version: '1' },
    scope: { connectionDigest: digest('c'), namespace: 'archimancy-system' },
    capabilities: { strategies: ['direct'], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue({ infrastructureClass }), inputs: {}, outputs: [],
    lifecycle: { ownership: 'shared', deletion: 'retain', adoption: 'createOrAdoptExact' },
    infrastructure: {
      apiVersion: 'archimancy.infrastructureSemantics/v1alpha1', scope: 'cluster', class: infrastructureClass,
      compatibility: { implementation: `fixture-${infrastructureClass}` },
    },
    spec: { compositionId: 'fixture', reason: 'C919 safety fixture', configuration: {} },
  } as ApplicationDeploymentNode;
  const claim = deriveApplicationClusterInfrastructureClaim(node);
  const graphIdentity: ApplicationDeploymentGraph['metadata']['identity'] = {
    application: 'fixture', instance: 'fixture', profile: 'fixture', controlPlaneNamespace: 'archimancy-system',
    connection: { provider: 'kubernetes', cluster: 'fixture', digest: digest('c') },
  };
  return { graphIdentity, node, claim, resourceType: claim.resourceType, identity: claim.identity, compatibilityDigest: claim.compatibilityDigest, resources };
}

function capability(client: ReadClient, migrationIssuerKey: Uint8Array | null = Buffer.from('c919-provider-owned-issuer')) {
  return createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
    client,
    clusterIdentity: 'kubernetes-cluster/native-uid',
    providerBindingIdentity: 'kubernetes-api/server/native-uid',
    providerBindingDigest: digest('b'),
    connectionDigest: digest('c'),
    ...(migrationIssuerKey !== null ? { migrationIssuerKey } : {}),
  });
}

function stateIdentity(request: ApplicationClusterInfrastructureDiscoveryRequest): string {
  return `kubernetes-cluster/native-uid/state/${encodeURIComponent(request.node.id)}/${encodeURIComponent(request.identity)}`;
}

function exactLive(
  request: ApplicationClusterInfrastructureDiscoveryRequest,
  safety: ReturnType<typeof capability>,
  index: number,
  resourceVersion = '1',
): Readonly<Record<string, unknown>> {
  const stamped = bindKubernetesInfrastructureDiscoveryMetadata(request.resources[index] ?? {}, request, safety);
  return { ...stamped, metadata: { ...(stamped.metadata as object), uid: `uid-${index}`, resourceVersion } };
}

describe('C919 Kubernetes infrastructure safety correction', () => {
  it('binds create and update transitions to the pre-effect Kubernetes identity', async () => {
    const request = fixture('controller');
    let present = true;
    let uid = 'uid-incumbent';
    let resourceVersion = '7';
    let safety: ReturnType<typeof capability>;
    const client: ReadClient = {
      async read() {
        if (!present) throw { statusCode: 404 };
        const stamped = bindKubernetesInfrastructureDiscoveryMetadata(request.resources[0] ?? {}, request, safety);
        return { ...stamped, metadata: { ...(stamped.metadata as object), uid, resourceVersion } };
      },
      async list() { return []; },
    };
    safety = capability(client);
    const expectedPresent = {
      resources: [{
        apiVersion: 'v1', kind: 'ConfigMap', namespace: 'archimancy-system',
        name: 'desired-infrastructure', expectedPresence: 'present' as const,
      }],
    };

    const updateReceipt = await safety.discover(request);
    const armedUpdate = await safety.authorize(request, updateReceipt, expectedPresent);
    expect(armedUpdate.expectedTransition?.resources[0]).toMatchObject({
      priorPresence: 'present', priorUid: 'uid-incumbent', priorResourceVersion: '7',
    });
    resourceVersion = '8';
    await expect(safety.authorize(request, armedUpdate)).resolves.toMatchObject({ verdict: 'allowed' });

    const replacementReceipt = await safety.discover(request);
    const armedReplacement = await safety.authorize(request, replacementReceipt, expectedPresent);
    uid = 'uid-replaced';
    resourceVersion = '99';
    await expect(safety.authorize(request, armedReplacement)).rejects.toThrow(/changed after discovery/u);

    present = false;
    const createReceipt = await safety.discover(request);
    const armedCreate = await safety.authorize(request, createReceipt, expectedPresent);
    expect(armedCreate.expectedTransition?.resources[0]).toMatchObject({ priorPresence: 'absent' });
    expect(armedCreate.expectedTransition?.resources[0]).not.toHaveProperty('priorUid');
    present = true;
    uid = 'uid-created';
    resourceVersion = '1';
    await expect(safety.authorize(request, armedCreate)).resolves.toMatchObject({ verdict: 'allowed' });
  });

  it('accepts only the signed expected delete and rejects simultaneous unrelated drift', async () => {
    const resources = [
      { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'archimancy-system', name: 'first' } },
      { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'archimancy-system', name: 'second' } },
    ];
    const request = fixture('controller', resources);
    let firstPresent = true;
    let secondVersion = '1';
    let secondData = 'original';
    let safety: ReturnType<typeof capability>;
    const client: ReadClient = {
      async read(resource) {
        if (resource.metadata.name === 'first' && !firstPresent) throw { statusCode: 404 };
        const index = resource.metadata.name === 'first' ? 0 : 1;
        const live = exactLive(request, safety, index, index === 1 ? secondVersion : '1');
        return index === 1 ? { ...live, data: { value: secondData } } : live;
      },
      async list() { return []; },
    };
    safety = capability(client);
    const initial = await safety.discover(request);
    const expectedDelete = {
      resources: [{ apiVersion: 'v1', kind: 'ConfigMap', namespace: 'archimancy-system', name: 'first', expectedPresence: 'absent' as const }],
    };
    const armed = await safety.authorize(request, initial, expectedDelete);
    firstPresent = false;
    await expect(safety.authorize(request, armed)).resolves.toMatchObject({ verdict: 'allowed' });

    firstPresent = true;
    const retry = await safety.discover(request);
    const retryArmed = await safety.authorize(request, retry, expectedDelete);
    firstPresent = false;
    secondVersion = '2';
    secondData = 'changed';
    await expect(safety.authorize(request, retryArmed)).rejects.toThrow(/changed after discovery/u);
  });

  it('discovers consequential coexistence cluster-wide for every typed infrastructure class', async () => {
    const cases: readonly [InfrastructureClass, string, string, string, boolean][] = [
      ['namespace', 'Namespace', 'v1', 'incumbent-namespace', true],
      ['api-prerequisite', 'CustomResourceDefinition', 'apiextensions.k8s.io/v1', 'incumbent-api-prerequisite', true],
      ['controller', 'Deployment', 'apps/v1', 'existing-controller', false],
      ['network', 'Deployment', 'apps/v1', 'calico-controller', false],
      ['ingress', 'Deployment', 'apps/v1', 'traefik-controller', false],
      ['storage', 'Deployment', 'apps/v1', 'ceph-controller', false],
      ['registry', 'Deployment', 'apps/v1', 'harbor-controller', false],
      ['identity', 'Deployment', 'apps/v1', 'keycloak-controller', false],
      ['database', 'Deployment', 'apps/v1', 'postgres-controller', false],
      ['queue', 'Deployment', 'apps/v1', 'nats-controller', false],
      ['cache', 'Deployment', 'apps/v1', 'redis-controller', false],
      ['observability', 'Deployment', 'apps/v1', 'prometheus-controller', false],
      ['application', 'Deployment', 'apps/v1', 'incumbent-application', true],
    ];
    for (const [infrastructureClass, kind, apiVersion, incumbentName, typedLabel] of cases) {
      const request = fixture(infrastructureClass);
      const matchingName = `fixture-${incumbentName}`;
      const incumbent = {
        apiVersion, kind, metadata: {
          name: matchingName,
          ...(kind === 'Deployment' ? { namespace: 'other-system' } : {}),
          uid: `uid-${infrastructureClass}`, resourceVersion: '1',
          ...(typedLabel ? { labels: { 'archimancy.io/infrastructure-class': infrastructureClass } } : {}),
        },
      };
      const client: ReadClient = {
        async read() { throw { statusCode: 404 }; },
        async list(query) { return query.apiVersion === apiVersion && query.kind === kind ? [incumbent] : []; },
      };
      const receipt = await capability(client).discover(request);
      expect(receipt, infrastructureClass).toMatchObject({ verdict: 'blocked', adoption: 'none' });
      expect(receipt.resources, infrastructureClass).toContainEqual(expect.objectContaining({
        name: matchingName, relationship: 'coexisting', infrastructureClass,
      }));
    }
  });

  it('allows independent application fleets and unrelated shared controllers to coexist', async () => {
    const shared = fixture('controller');
    const unrelated = {
      apiVersion: 'apps/v1', kind: 'Deployment', metadata: {
        name: 'cert-manager-webhook', namespace: 'cert-manager', uid: 'uid-unrelated',
        resourceVersion: '1',
      },
    };
    const client: ReadClient = {
      async read() { throw { statusCode: 404 }; },
      async list(query) { return query.kind === 'Deployment' ? [unrelated] : []; },
    };
    await expect(capability(client).discover(shared)).resolves.toMatchObject({ verdict: 'allowed' });

    const fleetNode = {
      ...shared.node,
      lifecycle: { ...shared.node.lifecycle, ownership: 'application' as const },
    } as ApplicationDeploymentNode;
    const fleet = {
      ...shared, node: fleetNode,
      claim: deriveApplicationClusterInfrastructureClaim(fleetNode),
    };
    const related = { ...unrelated, metadata: { ...unrelated.metadata, name: 'fixture-controller-other-fleet' } };
    const fleetClient: ReadClient = {
      async read() { throw { statusCode: 404 }; },
      async list(query) { return query.kind === 'Deployment' ? [related] : []; },
    };
    await expect(capability(fleetClient).discover(fleet)).resolves.toMatchObject({ verdict: 'allowed' });
  });

  it('issues, reads, and revokes migration authority through the authenticated provider', async () => {
    const request = fixture();
    let authority: Readonly<Record<string, unknown>> | undefined;
    const client: ReadClient = {
      async read(resource) {
        if (resource.metadata.name.startsWith('archimancy-infrastructure-migration-')) {
          if (!authority) throw { statusCode: 404 };
          return authority;
        }
        return {
          ...resource,
          metadata: {
            ...resource.metadata, uid: 'uid-incumbent', resourceVersion: '1',
            labels: { 'app.kubernetes.io/managed-by': 'archimancy', 'archimancy.io/infrastructure-owner': 'shared' },
            annotations: {
              'archimancy.io/cluster-infrastructure-identity': 'legacy/network',
              'archimancy.io/infrastructure-state-identity': 'kubernetes-cluster/native-uid/state/legacy/network',
              'archimancy.io/cluster-infrastructure-compatibility-digest': digest('d'),
              'archimancy.io/provider-binding-digest': digest('e'),
            },
          },
        };
      },
      async list() { return []; },
      async create(resource) {
        if (authority) throw { statusCode: 409 };
        authority = { ...resource, metadata: { ...(resource.metadata as object), uid: 'authority-uid', resourceVersion: '1' } };
        return authority;
      },
      async replace(resource) {
        expect((resource.metadata as { resourceVersion?: string }).resourceVersion).toBe('1');
        authority = { ...resource, metadata: { ...(resource.metadata as object), uid: 'authority-uid', resourceVersion: '2' } };
        return authority;
      },
      async delete(_resource, preconditions) {
        expect(preconditions).toEqual({ uid: 'authority-uid', resourceVersion: '2' });
        authority = undefined;
      },
    };
    const safety = capability(client);
    const proposed = {
      recordId: 'migration/network/1', sourceIdentity: 'legacy/network', targetIdentity: request.identity,
      sourceCompatibilityDigest: digest('d'), targetCompatibilityDigest: request.compatibilityDigest,
      sourceStateIdentity: 'kubernetes-cluster/native-uid/state/legacy/network', targetStateIdentity: stateIdentity(request),
    };
    await expect(safety.discover(request)).resolves.toMatchObject({ verdict: 'blocked' });
    const issued = await safety.issueMigrationAuthority(request, proposed);
    expect(issued).toMatchObject({ uid: 'authority-uid', resourceVersion: '2', issuerIdentity: safety.providerBindingIdentity });
    await expect(safety.discover(request)).resolves.toMatchObject({
      verdict: 'allowed', adoption: 'retained-state-migration',
      migration: { ...proposed, approvedBy: safety.providerBindingIdentity },
      migrationAuthority: { uid: 'authority-uid', issuerIdentity: safety.providerBindingIdentity },
    });

    const issuedResource = authority;
    await safety.revokeMigrationAuthority(request);
    expect(authority).toBeUndefined();
    authority = {
      ...issuedResource,
      metadata: {
        ...((issuedResource?.metadata as object) ?? {}),
        annotations: { 'archimancy.io/provider-binding-digest': digest('f') },
      },
    };
    await expect(safety.discover(request)).rejects.toThrow(/not provider-owned or binding-scoped/u);

    authority = { ...issuedResource, metadata: { ...((issuedResource?.metadata as object) ?? {}), uid: 'recreated-uid', resourceVersion: '3' } };
    await expect(safety.discover(request)).rejects.toThrow(/issuer proof is invalid/u);

    authority = { ...issuedResource, data: { envelope: JSON.stringify({ selfAsserted: true }) } };
    await expect(safety.discover(request)).rejects.toThrow(/envelope is invalid/u);
    await expect(capability(client, null).issueMigrationAuthority(request, proposed)).rejects.toThrow(/issuer authority is unavailable/u);
    await expect(safety.issueMigrationAuthority(request, { ...proposed, targetIdentity: 'wrong' })).rejects.toThrow(/targets different/u);
    await expect(safety.issueMigrationAuthority(request, { ...proposed, targetStateIdentity: 'wrong-state' })).rejects.toThrow(/targets different/u);
  });

  it('binds every Kubernetes endpoint and credential field, including file contents', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-c919-kubeconfig-'));
    temporaryDirectories.push(directory);
    const caFile = join(directory, 'ca.pem');
    const certFile = join(directory, 'cert.pem');
    const keyFile = join(directory, 'key.pem');
    await Promise.all([
      writeFile(caFile, 'ca-one'), writeFile(certFile, 'cert-one'), writeFile(keyFile, 'key-one'),
    ]);
    const kubeConfig = (
      cluster: Record<string, unknown> = {},
      user: Record<string, unknown> = {},
      context: Record<string, unknown> = {},
    ) => {
      const config = new KubeConfig();
      const clusterEntry = { name: 'cluster', server: 'https://cluster.example', skipTLSVerify: false, caData: 'ca-data', caFile, tlsServerName: 'cluster.internal', proxyUrl: 'https://proxy.example', ...cluster };
      const userEntry = { name: 'user', token: 'token', certData: 'cert-data', certFile, keyData: 'key-data', keyFile, username: 'username', password: 'password', impersonateUser: 'actor', authProvider: { name: 'oidc' }, exec: { command: 'credential-helper' }, ...user };
      config.loadFromOptions({
        clusters: [clusterEntry], users: [userEntry],
        contexts: [{ name: 'context', cluster: clusterEntry.name, user: userEntry.name, namespace: 'default', ...context }], currentContext: String(context.name ?? 'context'),
      });
      return config;
    };
    const baseline = await kubeConfigFingerprintForTest(kubeConfig(), 'native-uid');
    const changes: readonly [Record<string, unknown>, Record<string, unknown>][] = [
      [{ server: 'https://other.example' }, {}], [{ skipTLSVerify: true }, {}], [{ caData: 'other-ca' }, {}],
      [{ tlsServerName: 'other.internal' }, {}], [{ proxyUrl: 'https://other-proxy.example' }, {}],
      [{}, { name: 'other-user' }], [{}, { token: 'other-token' }], [{}, { certData: 'other-cert' }],
      [{}, { keyData: 'other-key' }], [{}, { username: 'other-name' }], [{}, { password: 'other-password' }],
      [{}, { impersonateUser: 'other-actor' }], [{}, { authProvider: { name: 'gcp' } }],
      [{}, { exec: { command: 'other-helper' } }],
    ];
    for (const [cluster, user] of changes) {
      await expect(kubeConfigFingerprintForTest(kubeConfig(cluster, user), 'native-uid')).resolves.not.toBe(baseline);
    }
    await expect(kubeConfigFingerprintForTest(kubeConfig({ name: 'other-cluster' }), 'native-uid')).resolves.not.toBe(baseline);
    await expect(kubeConfigFingerprintForTest(kubeConfig({}, {}, { namespace: 'other' }), 'native-uid')).resolves.not.toBe(baseline);
    await expect(kubeConfigFingerprintForTest(kubeConfig({}, {}, { name: 'other-context' }), 'native-uid')).resolves.not.toBe(baseline);
    await writeFile(caFile, 'ca-two');
    await expect(kubeConfigFingerprintForTest(kubeConfig(), 'native-uid')).resolves.not.toBe(baseline);
    await writeFile(caFile, 'ca-one');
    await writeFile(certFile, 'cert-two');
    await expect(kubeConfigFingerprintForTest(kubeConfig(), 'native-uid')).resolves.not.toBe(baseline);
    await writeFile(certFile, 'cert-one');
    await writeFile(keyFile, 'key-two');
    await expect(kubeConfigFingerprintForTest(kubeConfig(), 'native-uid')).resolves.not.toBe(baseline);
  });
});
