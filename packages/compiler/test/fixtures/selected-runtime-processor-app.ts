import { app, ApplicationHost, Database, EventLog, TransactionalDatabase } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { type } from 'arktype';

export const application = app('selected-runtime-processor');
const Primary = TransactionalDatabase.named('primary');
const Rights = TransactionalDatabase.named('rights');
const primary = Database.postgres.local({ context: 'primary' });
const rights = Database.postgres.local({ context: 'rights' });
const primaryBinding = application.provide(Primary, primary);
const rightsBinding = application.provide(Rights, rights);
const records = pgTable('processor_records', { id: text('id').primaryKey() });
const database = application.database.bind('processor-records', { provider: primaryBinding, schema: { records } });
const Record = application.model(records, { name: 'ProcessorRecord', database });
Record.create.beforeCommit({ history: true }, async function recordBeforeCommit() {});
application.model('RightsRecord', { spec: type({ id: 'string' }), database: rightsBinding });
application.profile('starter', profile => {
  profile.provide(Primary, primary);
  profile.provide(Rights, rights);
  profile.provide(EventLog, EventLog.jetStream());
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'selected-runtime-processor' }));
});
application.profile('developer', profile => {
  profile.provide(Primary, primary);
  profile.provide(EventLog, EventLog.jetStream());
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'selected-runtime-processor' }));
});
export const composition = application.composition;
