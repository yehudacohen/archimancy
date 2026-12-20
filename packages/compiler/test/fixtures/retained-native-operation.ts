import { app, Database, EventLog, event, TransactionalDatabase, type } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

const normalizedPrefix = 'qualified:';
function normalizeLabel(value: string): string {
  const label = value.trim();
  if (!label || label === 'reject') throw new Error('Retained registration policy refused the label.');
  return normalizedPrefix + label;
}

export const application = app('retained-native-operation');
application.provide(EventLog, EventLog.jetStream({ name: 'retained-native-events', namespace: 'records-system' }));
const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres({
  name: 'primary', clusterName: 'records-db', namespace: 'records-system',
  database: 'records', instances: 1, storage: { size: '2Gi' },
}));
const records = pgTable('retained_native_records', {
  id: text('id').primaryKey(), label: text('label').notNull(),
});
const sources = pgTable('retained_native_sources', {
  id: text('id').primaryKey(), label: text('label').notNull(),
});
const database = application.database.bind('records', { provider, schema: { records, sources } });
export const Record = application.model(records, { name: 'Record', database });
const Source = application.model(sources, { name: 'Source', database });
const Changed = event('record.normalized.v1', { payload: type({ id: 'string', label: 'string' }) });

Record.create.beforeCommit({ events: [Changed] }, async function normalizeRecord(record, _input, context) {
  // A real typed read/await on the owning transaction for authority-boundary tests.
  await Source.get(record.identity);
  const label = normalizeLabel(record.value.label);
  record.patch({ spec: { label } });
  if (context.recoverySource) context.recoverFact(Changed, { id: record.identity, label }, context.recoverySource);
  else Changed.emit({ id: record.identity, label });
});
Source.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function copyRecord(created) {
  await Record.create({ id: created.value.id, label: created.value.label });
});

export const composition = application.composition;
