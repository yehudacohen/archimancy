import { expect, it } from 'vitest';
import { type } from 'arktype';
import { app, applicationGraphFor, Database, TransactionalDatabase, schedule } from '../../archimancy/src/index.js';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { applicationImplementationWorkloadConnections } from '../src/implementation-workload-connections.js';

function fixture(shared = false) {
  const application = app('workload-connections', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const Audit = TransactionalDatabase.named('audit');
  const primary = Database.postgres.local();
  const audit = shared ? primary : Database.postgres.local();
  application.model('Primary', { spec: type({ id: 'string' }), database: application.provide(Primary, primary) });
  application.model('Audit', { spec: type({ id: 'string' }), database: application.provide(Audit, audit) });
  application.profile('development', profile => { profile.provide(Primary, primary); profile.provide(Audit, audit); });
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing graph');
  // Both generated consumers request one process environment slot.
  const graph = { ...authored, nodes: authored.nodes.map(node => node.kind === 'model' && node.runtime
    ? { ...node, runtime: { ...node.runtime, connectionEnvName: 'DATABASE_URL' } } : node) };
  const artifacts: ApplicationRuntimeArtifact[] = graph.nodes.filter(node => node.kind === 'model').map(node => ({
    nodeId: node.id, name: node.name, role: 'operator', source: `${node.id}.mjs`, digest: `sha256:${'a'.repeat(64)}`,
    executionNodeIds: [], databaseConsumerNodeIds: [node.id],
  }));
  const placements = [{ environmentScopes: [{ identity: 'process.shared', artifactIds: artifacts.map(applicationRuntimeArtifactId) }], workloadIdentity: 'workload.shared', artifactIds: artifacts.map(applicationRuntimeArtifactId), executionNodeIds: [] }];
  return { graph, plan: application.implementationPlan('development'), artifacts, placements };
}

it('retains every consumer binding when an explicitly shared workload connection agrees', () => {
  const input = fixture(true);
  const before = JSON.stringify(input);
  const result = applicationImplementationWorkloadConnections(input);
  expect(result).toHaveLength(1);
  expect(result[0]?.consumers).toHaveLength(2);
  expect(new Set(result[0]?.consumers.map(origin => origin.connection.bindingId)).size).toBe(2);
  expect(Object.isFrozen(result[0]?.consumers)).toBe(true);
  expect(JSON.stringify(input)).toBe(before);
  expect(applicationImplementationWorkloadConnections({ ...input, artifacts: [...input.artifacts].reverse(), placements: input.placements.map(p => ({ ...p, artifactIds: [...p.artifactIds].reverse() })) })).toEqual(result);
});

it('rejects conflicting process assignments but permits isolated workloads', () => {
  const input = fixture();
  expect(() => applicationImplementationWorkloadConnections(input)).toThrow(/ENVIRONMENT_CONFLICT/);
  expect(applicationImplementationWorkloadConnections({ ...input, placements: input.artifacts.map((artifact, index) => ({
    environmentScopes: [{ identity: 'process', artifactIds: [applicationRuntimeArtifactId(artifact)] }], workloadIdentity: `workload.${index}`, artifactIds: [applicationRuntimeArtifactId(artifact)], executionNodeIds: [],
  })) })).toHaveLength(2);
});

it('rejects missing, duplicate and foreign database membership', () => {
  const input = fixture(true);
  const first = input.artifacts[0];
  if (!first) throw new Error('Missing artifact');
  for (const members of [undefined, ['model.foreign'], [first.nodeId, first.nodeId]]) {
    const artifact = { ...first };
    if (members === undefined) delete artifact.databaseConsumerNodeIds;
    else artifact.databaseConsumerNodeIds = members;
    expect(() => applicationImplementationWorkloadConnections({ ...input, artifacts: [artifact, ...input.artifacts.slice(1)] })).toThrow(/WORKLOAD_CONNECTION_/);
  }
});

it('rejects lost artifact ownership or execution membership', () => {
  const input = fixture(true);
  expect(() => applicationImplementationWorkloadConnections({ ...input, placements: [] })).toThrow(/UNPLACED/);
  expect(() => applicationImplementationWorkloadConnections({ ...input, artifacts: [...input.artifacts, ...input.artifacts] })).toThrow(/ARTIFACT_INVALID/);
  expect(() => applicationImplementationWorkloadConnections({ ...input, placements: [...input.placements, ...input.placements] })).toThrow(/WORKLOAD_INVALID/);
  expect(() => applicationImplementationWorkloadConnections({ ...input, placements: input.placements.map(p => ({ ...p, executionNodeIds: ['query.foreign'] })) })).toThrow(/MEMBERSHIP_MISMATCH/);
});

it('names the refused artifact and its missing execution identity without accepting it', () => {
  const input = fixture(true);
  const first = input.artifacts[0];
  if (!first) throw new Error('Missing artifact');
  let failure: unknown;
  try {
    applicationImplementationWorkloadConnections({ ...input, artifacts: [{
      ...first, executionNodeIds: ['provider.foreign-host'],
    }, ...input.artifacts.slice(1)] });
  } catch (cause) { failure = cause; }
  if (!(failure instanceof Error) || !(failure.cause instanceof Error)) throw new Error('Missing foreign artifact diagnostic');
  expect(failure.message).toBe('WORKLOAD_CONNECTION_ARTIFACT_FOREIGN');
  expect(failure.cause.message).toBe(`Artifact ${applicationRuntimeArtifactId(first)} has missing execution nodes provider.foreign-host`);
});

it('rejects a database environment slot reserved for framework credentials', () => {
  const input = fixture(true);
  const graph = { ...input.graph, nodes: input.graph.nodes.map(node => node.kind === 'model' && node.runtime
    ? { ...node, runtime: { ...node.runtime, connectionEnvName: 'ARCHIMANCY_CONTEXT_SECRET' } } : node) };
  // typecast: preserve the context credential discriminant in this malformed-slot fixture.
  const artifacts = input.artifacts.map(artifact => ({ ...artifact, frameworkCredentials: [{ kind: 'context' as const, environmentName: 'ARCHIMANCY_CONTEXT_SECRET' }] }));
  expect(() => applicationImplementationWorkloadConnections({ ...input, graph, artifacts })).toThrow(/ENVIRONMENT_RESERVED/);
});


it('isolates environment namespaces of separate containers in one workload', () => {
  const input = fixture();
  const placements = input.placements.map(placement => ({ ...placement, environmentScopes: input.artifacts.map((artifact, index) => ({
    identity: `container.${index}`, artifactIds: [applicationRuntimeArtifactId(artifact)],
  })) }));
  const result = applicationImplementationWorkloadConnections({ ...input, placements });
  expect(result).toHaveLength(2);
  expect(new Set(result.map(connection => connection.workloadIdentity)).size).toBe(1);
  expect(new Set(result.map(connection => connection.environmentScopeIdentity)).size).toBe(2);
  expect(result.every(connection => connection.consumers.length === 1)).toBe(true);
});

it('rejects missing, duplicate, incomplete or foreign environment placement', () => {
  const input = fixture(true);
  const first = input.artifacts[0];
  if (!first) throw new Error('Missing artifact');
  const firstId = applicationRuntimeArtifactId(first);
  for (const environmentScopes of [[], [{ identity: 'one', artifactIds: [firstId] }],
    [{ identity: 'one', artifactIds: [firstId, firstId] }], [{ identity: 'one', artifactIds: ['foreign'] }]]) {
    expect(() => applicationImplementationWorkloadConnections({ ...input, placements: input.placements.map(placement => ({ ...placement, environmentScopes })) })).toThrow(/ENVIRONMENT_SCOPE/);
  }
});


it('maps schedule state through its explicit binding into a synthetic generated artifact', () => {
  const input = fixture(true);
  const primary = input.graph.nodes.find(node => node.kind === 'model');
  if (primary?.kind !== 'model') throw new Error('Missing model provider');
  const declaration = schedule({ id: 'membership.cleanup.v1', cron: '0 3 * * *' }, async () => ({}));
  // typecast: preserve the provider interface literal while attaching the declared state binding.
  const scheduleNode = { ...declaration.graphNode, state: { interface: 'TransactionalDatabase' as const, nodeId: primary.database.nodeId } };
  const graph = { ...input.graph, nodes: [...input.graph.nodes, scheduleNode] };
  const artifact: ApplicationRuntimeArtifact = {
    nodeId: 'generated.schedule-control', name: 'schedule-control', role: 'reactive',
    source: 'schedule-control.mjs', digest: `sha256:${'b'.repeat(64)}`,
    executionNodeIds: [scheduleNode.id], databaseConsumerNodeIds: [scheduleNode.id],
  };
  const id = applicationRuntimeArtifactId(artifact);
  const result = applicationImplementationWorkloadConnections({ graph, plan: input.plan, artifacts: [artifact], placements: [{
    workloadIdentity: 'workload.schedule-control', artifactIds: [id], executionNodeIds: [scheduleNode.id],
    environmentScopes: [{ identity: 'process', artifactIds: [id] }],
  }] });
  expect(result).toHaveLength(1);
  expect(result[0]?.connectionEnvName).toBe('ARCHIMANCY_SCHEDULE_DATABASE_URL');
  expect(result[0]?.consumers[0]?.connection).toMatchObject({ consumerNodeId: scheduleNode.id, consumerKind: 'schedule', providerNodeId: primary.database.nodeId });
});
