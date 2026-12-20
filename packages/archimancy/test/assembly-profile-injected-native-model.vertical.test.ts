import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { app, applicationGraphFor, Database, EventLog, postgres, TransactionalDatabase, trustedContext } from '../src/index.js';

it('binds a promoted Drizzle model through the exact qualified assembly-profile provider', () => {
  const application = app('native-profile-model', {
    spec: type({}),
    status: type({ ready: 'boolean' }),
  });
  const PrimaryDatabase = TransactionalDatabase.named('primary');
  application.profile('starter', profile => {
    profile.provide(PrimaryDatabase, Database.postgres({
      name: 'primary-db',
      namespace: 'native-profile-model',
      database: 'application',
    }));
    profile.provide(EventLog, EventLog.jetStream({ name: 'native-profile-events', namespace: 'native-profile-model' }));
  });
  application.profile('local', profile => {
    profile.provide(PrimaryDatabase, Database.postgres.local());
    profile.provide(EventLog, EventLog.jetStream({ name: 'native-local-events', namespace: 'native-profile-model' }));
  });
  const provider = application.inject(PrimaryDatabase);
  const records = pgTable('records', { id: text('id').primaryKey() });
  const database = application.database.bind('application', {
    provider,
    schema: { records },
    migrations: { path: './drizzle' },
  });
  const Record = application.model(records, { name: 'Record', database });

  expect(Record).toBe(records);
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored application graph.');
  const authoredModel = graph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
  if (authoredModel?.kind !== 'model' || !authoredModel.runtime) throw new Error('Expected native Record model.');
  expect(authoredModel.runtime).toMatchObject({ connectionKind: 'provider', providerNodeId: authoredModel.database.nodeId });
  expect(authoredModel.materialization.backingResources).toEqual([]);
  const selected = application.implementationPlan('starter');
  expect(selected.bindings).toEqual(expect.arrayContaining([
    expect.objectContaining({ capability: expect.objectContaining({
      interface: 'TransactionalDatabase@v1alpha1', qualifier: 'primary',
    }) }),
  ]));
  expect(application.implementationPlan('local').bindings).toEqual(expect.arrayContaining([
    expect.objectContaining({ capability: expect.objectContaining({
      interface: 'TransactionalDatabase@v1alpha1', qualifier: 'primary',
    }) }),
  ]));
  const starterGraph = applicationDeploymentGraphForImplementationPlan(graph, selected);
  const starterModel = starterGraph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
  if (starterModel?.kind !== 'model' || !starterModel.runtime) throw new Error('Expected selected starter model.');
  expect(starterModel.runtime).toMatchObject({
    database: 'application', clusterName: 'primary-db', secretName: 'primary-db-app',
    providerNodeId: authoredModel.database.nodeId,
  });
  expect(starterModel.materialization.backingResources).toEqual([
    expect.objectContaining({ kind: 'Cluster', name: 'primary-db', namespace: 'native-profile-model' }),
  ]);
  expect(starterModel.native?.artifact.database).toBe('application');
  const requirement = starterGraph.providerRequirements.find(entry => entry.consumer.nodeId === starterModel.id
    && entry.purpose === 'transactionalDatabase');
  const binding = starterGraph.providerBindings.find(entry => entry.requirement === requirement?.id);
  expect(binding).toMatchObject({
    provider: { nodeId: authoredModel.database.nodeId },
    generatedResources: [expect.objectContaining({ kind: 'Cluster', name: 'primary-db' })],
    runtime: { secretRefs: [expect.objectContaining({ kind: 'Secret', name: 'primary-db-app' })] },
  });
  const localGraph = applicationDeploymentGraphForImplementationPlan(graph, application.implementationPlan('local'));
  const localModel = localGraph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
  if (localModel?.kind !== 'model' || !localModel.runtime) throw new Error('Expected selected local model.');
  expect(localModel.runtime).toMatchObject({
    database: 'archimancy', connectionKind: 'provider', providerNodeId: authoredModel.database.nodeId,
  });
  expect(localModel.runtime).not.toHaveProperty('secretName');
  expect(localModel.materialization.backingResources).toEqual([]);
});

it('keeps two managed PostgreSQL profiles deferred until the exact plan is selected', () => {
  const application = app('managed-profile-model', {
    spec: type({}), status: type({ ready: 'boolean' }),
  });
  const Primary = TransactionalDatabase.named('primary');
  application.profile('starter', profile => {
    profile.provide(Primary, Database.postgres({
      clusterName: 'starter-db', namespace: 'managed-profile-model', database: 'starter_data',
    }));
    profile.provide(EventLog, EventLog.jetStream({ name: 'starter-events', namespace: 'managed-profile-model' }));
  });
  application.profile('dedicated', profile => {
    profile.provide(Primary, Database.postgres({
      clusterName: 'dedicated-db', namespace: 'managed-profile-model', database: 'dedicated_data',
    }));
    profile.provide(EventLog, EventLog.jetStream({ name: 'dedicated-events', namespace: 'managed-profile-model' }));
  });
  const rows = pgTable('managed_rows', { id: text('id').primaryKey() });
  const database = application.database.bind('application', {
    provider: application.inject(Primary), schema: { rows }, migrations: { path: './drizzle' },
  });
  expect(application.model(rows, { name: 'Row', database })).toBe(rows);
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  const authored = graph.nodes.find(node => node.kind === 'model' && node.name === 'Row');
  if (authored?.kind !== 'model' || !authored.runtime) throw new Error('Expected authored native model.');
  expect(authored.runtime).toMatchObject({ connectionKind: 'provider', providerNodeId: authored.database.nodeId });
  expect(authored.materialization.backingResources).toEqual([]);
  const dedicated = applicationDeploymentGraphForImplementationPlan(graph, application.implementationPlan('dedicated'));
  const selected = dedicated.nodes.find(node => node.kind === 'model' && node.name === 'Row');
  if (selected?.kind !== 'model' || !selected.runtime) throw new Error('Expected selected native model.');
  expect(selected.runtime).toMatchObject({
    database: 'dedicated_data', clusterName: 'dedicated-db', secretName: 'dedicated-db-app',
  });
  expect(selected.materialization.backingResources).toEqual([
    expect.objectContaining({ kind: 'Cluster', name: 'dedicated-db' }),
  ]);
});

it('rejects a model-command profile that would otherwise provision the historical NATS default', () => {
  const application = app('implicit-model-events');
  const Primary = TransactionalDatabase.named('primary');
  application.profile('starter', profile => profile.provide(Primary, Database.postgres({
    clusterName: 'primary-db', namespace: 'implicit-model-events', database: 'application',
  })));
  const records = pgTable('implicit_records', { id: text('id').primaryKey() });
  const database = application.database.bind('application', {
    provider: application.inject(Primary), schema: { records }, migrations: { path: './drizzle' },
  });
  application.model(records, { name: 'Record', database });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  expect(graph.providerRequirements.some(requirement => requirement.purpose === 'eventLog')).toBe(true);
  expect(() => applicationDeploymentGraphForImplementationPlan(graph, application.implementationPlan('starter')))
    .toThrow(/CONNECTION_PROVIDER_BINDING_MISSING.*explicit EventLog binding/u);
});

it('accepts an unconditionally provided EventLog alongside a selected model database', () => {
  const application = app('provided-model-events');
  const Primary = TransactionalDatabase.named('primary');
  application.provide(EventLog, EventLog.jetStream({ name: 'provided-events', namespace: 'provided-model-events' }));
  application.profile('starter', profile => profile.provide(Primary, Database.postgres({
    clusterName: 'primary-db', namespace: 'provided-model-events', database: 'application',
  })));
  const records = pgTable('provided_records', { id: text('id').primaryKey() });
  const database = application.database.bind('application', {
    provider: application.inject(Primary), schema: { records }, migrations: { path: './drizzle' },
  });
  application.model(records, { name: 'Record', database });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  expect(graph.nodes.find(node => node.kind === 'provider' && node.interface === 'EventLog'))
    .toMatchObject({ config: { bindingKind: 'provided' } });
  expect(() => applicationDeploymentGraphForImplementationPlan(graph, application.implementationPlan('starter')))
    .not.toThrow();
});

it('rejects incompatible trusted-context policies across selected database profiles', () => {
  const application = app('profile-access-policy');
  const Primary = TransactionalDatabase.named('primary');
  const organization = trustedContext('organization', { schema: type('string') });
  const workspace = trustedContext('workspace', { schema: type('string') });
  application.profile('starter', profile => profile.provide(Primary, Database.postgres.local({
    access: postgres.rls({ context: organization, column: 'scope' }),
  })));
  application.profile('dedicated', profile => profile.provide(Primary, Database.postgres.local({
    access: postgres.rls({ context: workspace, column: 'scope' }),
  })));
  const records = pgTable('access_records', { id: text('id').primaryKey() });
  expect(() => application.database.bind('application', {
    provider: application.inject(Primary), schema: { records },
  })).toThrow(/incompatible trusted-context\/RLS access across assembly profiles/);
});
