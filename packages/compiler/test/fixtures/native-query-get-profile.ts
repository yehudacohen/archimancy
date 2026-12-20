import { app, IdentityProvider, ApplicationHost, Database, EventLog, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-query-get', { namespace: 'native-query-get' });
const EntriesDatabase = TransactionalDatabase.named('entries');
// Compiler fixture only: real session qualification belongs to the starter campaign.
application.profile('local', profile => {
  profile.provide(EntriesDatabase, Database.postgres({ clusterName: 'profile-db', namespace: 'native-query-get', database: 'application' }));
  profile.provide(IdentityProvider, IdentityProvider.from(async function profileAuthentication() {
    throw new Error('profile-authentication-boundary');
  }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'profile-web' }));
  profile.provide(EventLog, EventLog.jetStream({ name: 'profile-events', namespace: 'native-query-get' }));
});
const entries = pgTable('entries', { id: text('id').primaryKey(), revision: text('revision').notNull() });
const database = application.database.bind('entries', { provider: application.inject(EntriesDatabase), schema: { entries }, migrations: { path: './native-query-get-migrations' } });
const Entry = application.model(entries, { name: 'Entry', database });
const EntryById = Entry.query({
  input: type({ id: 'string' }), output: Entry.schema.select.array(), database,
  authorize: ({ principal }) => principal.kind !== 'anonymous' && principal.identity.subject === 'reader',
  budgets: { maxRows: 1 },
}, function entryById(input, context) {
  return context.select(Entry).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc());
});
export const ReadEntry = application.http('entries').get('read', '/entries', EntryById);
export const readApplication = application.composition;
