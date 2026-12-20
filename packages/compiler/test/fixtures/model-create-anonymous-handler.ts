import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-anonymous-create-handler', { namespace: 'neutral-records' });
const provider = application.provide(TransactionalDatabase, Database.postgres({
  name: 'primary', clusterName: 'records-db', namespace: 'neutral-records',
  database: 'records', instances: 1, storage: { size: '1Gi' },
}));
const records = pgTable('records', { id: text('id').primaryKey(), state: text('state').notNull() });
const database = application.database.bind('records', { provider, schema: { records } });
const Item = application.model(records, { name: 'Item', database });
const Audit = application.model(pgTable('audits', { id: text('id').primaryKey() }), { name: 'Audit', database });

Item.on.create(async (created) => {
  await Audit.create({ id: created.value.id });
});
export const composition = application.composition;
