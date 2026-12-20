import { ApplicationHost, app, ContainerRegistry, Database, EventLog, IdentityProvider, schedule, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-schedule', { namespace: 'native-schedule-system' });
const Primary = TransactionalDatabase.named('primary');
application.profile('local', profile => {
  const database = Database.postgres.local({ context: 'native-schedule-fixture' });
  profile.provide(TransactionalDatabase, database);
  profile.provide(Primary, database);
  const events = EventLog.jetStream({ name: 'native-schedule-events', namespace: 'native-schedule-system', provision: true });
  profile.provide(EventLog.named('primary'), events);
  profile.provide(EventLog, events);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'native-schedule-app', namespace: 'native-schedule-system' }));
  profile.provide(ContainerRegistry, ContainerRegistry.local());
});
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
const records = pgTable('native_schedule_records', { id: text('id').primaryKey() });
const database = application.database.bind('records', {
  provider: application.inject(Primary), schema: { records },
});
const Record = application.model(records, { name: 'Record', database });
const Read = application.query('records.read.v1', {
  input: type({}), output: Record.schema.select.array(), database, reads: [Record],
  authorize: () => true, run: async ({ context }) => context.database(database).select().from(Record),
});
application.gateway('records', { queries: [Read], deployment: {
  namespace: 'native-schedule-system', cursorSecret: { name: 'record-cursors', key: 'key' },
} });
export const Cleanup = schedule({ id: 'records.cleanup.v1', every: '1h' },
  async context => ({ occurrenceId: context.occurrenceId }));
export const composition = application.composition;
