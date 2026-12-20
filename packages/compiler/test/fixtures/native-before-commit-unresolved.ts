import { app, EventLog } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

declare const unresolvedPolicyValue: boolean;

const application = app('native-before-commit-unresolved');
application.provide(EventLog, {
  kind: 'nats-jetstream',
  name: 'events',
  namespace: 'native-before-commit-unresolved',
});
const records = pgTable('unresolved_records', {
  id: text('id').primaryKey(),
  revision: text('revision').notNull(),
});
const database = application.database.postgres('records', { schema: { records } });
const RecordModel = application.model(records, { name: 'UnresolvedRecord', database });

RecordModel.create.beforeCommit({}, async function rejectUnresolved() {
  if (unresolvedPolicyValue) throw new Error('unreachable');
});

export const nativeBeforeCommitUnresolvedApplication = application.composition;
