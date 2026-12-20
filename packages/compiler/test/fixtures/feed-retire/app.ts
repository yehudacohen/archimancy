// Neutral fixture: a feed whose two-page snapshot records each row with the generation that handled it, and whose
// retire step deletes up to two rows of older generations per transaction.
import { app, Database, EventLog, feed, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-feed-retire', { namespace: 'neutral-feed-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25447, containerName: 'neutral-feed-retire-db', volumeName: 'neutral-feed-retire-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-feed-retire-events', namespace: 'neutral-feed-system', storageSize: '1Gi' }));
});

export const generationRowsTable = pgTable('generation_rows', {
  id: text('id').primaryKey(),
  generation: integer('generation').notNull(),
});
const database = application.database.bind('rows', { provider, schema: { generationRowsTable } });
const GenerationRow = application.model(generationRowsTable, { name: 'GenerationRow', database });

export const Rows = feed('neutral.retire.v1', {
  item: type({ id: 'string' }),
  key: item => item.id,
  poll: { fetch: async ({ cursor }) => ({ items: [], ...(cursor === undefined ? {} : { cursor }) }) },
  resync: {
    page: async ({ cursor }) => {
      const page = cursor === undefined ? 1 : Number(cursor) + 1;
      return { items: [{ id: `p${page}a` }, { id: `p${page}b` }], cursor: String(page), done: page === 2 };
    },
    async retire({ generation }) {
      const older = (await GenerationRow.findPage({ limit: 50 })).items
        .filter(row => row.value.generation < generation).slice(0, 2);
      if (older.length > 0) await GenerationRow.deleteMany({ identities: older.map(row => row.value.id) });
      return { done: older.length < 2 };
    },
  },
  async handle(item, context) {
    await GenerationRow.insert({ id: `${context.feed.generation}:${item.id}`, generation: context.feed.generation });
  },
});
export const composition = application.composition;
