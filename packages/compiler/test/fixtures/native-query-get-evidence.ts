import { app, IdentityProvider, ApplicationHost, Database, EventLog, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-query-get', { namespace: 'native-query-get' });
const EntriesDatabase = TransactionalDatabase.named('entries');
// Compiler fixture only: real session qualification belongs to the starter campaign.
application.profile('local', profile => {
  profile.provide(EntriesDatabase, Database.postgres({ clusterName: 'profile-db', namespace: 'native-query-get', database: 'application' }));
  profile.provide(IdentityProvider, IdentityProvider.fromEvidence(async function profileAuthentication() {
    return { kind: 'provider-identity-evidence', principal: {
      id: 'profile-authentication-boundary', kind: 'human', authenticationMethod: 'controlled-provider',
      identity: { id: 'reader', issuer: 'controlled-provider', subject: 'reader', kind: 'human' },
      audience: ['native-query-get'],
    }, trustedContext: {} };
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

export const CreateEntry = application.http('entry-writes').post('create', '/entries', {
  input: type({ id: 'string', revision: 'string' }),
  output: Entry.schema.select,
  authorize: ({ input }, context) => context.principal.identity.subject === 'reader' && context.idempotencyKey === input.id,
}, async ({ input }) => (await Entry.create(input)).value);


export const EntrySelectionView = Entry.view({
  input: type({ id: 'string' }), output: Entry.schema.select.array(), database,
  authorize: () => true, budgets: { maxRows: 1 },
}, function entrySelectionView(input, context) {
  return context.select(Entry).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc());
});

export const readApplication = application.composition;
