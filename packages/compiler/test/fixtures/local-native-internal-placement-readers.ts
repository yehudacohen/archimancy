import { AI } from '@archimancy/ai';
// Neutral public agent placement fixture; no runtime effects.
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
const Read = Record.view({ input: type({ id: 'string' }), output: Record.schema.select.array(), database, authorize: () => true }, function readEntry(input, context) {
  return context.select(Record).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc());
});
application.provide(AI, AI.deterministic({ fixture: { response: 'neutral-reader' } }));
const reader = application.serviceIdentity('reader');
reader.can(Read, Record.create);
application.agent('reader', { identity: reader, model: AI.model('deterministic', { capabilities: [AI.chat, AI.tools] }),
  instructions: 'Read one entry.', tools: [Read, Record.create] }, async (request, context) => ({ threadId: request.threadId, runId: context.runId }));
export const composition = application.composition;
