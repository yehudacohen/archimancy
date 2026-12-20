// typecast-file-boundary: The neutral admission fixture stands in for a runtime-issued admission the feed only propagates.
import { app, type ApplicationFeedFetchResult, type ApplicationFeedResyncPage, type ApplicationModelQueryCursor, createApplicationFeedRuntime, feed, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createDeterministicNativeModelFeedStore, createDeterministicNativeModelOperationRuntime } from '../src/native-model-operation-runtime.js';

const application = app('deterministic-feed-paging-fixture');
const database = application.database.postgres('application', {
  schema: {
    children: model('test_feed_children', {
      id: field.text('id').primaryKey(),
      parent: field.text('parent').notNull(),
      generation: field.integer('generation').notNull(),
      siblings: field.integer('siblings').notNull(),
    }, { name: 'TestFeedChild' }),
  },
});
const Child = application.model(database.schema.children, { name: 'TestFeedChild', database });
interface Entry { readonly id: string; readonly parent: string }

let dispose: (() => void) | undefined;
beforeEach(() => {
  const admission = Object.freeze({ kind: 'test-admission' }) as unknown as ApplicationAdmissionInvocationContextV1;
  dispose = installApplicationInvocationAdmissionResolver(() => admission);
});
afterEach(() => dispose?.());

/** Every row of a filter, two at a time, so each walk crosses page boundaries. */
async function all(where: { readonly parent?: string }) {
  const rows: { readonly id: string; readonly generation: number }[] = [];
  let cursor: ApplicationModelQueryCursor | undefined;
  do {
    const page = await Child.findPage({ where, limit: 2, ...(cursor ? { cursor } : {}) });
    rows.push(...page.items.map(item => item.value));
    cursor = page.nextCursor;
  } while (cursor);
  return rows;
}

it('pages models with findPage inside handle and resync.complete, committing with the feed page', async () => {
  const log: Entry[] = [];
  const snapshot: Entry[] = [];
  const pagesSeen: number[] = [];
  const Entries = feed('example.pages.v1', {
    item: type({ id: 'string', parent: 'string' }),
    key: item => item.id,
    poll: {
      async fetch({ cursor }): Promise<ApplicationFeedFetchResult<Entry>> {
        const position = cursor === undefined ? 0 : Number(cursor);
        const items = log.slice(position, position + 3);
        return { items, cursor: String(position + items.length), more: position + items.length < log.length };
      },
    },
    resync: {
      async page({ cursor }): Promise<ApplicationFeedResyncPage<Entry>> {
        const position = cursor === undefined ? 0 : Number(cursor);
        const items = snapshot.slice(position, position + 2);
        const done = position + items.length >= snapshot.length;
        return { items, cursor: done ? String(log.length) : String(position + items.length), done };
      },
      // Drop the rows of older generations, found by paging.
      async complete({ generation }) {
        for (const row of await all({})) {
          if (row.generation < generation) await Child.edit(row.id, async target => { await target.delete(); });
        }
      },
    },
    // Count the parent's children by paging (they include rows this page wrote), then insert or update this one.
    async handle(item, context) {
      const siblings = await all({ parent: item.parent });
      pagesSeen.push(Math.ceil(siblings.length / 2));
      if ((await Child.find({ where: { parent: item.parent }, limit: 101 })).length !== siblings.length) throw new Error('find and findPage disagree');
      if (await Child.get(item.id)) {
        await Child.edit(item.id, async target => { await target.update({ generation: context.feed.generation, siblings: siblings.length }); });
      } else {
        await Child.insert({ id: item.id, parent: item.parent, generation: context.feed.generation, siblings: siblings.length });
      }
      if (item.id === 'boom') throw new Error('handler failed after paging');
    },
  });
  const seed = (id: string, parent: string) => ({ id, value: { id, parent, generation: 1, siblings: 0 } });
  const models = createDeterministicNativeModelOperationRuntime({
    TestFeedChild: [seed('p1', 'p'), seed('p2', 'p'), seed('p3', 'p'), seed('q1', 'q')],
  });
  const runtime = createApplicationFeedRuntime({ definition: Entries.definition, store: createDeterministicNativeModelFeedStore(models) });
  const rows = () => models.rows<{ parent: string; generation: number; siblings: number }>('TestFeedChild')
    .map(row => `${row.id}:${row.value.parent}@${row.value.generation}#${row.value.siblings}`);

  // One poll page of three items under one parent: each handler pages over the rows the page already wrote.
  log.push({ id: 'p4', parent: 'p' }, { id: 'p5', parent: 'p' }, { id: 'p6', parent: 'p' });
  expect(await runtime.poll()).toMatchObject({ generation: 1, cursor: '3', handled: 3 });
  expect(rows()).toEqual(['p1:p@1#0', 'p2:p@1#0', 'p3:p@1#0', 'p4:p@1#3', 'p5:p@1#4', 'p6:p@1#5', 'q1:q@1#0']);
  expect(pagesSeen).toEqual([2, 2, 3]);

  // A failure after paging rolls back the page's model writes, handled identities and cursor.
  log.push({ id: 'p7', parent: 'p' }, { id: 'boom', parent: 'p' });
  await expect(runtime.poll()).rejects.toThrow('handler failed after paging');
  expect(rows()).toHaveLength(7);
  expect(await runtime.state()).toMatchObject({ cursor: '3' });
  log.splice(4, 1);

  // A resync re-applies the snapshot in generation 2, then resync.complete pages every row and deletes the rest.
  snapshot.push({ id: 'p1', parent: 'p' }, { id: 'p5', parent: 'p' }, { id: 'r1', parent: 'r' });
  expect(await runtime.resync()).toMatchObject({ generation: 2, phase: 'polling' });
  expect(rows()).toEqual(['p1:p@2#6', 'p5:p@2#6', 'r1:r@2#0']);
});
