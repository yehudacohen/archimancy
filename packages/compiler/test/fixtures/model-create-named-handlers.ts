import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-named-create-handlers', { namespace: 'neutral-records' });
const provider = application.provide(TransactionalDatabase, Database.postgres({
  name: 'primary', clusterName: 'records-db', namespace: 'neutral-records',
  database: 'records', instances: 1, storage: { size: '1Gi' },
}));
const records = pgTable('records', { id: text('id').primaryKey(), state: text('state').notNull() });
const database = application.database.bind('records', { provider, schema: { records } });
const Item = application.model(records, { name: 'Item', database });
const Audit = application.model(pgTable('audits', { id: text('id').primaryKey() }), { name: 'Audit', database });

// The two forms the anonymous-handler diagnostic names.
async function processCreated(created: { readonly value: { readonly id: string } }) {
  await Audit.create({ id: created.value.id });
}
Item.on.create(processCreated);
Item.on.create('audit-item-created', {}, async (created) => {
  await Audit.create({ id: `${created.value.id}:audit` });
});
export const composition = application.composition;
