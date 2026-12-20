// typecast-file-boundary: The neutral admission fixture stands in for a runtime-issued admission the feed only propagates.
//
// A feed asks its external source for a page over the network. That request
// can take as long as the source does; a database ends a transaction that sits
// idle that long (idle_in_transaction_session_timeout) and every other poller
// of the feed waits on the locked cursor row meanwhile. So the runtime asks the
// source with no transaction open, then locks the cursor and applies the page
// only if the cursor is still the one the page was asked for.
import {
  type ApplicationFeedFetchResult,
  type ApplicationFeedResyncPage,
  type ApplicationFeedStore,
  createApplicationFeedRuntime,
  createDeterministicApplicationFeedStore,
  feed,
  installApplicationFeedRuntimeResolver,
  type,
} from '@archimancy/archimancy';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { afterEach, beforeEach, expect, it } from 'vitest';

const disposers: (() => void)[] = [];
beforeEach(() => {
  const admission = Object.freeze({ kind: 'test-admission' }) as unknown as ApplicationAdmissionInvocationContextV1;
  disposers.push(installApplicationInvocationAdmissionResolver(() => admission));
});
afterEach(() => { for (const dispose of disposers.splice(0)) dispose(); });

interface Item { readonly id: string; readonly value: number }

/** The deterministic store, counting the transactions open at each moment. */
function observedStore() {
  const inner = createDeterministicApplicationFeedStore();
  const state = { open: 0 };
  const store: ApplicationFeedStore & { readonly snapshot: typeof inner.snapshot } = {
    prepare: () => inner.prepare(),
    read: feedId => inner.read(feedId),
    close: () => inner.close(),
    snapshot: () => inner.snapshot(),
    transaction: (feedId, work) => inner.transaction(feedId, async (transaction) => {
      state.open += 1;
      try { return await work(transaction); } finally { state.open -= 1; }
    }),
  };
  return { store, state };
}

function source(open: () => number) {
  const log: Item[] = [];
  const snapshot: Item[] = [];
  const asked: { readonly kind: 'fetch' | 'page'; readonly cursor: string | undefined; readonly openTransactions: number }[] = [];
  const hooks: { beforeAnswer?: () => Promise<void> } = {};
  return {
    log, snapshot, asked, hooks,
    async fetch({ cursor }: { readonly cursor: string | undefined }): Promise<ApplicationFeedFetchResult<Item>> {
      asked.push({ kind: 'fetch', cursor, openTransactions: open() });
      await hooks.beforeAnswer?.();
      const position = cursor === undefined ? 0 : Number(cursor);
      const items = log.slice(position, position + 2);
      const next = position + items.length;
      return { items, cursor: String(next), more: next < log.length };
    },
    async page({ cursor }: { readonly cursor: string | undefined }): Promise<ApplicationFeedResyncPage<Item>> {
      asked.push({ kind: 'page', cursor, openTransactions: open() });
      const position = cursor === undefined ? 0 : Number(cursor);
      const items = snapshot.slice(position, position + 2);
      const next = position + items.length;
      const done = next >= snapshot.length;
      return { items, cursor: done ? String(log.length) : String(next), done };
    },
  };
}

function serve(external: ReturnType<typeof source>, store: ApplicationFeedStore) {
  const applied: string[] = [];
  const handle = feed('example.source-outside-transaction.v1', {
    item: type({ id: 'string', value: 'number' }),
    key: item => item.id,
    poll: { every: '30s', fetch: request => external.fetch(request) },
    resync: { page: request => external.page(request) },
    async handle(item) { applied.push(item.id); },
  });
  const runtime = createApplicationFeedRuntime({ definition: handle.definition, store });
  disposers.push(installApplicationFeedRuntimeResolver(id => id === handle.definition.id ? runtime : undefined));
  return { handle, applied };
}

it('asks the source for poll and resync pages while no feed transaction is open', async () => {
  const { store, state } = observedStore();
  const external = source(() => state.open);
  external.log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 });
  external.snapshot.push({ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 });
  const { handle, applied } = serve(external, store);

  expect(await handle.poll()).toMatchObject({ cursor: '3', handled: 3 });
  expect(await handle.resync()).toMatchObject({ phase: 'polling' });
  // A resync starts a new generation, which delivers the snapshot again.
  expect(applied).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
  expect(external.asked.map(value => value.kind)).toEqual(['fetch', 'fetch', 'page', 'page']);
  expect(external.asked.every(value => value.openTransactions === 0)).toBe(true);
});

it('discards a page asked for a cursor another poller moved meanwhile, and applies each item once', async () => {
  const { store, state } = observedStore();
  const external = source(() => state.open);
  external.log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 });
  const { handle, applied } = serve(external, store);

  // The first poller's request is in flight while a second poller commits the same page.
  let release!: () => void;
  const inFlight = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  external.hooks.beforeAnswer = async () => {
    if (!first) return;
    first = false;
    await inFlight;
  };
  const slow = handle.poll();
  while (external.asked.length === 0) await new Promise(resolve => setImmediate(resolve));
  const fast = await handle.poll();
  release();
  const late = await slow;

  expect(fast).toMatchObject({ cursor: '2', handled: 2 });
  expect(late).toMatchObject({ cursor: '2', handled: 0 });
  expect(applied).toEqual(['a', 'b']);
  expect(store.snapshot().cursors['example.source-outside-transaction.v1']).toMatchObject({ cursor: '2' });
});
