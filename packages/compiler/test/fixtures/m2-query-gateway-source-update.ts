import { ApplicationHost, app, ContainerRegistry, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-query-gateway', { namespace: 'native-query-gateway-system' });
const Primary = TransactionalDatabase.named('primary');
// Complete supported callback leaf; every authentication/HTTP entry denies.
const identity = IdentityProvider.from(async () => undefined, {
  authenticateOptional: async () => { throw new Error('Neutral fixture denies optional authentication'); }, ready: async () => undefined,
  handle: async () => { throw new Error('Neutral fixture denies identity HTTP requests'); },
});
application.profile('local', profile => {
  profile.provide(IdentityProvider, identity);
  profile.provide(Primary, Database.postgres.local({ context: 'native-query-fixture' }));
  const events = EventLog.jetStream({ name: 'native-query-events', namespace: 'native-query-gateway-system', provision: true });
  profile.provide(EventLog.named('primary'), events);
  profile.provide(EventLog, events);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'native-query-app', namespace: 'native-query-gateway-system' }));
  profile.provide(ContainerRegistry, ContainerRegistry.local());
});
application.provide(IdentityProvider, identity);
const records = pgTable('native_query_records', { id: text('id').primaryKey() });
const database = application.database.bind('records', { provider: application.inject(Primary), schema: { records }, migrations: { path: './query-reader-migrations' } });
const Record = application.model(records, { name: 'Record', database });
// Compiler-only neutral declarations: no database/container effect is executed.
// EventLog is an owned declaration with fictional allocations in the lowering
// fixture; no provider effect runs. Both gateways deny authentication.
// These bytes qualify producer plumbing, never public-query authorization.
const Alpha = application.query('records.alpha.v1', {
  input: type({}), output: Record.schema.select.array(), database, reads: [Record],
  authorize: () => true, run: async () => [{ id: 'alpha-initial' }],
}).public();
const Beta = application.query('records.beta.v1', {
  input: type({}), output: Record.schema.select.array(), database, reads: [Record],
  authorize: () => true, run: async () => [{ id: 'beta-unchanged' }],
}).public();
application.gateway('alpha', { queries: [Alpha], visibility: 'internal', deployment: {
  namespace: 'native-query-gateway-system', cursorSecret: { name: 'alpha-cursors', key: 'key' },
  authenticate: async () => { throw new Error('Neutral placement fixture denies authentication'); },
} });
application.gateway('beta', { queries: [Beta], visibility: 'internal', deployment: {
  namespace: 'native-query-gateway-system', cursorSecret: { name: 'beta-cursors', key: 'key' },
  authenticate: async () => { throw new Error('Neutral placement fixture denies authentication'); },
} });
export const composition = application.composition;
