// Neutral fixture: a feed whose source drops the cursor it handed out ('stale'), and which declares automatic resync,
// so the generated worker starts the resync itself. Each snapshot row records the generation that handled it.
import { app, Database, EventLog, feed, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-feed-automatic-resync', { namespace: 'neutral-feed-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25448, containerName: 'neutral-feed-automatic-resync-db', volumeName: 'neutral-feed-automatic-resync-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-feed-automatic-resync-events', namespace: 'neutral-feed-system', storageSize: '1Gi' }));
});

export const generationRowsTable = pgTable('generation_rows', {
  id: text('id').primaryKey(),
  generation: integer('generation').notNull(),
});
const database = application.database.bind('rows', { provider, schema: { generationRowsTable } });
const GenerationRow = application.model(generationRowsTable, { name: 'GenerationRow', database });

export const Rows = feed('neutral.automatic-resync.v1', {
  item: type({ id: 'string' }),
  key: item => item.id,
  poll: {
    fetch: async ({ cursor }) => cursor === 'stale' ? { reset: { reason: 'cursor_expired' } } : { items: [], cursor: cursor ?? 'stale' },
  },
  resync: {
    page: async () => ({ items: [{ id: 'a' }, { id: 'b' }], cursor: 'fresh', done: true }),
    automatic: { backoff: { initial: '1m', maximum: '10m' }, budget: { attempts: 2, window: '1h' } },
  },
  async handle(item, context) {
    await GenerationRow.insert({ id: `${context.feed.generation}:${item.id}`, generation: context.feed.generation });
  },
});
export const composition = application.composition;
