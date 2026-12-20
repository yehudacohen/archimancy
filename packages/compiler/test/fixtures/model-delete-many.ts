// Neutral fixture: a stream processor deletes a bounded batch of rows with Model.deleteMany, inside its owning
// transaction; the delete policy refuses locked rows.
import { app, Database, EventLog, TransactionalDatabase } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-model-delete-many');
application.provide(EventLog, EventLog.jetStream({ name: 'neutral-delete-many-events', namespace: 'neutral-system' }));
const provider = application.provide(TransactionalDatabase.named('items'), Database.postgres({
  name: 'primary', clusterName: 'neutral-items-db', namespace: 'neutral-system',
  database: 'items', instances: 1, storage: { size: '2Gi' },
}));
const items = pgTable('neutral_delete_items', { id: text('id').primaryKey(), state: text('state').notNull() });
const requests = pgTable('neutral_delete_requests', { id: text('id').primaryKey(), ids: text('ids').notNull() });
const database = application.database.bind('items', { provider, schema: { items, requests } });
export const Item = application.model(items, { name: 'Item', database });
const Request = application.model(requests, { name: 'DeleteRequest', database });

Item.delete.beforeCommit({}, async function refuseLocked(item) {
  if (item.value.state === 'locked') throw new Error('neutral-delete-many-locked-row');
});
Item.on.delete({ processor: { replicas: 1, concurrency: 1 } }, async function onItemDeleted() {});
Request.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function deleteRequested(created) {
  await Item.deleteMany({ identities: created.value.ids.split(',') });
});

export const composition = application.composition;
