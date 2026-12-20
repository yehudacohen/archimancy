import { app, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('selected-assembly-native-model', {
  namespace: 'selected-assembly-system',
  spec: type({}), status: type({ ready: 'boolean' }),
});
const Primary = TransactionalDatabase.named('primary');
// Compilation-only identity boundary: execution must use an admitted runtime.
application.provide(IdentityProvider, IdentityProvider.from(async function selectedAssemblyAuthentication() {
  throw new Error('selected-assembly-authentication-boundary');
}));
application.provide(EventLog, EventLog.jetStream({ name: 'selected-assembly-events', namespace: 'selected-assembly-system' }));
application.profile('starter', profile => profile.provide(Primary, Database.postgres({
  clusterName: 'selected-assembly-db', namespace: 'selected-assembly-system', database: 'application',
})));
application.profile('local', profile => profile.provide(Primary, Database.postgres.local()));
application.profile('external', profile => profile.provide(Primary, Database.postgres({
  clusterName: 'external-assembly-db', namespace: 'selected-assembly-system', database: 'external_application',
  provision: false, ownership: 'external',
  cluster: { apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', name: 'external-assembly-db', namespace: 'selected-assembly-system' },
  connectionSecret: { apiVersion: 'v1', kind: 'Secret', name: 'external-assembly-runtime', namespace: 'selected-assembly-system' },
})));
application.profile('cross-namespace', profile => profile.provide(Primary, Database.postgres({
  clusterName: 'external-assembly-db', namespace: 'data-system', database: 'external_application',
  provision: false, ownership: 'external',
  cluster: { apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', name: 'external-assembly-db', namespace: 'data-system' },
  connectionSecret: { apiVersion: 'v1', kind: 'Secret', name: 'external-assembly-runtime', namespace: 'data-system' },
})));
const records = pgTable('records', { id: text('id').primaryKey() });
const database = application.database.bind('application', {
  provider: application.inject(Primary), schema: { records }, migrations: { path: './drizzle' },
});
export const Record = application.model(records, { name: 'Record', database });
export const RecordById = Record.query({
  input: type({ id: 'string' }), output: Record.schema.select.array(), database,
  authorize: ({ principal }) => principal.kind !== 'anonymous', budgets: { maxRows: 1 },
}, function recordById(input, context) {
  return context.select(Record).where(record => record.id.eq(input.id)).orderBy(record => record.id.asc());
});
export const ReadRecord = application.http('records').get('read', '/records', RecordById);
export const composition = application.composition;
