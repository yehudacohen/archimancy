import { app } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('http-query-profile');
const entries = pgTable('entries', { id: text('id').primaryKey(), revision: text('revision').notNull() });
const database = application.database.postgres('entries', { schema: { entries }, migrations: { path: './native-query-get-migrations' } });
const Entry = application.model(entries, { name: 'Entry', database });
export const EntryById = Entry.query({
  input: type({ id: 'string' }), output: Entry.schema.select.array(), database,
  authorize: ({ principal }) => principal.kind !== 'anonymous' && principal.identity.subject === 'reader', budgets: { maxRows: 1 },
}, function entryById(input, context) {
  return context.select(Entry).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc());
});
export const http = application.http('entries');
export const ReadEntry = http.post('read', '/entries/read', {
  input: type({ id: 'string' }), output: type({ found: 'boolean' }),
}, async ({ input }) => ({ found: (await EntryById(input)).length > 0 })).public();
// A module can expose its authored composition before deployment placement exists.
export const baseComposition = application.composition;
