import { app, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('multi-authority-migration', { namespace: 'multi-authority-system' });
const Primary = TransactionalDatabase.named('primary');
const Rights = TransactionalDatabase.named('rights');
// Explicit gateways consume one application identity at authoring time.
application.provide(IdentityProvider, IdentityProvider.from(async function authenticate() {
  throw new Error('compile-only-authentication-boundary');
}));
application.profile('starter', profile => {
  profile.provide(Primary, Database.postgres({ clusterName: 'primary-db', namespace: 'multi-authority-system', database: 'primary' }));
  profile.provide(Rights, Database.postgres({ clusterName: 'rights-db', namespace: 'multi-authority-system', database: 'rights' }));
  profile.provide(EventLog, EventLog.jetStream({ name: 'multi-authority-events', namespace: 'multi-authority-system' }));
});
const entries = pgTable('entries', { id: text('id').primaryKey(), revision: text('revision').notNull() });
const rightsEntries = pgTable('rights_entries', { id: text('id').primaryKey(), revision: text('revision').notNull() });
const primary = application.database.bind('primary', {
  provider: application.inject(Primary), schema: { entries }, migrations: { path: './native-query-get-migrations' },
});
const rights = application.database.bind('rights', {
  provider: application.inject(Rights), schema: { rightsEntries }, migrations: { path: './multi-authority-rights-migrations' },
});
const PrimaryEntry = application.model(entries, { name: 'PrimaryEntry', database: primary });
const RightsEntry = application.model(rightsEntries, { name: 'RightsEntry', database: rights });
const PrimaryById = PrimaryEntry.query({ input: type({ id: 'string' }), output: PrimaryEntry.schema.select.array(), database: primary,
  authorize: ({ principal }) => principal.kind !== 'anonymous', budgets: { maxRows: 1 },
}, function primaryById(input, context) {
  return context.select(PrimaryEntry).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc());
});
const RightsById = RightsEntry.query({ input: type({ id: 'string' }), output: RightsEntry.schema.select.array(), database: rights,
  authorize: ({ principal }) => principal.kind !== 'anonymous', budgets: { maxRows: 1 },
}, function rightsById(input, context) {
  return context.select(RightsEntry).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc());
});
application.gateway('primary', { queries: [PrimaryById], deployment: { namespace: 'multi-authority-system',
  cursorSecret: { name: 'primary-cursor', namespace: 'multi-authority-system', key: 'secret' } } });
application.gateway('rights', { queries: [RightsById], deployment: { namespace: 'multi-authority-system',
  cursorSecret: { name: 'rights-cursor', namespace: 'multi-authority-system', key: 'secret' } } });
export const composition = application.composition;
