import { app, ApplicationHost, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

// A query whose database binding names a provider declared in this same file.
const application = app('declared-provider-query', { namespace: 'declared-provider-system' });
const database = Database.postgres.local({ context: 'declared-provider-fixture' });
const provider = application.provide(TransactionalDatabase, database);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, database);
  const events = EventLog.jetStream({ name: 'declared-provider-events', namespace: 'declared-provider-system', provision: true });
  profile.provide(EventLog, events);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'declared-provider-app', namespace: 'declared-provider-system' }));
});
const records = pgTable('declared_provider_records', { id: text('id').primaryKey() });
const relational = application.database.bind('records', { provider, schema: { records }, migrations: { path: './query-reader-migrations' } });
const Record = application.model(records, { name: 'Record', database: relational });
const Read = application.query('records.read.v1', {
  input: type({}), output: Record.schema.select.array(), database: relational, reads: [Record],
  authorize: () => true, run: async ({ context }) => context.database(relational).select().from(Record),
});
application.gateway('records', { queries: [Read], deployment: {
  namespace: 'declared-provider-system', cursorSecret: { name: 'record-cursors', key: 'key' },
} });
export const composition = application.composition;
