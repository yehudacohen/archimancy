// Neutral source-emission fixture; no PostgreSQL, Search effect or credentials are executed.
import { ApplicationHost, app, ContainerRegistry, Database, EventLog, IdentityProvider, Search, search, TransactionalDatabase } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-search-readers', { namespace: 'native-search-readers-system' });
const Primary = TransactionalDatabase.named('primary');
application.profile('local', profile => {
  const postgres = Database.postgres.local({ context: 'native-search-fixture' });
  profile.provide(Primary, postgres);
  profile.provide(Search, Search.postgres({ database: postgres }));
  const events = EventLog.jetStream({ name: 'native-search-events', namespace: 'native-search-readers-system', provision: true });
  profile.provide(EventLog.named('primary'), events);
  profile.provide(EventLog, events);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'native-search-app', namespace: 'native-search-readers-system' }));
  profile.provide(ContainerRegistry, ContainerRegistry.local());
});
application.profile('cluster', profile => {
  const postgres = Database.postgres({ name: 'native-search-fixture', namespace: 'native-search-readers-system' });
  profile.provide(Primary, postgres);
  profile.provide(Search, Search.postgres({ database: postgres }));
  const events = EventLog.jetStream({ name: 'native-search-events', namespace: 'native-search-readers-system', provision: true });
  profile.provide(EventLog.named('primary'), events);
  profile.provide(EventLog, events);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'native-search-app', namespace: 'native-search-readers-system' }));
  profile.provide(ContainerRegistry, ContainerRegistry.local());
});
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
const records = pgTable('native_query_records', { id: text('id').primaryKey() });
const database = application.database.bind('records', { provider: application.inject(Primary), schema: { records }, migrations: { path: './query-reader-migrations' } });
const Record = application.model(records, { name: 'Record', database });
const ByIdentity = Record.index('record-identities', search.text(Record.id).as('id'));
application.gateway('records', { queries: [ByIdentity.search], deployment: {
  namespace: 'native-search-readers-system', cursorSecret: { name: 'record-cursors', key: 'key' },
} });
export const composition = application.composition;
