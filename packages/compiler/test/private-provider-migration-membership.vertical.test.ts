import { app, applicationGraphFor, Database, defineApplicationCapabilityImplementation, defineApplicationProvider,
  defineApplicationProviderRuntime, TransactionalDatabase } from '@archimancy/archimancy';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { applicationMigrationPrerequisites } from '../src/pipeline/application-artifacts.js';

function isFixture(value: unknown): value is { readonly kind: 'fixture' } {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'fixture');
}

function fixture(options: { readonly runtimeSecret?: boolean; readonly saga?: boolean } = {}) {
  const application = app('private-migration-membership');
  const Primary = TransactionalDatabase.named('primary');
  const Other = TransactionalDatabase.named('other');
  const Provider = defineApplicationProvider<{ readonly kind: 'fixture' }>({
    interface: 'PrivateMigrationFixture', version: 'v1',
    accepts: isFixture,
  }).named('primary');
  const runtime = defineApplicationProviderRuntime(Provider, {
    implementation: 'fixture', postgres: { primary: Primary },
    validate: isFixture,
    construct: async (): Promise<{ readonly kind: 'fixture' }> => ({ kind: 'fixture' }),
  });
  const implementation = defineApplicationCapabilityImplementation(Provider, {
    provider: { package: '@example/private-migration', export: 'create', version: '1.0.0' },
    configuration: { kind: 'fixture' }, runtimeAdapter: '@example/private-migration/runtime',
    readiness: 'fixture.ready.v1', lifecycle: 'external', migration: 'fixture.migration.v1',
    maturity: 'experimental', value: runtime,
  });
  application.profile('local', profile => {
    profile.provide(Primary, Database.postgres.local({ context: 'primary-fixture' }));
    profile.provide(Other, Database.postgres.local({ context: 'other-fixture' }));
    profile.provide(Provider, implementation);
  });
  application.inject(Provider);
  const authorities: readonly (readonly [string, typeof Primary | typeof Other])[] = [['Primary', Primary], ['Other', Other]];
  const databases = new Map<string, ReturnType<typeof application.database.bind>>();
  for (const [name, token] of authorities) {
    const records = pgTable(name.toLowerCase(), { id: text('id').primaryKey() });
    const database = application.database.bind(name.toLowerCase(), { provider: application.inject(token), schema: { records } });
    databases.set(name, database);
    application.model(records, { name, database });
    // A runtime secret in the primary database, read by the private provider runtime.
    if (options.runtimeSecret && name === 'Primary') application.runtimeSecret('signing-key', { value: type({ key: 'string' }), readers: [runtime], database });
  }
  const other = databases.get('Other');
  if (options.saga && other) {
    application.transaction.saga('records.settle.v1', { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      { database: other }, async () => ({ ok: true }));
  }
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing public authored graph.');
  const plan = application.implementationPlan('local');
  const connection = applicationImplementationRuntimeConnections(graph, plan).find(value => value.consumerKind === 'provider');
  if (!connection) throw new Error('Missing selected private database consumer.');
  const deployment = { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'worker', namespace: 'fixture' }, spec: {} };
  const migrations = graph.nodes.filter(node => node.kind === 'model').map(model => ({
    name: `${model.name.toLowerCase()}-migration`, databaseConsumerNodeIds: [model.id],
    resources: [{ apiVersion: 'batch/v1', kind: 'Job', metadata: { name: `${model.name.toLowerCase()}-migration`, namespace: 'fixture' }, spec: {} }],
  }));
  const workloads = [{ name: 'worker', databaseConsumerNodeIds: [connection.consumerNodeId], resources: [deployment] }];
  return { graph, plan, connection, migrations, workloads, resources: [deployment, ...migrations.flatMap(migration => migration.resources)] };
}

it.each(['kubernetes', 'native'])('maps a real selected private PostgreSQL consumer to only its physical authority migrations in %s mode', mode => {
  const input = fixture();
  if (mode === 'native') input.migrations = input.migrations.map(migration => ({ ...migration, resources: [] }));
  expect(input.graph.nodes.some(node => node.id === input.connection.consumerNodeId)).toBe(false);
  const prerequisites = applicationMigrationPrerequisites(input);
  expect(prerequisites.get('apps/v1\u0000Deployment\u0000fixture\u0000worker')).toEqual(mode === 'native' ? [] : ['primary-migration']);
  expect(() => applicationMigrationPrerequisites({ ...input, migrations: input.migrations.filter(migration => migration.name !== 'primary-migration') }))
    .toThrow('no emitted migration coverage');
});

it('does not admit fabricated private IDs, omitted selection or ordinary provider nodes as database consumers', () => {
  const input = fixture();
  const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'PrivateMigrationFixture');
  if (!provider) throw new Error('Missing selected provider node.');
  const workload = input.workloads[0];
  if (!workload) throw new Error('Missing generated workload.');
  for (const id of [`private-postgres:${'0'.repeat(64)}`, provider.id]) {
    expect(() => applicationMigrationPrerequisites({ ...input,
      workloads: [{ ...workload, databaseConsumerNodeIds: [id] }],
    })).toThrow('foreign database consumer');
  }
  const { plan: _plan, ...withoutPlan } = input;
  expect(() => applicationMigrationPrerequisites(withoutPlan)).toThrow('foreign database consumer');
  expect(() => applicationMigrationPrerequisites({ ...input,
    workloads: [{ ...workload, databaseConsumerNodeIds: [input.connection.consumerNodeId, input.connection.consumerNodeId] }],
  })).toThrow('duplicated');
});

it('maps a runtime secret writer and its reader slot to the migrations of the secret database only', () => {
  const input = fixture({ runtimeSecret: true });
  const secret = input.graph.nodes.find(node => node.kind === 'runtimeSecret');
  if (!secret) throw new Error('Missing runtime secret node.');
  const reader = applicationImplementationRuntimeConnections(input.graph, input.plan)
    .filter(connection => connection.consumerKind === 'provider').map(connection => connection.consumerNodeId);
  const writer = { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'writer', namespace: 'fixture' }, spec: {} };
  const prerequisites = applicationMigrationPrerequisites({ ...input,
    // A workflow worker that stores the secret consumes the secret node itself.
    workloads: [...input.workloads.map(workload => ({ ...workload, databaseConsumerNodeIds: reader })),
      { name: 'writer', databaseConsumerNodeIds: [secret.id], resources: [writer] }],
    resources: [...input.resources, writer] });
  expect(prerequisites.get('apps/v1\u0000Deployment\u0000fixture\u0000writer')).toEqual(['primary-migration']);
  expect(prerequisites.get('apps/v1\u0000Deployment\u0000fixture\u0000worker')).toEqual(['primary-migration']);
});

it('starts a Saga worker after the migration of the database its Saga records live in', () => {
  const input = fixture({ saga: true });
  const saga = input.graph.nodes.find(node => node.kind === 'saga');
  if (!saga) throw new Error('Missing Saga node.');
  const worker = { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'saga-worker', namespace: 'fixture' }, spec: {} };
  const prerequisites = applicationMigrationPrerequisites({ ...input,
    workloads: [...input.workloads, { name: 'saga-worker', databaseConsumerNodeIds: [saga.id], resources: [worker] }],
    resources: [...input.resources, worker] });
  // Before: the Saga worker waited for no migration, and its table came from the worker itself.
  expect(prerequisites.get('apps/v1\u0000Deployment\u0000fixture\u0000saga-worker')).toEqual(['other-migration']);
});

it('names the workload when two generated workloads share one name', () => {
  const input = fixture();
  const workload = input.workloads[0];
  if (!workload) throw new Error('Missing generated workload.');
  expect(() => applicationMigrationPrerequisites({ ...input, workloads: [workload, { ...workload, databaseConsumerNodeIds: [] }] }))
    .toThrow('Migration workload artifact names are ambiguous: two generated workloads are named "worker".');
});
