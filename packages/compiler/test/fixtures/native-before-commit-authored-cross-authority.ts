import {
  app,
  EventLog,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('native-before-commit-authored-cross-authority');
application.provide(EventLog, {
  kind: 'nats-jetstream',
  name: 'events',
  namespace: 'native-before-commit-authored-cross-authority',
});
const sharedProvider = application.provide(
  TransactionalDatabase,
  TransactionalDatabase.postgres({
    name: 'shared-database-provider',
    database: 'shared-physical-database',
  }),
);
const records = pgTable('cross_authority_records', {
  id: text('id').primaryKey(),
  revision: text('revision').notNull(),
});
const commandDatabase = application.database.bind('command-database', {
  provider: sharedProvider,
  schema: { records },
});
// Both logical names normalize to the same connection environment. The
// application-level authority identity must still keep them distinct.
const authorityDatabase = application.database.bind('command_database', {
  provider: sharedProvider,
  schema: {},
});
const RecordModel = application.model(records, {
  name: 'CrossAuthorityRecord',
  database: commandDatabase,
});
const ForeignAuthority = RecordModel.view({
  input: type({ id: 'string' }),
  output: type({ allowed: 'boolean' }),
  database: authorityDatabase,
  authorize: () => true,
}, async function foreignAuthority() {
  return { allowed: true };
});

RecordModel.create.beforeCommit({}, async function rejectCrossAuthority(_record, input) {
  await ForeignAuthority({ id: input.id });
});

export const nativeBeforeCommitAuthoredCrossAuthorityApplication = application.composition;
