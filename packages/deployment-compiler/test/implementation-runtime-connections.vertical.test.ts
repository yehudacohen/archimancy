// typecast-file-boundary: The adversarial fixture injects an authoring-time
// optional undefined and nonportable live metadata into a provider's erased
// JSON config to reproduce an authored graph, while connection identities
// remain explicitly typed.
import { createHash } from 'node:crypto';
import { canonicalJsonV1String, type ApplicationGraph, type ApplicationProviderNode } from '@archimancy/core';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { app, applicationGraphFor, createApplicationAssemblyProfileCatalog, Database, defineApplicationCapabilityImplementation, defineApplicationProvider, defineApplicationProviderRuntime, EventLog, event, feed, JobRuntime, QueryConsistency, Scheduler, TransactionalDatabase } from '../../archimancy/src/index.js';
import { applicationPrivatePostgresConnectionIdentity, applicationRuntimeSecretConnectionAlias } from '@archimancy/deployment-contract';
import { applicationImplementationGraphSelection } from '../src/implementation-plan-graph.js';
import { applicationImplementationRuntimeConnections } from '../src/implementation-runtime-connections.js';

function fixture(shared = false) {
  const application = app('connection-map', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const Audit = TransactionalDatabase.named('audit');
  const primary = Database.postgres.local();
  const audit = shared ? primary : Database.postgres.local();
  const primaryBinding = application.provide(Primary, primary);
  const auditBinding = application.provide(Audit, audit);
  application.model('PrimaryRecord', { spec: type({ id: 'string' }), database: primaryBinding });
  application.model('AuditRecord', { spec: type({ id: 'string' }), database: auditBinding });
  application.profile('development', profile => {
    profile.provide(Primary, primary);
    profile.provide(Audit, audit);
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing authored graph');
  return { graph, plan: application.implementationPlan('development'), primary };
}

it.each(['local', 'kubernetes', 'equal-name'])('materializes a portable Drizzle query under its selected %s source authority', selected => {
  const application = app('selected-query-source');
  const Primary = TransactionalDatabase.named('primary');
  const Other = TransactionalDatabase.named('other');
  application.profile('selected', profile => {
    profile.provide(Primary, selected === 'local' ? Database.postgres.local()
      : Database.postgres({ clusterName: 'selected-db', database: selected === 'equal-name' ? 'authored' : 'physical', namespace: 'query-test' }));
    profile.provide(EventLog, EventLog.jetStream({ name: 'selected-events', namespace: 'query-test' }));
    profile.provide(Other, Database.postgres({ clusterName: 'other-db', database: selected === 'equal-name' ? 'authored' : 'other', namespace: 'query-test' }));
  });
  const rows = pgTable('selected_query_rows', { id: text('id').primaryKey() });
  const database = application.database.bind('authored', { provider: application.inject(Primary), schema: { rows } });
  const Row = application.model(rows, { name: 'Row', database });
  const otherRows = pgTable('other_query_rows', { id: text('id').primaryKey() });
  const otherDatabase = application.database.bind('other', { provider: application.inject(Other), schema: { otherRows } });
  application.model(otherRows, { name: 'OtherRow', database: otherDatabase });
  const ById = Row.query({ input: type({ id: 'string' }), output: Row.schema.select.array(), database, authorize: () => false },
    function byId(input, context) {
      return context.select(Row).where(row => row.id.eq(input.id)).orderBy(row => row.id.asc());
    });
  ById.onBatch({ batch: { maxItems: 10 }, consistency: QueryConsistency.repeatableSnapshot }, async () => {});
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  const before = JSON.stringify(graph);
  const plan = application.implementationPlan('selected');
  const materialize = (value: ApplicationGraph) => applicationImplementationGraphSelection(value, plan, {
    materializeRuntimeConnections: true,
  }).graph;
  const physical = materialize(graph);
  const authoredQuery = graph.nodes.find(node => node.kind === 'query' && node.selection);
  const query = physical.nodes.find(node => node.kind === 'query' && node.selection);
  const model = physical.nodes.find(node => node.kind === 'model' && node.name === 'Row');
  if (query?.kind !== 'query' || !query.selection || authoredQuery?.kind !== 'query' || !authoredQuery.selection
    || model?.kind !== 'model' || !model.runtime) throw new Error('Missing portable selection');
  const physicalName = selected === 'local' ? 'archimancy' : selected === 'equal-name' ? 'authored' : 'physical';
  expect(model.runtime.database).toBe(physicalName);
  expect(query.selection.source).toEqual({ ...authoredQuery.selection.source, database: physicalName });
  expect(query.selection.sourceAuthority).toBe(`postgres:${physicalName}:public.selected_query_rows`);
  if (selected === 'equal-name') expect(query.selection.digest).toBe(authoredQuery.selection.digest);
  else expect(query.selection.digest).not.toBe(authoredQuery.selection.digest);
  const { digest: _digest, ...semantic } = query.selection;
  expect(query.selection.digest).toBe(createHash('sha256').update(canonicalJsonV1String({
    ...semantic, sourceModel: 'Row', relationshipReads: [],
  })).digest('hex'));
  const batch = physical.nodes.find(node => node.kind === 'job' && node.queryBatch);
  expect(batch).toMatchObject({ queryBatch: { selectionDigest: query.selection.digest } });
  expect(materialize(physical)).toEqual(physical);
  expect(JSON.stringify(graph)).toBe(before);
  for (const field of ['database', 'table']) {
    const wrong = structuredClone(graph);
    const wrongQuery = wrong.nodes.find(node => node.id === authoredQuery.id);
    if (wrongQuery?.kind !== 'query' || !wrongQuery.selection) throw new Error('Missing query');
    Reflect.set(wrongQuery.selection.source, field, 'unrelated');
    expect(() => materialize(wrong)).toThrow(/selection.*source authority/);
  }
  const wrongDigest = structuredClone(graph);
  const forged = wrongDigest.nodes.find(node => node.id === authoredQuery.id);
  if (forged?.kind !== 'query' || !forged.selection) throw new Error('Missing query');
  Reflect.set(forged.selection, 'digest', '0'.repeat(64));
  expect(() => materialize(wrongDigest)).toThrow(/selection.*digest/);
  const wrongConnection = structuredClone(graph);
  const wrongConnectionQuery = wrongConnection.nodes.find(node => node.id === authoredQuery.id);
  const otherModel = wrongConnection.nodes.find(node => node.kind === 'model' && node.name === 'OtherRow');
  if (wrongConnectionQuery?.kind !== 'query' || !wrongConnectionQuery.database || otherModel?.kind !== 'model') {
    throw new Error('Missing independent database connection');
  }
  Reflect.set(wrongConnectionQuery.database, 'providerNodeId', otherModel.database.nodeId);
  expect(() => materialize(wrongConnection)).toThrow(/selection.*source authority/);
  const wrongBatch = structuredClone(graph);
  const forgedBatch = wrongBatch.nodes.find(node => node.kind === 'job' && node.queryBatch);
  if (forgedBatch?.kind !== 'job' || !forgedBatch.queryBatch) throw new Error('Missing query batch');
  Reflect.set(forgedBatch.queryBatch, 'selectionDigest', '0'.repeat(64));
  expect(() => materialize(wrongBatch)).toThrow(/query batch.*digest/);
});

it('rejects an injected database when the selected profile has no qualified binding', () => {
  const application = app('partial-database-profile', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Rights = TransactionalDatabase.named('rights');
  application.profile('starter', profile => profile.provide(Rights, Database.postgres.local()));
  application.profile('developer', profile => profile.provide(Scheduler, Scheduler.cronJob({ namespace: 'application-system' })));
  const provider = application.inject(Rights);
  const rows = pgTable('rights_rows', { id: text('id').primaryKey() });
  const database = application.database.bind('rights', { provider, schema: { rows } });
  application.model(rows, { name: 'RightsRow', database });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing authored graph');
  expect(applicationImplementationRuntimeConnections(graph, application.implementationPlan('starter'))).toHaveLength(1);
  expect(() => applicationImplementationGraphSelection(graph, application.implementationPlan('developer')))
    .toThrow(/CONNECTION_PROVIDER_BINDING_MISSING/);
  expect(() => applicationImplementationRuntimeConnections(graph, application.implementationPlan('developer')))
    .toThrow(/CONNECTION_PROVIDER_BINDING_MISSING/);
});

it('maps authored model connections to separate selected canonical implementations', () => {
  const { graph, plan } = fixture();
  const before = JSON.stringify({ graph, plan });
  const connections = applicationImplementationRuntimeConnections(graph, plan);
  expect(connections).toHaveLength(2);
  expect(new Set(connections.map(connection => connection.implementationId)).size).toBe(2);
  for (const connection of connections) {
    expect(plan.implementations.some(implementation => implementation.id === connection.implementationId)).toBe(true);
    expect(connection.runtimeAdapter).toBe('@archimancy/runtime-postgres');
    expect(connection.aliasPath).toEqual([connection.providerNodeId]);
    expect(Object.isFrozen(connection)).toBe(true);
  }
  expect(JSON.stringify({ graph, plan })).toBe(before);
});

it('projects connection authority without traversing optional Secret or private live handles', () => {
  const { graph, plan } = fixture();
  const expected = applicationImplementationRuntimeConnections(graph, plan);
  const privateHandle = new Proxy({}, { get: () => { throw new Error('PRIVATE_HANDLE_TRAVERSED'); } });
  const unrelated = {
    id: 'provider.unrelated', kind: 'provider' as const, name: 'unrelated', stability: 'stable' as const,
    interface: 'EventLog', implementation: 'nats-jetstream',
    config: {
      connectionSecret: { apiVersion: undefined, name: 'optional' },
      privateHandle,
      callback: () => 'private',
    },
  } as unknown as ApplicationProviderNode;
  const augmented = { ...graph, nodes: [...graph.nodes.map(node => node.kind === 'provider'
    ? { ...node, config: { ...node.config, privateHandle, callback: () => 'private' } } : node), unrelated] } as ApplicationGraph;
  expect(applicationImplementationRuntimeConnections(augmented, plan)).toEqual(expected);
  const firstModel = graph.nodes.find(node => node.kind === 'model');
  if (firstModel?.kind !== 'model' || !firstModel.runtime) throw new Error('Missing bound model');
  const invalid = { ...augmented, nodes: augmented.nodes.map(node => node.id === firstModel.id
    ? { ...firstModel, runtime: { ...firstModel.runtime, providerNodeId: 'provider.unrelated' } } : node) } as ApplicationGraph;
  expect(() => applicationImplementationRuntimeConnections(invalid, plan))
    .toThrow(/CONNECTION_CONSUMER_REFERENCE_MISMATCH/);
});

it('preserves shared implementation identity and its selected physical alias without granting private dependencies', () => {
  const { graph, plan } = fixture(true);
  const connections = applicationImplementationRuntimeConnections(graph, plan);
  expect(new Set(connections.map(connection => connection.implementationId)).size).toBe(1);
  expect(connections.some(connection => connection.aliasPath.length === 2)).toBe(true);
  expect(applicationImplementationRuntimeConnections({ ...graph, nodes: [...graph.nodes].reverse() }, {
    ...plan, bindings: [...plan.bindings].reverse(), implementations: [...plan.implementations].reverse(),
  })).toEqual(connections);
  expect(() => applicationImplementationRuntimeConnections(graph, { ...plan, bindings: [] })).toThrow(/BINDING_MISSING/);
});

it('rejects absent, conflicting and mismatched provider references', () => {
  const { graph, plan } = fixture();
  expect(() => applicationImplementationRuntimeConnections(graph, { ...plan, application: 'other' })).toThrow(/belongs to/);
  expect(() => applicationImplementationRuntimeConnections(graph, { ...plan, implementations: [] })).toThrow(/missing implementation/);
  expect(() => applicationImplementationRuntimeConnections(graph, { ...plan, bindings: [...plan.bindings, ...plan.bindings] })).toThrow(/IDENTITY_AMBIGUOUS/);
  const changed = { ...graph, nodes: graph.nodes.map(node => node.kind === 'model' && node.runtime?.connectionKind === 'provider'
    ? { ...node, runtime: { ...node.runtime, providerNodeId: 'provider.unrelated' } } : node) };
  expect(() => applicationImplementationRuntimeConnections(changed, plan)).toThrow(/CONSUMER_REFERENCE_MISMATCH/);
});

it('does not expose a database solely because a scheduler privately depends on it', () => {
  const { graph, primary } = fixture();
  const catalog = createApplicationAssemblyProfileCatalog('connection-map');
  const plan = catalog.profile('private', profile => {
    profile.provide(Scheduler, Scheduler.postgres({ database: primary }));
  }).plan();
  expect(plan.dependencies.some(edge => edge.visibility === 'private')).toBe(true);
  expect(plan.implementations.some(implementation => implementation.identity.provider.export === 'Database.postgres.local')).toBe(true);
  expect(() => applicationImplementationRuntimeConnections(graph, plan)).toThrow(/BINDING_MISSING/);
});

it('rejects conflicting aliases and cycles instead of borrowing another binding', () => {
  for (const shared of [false, true]) {
    const { graph, plan } = fixture(shared);
    const providers = graph.nodes.filter(node => node.kind === 'provider').filter(node => node.interface === 'TransactionalDatabase');
    const [first, second] = providers;
    if (!first || !second) throw new Error('Missing database providers');
    const changed = { ...graph, nodes: graph.nodes.map(node => node.id === first.id
      ? { ...first, config: { ...first.config, aliasOf: second.id } }
      : shared && node.id === second.id ? { ...second, config: { ...second.config, aliasOf: first.id } } : node) };
    expect(() => applicationImplementationRuntimeConnections(changed, plan)).toThrow(shared ? /ALIAS_CYCLE/ : /ALIAS_MISMATCH/);
  }
});

it('accepts an authored null no-alias marker but rejects malformed nonempty alias authority', () => {
  const { graph, plan } = fixture();
  const provider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'TransactionalDatabase');
  if (provider?.kind !== 'provider') throw new Error('Missing database provider');
  const changed = (aliasOf: unknown) => ({ ...graph, nodes: graph.nodes.map(node => node.id === provider.id
    ? { ...provider, config: { ...provider.config, aliasOf } as NonNullable<ApplicationProviderNode['config']> } : node) });
  expect(applicationImplementationRuntimeConnections(changed(null), plan))
    .toEqual(applicationImplementationRuntimeConnections(graph, plan));
  expect(() => applicationImplementationRuntimeConnections(changed(null), { ...plan, bindings: [] }))
    .toThrow(/CONNECTION_PROVIDER_BINDING_MISSING/);
  for (const invalid of ['', false, 42, {}]) {
    expect(() => applicationImplementationRuntimeConnections(changed(invalid), { ...plan, bindings: [] }))
      .toThrow(/CONNECTION_PROVIDER_ALIAS_INVALID/);
  }
});

it('maps authored queries and streams through the same explicit database binding', async () => {
  const application = app('query-stream-map', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const implementation = Database.postgres.local();
  const provided = application.provide(Primary, implementation);
  const records = pgTable('records', { id: text('id').primaryKey() });
  const database = application.database.bind('records', { provider: provided, schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  application.query('records.get.v1', {
    database, reads: [Record], input: type({ id: 'string' }), output: type({ id: 'string' }),
    authorize: () => false, run: ({ input }) => ({ id: input.id }),
  });
  application.stream(event('records.changed.v1', { payload: type({ id: 'string' }) }), {
    database, retention: { maxAgeSeconds: 60 }, partitionBy: payload => payload.id, authorize: () => false,
  });
  application.profile('development', profile => { profile.provide(Primary, implementation); });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  const connections = applicationImplementationRuntimeConnections(graph, application.implementationPlan('development'));
  expect(connections.map(connection => connection.consumerKind).sort()).toEqual(['model', 'query', 'stream']);
  expect(new Set(connections.map(connection => connection.implementationId)).size).toBe(1);
  expect(new Set(connections.map(connection => connection.providerNodeId)).size).toBe(1);
});

it('follows an explicit unbound alias only to an explicitly selected public provider', () => {
  const { graph, plan } = fixture();
  const model = graph.nodes.find(node => node.kind === 'model');
  if (model?.kind !== 'model' || model.runtime?.connectionKind !== 'provider') throw new Error('Missing model');
  const runtime = model.runtime;
  const provider = graph.nodes.find(node => node.id === model.database.nodeId);
  if (provider?.kind !== 'provider') throw new Error('Missing provider');
  const alias = { ...provider, id: 'provider.default-alias', config: { aliasOf: provider.id } };
  const changed = { ...graph, nodes: [...graph.nodes.map(node => node.id === model.id ? {
    ...model, database: { ...model.database, nodeId: alias.id },
    materialization: { ...model.materialization, provider: { ...model.materialization.provider, nodeId: alias.id } },
    runtime: { ...runtime, providerNodeId: alias.id },
  } : node), alias] };
  const connection = applicationImplementationRuntimeConnections(changed, plan).find(entry => entry.consumerNodeId === model.id);
  expect(connection?.aliasPath).toEqual([alias.id, provider.id]);
  const unbound = { ...changed, nodes: changed.nodes.map(node => node.id === provider.id
    ? { ...provider, config: { ...provider.config, aliasOf: 'provider.unbound-terminal' } } : node).concat({ ...alias, id: 'provider.unbound-terminal', config: {} }) };
  expect(() => applicationImplementationRuntimeConnections(unbound, plan)).toThrow(/BINDING_MISSING/);
});

it('rejects malformed imported connection records and duplicate graph identities', () => {
  const { graph, plan } = fixture();
  for (const field of ['connectionKind', 'connectionEnvName', 'providerNodeId']) {
    const changed = structuredClone(graph);
    const model = changed.nodes.find(node => node.kind === 'model');
    if (model?.kind !== 'model' || !model.runtime) throw new Error('Missing runtime');
    if (field === 'providerNodeId') Reflect.deleteProperty(model.runtime, field);
    else Reflect.set(model.runtime, field, field === 'connectionKind' ? 'unknown-connection' : 'INVALID=ENV');
    expect(() => applicationImplementationRuntimeConnections(changed, plan)).toThrow(/CONNECTION_/);
  }
  expect(() => applicationImplementationRuntimeConnections({ ...graph, nodes: [...graph.nodes, ...graph.nodes] }, plan)).toThrow(/IDENTITY_AMBIGUOUS/);
});

it('follows a replacement profile implementation instead of retaining the authored database', () => {
  const { graph, plan } = fixture();
  const selectedDatabase = Database.postgres.local({ maxConnections: 240 });
  const selected = createApplicationAssemblyProfileCatalog('connection-map').profile('replacement', profile => {
    profile.provide(TransactionalDatabase.named('primary'), selectedDatabase);
    profile.provide(TransactionalDatabase.named('audit'), selectedDatabase);
  }).plan();
  const before = JSON.stringify(graph);
  const original = applicationImplementationRuntimeConnections(graph, plan);
  const replacement = applicationImplementationRuntimeConnections(graph, selected);
  expect(replacement.map(connection => connection.providerNodeId)).toEqual(original.map(connection => connection.providerNodeId));
  expect(replacement.map(connection => connection.consumerNodeId)).toEqual(original.map(connection => connection.consumerNodeId));
  expect(new Set(replacement.map(connection => connection.implementationId)).size).toBe(1);
  for (const connection of replacement) {
    expect(connection.implementationId).toBe(selected.implementations[0]?.id);
    expect(connection.configurationDigest).toBe(selected.implementations[0]?.identity.configurationDigest);
    expect(original.find(previous => previous.consumerNodeId === connection.consumerNodeId)?.configurationDigest).not.toBe(connection.configurationDigest);
  }
  expect(JSON.stringify(graph)).toBe(before);
});

it.each(['kubernetes-to-local', 'local-to-kubernetes'])('maps real %s profile replacements for every database consumer', async direction => {
  const application = app('cross-provider-map', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Binding = TransactionalDatabase.named('primary');
  const legacy = Database.postgres({ name: 'authored-postgres' });
  const local = Database.postgres.local();
  const authored = direction === 'kubernetes-to-local' ? legacy : local;
  const provided = application.provide(Binding, authored);
  application.model('Document', { spec: type({ id: 'string' }), database: provided });
  const records = pgTable('records', { id: text('id').primaryKey() });
  const database = application.database.bind('records', { provider: provided, schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  application.query('records.get.v1', {
    database, reads: [Record], input: type({ id: 'string' }), output: type({ id: 'string' }),
    authorize: () => false, run: ({ input }) => ({ id: input.id }),
  });
  application.stream(event('records.changed.v1', { payload: type({ id: 'string' }) }), {
    database, retention: { maxAgeSeconds: 60 }, partitionBy: payload => payload.id, authorize: () => false,
  });
  application.profile('replacement', profile => {
    if (direction === 'kubernetes-to-local') profile.provide(Binding, local);
    else profile.provide(Binding, legacy);
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  const plan = application.implementationPlan('replacement');
  const before = JSON.stringify(graph);
  const connections = applicationImplementationRuntimeConnections(graph, plan);
  expect(connections.map(connection => connection.consumerKind).sort()).toEqual(['model', 'model', 'query', 'stream']);
  for (const connection of connections) {
    expect(connection.implementationId).toBe(plan.implementations[0]?.id);
    expect(connection.configurationDigest).toBe(plan.implementations[0]?.identity.configurationDigest);
    expect(connection.runtimeAdapter).toBe(plan.implementations[0]?.runtimeAdapter);
    expect(connection).not.toHaveProperty('secretName');
    expect(connection).not.toHaveProperty('clusterName');
  }
  expect(JSON.stringify(graph)).toBe(before);
  if (direction === 'kubernetes-to-local') {
    const legacyGraph = structuredClone(graph);
    const query = legacyGraph.nodes.find(node => node.kind === 'query' && node.database);
    if (query?.kind !== 'query' || !query.database) throw new Error('Missing query');
    Reflect.deleteProperty(query.database, 'providerNodeId');
    expect(() => applicationImplementationRuntimeConnections(legacyGraph, plan)).toThrow(/REFERENCE_MISSING/);
  }
});

it('materializes a selected Database.postgres binding into one exact Kubernetes Secret projection', () => {
  const application = app('selected-postgres-projection', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const authored = Database.postgres.local({ context: 'authoring-only' });
  const provided = application.provide(Primary, authored);
  application.model('Record', { spec: type({ id: 'string' }), database: provided });
  const rows = pgTable('selected_rows', { id: text('id').primaryKey() });
  const database = application.database.bind('application', { provider: provided, schema: { rows } });
  const Row = application.model(rows, { name: 'Row', database });
  application.query('rows.get.v1', {
    database, reads: [Row], input: type({ id: 'string' }), output: type({ id: 'string' }),
    authorize: () => false, run: ({ input }) => ({ id: input.id }),
  });
  application.stream(event('rows.changed.v1', { payload: type({ id: 'string' }) }), {
    database, retention: { maxAgeSeconds: 60 }, partitionBy: payload => payload.id, authorize: () => false,
  });
  const selected = Database.postgres({
    clusterName: 'selected-postgres', namespace: 'application-system', database: 'application',
    connectionSecret: { apiVersion: 'v1', kind: 'Secret', name: 'selected-postgres-runtime', namespace: 'application-system' },
    connectionSecretKey: 'runtime-uri',
  });
  application.profile('starter', profile => {
    profile.provide(Primary, selected);
    profile.provide(EventLog, EventLog.jetStream({ name: 'selected-events', namespace: 'application-system' }));
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  const before = JSON.stringify(graph);
  const selectedGraph = applicationImplementationGraphSelection(graph, application.implementationPlan('starter'), {
    materializeRuntimeConnections: true,
  }).graph;
  const connections: Array<{ readonly connectionEnvName: string }> = [];
  for (const node of selectedGraph.nodes) {
    if (node.kind === 'model' && node.runtime?.providerNodeId) connections.push(node.runtime);
    if ((node.kind === 'query' || node.kind === 'stream') && node.database?.providerNodeId) connections.push(node.database);
  }
  expect(connections).toHaveLength(4);
  for (const connection of connections) {
    expect(connection).toMatchObject({
      clusterName: 'selected-postgres', secretName: 'selected-postgres-runtime',
      secretKey: 'runtime-uri', secretNamespace: 'application-system',
    });
    expect(connection).not.toHaveProperty('connectionKind');
  }
  const selectedNativeModel = selectedGraph.nodes.find(node => node.kind === 'model' && node.name === 'Row');
  if (selectedNativeModel?.kind !== 'model' || !selectedNativeModel.runtime) throw new Error('Missing selected native model');
  expect(selectedNativeModel.runtime.database).toBe('application');
  expect(connections.map(connection => connection.connectionEnvName).sort()).toEqual([
    'ARCHIMANCY_DATABASE_APPLICATION_URL',
    'ARCHIMANCY_DATABASE_APPLICATION_URL',
    'ARCHIMANCY_DATABASE_APPLICATION_URL',
    'ARCHIMANCY_TRANSACTIONAL_DATABASE_RECORD_DATABASE_URL',
  ]);
  expect(JSON.stringify(graph)).toBe(before);
});

it('rejects an under-specified selected Database.postgres projection instead of reading an ambient connection', () => {
  const application = app('selected-postgres-missing-authority', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const local = Database.postgres.local({ context: 'authoring-only' });
  const binding = application.provide(Primary, local);
  application.model('Record', { spec: type({ id: 'string' }), database: binding });
  application.profile('starter', profile => { profile.provide(Primary, Database.postgres()); });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  expect(() => applicationImplementationGraphSelection(graph, application.implementationPlan('starter'), {
    materializeRuntimeConnections: true,
  }))
    .toThrow(/clusterName or name/);
});

it('removes authored Kubernetes Secret coordinates when the selected database is native local PostgreSQL', () => {
  const application = app('selected-local-model', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const authored = application.provide(Primary, Database.postgres({
    clusterName: 'authored-postgres', namespace: 'application-system', database: 'authored',
  }));
  const rows = pgTable('selected_local_rows', { id: text('id').primaryKey() });
  const database = application.database.bind('application', { provider: authored, schema: { rows } });
  const Row = application.model(rows, { name: 'Row', database });
  application.query('rows.local.v1', {
    database, reads: [Row], input: type({ id: 'string' }), output: type({ id: 'string' }),
    authorize: () => false, run: ({ input }) => ({ id: input.id }),
  });
  application.profile('local', profile => {
    profile.provide(Primary, Database.postgres.local());
    profile.provide(EventLog, EventLog.jetStream({ name: 'local-events', namespace: 'application-system' }));
  });

  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing authored graph');
  const selected = applicationImplementationGraphSelection(graph, application.implementationPlan('local'), {
    materializeRuntimeConnections: true,
  }).graph;
  const model = selected.nodes.find(node => node.kind === 'model' && node.name === 'Row');
  if (model?.kind !== 'model' || !model.runtime) throw new Error('Missing selected model');
  const query = selected.nodes.find(node => node.kind === 'query' && node.database?.providerNodeId === model.database.nodeId);
  if (query?.kind !== 'query') throw new Error('Missing selected query');
  expect(model.runtime).toMatchObject({
    connectionKind: 'provider', providerNodeId: model.database.nodeId, database: 'archimancy',
  });
  expect(model.runtime).not.toHaveProperty('secretName');
  expect(model.runtime).not.toHaveProperty('clusterName');
  expect(query.database).toMatchObject({ connectionKind: 'provider' });
  expect(query.database).not.toHaveProperty('secretName');
});

it.each([
  ['a wrong Secret apiVersion', { apiVersion: 'v2', kind: 'Secret', name: 'explicit-runtime' }, /apiVersion v1/],
  ['a missing Secret kind', { apiVersion: 'v1', name: 'explicit-runtime' }, /kind Secret/],
  ['a missing Secret name', { apiVersion: 'v1', kind: 'Secret' }, /connectionSecret name/],
])('rejects %s rather than replacing explicit selected authority with the managed convention', (_caseName, connectionSecret, message) => {
  const application = app('selected-postgres-invalid-secret-reference', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const local = Database.postgres.local({ context: 'authoring-only' });
  const binding = application.provide(Primary, local);
  application.model('Record', { spec: type({ id: 'string' }), database: binding });
  application.profile('starter', profile => {
    // The type boundary is intentional: these adversarial graph inputs model
    // malformed serialized configuration before deployment materialization.
    profile.provide(Primary, Database.postgres({
      clusterName: 'selected-postgres', namespace: 'application-system', database: 'application',
      connectionSecret: connectionSecret as never,
    }));
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  expect(() => applicationImplementationGraphSelection(graph, application.implementationPlan('starter'), {
    materializeRuntimeConnections: true,
  })).toThrow(message);
});

it('uses the managed Secret convention only when selected Database.postgres omits a Secret reference', () => {
  const application = app('selected-postgres-conventional-secret', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const local = Database.postgres.local({ context: 'authoring-only' });
  const binding = application.provide(Primary, local);
  application.model('Record', { spec: type({ id: 'string' }), database: binding });
  application.profile('starter', profile => {
    profile.provide(Primary, Database.postgres({
      clusterName: 'selected-postgres', namespace: 'application-system', database: 'application',
    }));
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  const selected = applicationImplementationGraphSelection(graph, application.implementationPlan('starter'), {
    materializeRuntimeConnections: true,
  }).graph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
  if (selected?.kind !== 'model' || !selected.runtime) throw new Error('Missing selected model runtime');
  expect(selected.runtime).toMatchObject({
    clusterName: 'selected-postgres', secretName: 'selected-postgres-app', secretKey: 'uri', secretNamespace: 'application-system',
  });
});

it('gives each runtime secret reader its own connection to the secret database', () => {
  interface Verifier { readonly kind: 'verifier' }
  const accepts = (value: unknown): value is Verifier => typeof value === 'object' && value !== null && Reflect.get(value, 'kind') === 'verifier';
  const Signing = defineApplicationProvider<Verifier>({ interface: 'NeutralSecretReader', version: 'v1', accepts }).named('primary');
  const application = app('runtime-secret-connections');
  const primary = Database.postgres.local();
  const records = pgTable('records', { id: text('id').primaryKey() });
  application.database.postgres('records', { schema: { records } });
  const runtime = defineApplicationProviderRuntime(Signing, {
    implementation: 'neutral-reader', validate: accepts, construct: async () => ({ kind: 'verifier' as const }),
  });
  const reader = defineApplicationCapabilityImplementation(Signing, {
    provider: { package: '@example/neutral-reader', export: 'create', version: '1' },
    runtimeAdapter: '@example/neutral-reader/runtime', readiness: 'neutral.ready', migration: 'neutral.migration',
    lifecycle: 'external', maturity: 'beta', evidence: ['neutral'], configuration: { kind: 'neutral-reader' }, value: runtime,
  });
  application.runtimeSecret('signing-key', { value: type({ key: 'string' }), readers: [runtime] });
  application.profile('development', profile => {
    profile.provide(TransactionalDatabase, primary);
    profile.provide(Signing, reader);
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing authored graph');
  const plan = application.implementationPlan('development');
  const owner = plan.implementations.find(implementation => implementation.privateRuntime?.implementation === 'neutral-reader');
  if (!owner) throw new Error('Missing reader implementation');
  const identity = applicationPrivatePostgresConnectionIdentity(owner.id, applicationRuntimeSecretConnectionAlias('signing-key'));
  const secret = graph.nodes.find(node => node.kind === 'runtimeSecret');
  expect(applicationImplementationRuntimeConnections(graph, plan)).toContainEqual(expect.objectContaining({
    consumerNodeId: identity.consumerNodeId, consumerKind: 'provider', connectionEnvName: identity.environmentName,
    providerNodeId: secret?.kind === 'runtimeSecret' ? secret.database.nodeId : 'missing',
  }));
  // Writers (workflow workers) use one named connection to the same database.
  expect(applicationImplementationRuntimeConnections(graph, plan)).toContainEqual(expect.objectContaining({
    consumerNodeId: 'runtime-secret.signing-key', consumerKind: 'runtimeSecret',
    connectionEnvName: 'ARCHIMANCY_RUNTIME_SECRET_SIGNING_KEY_DATABASE_URL',
    providerNodeId: secret?.kind === 'runtimeSecret' ? secret.database.nodeId : 'missing',
  }));
});

it('gives a feed one connection to its database for the feed tables', () => {
  const application = app('feed-connection', { spec: type({}), status: type({ ready: 'boolean' }) });
  const database = Database.postgres.local();
  application.provide(TransactionalDatabase, database);
  application.profile('development', profile => profile.provide(TransactionalDatabase, database));
  const Items = feed('example.items.v1', {
    item: type({ id: 'string' }), key: item => item.id,
    poll: { async fetch() { return { items: [] }; } },
    resync: { async page() { return { items: [], done: true }; } },
    async handle() {},
  });
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing authored graph');
  const graph: ApplicationGraph = { ...authored, nodes: [...authored.nodes, Items.graphNode] };
  const connections = applicationImplementationRuntimeConnections(graph, application.implementationPlan('development'));
  const connection = connections.find(value => value.consumerNodeId === 'feed.example.items.v1');
  expect(connection).toMatchObject({ consumerKind: 'feed', connectionEnvName: 'ARCHIMANCY_FEED_DATABASE_URL', providerNodeId: 'provider.transactional-database',
    runtimeAdapter: '@archimancy/runtime-postgres' });
});

it('connects each Local job to the default database and names a profile that leaves it unbound', () => {
  const application = app('connection-jobs');
  const database = Database.postgres.local();
  const provider = application.provide(TransactionalDatabase, database);
  application.database.bind('main', { provider, schema: { items: pgTable('job_items', { id: text('id').primaryKey() }) } });
  const jobs = JobRuntime.local({ persistence: 'application-database' });
  application.job('items.count.v1', { input: type({}), output: type({ count: 'number' }) }, {}, async function countItems() { return { count: 0 }; });
  application.profile('bound', profile => {
    profile.provide(TransactionalDatabase, database);
    profile.provide(JobRuntime, jobs);
  });
  application.profile('unbound', profile => profile.provide(JobRuntime, jobs));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected the authored graph');
  const job = applicationImplementationRuntimeConnections(graph, application.implementationPlan('bound'))
    .find(connection => connection.consumerKind === 'job');
  expect(job).toMatchObject({ consumerNodeId: 'job.items.count.v1', connectionEnvName: 'ARCHIMANCY_JOB_DATABASE_URL', providerNodeId: 'provider.transactional-database' });
  expect(() => applicationImplementationRuntimeConnections(graph, application.implementationPlan('unbound')))
    .toThrow(/CONNECTION_PROVIDER_BINDING_MISSING: job job\.items\.count\.v1 uses TransactionalDatabase provider\.transactional-database, which profile unbound does not bind/u);
});

function sagaConnectionApplication(name: string) {
  const application = app(name);
  const database = Database.postgres.local();
  const provider = application.provide(TransactionalDatabase, database);
  application.database.bind('main', { provider, schema: { items: pgTable(`${name.replaceAll('-', '_')}_items`, { id: text('id').primaryKey() }) } });
  application.transaction.saga('orders.settle.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) },
    async (_input, saga) => {
      await saga.step('hold', async () => ({ id: 'hold' }), { compensate: async () => undefined });
      return { done: true };
    });
  return { application, database };
}

it('connects each Saga to the database its node names and refuses a profile that leaves it unbound', () => {
  const { application, database } = sagaConnectionApplication('connection-sagas');
  application.profile('bound', profile => profile.provide(TransactionalDatabase, database));
  application.profile('unbound', profile => profile.provide(Scheduler, Scheduler.local()));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected the authored graph');
  expect(applicationImplementationRuntimeConnections(graph, application.implementationPlan('bound')))
    .toContainEqual(expect.objectContaining({ consumerNodeId: 'saga.orders.settle.v1', consumerKind: 'saga',
      connectionEnvName: 'ARCHIMANCY_SAGA_DATABASE_URL', providerNodeId: 'provider.transactional-database' }));
  // Before: the Saga was skipped here and its worker failed later on a missing variable.
  expect(() => applicationImplementationRuntimeConnections(graph, application.implementationPlan('unbound')))
    .toThrow(/CONNECTION_PROVIDER_BINDING_MISSING: saga saga\.orders\.settle\.v1 uses TransactionalDatabase provider\.transactional-database, which profile unbound does not bind/u);
});

it('keeps a Saga\'s records in the database it names', () => {
  const application = app('connection-saga-named');
  const Ledger = TransactionalDatabase.named('ledger');
  const main = Database.postgres.local();
  const ledger = Database.postgres.local();
  application.provide(TransactionalDatabase, main);
  const ledgerBinding = application.provide(Ledger, ledger);
  application.transaction.saga('orders.settle.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) },
    { database: ledgerBinding }, async () => ({ done: true }));
  application.profile('bound', profile => {
    profile.provide(TransactionalDatabase, main);
    profile.provide(Ledger, ledger);
  });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected the authored graph');
  const saga = applicationImplementationRuntimeConnections(graph, application.implementationPlan('bound'))
    .find(connection => connection.consumerKind === 'saga');
  expect(saga?.providerNodeId).toBe('provider.transactional-database.v1alpha1.ledger');
});
