import { ApplicationHost, app, ContainerRegistry, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-query-gateway', { namespace: 'native-query-gateway-system' });
const Primary = TransactionalDatabase.named('primary');
application.profile('local', profile => {
  profile.provide(Primary, Database.postgres.local({ context: 'native-query-fixture' }));
  const events = EventLog.jetStream({ name: 'native-query-events', namespace: 'native-query-gateway-system', provision: true });
  profile.provide(EventLog.named('primary'), events);
  profile.provide(EventLog, events);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'native-query-app', namespace: 'native-query-gateway-system' }));
  profile.provide(ContainerRegistry, ContainerRegistry.local());
});
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
const records = pgTable('native_query_records', { id: text('id').primaryKey() });
const database = application.database.bind('records', { provider: application.inject(Primary), schema: { records }, migrations: { path: './query-reader-migrations' } });
const Record = application.model(records, { name: 'Record', database });
const Read = application.query('records.read.v1', {
  input: type({}), output: Record.schema.select.array(), database, reads: [Record],
  authorize: () => true, run: async ({ context }) => context.database(database).select().from(Record),
});
application.gateway('records', { queries: [Read], deployment: {
  namespace: 'native-query-gateway-system', cursorSecret: { name: 'record-cursors', key: 'key' },
} });
export const composition = application.composition;
