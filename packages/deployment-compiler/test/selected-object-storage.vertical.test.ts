import type { ApplicationGraph, ApplicationProviderNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { compileApplicationDeploymentGraph } from '../src/index.js';

function fixture(retention?: 'retain' | 'delete'): ApplicationGraph {
  const objectStorage = {
    kind: 's3', name: 'application-objects', bucket: 'application-objects', region: 'us-east-1',
    endpoint: 'http://rgw.storage.svc:80', ownership: 'direct-provisioned', ...(retention ? { retention } : {}),
    credentialsSecret: { apiVersion: 'v1', kind: 'Secret', namespace: 'application', name: 'application-objects' },
    provisioning: { kind: 'object-bucket-claim', claimName: 'application-objects', storageClassName: 'ceph-bucket-retain' },
  };
  const assemblyBinding = {
    apiVersion: 'archimancy.assemblyBinding/v1alpha1', profile: 'developer', profileDigest: `sha256:${'1'.repeat(64)}`,
    implementationId: 'shared-object-storage', configurationDigest: `sha256:${'2'.repeat(64)}`,
  };
  const primary: ApplicationProviderNode = {
    id: 'provider.objects.primary', kind: 'provider', name: 'objects', stability: 'stable',
    interface: 'ObjectStorage', implementation: 's3',
    config: {
      provider: 's3', objectStorage, qualification: { name: 'primary' },
      assemblyBinding: { ...assemblyBinding, bindingId: 'binding:ObjectStorage@v1alpha1:primary' },
      profile: { branches: [{ variant: 'starter', implementation: 's3', config: { provisioning: { kind: 'local-s3' } } }], inactiveBranches: 'plan-only' },
    },
  };
  const alias: ApplicationProviderNode = {
    ...primary, id: 'provider.objects',
    config: {
      provider: 's3', objectStorage, aliasOf: primary.id,
      assemblyBinding: { ...assemblyBinding, bindingId: 'binding:ObjectStorage@v1alpha1:default' },
    },
  };
  return {
    apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'selected-objects', namespace: 'application' },
    nodes: [alias, primary], edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  };
}

function compile(graph: ApplicationGraph) {
  return compileApplicationDeploymentGraph({
    graph, sourceGraphDigest: `sha256:${'0'.repeat(64)}`, compilerVersion: '0.1.0',
    identity: {
      application: 'selected-objects', controlPlaneNamespace: 'control-plane', instance: 'selected-objects', profile: 'developer',
      connection: { provider: 'kubernetes', cluster: 'contract-test', digest: `sha256:${'3'.repeat(64)}` },
    },
    strategy: 'direct', installationSpec: {}, artifacts: [],
  });
}

describe('selected object-storage claim retention', () => {
  it.each<{ retention?: 'retain' | 'delete'; expected: 'retain' | 'delete' }>([
    { retention: 'retain', expected: 'retain' },
    { retention: 'delete', expected: 'delete' },
    { expected: 'delete' },
  ])('emits one Rook claim with $retention retention and $expected deletion', ({ retention, expected }) => {
    const result = compile(fixture(retention));
    const claims = result.graph.nodes.filter(node => node.kind === 'kubernetesDirect' && node.spec.compositionId === 'rook-object-storage-claim');
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({
      capabilities: { alchemy: true }, lifecycle: { ownership: 'application', deletion: expected },
      spec: { configuration: { namespace: 'application', name: 'application-objects', storageClassName: 'ceph-bucket-retain' } },
    });
    const workloadNamespace = result.graph.nodes.find(node => node.id === 'direct.namespace.workload');
    expect(workloadNamespace).toMatchObject({ lifecycle: { deletion: expected } });
  });
});
