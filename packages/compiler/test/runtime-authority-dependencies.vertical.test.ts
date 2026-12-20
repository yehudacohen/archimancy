// typecast-file-boundary: Bounded graph fixtures exercise compiler-selected authority and target projection.
import type { ApplicationGraph } from '@archimancy/core';
import { expect, it } from 'vitest';
import { applicationHttpDatabaseConsumerModels, applicationHttpDatabaseModels, applicationGraphWithRuntimeAuthorityDependencies as withAuthority } from '../src/application-runtime-authority-dependencies.js';

function fixture(workflow = false): ApplicationGraph {
  return {
    apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'authority-fixture' },
    nodes: [
      { id: 'provider.database', kind: 'provider', name: 'database', stability: 'stable', interface: 'TransactionalDatabase', implementation: 'postgres', config: {} },
      { id: 'provider.host', kind: 'provider', name: 'host', stability: 'stable', interface: 'ApplicationHost', implementation: 'managed-application-host', config: { kind: 'managed-application-host', port: 3000 } },
      { id: 'model.Record', kind: 'model', name: 'Record', stability: 'stable', database: { interface: 'TransactionalDatabase', nodeId: 'provider.database' },
        runtime: { name: 'Record', authorityName: 'application', provider: 'postgres', connectionEnvName: 'ARCHIMANCY_DATABASE_APPLICATION_URL', secretName: 'application-db', secretNamespace: 'authority-fixture', secretKey: 'uri', database: 'remote', tableName: 'records', constraints: [], indexes: [], retention: { mode: 'retain' } } },
      { id: 'server.api', kind: 'server', name: 'api', stability: 'stable', resources: [], indexes: [], routes: [{ id: 'status', method: 'POST', path: '/status',
        functionNative: { ...(workflow ? { workflowBindings: [{ target: { nodeId: 'workflow.remote' } }] } : {}) } }] },
      ...(workflow ? [{ id: 'workflow.remote', kind: 'workflow', name: 'remote', stability: 'stable' }] : []),
    ], edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  } as unknown as ApplicationGraph;
}

it.each([false, true])('adds admission storage for a route without model capabilities (workflow=%s)', workflow => {
  const graph = fixture(workflow);
  const compiled = withAuthority(graph);
  for (const consumer of ['server.api', 'provider.host']) {
    expect(compiled.edges).toContainEqual(expect.objectContaining({
      from: expect.objectContaining({ nodeId: consumer }), to: expect.objectContaining({ nodeId: 'provider.database' }) }));
  }
  expect(withAuthority(compiled)).toEqual(compiled);
  expect(graph.edges).toEqual([]);
});

it('retains declared HTTP storage and excludes an unrelated model database', () => {
  const base = fixture();
  const model = base.nodes.find(node => node.kind === 'model');
  if (model?.kind !== 'model' || !model.runtime) throw new Error('Expected runtime model');
  const graph = { ...base, nodes: [...base.nodes.map(node => node.kind === 'server'
    ? { ...node, routes: [{ ...node.routes[0], functionNative: { transaction: { models: [{ nodeId: model.id }] } } }] }
    : node),
    { id: 'provider.other', kind: 'provider', name: 'other', stability: 'stable', interface: 'TransactionalDatabase', implementation: 'postgres', config: {} },
    { ...model, id: 'model.Other', name: 'Other', database: { interface: 'TransactionalDatabase', nodeId: 'provider.other' },
      runtime: { ...model.runtime, authorityName: 'other', connectionEnvName: 'OTHER_DATABASE_URL', secretName: 'other-db' } },
  ] } as unknown as ApplicationGraph;
  const compiled = withAuthority(graph);
  expect(compiled.edges.some(edge => edge.to.nodeId === 'provider.other')).toBe(false);
});

it('rejects competing canonical stores for an authority-only route', () => {
  const base = fixture(), model = base.nodes.find(node => node.kind === 'model');
  if (model?.kind !== 'model' || !model.runtime) throw new Error('Expected runtime model');
  const graph = { ...base, nodes: [...base.nodes.filter(node => node.id !== 'provider.host'),
    { ...model, id: 'model.Other', database: { interface: 'TransactionalDatabase', nodeId: 'provider.other' },
      runtime: { ...model.runtime, connectionEnvName: 'OTHER_DATABASE_URL', secretName: 'other-db' } },
  ] } as ApplicationGraph;
  expect(() => withAuthority(graph)).toThrow(/2 canonical application authority databases/);
});

it('rejects conflicting provider identities behind one environment name', () => {
  const base = fixture(), model = base.nodes.find(node => node.kind === 'model');
  if (model?.kind !== 'model') throw new Error('Expected model');
  const graph = { ...base, nodes: [...base.nodes, { ...model, id: 'model.Other', database: { interface: 'TransactionalDatabase' as const, nodeId: 'provider.other' } }] };
  expect(() => withAuthority(graph)).toThrow('conflicting connection identities');
});


it('retains separate HTTP model consumers before deduplicating their shared connection', () => {
  const base = fixture();
  const model = base.nodes.find(node => node.kind === 'model');
  const server = base.nodes.find(node => node.kind === 'server');
  if (model?.kind !== 'model' || server?.kind !== 'server') throw new Error('Missing fixture nodes');
  const other = { ...model, id: 'model.Other', name: 'Other' };
  const routed = { ...server, routes: [{ ...server.routes[0], functionNative: { transaction: { models: [{ nodeId: model.id }, { nodeId: other.id }] } } }] };
  const graph = { ...base, nodes: [...base.nodes.filter(node => node.id !== server.id), other, routed] } as unknown as ApplicationGraph;
  const selected = graph.nodes.find(node => node.kind === 'server');
  if (selected?.kind !== 'server') throw new Error('Missing routed server');
  expect(applicationHttpDatabaseConsumerModels(graph, selected).map(node => node.id)).toEqual([model.id, other.id]);
  expect(applicationHttpDatabaseModels(graph, selected)).toHaveLength(1);
});
