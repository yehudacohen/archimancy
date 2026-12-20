// Neutral fixture: feeds whose items each add 1 to a named counter row. The page feeds accumulate per page in
// `context.page.state` and write one aggregate per counter, in sorted key order, from `page.complete`; an item with
// `fail` makes the completion throw after its writes. The item feeds write the counter from each `handle`, in item
// order, as a feed without page completion must.
import { app, Database, EventLog, feed, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-feed-page', { namespace: 'neutral-feed-system' });
const primary = Database.postgres.local({ context: 'inert-daemon', image: `postgres@sha256:${'e'.repeat(64)}`,
  physical: { port: 25449, containerName: 'neutral-feed-page-db', volumeName: 'neutral-feed-page-data' } });
const provider = application.provide(TransactionalDatabase, primary);
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, primary);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-feed-page-events', namespace: 'neutral-feed-system', storageSize: '1Gi' }));
});

export const countersTable = pgTable('counters', {
  id: text('id').primaryKey(),
  total: integer('total').notNull(),
});
const database = application.database.bind('counters', { provider, schema: { countersTable } });
const Counter = application.model(countersTable, { name: 'Counter', database });

/** Polls `pages` (the counters of each page's items) in order, then nothing; the resync snapshot is the same pages. */
function pageCountingFeed(id: string, pages: readonly (readonly string[])[]) {
  return feed(id, {
    item: type({ id: 'string', counter: 'string', 'fail?': 'boolean' }),
    key: entry => entry.id,
    poll: {
      fetch: async ({ cursor }) => {
        const index = cursor === undefined ? 0 : Number(cursor);
        const counters = pages[index] ?? [];
        return { items: counters.map((counter, position) => ({ id: `${index}:${position}`, counter })),
          cursor: String(Math.min(index + 1, pages.length)), more: index + 1 < pages.length };
      },
    },
    resync: {
      page: async ({ cursor }) => {
        const index = cursor === undefined ? 0 : Number(cursor);
        const counters = pages[index] ?? [];
        return { items: counters.map((counter, position) => ({ id: `${index}:${position}`, counter })),
          cursor: String(index + 1), done: index + 1 >= pages.length };
      },
    },
    page: {
      state: () => ({ counts: new Map<string, number>(), fail: false }),
      async complete({ page }) {
        for (const counter of [...page.state.counts.keys()].sort()) {
          const added = page.state.counts.get(counter) ?? 0;
          await Counter.edit(counter, target => target.update({ total: target.total + added }));
        }
        if (page.state.fail) throw new Error('neutral page completion refused');
      },
    },
    handle(entry, { page }) {
      page.state.counts.set(entry.counter, (page.state.counts.get(entry.counter) ?? 0) + 1);
      if (entry.fail) page.state.fail = true;
    },
  });
}

/** The same source, with each item writing its counter from `handle`. */
function itemCountingFeed(id: string, pages: readonly (readonly string[])[]) {
  return feed(id, {
    item: type({ id: 'string', counter: 'string' }),
    key: entry => entry.id,
    poll: {
      fetch: async ({ cursor }) => {
        const index = cursor === undefined ? 0 : Number(cursor);
        const counters = pages[index] ?? [];
        return { items: counters.map((counter, position) => ({ id: `${index}:${position}`, counter })),
          cursor: String(Math.min(index + 1, pages.length)), more: index + 1 < pages.length };
      },
    },
    resync: { page: async () => ({ items: [], done: true }) },
    async handle(entry) {
      await Counter.edit(entry.counter, target => target.update({ total: target.total + 1 }));
    },
  });
}

export const Count = pageCountingFeed('neutral.page.count.v1', [['total', 'total', 'total'], ['total', 'total']]);
// Two feeds whose pages touch the same counters in opposite item orders, with a gate counter between them.
export const PageLeft = pageCountingFeed('neutral.page.left.v1', [['a', 'gate', 'b']]);
export const PageRight = pageCountingFeed('neutral.page.right.v1', [['b', 'gate', 'a']]);
export const ItemLeft = itemCountingFeed('neutral.item.left.v1', [['c', 'gate', 'd']]);
export const ItemRight = itemCountingFeed('neutral.item.right.v1', [['d', 'gate', 'c']]);
export const composition = application.composition;
