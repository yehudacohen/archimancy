// Neutral LIVE-gate source template, not a production identity implementation.
// Merely importing constructs declarations, never compiler or provider effects.
// A future claimed driver must replace the labelled physical inputs, copy the
// maintained query-reader migrations, and use the real API-owned lifecycle.
import { ApplicationHost, app, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-m2-query', { namespace: 'native-m2-query-system' });
export const authenticateM2Fixture = async (request: Request) => {
  if (request.headers.get('x-native-test-identity') !== 'neutral-user') return undefined;
  const evidence: NonNullable<Awaited<ReturnType<Parameters<typeof IdentityProvider.fromEvidence>[0]>>> = {
    kind: 'provider-identity-evidence', principal: { id: 'neutral-user', kind: 'human', authenticationMethod: 'fixture-header',
      audience: ['native-m2-query'], identity: { id: 'fixture:neutral-user', kind: 'human', issuer: 'neutral-m2-fixture', subject: 'neutral-user' } },
    trustedContext: { workspace: 'neutral-workspace' },
  };
  return evidence;
};
const identity = IdentityProvider.fromEvidence(authenticateM2Fixture, {
  authenticateOptional: async (request: Request): Promise<import('@archimancy/archimancy').ApplicationOptionalIdentityResult> => {
    if (request.headers.get('x-native-test-identity') !== 'neutral-user') return { state: 'absent' };
    return { state: 'authenticated', admission: { kind: 'provider-identity-evidence', principal: {
      id: 'neutral-user', kind: 'human', authenticationMethod: 'fixture-header', audience: ['native-m2-query'],
      identity: { id: 'fixture:neutral-user', kind: 'human', issuer: 'neutral-m2-fixture', subject: 'neutral-user' } },
      trustedContext: { workspace: 'neutral-workspace' } } };
  }, handle: async () => new Response(null, { status: 404 }), ready: async () => undefined,
});
application.provide(IdentityProvider, identity);
const primary = Database.postgres.local({ context: 'inert-m2-daemon', image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 25493, containerName: 'neutral-m2-postgres', volumeName: 'neutral-m2-data' } });
const provider = application.provide(TransactionalDatabase, primary);
const events = EventLog.jetStream({ name: 'neutral-m2-events', namespace: 'native-m2-query-system', storageSize: '1Gi', stream: 'NEUTRAL_M2_EVENTS' });
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary); profile.provide(IdentityProvider, identity);
  profile.provide(EventLog, events); profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-m2-host' }));
});
const records = pgTable('native_query_records', { id: text('id').primaryKey() });
const database = application.database.bind('records', { provider, schema: { records }, migrations: { path: './query-reader-migrations' } });
const Record = application.model(records, { name: 'Record', database });
const Alpha = application.query('records.alpha.v1', { input: type({}), output: Record.schema.select.array(), database, reads: [Record],
  authorize: ({ principal }) => principal.identity?.subject === 'neutral-user', run: async () => [{ id: 'alpha-initial' }],
}).public();
const Beta = application.query('records.beta.v1', { input: type({}), output: Record.schema.select.array(), database, reads: [Record],
  authorize: ({ principal }) => principal.identity?.subject === 'neutral-user', run: async () => [{ id: 'beta-unchanged' }],
}).public();
// Test-only public query gateways; every read still requires the selected
// fixture identity and the query's subject authorizer. No anonymous allowance.
// No gateway-specific authenticate callback: exercise the selected identity
// branch and framework evidence admission instead of injecting an admission.
application.gateway('alpha', { queries: [Alpha], visibility: 'public', basePath: '/__archimancy/v1/queries', deployment: {
  namespace: 'native-m2-query-system', cursorSecret: { name: 'neutral-alpha-cursors', key: 'key' },
} });
application.gateway('beta', { queries: [Beta], visibility: 'public', basePath: '/__archimancy/v1/queries', deployment: {
  namespace: 'native-m2-query-system', cursorSecret: { name: 'neutral-beta-cursors', key: 'key' },
} });
export const composition = application.composition;
