// typecast-file-boundary: A minimal neutral graph exercises only namespace ownership.
import type { ApplicationGraph } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { applicationEksProductTenantNamespace, compileApplicationDeploymentGraph, compileApplicationEksProductPlan } from '../src/index.js';
import { neutralPlatformOutputs } from './fixtures/aws-platform-spec.js';

function workload(namespace: string): ApplicationGraph {
  return {
    apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'entries', namespace },
    nodes: [], edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  } as unknown as ApplicationGraph;
}

function compile(namespace: string, externallyOwnedNamespaces?: readonly string[]) {
  return compileApplicationDeploymentGraph({
    graph: workload(namespace), sourceGraphDigest: `sha256:${'1'.repeat(64)}`, compilerVersion: '0.1.0',
    identity: {
      connection: { provider: 'kubernetes', cluster: 'neutral', digest: `sha256:${'0'.repeat(64)}` },
      application: 'entries', controlPlaneNamespace: namespace, instance: 'entries', profile: 'aws-platform',
    },
    strategy: 'direct', installationSpec: {}, artifacts: [],
    ...(externallyOwnedNamespaces ? { externallyOwnedNamespaces } : {}),
  });
}

const namespaceNodes = (graph: ReturnType<typeof compile>['graph']) =>
  graph.nodes.filter(node => node.kind === 'kubernetesDirect' && node.infrastructure?.class === 'namespace');

describe('a workload in a namespace another plan owns', () => {
  it('plans the product tenant namespace and its workload together with one owner', () => {
    const { plan } = compileApplicationEksProductPlan(neutralPlatformOutputs(), {
      product: 'entries', environment: 'staging', databases: [{ id: 'primary' }],
    });
    const tenant = applicationEksProductTenantNamespace(plan);
    expect(plan.resources.find(resource => resource.id === 'product.tenant')).toMatchObject({
      lifecycle: { ownership: 'application' }, configuration: { spec: { namespace: tenant } },
    });
    // The workload graph observes the tenant namespace and declares none of its own.
    expect(namespaceNodes(compile(tenant, [tenant]).graph)).toEqual([]);
  });

  it('still declares the namespace an application owns itself', () => {
    expect(namespaceNodes(compile('entries-staging').graph).map(node => node.spec.configuration))
      .toEqual([{ name: 'entries-staging' }]);
    expect(namespaceNodes(compile('entries-staging', ['other-namespace']).graph)).toHaveLength(1);
  });
});
