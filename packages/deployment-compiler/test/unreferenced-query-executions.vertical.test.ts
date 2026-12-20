// typecast-file-boundary: Runtime-access fixtures assemble exact graph discriminants for one gateway and its queries.
import type { ApplicationGraph } from '@archimancy/core';
import { validateApplicationRuntimeAccessPlan } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { compileApplicationDeploymentGraph, compileApplicationRuntimeAccessPlan } from '../src/index.js';
import { applicationUnreferencedQueryNodeIds } from '../src/query-references.js';

const query = (name: string) => ({
  id: `query.${name}`, kind: 'query', name, stability: 'stable', version: 'v1',
  input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } }, reads: [],
});

/** One gateway exposes `exposed`; `declared` is included but nothing reaches it; `called` is read by a server. */
function graph(options: { readonly calledByServer: boolean }): ApplicationGraph {
  return {
    apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'notes', namespace: 'notes' },
    nodes: [
      { id: 'gateway.public', kind: 'gateway', name: 'public', stability: 'stable', visibility: 'public',
        queries: [{ nodeId: 'query.exposed' }], subscriptions: [], commands: [] },
      query('exposed'), query('declared'), query('called'),
      { id: 'server.reports', kind: 'server', name: 'reports', stability: 'stable', routes: [] },
      { id: 'secret.signing', kind: 'secret', name: 'signing', stability: 'stable', provider: 'Secret', ownership: 'external', key: 'key', redaction: 'required', generatedResources: [] },
    ],
    edges: [
      { from: { nodeId: 'gateway.public' }, to: { nodeId: 'query.exposed' }, relationship: 'exposes' },
      ...['exposed', 'declared', 'called'].map(name =>
        ({ from: { nodeId: `query.${name}` }, to: { nodeId: 'secret.signing' }, relationship: 'reads' })),
      ...(options.calledByServer ? [{ from: { nodeId: 'server.reports' }, to: { nodeId: 'query.called' }, relationship: 'reads' }] : []),
    ],
    providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  } as unknown as ApplicationGraph;
}

const gatewayWorkload = {
  workloadIdentity: 'apps/v1:Deployment:notes:notes-public',
  artifactIds: ['artifact.gateway.public'],
  executionNodeIds: ['gateway.public', 'query.exposed'],
  kubernetes: {
    resource: { apiVersion: 'apps/v1', kind: 'Deployment' as const, namespace: 'notes', name: 'notes-public' },
    materialization: { authority: 'application-root' as const },
    podSelector: { 'app.kubernetes.io/name': 'notes-public' },
    serviceAccountName: 'notes-public',
  },
};

const serverWorkload = {
  ...gatewayWorkload,
  workloadIdentity: 'apps/v1:Deployment:notes:notes-reports',
  artifactIds: ['artifact.server.reports'],
  executionNodeIds: ['server.reports'],
  kubernetes: { ...gatewayWorkload.kubernetes,
    resource: { ...gatewayWorkload.kubernetes.resource, name: 'notes-reports' },
    podSelector: { 'app.kubernetes.io/name': 'notes-reports' }, serviceAccountName: 'notes-reports' },
};

function plan(source: ApplicationGraph) {
  return compileApplicationRuntimeAccessPlan({
    graph: source, target: 'kubernetes', namespace: 'notes',
    excludedExecutionNodeIds: applicationUnreferencedQueryNodeIds(source),
    workloadPlacements: [gatewayWorkload, serverWorkload],
  });
}

const unplaced = (errors: readonly string[]) => errors.filter(error => error.includes('is not assigned to a physical workload'));

describe('query executions a deployed target places', () => {
  it('emits no envelope for a query nothing in the entrypoint reaches', () => {
    const source = graph({ calledByServer: false });
    expect(applicationUnreferencedQueryNodeIds(source)).toEqual(['query.called', 'query.declared']);
    const access = plan(source);
    expect(access.executions.map(execution => execution.executionIdentity).join()).not.toMatch(/query\.(declared|called)/u);
    expect(unplaced(validateApplicationRuntimeAccessPlan(access, { requireResolved: true }))).toEqual([]);
    // The deployment compiler applies the same rule: with no artifacts, only the
    // gateway and server remain unplaced; the unreached queries are not reported.
    let message = '';
    try {
      compileApplicationDeploymentGraph({
        graph: source, sourceGraphDigest: `sha256:${'1'.repeat(64)}`, compilerVersion: '0.1.0',
        identity: {
          connection: { provider: 'kubernetes', cluster: 'neutral', digest: `sha256:${'0'.repeat(64)}` },
          application: 'notes', controlPlaneNamespace: 'archimancy-system', instance: 'qualification', profile: 'default',
        },
        strategy: 'direct', installationSpec: {}, artifacts: [],
      });
    } catch (error) { message = error instanceof Error ? error.message : String(error); }
    expect(message).toContain('gateway.public');
    expect(message).not.toMatch(/query\.(declared|called)/u);
  });

  it('keeps a reached but unplaced query a hard placement error', () => {
    const source = graph({ calledByServer: true });
    expect(applicationUnreferencedQueryNodeIds(source)).toEqual(['query.declared']);
    const errors = unplaced(validateApplicationRuntimeAccessPlan(plan(source), { requireResolved: true }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('query.called');
  });
});
