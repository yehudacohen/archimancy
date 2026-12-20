// typecast-file-boundary: Neutral graph fixtures supply only the fields artifact placement and runtime access read.
import type { ApplicationGraph } from '@archimancy/core';
import { compileApplicationRuntimeAccessPlan } from '@archimancy/deployment-compiler';
import { validateApplicationRuntimeAccessPlan } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { withInProcessQueryExecutions } from '../src/in-process-query-placement.js';

const query = (name: string) => ({ id: `query.${name}`, kind: 'query', name, stability: 'stable', version: 'v1', reads: [] });
const graph = {
  apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'notes', namespace: 'notes' },
  nodes: [
    query('pending'), query('exposed'),
    { id: 'streamProcessor.publish', kind: 'streamProcessor', name: 'publish', stability: 'stable',
      queryBindings: [{ identifier: 'Pending', query: { nodeId: 'query.pending' } }] },
    { id: 'gateway.public', kind: 'gateway', name: 'public', stability: 'stable', queries: [{ nodeId: 'query.exposed' }], subscriptions: [], commands: [] },
    { id: 'secret.signing', kind: 'secret', name: 'signing', stability: 'stable', provider: 'Secret', ownership: 'external', key: 'key', redaction: 'required', generatedResources: [] },
  ],
  edges: [
    { from: { nodeId: 'streamProcessor.publish' }, to: { nodeId: 'query.pending' }, relationship: 'reads' },
    { from: { nodeId: 'gateway.public' }, to: { nodeId: 'query.exposed' }, relationship: 'exposes' },
    ...['pending', 'exposed'].map(name => ({ from: { nodeId: `query.${name}` }, to: { nodeId: 'secret.signing' }, relationship: 'reads' })),
  ],
  providerRequirements: [], providerBindings: [],
  compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
} as unknown as ApplicationGraph;

const workload = (name: string, executionNodeIds: readonly string[]) => ({
  workloadIdentity: `apps/v1:Deployment:notes:${name}`, artifactIds: [`artifact.${name}`], executionNodeIds,
  kubernetes: { resource: { apiVersion: 'apps/v1', kind: 'Deployment' as const, namespace: 'notes', name },
    materialization: { authority: 'application-root' as const }, podSelector: { 'app.kubernetes.io/name': name }, serviceAccountName: name },
});

it('runs a query a processor binds in-process inside that processor workload', () => {
  const processor = withInProcessQueryExecutions(graph, { semanticNodeId: 'streamProcessor.publish', executionNodeIds: ['streamProcessor.publish'] });
  expect(processor.executionNodeIds).toEqual(['streamProcessor.publish', 'query.pending']);
  // A gateway's exposed query keeps its own placement; nothing else is added.
  expect(withInProcessQueryExecutions(graph, { executionNodeIds: ['gateway.public', 'query.exposed'] }).executionNodeIds)
    .toEqual(['gateway.public', 'query.exposed']);
  const plan = compileApplicationRuntimeAccessPlan({
    graph, target: 'kubernetes', namespace: 'notes',
    workloadPlacements: [workload('notes-publish', processor.executionNodeIds ?? []), workload('notes-public', ['gateway.public', 'query.exposed'])],
  });
  expect(validateApplicationRuntimeAccessPlan(plan, { requireResolved: true }).filter(error => error.includes('not assigned'))).toEqual([]);
});
