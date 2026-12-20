import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { applicationFetchGatewayIdentityAuthorityDatabaseConsumers, applicationFetchGatewayIdentityAuthorityDatabaseEnvironment } from '../src/application-identity-evidence.js';
import { applicationTransactionalAuthorityModel } from '../src/application-runtime-authority-dependencies.js';

it('retains evidence metadata and rejects a host without canonical authority', async () => {
  const application = app('identity-evidence', { namespace: 'identity-evidence' });
  const provider = IdentityProvider.fromEvidence(async () => ({
    kind: 'provider-identity-evidence',
    principal: {
      id: 'person', kind: 'human', authenticationMethod: 'verified-session',
      identity: { id: 'person', issuer: 'provider', subject: 'person', kind: 'human' },
      audience: ['identity-evidence'],
    },
    trustedContext: { ownerId: 'owner' },
  }));
  application.provide(IdentityProvider, provider);
  const evidence = await provider.authenticate(new Request('http://localhost/'));
  if (!evidence) throw new Error('Expected provider identity evidence.');
  expect(evidence.kind).toBe('provider-identity-evidence');
  expect(evidence.principal).not.toHaveProperty('authorityRevision');
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected graph');
  expect(graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider'))
    .toMatchObject({ config: { identity: { authenticationMode: 'provider-evidence' } } });
  expect(() => generatedApplicationFetchGatewayModules(graph)).toThrow('requires canonical application authority');
  // A schedule-only module does not execute identity callbacks.
  expect(generatedApplicationFetchGatewayModules(graph, { surface: 'schedules' })).toBeUndefined();
  for (const name of ['first', 'second']) {
    const rows = pgTable(name, { id: text('id').primaryKey() });
    const database = application.database.postgres(name, { schema: { rows }, migrations: { path: './migrations' } });
    application.model(rows, { name, database });
  }
  const ambiguous = applicationGraphFor(application.composition);
  if (!ambiguous) throw new Error('Expected graph');
  expect(() => generatedApplicationFetchGatewayModules(ambiguous)).toThrow('authority database environments; exactly one is required');
});


it('retains the exact model selected for host authority alongside its environment', () => {
  const application = app('host-database-membership');
  const rows = pgTable('authority_rows', { id: text('id').primaryKey() });
  const database = application.database.postgres('authority', { schema: { rows } });
  application.model(rows, { name: 'Authority', database });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  const model = graph.nodes.find(node => node.kind === 'model');
  if (model?.kind !== 'model' || !model.runtime) throw new Error('Missing model');
  expect(applicationFetchGatewayIdentityAuthorityDatabaseConsumers(graph)).toEqual([model.id]);
  expect(applicationFetchGatewayIdentityAuthorityDatabaseEnvironment(graph)).toBe(model.runtime.connectionEnvName);
});

it('selects no host authority while the identity database has no model consumers', () => {
  const application = app('identity-database-without-models');
  application.provide(IdentityProvider, IdentityProvider.fromEvidence(async () => undefined));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing graph');
  const withDatabase = {
    ...graph,
    nodes: graph.nodes.map(node => node.kind === 'provider' && node.interface === 'IdentityProvider'
      ? { ...node, config: { ...node.config, identityRuntime: { databaseProvider: { interface: 'TransactionalDatabase', nodeId: 'provider.database.unused' } } } }
      : node),
  };
  expect(applicationFetchGatewayIdentityAuthorityDatabaseEnvironment(withDatabase)).toBeUndefined();
  expect(applicationFetchGatewayIdentityAuthorityDatabaseConsumers(withDatabase)).toEqual([]);
  expect(applicationTransactionalAuthorityModel(withDatabase)).toBeUndefined();
  // Evidence-based identity still needs canonical authority.
  expect(() => generatedApplicationFetchGatewayModules(withDatabase)).toThrow('requires canonical application authority');
});
