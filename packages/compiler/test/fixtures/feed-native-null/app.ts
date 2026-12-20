// Neutral fixture: a feed handle writes a model whose table holds two nullable jsonb columns, exactly one of which
// must be set (`check (num_nonnulls(a, b) = 1)`), a nullable text column and a required jsonb column. Each item is one
// native write: insert with `null` and with an omitted column, an edit that swaps which column is set, and a
// `findPage` that filters on `null` and records what it found.
import { app, Database, EventLog, feed, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { sql } from 'drizzle-orm';
import { check, jsonb, pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-feed-native-null', { namespace: 'neutral-feed-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25445, containerName: 'neutral-feed-native-null-db', volumeName: 'neutral-feed-native-null-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-feed-native-null-events', namespace: 'neutral-feed-system', storageSize: '1Gi' }));
});

export const nullItemsTable = pgTable('null_items', {
  id: text('id').primaryKey(),
  a: jsonb('a').$type<{ readonly x: number }>(),
  b: jsonb('b').$type<{ readonly y: number }>(),
  note: text('note'),
  // A required json column can only hold JSON null; JavaScript null is stored as that.
  doc: jsonb('doc').$type<{ readonly k: number } | null>().notNull(),
}, table => [check('null_items_source_exactly_one', sql`num_nonnulls(${table.a}, ${table.b}) = 1`)]);
const database = application.database.bind('items', { provider, schema: { nullItemsTable } });
const Item = application.model(nullItemsTable, { name: 'Item', database });

export const Items = feed('neutral.native-null.v1', {
  item: type({ id: 'string', step: "'insert' | 'omit' | 'swap' | 'count'" }),
  key: item => item.id,
  poll: {
    fetch: async ({ cursor }) => cursor === undefined
      ? { items: [{ id: 'insert', step: 'insert' as const }, { id: 'omit', step: 'omit' as const },
        { id: 'swap', step: 'swap' as const }, { id: 'count', step: 'count' as const }], cursor: 'done' }
      : { items: [] },
  },
  resync: { page: async () => ({ items: [], done: true }) },
  async handle(item) {
    if (item.step === 'insert') await Item.insert({ id: 'one', a: { x: 1 }, b: null, note: null, doc: null });
    if (item.step === 'omit') await Item.insert({ id: 'two', b: { y: 2 }, doc: { k: 2 } });
    if (item.step === 'swap') await Item.edit('one', target => target.update({ a: null, b: { y: 1 } }));
    if (item.step === 'count') {
      const withoutA = await Item.findPage({ where: { a: null }, limit: 10 });
      const withoutDoc = await Item.findPage({ where: { doc: null }, limit: 10 });
      const ids = (page: typeof withoutA) => page.items.map(entry => entry.value.id).sort().join(',');
      await Item.insert({ id: 'count', a: { x: withoutA.items.length }, b: null, note: `${ids(withoutA)}|${ids(withoutDoc)}`, doc: null });
    }
  },
});
export const composition = application.composition;
