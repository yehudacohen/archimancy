import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { app, applicationGraphFor, Database, TransactionalDatabase, Scheduler, createApplicationAssemblyProfileCatalog, event } from '@archimancy/archimancy';
import { applicationImplementationRuntimeConnections, applicationImplementationWorkloadConnections } from '@archimancy/deployment-compiler';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';

function qualify(direction) {
  // Pure public-package qualification: no host, database, credentials or services.
  const application = app('packaged-connections', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const Audit = TransactionalDatabase.named('audit');
  const local = Database.postgres.local();
  const kubernetes = Database.postgres({ name: 'packaged-postgres' });
  const implementation = direction === 'kubernetes-to-local' ? kubernetes : local;
  const selected = direction === 'local-to-kubernetes' ? kubernetes : local;
  const primary = application.provide(Primary, implementation);
  const audit = application.provide(Audit, implementation);
  const records = pgTable('records', { id: text('id').primaryKey() });
  const database = application.database.bind('records', { provider: primary, schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  application.model('Audit', { spec: type({ id: 'string' }), database: audit });
  application.query('records.get.v1', {
    database, reads: [Record], input: type({ id: 'string' }), output: type({ id: 'string' }),
    authorize: () => false, run: ({ input }) => ({ id: input.id }),
  });
  application.stream(event('records.changed.v1', { payload: type({ id: 'string' }) }), {
    database, retention: { maxAgeSeconds: 60 }, partitionBy: payload => payload.id, authorize: () => false,
  });
  application.profile('development', profile => {
    profile.provide(Primary, selected);
    profile.provide(Audit, selected);
  });
  const graph = applicationGraphFor(application.composition);
  assert.ok(graph);
  const plan = application.implementationPlan('development');
  const connections = applicationImplementationRuntimeConnections(graph, plan);
  assert.equal(connections.length, 4);
  assert.deepEqual(connections.map(c => c.consumerKind).sort(), ['model', 'model', 'query', 'stream']);
  assert.equal(new Set(connections.map(c => c.implementationId)).size, 1);
  assert.ok(connections.some(c => c.aliasPath.length === 2));
  for (const connection of connections) {
    assert.equal(connection.implementationId, plan.implementations[0].id);
    assert.equal(connection.configurationDigest, plan.implementations[0].identity.configurationDigest);
    assert.equal(connection.runtimeAdapter, plan.implementations[0].runtimeAdapter);
    assert.ok(Object.isFrozen(connection));
    assert.ok(Object.isFrozen(connection.aliasPath));
  }
  assert.ok(Object.isFrozen(connections));
  // Declared artifact correspondence only: these are synthetic contract fixtures,
  // not emitted workers or evidence of runtime authority/credential projection.
  const artifacts = connections.map((connection, index) => ({
    nodeId: connection.consumerNodeId,
    name: `consumer-${index}`,
    role: 'reactive',
    source: `consumer-${index}.mjs`,
    digest: `sha256:${createHash('sha256').update(`consumer-${index}`).digest('hex')}`,
    executionNodeIds: [connection.consumerNodeId],
    databaseConsumerNodeIds: [connection.consumerNodeId],
  }));
  const artifactIds = artifacts.map(applicationRuntimeArtifactId);
  const placements = [{
    workloadIdentity: 'packaged-workload', artifactIds,
    executionNodeIds: connections.map(connection => connection.consumerNodeId),
    environmentScopes: [{ identity: 'worker', artifactIds }],
  }];
  const grouped = applicationImplementationWorkloadConnections({ graph, plan, artifacts, placements });
  assert.equal(grouped.flatMap(assignment => assignment.consumers).length, 4);
  assert.deepEqual(grouped.flatMap(assignment => assignment.consumers.map(origin => origin.connection.consumerNodeId)).sort(),
    connections.map(connection => connection.consumerNodeId).sort());
  assert.ok(Object.isFrozen(grouped));
  assert.ok(grouped.every(assignment => Object.isFrozen(assignment.consumers)));
  assert.deepEqual(applicationImplementationWorkloadConnections({ graph, plan, artifacts: [...artifacts].reverse(), placements }), grouped);
  assert.throws(() => applicationImplementationWorkloadConnections({ graph, plan, artifacts,
    placements: placements.map(placement => ({ ...placement, environmentScopes: [] })),
  }), /ENVIRONMENT_SCOPE_MISSING/);
  assert.throws(() => applicationImplementationWorkloadConnections({ graph, plan,
    artifacts: artifacts.map(artifact => ({ ...artifact, databaseConsumerNodeIds: ['model.foreign'] })), placements,
  }), /CONSUMER_FOREIGN/);

  assert.throws(() => applicationImplementationRuntimeConnections(graph, { ...plan, bindings: [] }), /BINDING_MISSING/);
  const privatePlan = createApplicationAssemblyProfileCatalog('packaged-connections').profile('private', profile => {
    profile.provide(Scheduler, Scheduler.postgres({ database: implementation }));
  }).plan();
  assert.ok(privatePlan.dependencies.some(edge => edge.visibility === 'private'));
  assert.throws(() => applicationImplementationRuntimeConnections(graph, privatePlan), /BINDING_MISSING/);
  const replacementDatabase = Database.postgres.local({ maxConnections: 240 });
  const replacementPlan = createApplicationAssemblyProfileCatalog('packaged-connections').profile('replacement', profile => {
    profile.provide(Primary, replacementDatabase);
    profile.provide(Audit, replacementDatabase);
  }).plan();
  const replacement = applicationImplementationRuntimeConnections(graph, replacementPlan);
  assert.deepEqual(replacement.map(c => c.consumerNodeId), connections.map(c => c.consumerNodeId));
  assert.deepEqual(replacement.map(c => c.providerNodeId), connections.map(c => c.providerNodeId));
  for (const connection of replacement) {
    assert.equal(connection.implementationId, replacementPlan.implementations[0].id);
    assert.equal(connection.configurationDigest, replacementPlan.implementations[0].identity.configurationDigest);
    assert.notEqual(connection.configurationDigest, connections.find(c => c.consumerNodeId === connection.consumerNodeId).configurationDigest);
  }
  console.log(JSON.stringify({ status: 'passed', direction, consumers: 4, implementations: 1, privateDependencyDenied: true, profileReplacementVerified: true, workloadGroupingVerified: true, resourcesStarted: 0 }));
}

for (const direction of ['local', 'kubernetes-to-local', 'local-to-kubernetes']) qualify(direction);
