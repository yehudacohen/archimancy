import { app, IdentityProvider } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-query-get', { namespace: 'native-query-get' });
// Compiler fixture only: real session qualification belongs to the starter campaign.
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter', application: 'native-query-get', subject: 'reader',
  catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
}));
const entries = pgTable('entries', { id: text('id').primaryKey(), revision: text('revision').notNull() });
const database = application.database.postgres('entries', { schema: { entries }, migrations: { path: './native-query-get-migrations' } });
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
