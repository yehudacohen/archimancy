// typecast-file-boundary: Runtime-access fixtures assemble exact graph discriminants for one feed and its worker.
import type { ApplicationGraph } from '@archimancy/core';
import { validateApplicationRuntimeAccessPlan } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { compileApplicationRuntimeAccessPlan } from '../src/index.js';

const graph = {
  apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'notes', namespace: 'notes' },
  nodes: [
    { id: 'feed.notes.digest.v1', kind: 'feed', name: 'notes.digest.v1', stability: 'stable' },
    { id: 'secret.digest', kind: 'secret', name: 'digest', stability: 'stable', provider: 'Secret', ownership: 'external', key: 'key', redaction: 'required', generatedResources: [] },
  ],
  edges: [{ from: { nodeId: 'feed.notes.digest.v1' }, to: { nodeId: 'secret.digest' }, relationship: 'reads' }],
  providerRequirements: [], providerBindings: [],
  compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
} as unknown as ApplicationGraph;

it('credits a feed worker credential to the feed its worker runs', () => {
  const plan = compileApplicationRuntimeAccessPlan({
    graph, target: 'kubernetes', namespace: 'notes',
    credentialRequirements: [{ consumerNodeId: 'feed.notes.digest.v1', artifactId: 'artifact.feed.digest',
      resourceId: 'v1/Secret/notes/notes-db-role', keys: ['uri'] }],
    workloadPlacements: [{
      workloadIdentity: 'apps/v1:Deployment:notes:notes-feed-digest',
      artifactIds: ['artifact.feed.digest'],
      executionNodeIds: ['feed.notes.digest.v1'],
      kubernetes: {
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'notes', name: 'notes-feed-digest' },
        materialization: { authority: 'application-root' },
        podSelector: { 'app.kubernetes.io/name': 'notes-feed-digest' },
        serviceAccountName: 'notes-feed-digest',
      },
    }],
  });
  expect(plan.executions).toHaveLength(1);
  expect(plan.workloads[0]?.kubernetes?.credentialProjections).toEqual(expect.arrayContaining([
    { resourceId: 'v1/Secret/notes/notes-db-role', keys: ['uri'] },
  ]));
  expect(validateApplicationRuntimeAccessPlan(plan, { requireResolved: true })
    .filter(error => error.includes('not assigned'))).toEqual([]);
});
