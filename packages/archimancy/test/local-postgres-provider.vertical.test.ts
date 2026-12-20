import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { applicationModelNodeStructureDiagnostics } from '../../core/src/application-graph-node-validation.js';
import { createApplicationAssemblyProfileCatalog } from '../src/application-assembly-profiles.js';
import { applicationCapabilityImplementationMetadata } from '../src/application-capability-implementation.js';
import { app, applicationGraphFor, config, Database, secret, TransactionalDatabase } from '../src/index.js';

describe('native local PostgreSQL authoring', () => {
  it('keeps the no-argument declaration unresolved and separate from CNPG', () => {
    const provider = Database.postgres.local();
    expect(provider.kind).toBe('local-postgres');
    const metadata = applicationCapabilityImplementationMetadata(provider);
    expect(metadata).toMatchObject({
      provider: { package: '@archimancy/archimancy', export: 'Database.postgres.local', version: '0.1.0' },
      configuration: { kind: 'local-postgres', retention: 'retain' },
      deploymentContributor: '@archimancy/deployment-alchemy/providers/local-postgres',
      lifecycle: 'retained', maturity: 'experimental', evidence: [],
    });
    expect(metadata?.deploymentFamily).toBeUndefined();
    expect(Database.postgres().kind).toBe('postgres');
    expect(applicationCapabilityImplementationMetadata(Database.postgres())?.provider.export).toBe('Database.postgres');
  });

  it('retains configuration provenance and shares one implementation between capabilities', () => {
    const provider = Database.postgres.local({
      context: config.env('LOCAL_POSTGRES_CONTEXT'), image: config.env('LOCAL_POSTGRES_IMAGE'),
      maxConnections: config.env.integer('LOCAL_POSTGRES_CAPACITY', { default: 240 }),
      administratorCredential: secret.env('LOCAL_POSTGRES_ADMIN'),
      runtimeCredential: secret.env('LOCAL_POSTGRES_RUNTIME'),
    });
    const catalog = createApplicationAssemblyProfileCatalog('local-example');
    const plan = catalog.profile('development', profile => {
      profile.provide(TransactionalDatabase, provider);
      profile.provide(TransactionalDatabase.named('secondary'), provider);
    }).plan();
    expect(plan.implementations).toHaveLength(1);
    expect(plan.bindings).toHaveLength(2);
    expect(plan.implementations[0]?.configurationSources).toHaveLength(5);
    expect(plan.implementations[0]?.configuration).toMatchObject({
      administratorCredential: { kind: 'secret', reference: 'LOCAL_POSTGRES_ADMIN' },
      maxConnections: { kind: 'config', default: 240 },
    });
  });

  it('rejects physical resource overrides, plaintext credentials and invalid sizing without echoing values', () => {
    for (const options of [
      { image: 'postgres:latest' }, { context: '' }, { maxConnections: 0 },
      { maxConnections: Number.POSITIVE_INFINITY }, { administratorCredential: 'private-value' },
      { provision: false }, { credentialFile: '/private/value' },
      { physical: { port: 0, containerName: 'owned', volumeName: 'owned-data' } },
      { physical: { port: 23400, containerName: 'same', volumeName: 'same' } },
      { physical: { port: 23400, containerName: '../foreign', volumeName: 'owned-data' } },
      { physical: { port: 23400, containerName: 'owned', volumeName: 'owned-data', credentialFile: '/private/value' } },
    ]) {
      expect(() => Reflect.apply(Database.postgres.local, undefined, [options])).toThrow(/Database.postgres.local|PostgreSQL maxConnections/);
      try { Reflect.apply(Database.postgres.local, undefined, [options]); }
      catch (error) { expect(String(error)).not.toContain('private-value'); }
    }
  });

  it('freezes a concrete physical identity into the selected implementation without credentials', () => {
    const physical = { port: 23451, containerName: 'selected-db', volumeName: 'selected-db-data' };
    const provider = Database.postgres.local({ context: 'selected', physical });
    physical.port = 23452;
    const catalog = createApplicationAssemblyProfileCatalog('selected-physical');
    const plan = catalog.profile('local', profile => profile.provide(TransactionalDatabase, provider)).plan();
    expect(plan.implementations[0]?.configuration).toMatchObject({ physical: {
      port: 23451, containerName: 'selected-db', volumeName: 'selected-db-data',
    } });
    expect(Object.isFrozen(provider.physical)).toBe(true);
  });

  it('projects both authored concrete bindings into the public selected graph without private artifacts', async () => {
    const application = app('two-declared-postgres');
    const left = Database.postgres.local({ context: 'first', physical: {
      port: 23451, containerName: 'first-postgres', volumeName: 'first-data',
    } });
    const right = Database.postgres.local({ context: 'second', physical: {
      port: 23452, containerName: 'second-postgres', volumeName: 'second-data',
    } });
    application.provide(TransactionalDatabase.named('first'), left);
    application.provide(TransactionalDatabase.named('second'), right);
    application.profile('local', profile => {
      profile.provide(TransactionalDatabase.named('first'), left);
      profile.provide(TransactionalDatabase.named('second'), right);
    });
    const graph = applicationGraphFor(application.composition);
    const native = graph?.nodes.filter((node): node is Extract<typeof node, { kind: 'provider' }> =>
      node.kind === 'provider' && node.implementation === 'local-postgres');
    expect(native).toHaveLength(2);
    expect(native?.map(node => node.config?.transactionalDatabase)).toEqual(expect.arrayContaining([
      expect.objectContaining({ physical: { port: 23451, containerName: 'first-postgres', volumeName: 'first-data' } }),
      expect.objectContaining({ physical: { port: 23452, containerName: 'second-postgres', volumeName: 'second-data' } }),
    ]));
    expect(JSON.stringify(native)).not.toContain('credentialFile');
  });
});

it('authors native and document models with distinct provider authority and no invented Kubernetes resources', async () => {
  const application = app('local-models', { spec: type({}), status: type({ ready: 'boolean' }) });
  const primary = application.provide(TransactionalDatabase.named('primary'), Database.postgres.local());
  const audit = application.provide(TransactionalDatabase.named('audit'), Database.postgres.local());
  const records = pgTable('local_records', { id: text('id').primaryKey() });
  const database = application.database.bind('records', { provider: primary, schema: { records } });
  application.model(records, { name: 'LocalRecord', database });
  application.model('AuditRecord', { spec: type({ id: 'string' }), database: audit });
  const graph = applicationGraphFor(application.composition);
  const models = graph?.nodes.filter(node => node.kind === 'model');
  expect(models).toHaveLength(2);
  expect(new Set(models?.map(model => model.runtime?.providerNodeId)).size).toBe(2);
  for (const model of models ?? []) {
    expect(model.runtime).toMatchObject({ connectionKind: 'provider', providerNodeId: model.database.nodeId, database: 'archimancy' });
    expect(model.runtime).not.toHaveProperty('secretName');
    expect(model.runtime).not.toHaveProperty('clusterName');
    expect(model.materialization.backingResources).toEqual([]);
    if (!graph || model.runtime?.connectionKind !== 'provider') throw new Error('Missing provider runtime');
    expect(applicationModelNodeStructureDiagnostics(model, graph)).toEqual([]);
    const mismatched = { ...model, runtime: { ...model.runtime, providerNodeId: 'provider.unrelated' } };
    expect(applicationModelNodeStructureDiagnostics(mismatched, graph).some(diagnostic => diagnostic.message.includes('declared database provider'))).toBe(true);

  }
});

it('captures source references so later caller mutation cannot change the planned implementation', () => {
  const context = { ...config.env('LOCAL_CONTEXT') };
  const provider = Database.postgres.local({ context });
  const before = applicationCapabilityImplementationMetadata(provider);
  context.reference = 'CHANGED_CONTEXT';
  expect(applicationCapabilityImplementationMetadata(provider)).toEqual(before);
  expect(Object.isFrozen(provider.context)).toBe(true);
});
