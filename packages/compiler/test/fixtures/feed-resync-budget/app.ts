// Neutral fixture: a feed whose snapshot has five pages of two items each, resynced under a budget of two pages per
// request. Each handled item is recorded with the generation that handled it.
import { app, Database, EventLog, feed, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-feed-resync-budget', { namespace: 'neutral-feed-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25446, containerName: 'neutral-feed-resync-budget-db', volumeName: 'neutral-feed-resync-budget-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-feed-resync-budget-events', namespace: 'neutral-feed-system', storageSize: '1Gi' }));
});

export const snapshotRowsTable = pgTable('snapshot_rows', {
  id: text('id').primaryKey(),
  generation: integer('generation').notNull(),
});
const database = application.database.bind('rows', { provider, schema: { snapshotRowsTable } });
const SnapshotRow = application.model(snapshotRowsTable, { name: 'SnapshotRow', database });

const pageCount = 5;

export const Rows = feed('neutral.resync-budget.v1', {
  item: type({ id: 'string' }),
  key: item => item.id,
  poll: { fetch: async ({ cursor }) => ({ items: [], ...(cursor === undefined ? {} : { cursor }) }) },
  resync: {
    page: async ({ cursor }) => {
      const page = cursor === undefined ? 1 : Number(cursor) + 1;
      return { items: [{ id: `p${page}a` }, { id: `p${page}b` }], cursor: String(page), done: page === pageCount };
    },
    maximumPages: 2,
  },
  async handle(item, context) {
    await SnapshotRow.insert({ id: `${context.feed.generation}:${item.id}`, generation: context.feed.generation });
  },
});
export const composition = application.composition;
