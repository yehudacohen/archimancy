// typecast-file-boundary: The neutral admission fixture stands in for a runtime-issued admission the feed only propagates.
import {
  type ApplicationFeedAutomaticResyncOptions,
  type ApplicationFeedFetchResult,
  type ApplicationFeedResyncPage,
  ApplicationFeedItemConflictError,
  createApplicationFeedRuntime,
  createDeterministicApplicationFeedStore,
  feed,
  installApplicationFeedRuntimeResolver,
  type,
} from '@archimancy/archimancy';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { pollApplicationFeedOccurrence } from '../src/feed-runtime.js';

const disposers: (() => void)[] = [];
beforeEach(() => {
  const admission = Object.freeze({ kind: 'test-admission' }) as unknown as ApplicationAdmissionInvocationContextV1;
  disposers.push(installApplicationInvocationAdmissionResolver(() => admission));
});
afterEach(() => { for (const dispose of disposers.splice(0)) dispose(); });

interface Item { readonly id: string; readonly value: number }

/** A neutral external source: an append-only log with a retention floor, and a snapshot for resync. */
function source() {
  const log: Item[] = [];
  const state = { floor: 0, pageSize: 2, snapshot: [] as Item[], failSnapshotPageOnce: undefined as number | undefined, snapshotRequests: [] as (string | undefined)[],
    /** Snapshot requests at `at` fail `times` more times. */
    failing: undefined as { readonly at: number; times: number } | undefined };
  return {
    log, state,
    async fetch({ cursor }: { readonly cursor: string | undefined }): Promise<ApplicationFeedFetchResult<Item>> {
      const position = cursor === undefined ? 0 : Number(cursor);
      if (position < state.floor) return { reset: { reason: 'cursor_expired' } };
      const items = log.slice(position, position + state.pageSize);
      const next = position + items.length;
      return { items, cursor: String(next), more: next < log.length };
    },
    async page({ cursor }: { readonly cursor: string | undefined }): Promise<ApplicationFeedResyncPage<Item>> {
      state.snapshotRequests.push(cursor);
      const position = cursor === undefined ? 0 : Number(cursor);
      if (state.failSnapshotPageOnce === position) {
        state.failSnapshotPageOnce = undefined;
        throw new Error('source unavailable');
      }
      if (state.failing?.at === position && state.failing.times > 0) {
        state.failing.times -= 1;
        throw new Error('source unavailable');
      }
      const items = state.snapshot.slice(position, position + state.pageSize);
      const next = position + items.length;
      const done = next >= state.snapshot.length;
      return { items, cursor: done ? String(log.length) : String(next), done };
    },
  };
}

function inbox(sourceValue: ReturnType<typeof source>) {
  const applied: { readonly item: Item; readonly generation: number; readonly source: string }[] = [];
  const completed: number[] = [];
  const handle = feed('example.items.v1', {
    item: type({ id: 'string', value: 'number' }),
    key: item => item.id,
    poll: { every: '30s', fetch: request => sourceValue.fetch(request) },
    resync: {
      page: request => sourceValue.page(request),
      async complete({ generation }) { completed.push(generation); },
    },
    async handle(item, context) { applied.push({ item, generation: context.feed.generation, source: context.feed.source }); },
  });
  return { handle, applied, completed };
}

function serve(handle: ReturnType<typeof inbox>['handle'], store: ReturnType<typeof createDeterministicApplicationFeedStore>, now?: () => Date) {
  const runtime = createApplicationFeedRuntime({ definition: handle.definition, store, ...(now ? { now } : {}) });
  disposers.push(installApplicationFeedRuntimeResolver(id => id === handle.definition.id ? runtime : undefined));
  return runtime;
}

it('polls pages from the committed cursor and counts a re-delivered item as a duplicate', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 });
  const { handle, applied } = inbox(external);
  const store = createDeterministicApplicationFeedStore();
  serve(handle, store);

  const first = await handle.poll();
  expect(first).toMatchObject({ generation: 1, phase: 'polling', cursor: '3', pages: 2, handled: 3, duplicates: 0 });
  expect(applied.map(value => value.item.id)).toEqual(['a', 'b', 'c']);

  // The source re-delivers 'c' with the same content (an at-least-once replay) and adds 'd'.
  external.log.push({ id: 'c', value: 3 }, { id: 'd', value: 4 });
  const second = await handle.poll();
  expect(second).toMatchObject({ cursor: '5', handled: 1, duplicates: 1 });
  expect(applied.map(value => value.item.id)).toEqual(['a', 'b', 'c', 'd']);
  expect(await handle.state()).toMatchObject({ id: 'example.items.v1', generation: 1, phase: 'polling', cursor: '5' });
});

it('refuses a page whose key was handled with different content, and commits nothing', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 });
  const { handle, applied } = inbox(external);
  const store = createDeterministicApplicationFeedStore();
  serve(handle, store);
  await handle.poll();

  external.log.push({ id: 'b', value: 2 }, { id: 'a', value: 99 });
  await expect(handle.poll()).rejects.toBeInstanceOf(ApplicationFeedItemConflictError);
  await expect(handle.poll()).rejects.toThrow('FEED_ITEM_CONFLICT');
  // Neither 'b' nor the cursor move committed, and no handler ran for the refused page.
  expect(applied.map(value => value.item.id)).toEqual(['a']);
  expect(await handle.state()).toMatchObject({ cursor: '1' });
  expect(store.snapshot().handled.map(value => value.key)).toEqual(['a']);
});

it('refuses an item that does not match the declared schema before handling it', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 'not a number' } as unknown as Item);
  const { handle, applied } = inbox(external);
  serve(handle, createDeterministicApplicationFeedStore());
  await expect(handle.poll()).rejects.toThrow();
  expect(applied).toEqual([]);
});

it('holds on a source reset without re-reading anything, until an operator resync rebuilds and resumes polling', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 });
  const { handle, applied, completed } = inbox(external);
  const store = createDeterministicApplicationFeedStore();
  const events: unknown[] = [];
  const runtime = createApplicationFeedRuntime({ definition: handle.definition, store, log: event => events.push(event) });
  disposers.push(installApplicationFeedRuntimeResolver(id => id === handle.definition.id ? runtime : undefined));
  await handle.poll();

  // The source drops everything before position 4: our cursor (2) is behind its floor.
  external.log.push({ id: 'c', value: 3 }, { id: 'd', value: 4 }, { id: 'e', value: 5 });
  external.state.floor = 4;
  external.state.snapshot = [{ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'd', value: 4 }];
  const held = await handle.poll();
  expect(held).toMatchObject({ generation: 1, phase: 'polling', cursor: '2', pages: 0, resetRequired: { reason: 'cursor_expired' } });
  expect(held.reset).toBeUndefined();
  expect(events).toContainEqual({ event: 'archimancy.feed.reset-required', feed: 'example.items.v1', generation: 1, reason: 'cursor_expired', outcome: 'hold' });
  expect((await handle.state()).automaticResync).toBeUndefined();
  // Holding reads nothing more: no snapshot page, no new generation, and later polls do not ask the source again.
  const fetchesBefore = external.state.snapshotRequests.length;
  expect(await handle.poll()).toMatchObject({ generation: 1, pages: 0, resetRequired: { reason: 'cursor_expired' } });
  expect(external.state.snapshotRequests).toHaveLength(fetchesBefore);
  expect(store.snapshot().generations).toEqual([{ feed: 'example.items.v1', generation: 1, reason: 'initial', completed: true }]);
  expect(await handle.state()).toMatchObject({ resetRequired: { reason: 'cursor_expired' } });
  // Webhook deliveries still apply while polling holds.
  expect(await runtime.deliver([{ id: 'w', value: 9 }])).toMatchObject({ generation: 1, handled: 1 });

  // The operator's resync rebuilds generation 2 from the snapshot and clears the hold.
  const rebuilt = await handle.resync();
  expect(rebuilt).toMatchObject({ generation: 2, phase: 'polling', cursor: '5', reset: { reason: 'requested', generation: 2 } });
  expect(rebuilt.resetRequired).toBeUndefined();
  expect(completed).toEqual([2]);
  expect(applied.filter(value => value.generation === 2).map(value => `${value.source}:${value.item.id}`)).toEqual(['resync:a', 'resync:b', 'resync:d']);

  // Polling resumes after the snapshot: only the new item is fetched and handled.
  external.log.push({ id: 'f', value: 6 });
  expect(await handle.poll()).toMatchObject({ generation: 2, cursor: '6', handled: 1 });
  expect(applied.at(-1)).toMatchObject({ item: { id: 'f' }, generation: 2, source: 'poll' });
});

it('stops polling when its time budget is spent and continues from the committed cursor on the next poll', async () => {
  const external = source();
  external.log.push(...Array.from({ length: 8 }, (_, index) => ({ id: `i${index}`, value: index })));
  let clock = 0;
  const fetch = external.fetch;
  // Each poll page takes 70 s of the default 120 s budget: the second page starts before the deadline, the third after.
  external.fetch = async request => { clock += 70_000; return fetch(request); };
  const { handle, applied } = inbox(external);
  serve(handle, createDeterministicApplicationFeedStore(), () => new Date(clock));
  expect(await handle.poll()).toMatchObject({ pages: 2, handled: 4, cursor: '4' });
  expect(await handle.poll()).toMatchObject({ pages: 2, handled: 4, cursor: '8' });
  expect(applied.map(value => value.item.id)).toEqual(external.log.map(item => item.id));
});

it('retires older generations in bounded steps after a resync, on polls, and a newer resync replaces an unfinished retirement', async () => {
  const external = source();
  external.state.snapshot = [{ id: 'a', value: 1 }];
  const steps: string[] = [];
  const handle = feed('example.retire.v1', {
    item: type({ id: 'string', value: 'number' }),
    key: item => item.id,
    poll: { fetch: request => external.fetch(request) },
    resync: {
      page: request => external.page(request),
      // Three steps per retirement: positions 0, 1 and 2, then done.
      async retire({ generation, cursor }, context) {
        steps.push(`${generation}@${cursor ?? '-'}:${context.feed.source}`);
        const next = cursor === undefined ? 1 : Number(cursor) + 1;
        return next >= 3 ? { done: true } : { cursor: String(next), done: false };
      },
      maximumPages: 2,
    },
    handle() {},
  });
  const store = createDeterministicApplicationFeedStore();
  const runtime = createApplicationFeedRuntime({ definition: handle.definition, store });

  // The resync completes generation 2; retirement waits for a poll and runs within the budget (2 steps).
  expect(await runtime.resync()).toMatchObject({ generation: 2, phase: 'polling', retiring: { generation: 2 } });
  expect(steps).toEqual([]);
  expect(await runtime.poll()).toMatchObject({ retiring: { generation: 2 } });
  expect(steps).toEqual(['2@-:resync', '2@1:resync']);
  expect(store.snapshot().cursors['example.retire.v1']).toMatchObject({ retireGeneration: 2, retireCursor: '2' });

  // A newer resync drops the unfinished retirement; none runs while it stages generation 3.
  external.state.snapshot = [{ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 }, { id: 'd', value: 4 }, { id: 'e', value: 5 }];
  expect(await runtime.resync()).toMatchObject({ generation: 3, phase: 'resyncing' });
  expect((await runtime.state()).retiring).toBeUndefined();
  expect(steps).toHaveLength(2);
  // The poll finishes the resync, then retires everything below generation 3 from the start.
  expect(await runtime.poll()).toMatchObject({ generation: 3, phase: 'polling', retiring: { generation: 3 } });
  expect(steps.slice(2)).toEqual(['3@-:resync', '3@1:resync']);
  const finished = await runtime.poll();
  expect(steps.slice(4)).toEqual(['3@2:resync']);
  expect(finished.retiring).toBeUndefined();
  expect(store.snapshot().cursors['example.retire.v1']).not.toHaveProperty('retireGeneration');
});

it('starts a split feed at the committed poll cursor and generation of the feed it was split from', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 });
  const { handle: original } = inbox(external);
  const store = createDeterministicApplicationFeedStore();
  const originalRuntime = serve(original, store);
  external.state.pageSize = 10;
  await originalRuntime.resync();
  await originalRuntime.poll();
  external.log.push({ id: 'd', value: 4 });
  const seen: string[] = [];
  const split = feed('example.items-split.v1', {
    item: type({ id: 'string', value: 'number' }),
    key: item => item.id,
    poll: { fetch: request => external.fetch(request), startFrom: original },
    resync: { page: request => external.page(request) },
    handle(item) { seen.push(item.id); },
  });
  const splitRuntime = createApplicationFeedRuntime({ definition: split.definition, store });
  expect(await splitRuntime.poll()).toMatchObject({ generation: 2, cursor: '4', handled: 1 });
  expect(await splitRuntime.state()).toMatchObject({ generation: 2, servingGeneration: 2 });
  expect(seen).toEqual(['d']);
});

it('resumes an interrupted resync from the committed snapshot cursor after a restart', async () => {
  const external = source();
  external.state.snapshot = [{ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 }, { id: 'd', value: 4 }];
  external.state.failSnapshotPageOnce = 2;
  const { handle, applied, completed } = inbox(external);
  const store = createDeterministicApplicationFeedStore();
  serve(handle, store);

  await expect(handle.resync()).rejects.toThrow('source unavailable');
  expect(await handle.state()).toMatchObject({ generation: 2, phase: 'resyncing', resyncCursor: '2' });

  // A new runtime over the same committed store (the workload restarted) continues the resync from page 2.
  serve(handle, store);
  const resumed = await handle.poll();
  expect(resumed).toMatchObject({ generation: 2, phase: 'polling' });
  expect(external.state.snapshotRequests).toEqual([undefined, '2', '2']);
  expect(applied.map(value => value.item.id)).toEqual(['a', 'b', 'c', 'd']);
  expect(completed).toEqual([2]);
});

it('stops a resync when its time budget is spent and continues it on the next poll', async () => {
  const external = source();
  external.state.snapshot = Array.from({ length: 8 }, (_, index) => ({ id: `s${index}`, value: index }));
  let clock = 0;
  const page = external.page;
  // Each snapshot page takes 70 s of the default 120 s budget: the second page starts before the deadline, the third after.
  external.page = async request => { clock += 70_000; return page(request); };
  const { handle, applied, completed } = inbox(external);
  serve(handle, createDeterministicApplicationFeedStore(), () => new Date(clock));

  expect(await handle.resync()).toMatchObject({ generation: 2, phase: 'resyncing', pages: 2, handled: 4, resyncCursor: '4',
    reset: { reason: 'requested', generation: 2 } });
  expect(completed).toEqual([]);
  expect(await handle.poll()).toMatchObject({ generation: 2, phase: 'polling', handled: 4 });
  expect(applied.map(value => value.item.id)).toEqual(external.state.snapshot.map(item => item.id));
  expect(completed).toEqual([2]);
});

/** A feed over `source()` that declares automatic resync, served at a controlled clock with its events captured. */
function automaticInbox(external: ReturnType<typeof source>, automatic: true | ApplicationFeedAutomaticResyncOptions, maximumPages?: number) {
  const applied: { readonly item: Item; readonly generation: number; readonly source: string }[] = [];
  const completed: number[] = [];
  const handle = feed('example.items-automatic.v1', {
    item: type({ id: 'string', value: 'number' }),
    key: item => item.id,
    poll: { fetch: request => external.fetch(request) },
    resync: {
      page: request => external.page(request),
      async complete({ generation }) { completed.push(generation); },
      automatic,
      ...(maximumPages === undefined ? {} : { maximumPages }),
    },
    async handle(item, context) { applied.push({ item, generation: context.feed.generation, source: context.feed.source }); },
  });
  const store = createDeterministicApplicationFeedStore();
  const clock = { now: 0 };
  const events: { readonly event: string }[] = [];
  /** A runtime over the committed store: a second call is the workload after a restart. */
  const start = () => createApplicationFeedRuntime({ definition: handle.definition, store, now: () => new Date(clock.now), log: event => events.push(event) });
  const lifecycle = () => events.filter(event => event.event !== 'archimancy.feed.page');
  return { handle, applied, completed, store, clock, events, lifecycle, start };
}

const at = (milliseconds: number) => new Date(milliseconds).toISOString();
const minutes = (count: number) => count * 60_000;

it('recovers from a source reset by itself when the feed declares automatic resync, then resumes polling', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 });
  const feedValue = automaticInbox(external, { backoff: { initial: '1m', maximum: '30m' }, budget: { attempts: 3, window: '1h' } });
  const runtime = feedValue.start();
  await runtime.poll();

  external.log.push({ id: 'c', value: 3 }, { id: 'd', value: 4 }, { id: 'e', value: 5 });
  external.state.floor = 4;
  external.state.snapshot = [{ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'd', value: 4 }];
  const recovered = await runtime.poll();
  expect(recovered).toMatchObject({ generation: 2, phase: 'polling', cursor: '5', reset: { reason: 'automatic', generation: 2 },
    automaticResync: { reason: 'cursor_expired', attempt: 1, attempts: 3, windowEndsAt: at(minutes(60)) } });
  expect(recovered.resetRequired).toBeUndefined();
  expect(recovered.automaticResync).not.toHaveProperty('nextAttemptAt');
  expect(feedValue.completed).toEqual([2]);
  expect(feedValue.applied.filter(value => value.generation === 2).map(value => `${value.source}:${value.item.id}`)).toEqual(['resync:a', 'resync:b', 'resync:d']);
  expect(feedValue.store.snapshot().generations).toContainEqual({ feed: 'example.items-automatic.v1', generation: 2, reason: 'automatic', completed: true });
  expect(feedValue.lifecycle()).toEqual([
    { event: 'archimancy.feed.reset-required', feed: 'example.items-automatic.v1', generation: 1, reason: 'cursor_expired', outcome: 'resync' },
    { event: 'archimancy.feed.resync-started', feed: 'example.items-automatic.v1', generation: 2, reason: 'automatic', attempt: 1 },
    { event: 'archimancy.feed.resync-completed', feed: 'example.items-automatic.v1', generation: 2 },
  ]);

  external.log.push({ id: 'f', value: 6 });
  expect(await runtime.poll()).toMatchObject({ generation: 2, phase: 'polling', cursor: '6', handled: 1 });
  expect(feedValue.applied.at(-1)).toMatchObject({ item: { id: 'f' }, generation: 2, source: 'poll' });
});

it('retries a failed automatic resync from its snapshot cursor after a bounded exponential backoff', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 });
  const feedValue = automaticInbox(external, { backoff: { initial: '1m', maximum: '3m' }, budget: { attempts: 10, window: '1d' } });
  const runtime = feedValue.start();
  await runtime.poll();
  // The source moves on past the feed's cursor; its snapshot ends at the newest position.
  external.log.push({ id: 'b', value: 2 }, { id: 'c', value: 3 }, { id: 'd', value: 4 });
  external.state.floor = 2;
  external.state.snapshot = [{ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 }, { id: 'd', value: 4 }];
  external.state.failing = { at: 2, times: 3 };

  // Attempt 1 commits the first snapshot page, then fails: the next try waits 1m.
  const failed = await runtime.poll();
  expect(failed).toMatchObject({ generation: 2, phase: 'resyncing', resyncCursor: '2',
    automaticResync: { reason: 'cursor_expired', attempt: 1, nextAttemptAt: at(minutes(1)), error: 'Error: source unavailable' } });
  expect(failed.resetRequired).toBeUndefined();
  expect(feedValue.events).toContainEqual({ event: 'archimancy.feed.resync-failed', feed: 'example.items-automatic.v1', generation: 2, attempt: 1,
    error: 'Error: source unavailable', nextAttemptAt: at(minutes(1)) });
  expect(await runtime.state()).toMatchObject({ phase: 'resyncing', automaticResync: { attempt: 1, nextAttemptAt: at(minutes(1)) } });

  // Before the next try a poll asks the source nothing.
  const asked = external.state.snapshotRequests.length;
  feedValue.clock.now = minutes(1) - 1_000;
  expect(await runtime.poll()).toMatchObject({ generation: 2, phase: 'resyncing', pages: 0 });
  expect(external.state.snapshotRequests).toHaveLength(asked);

  // Attempt 2 resumes at the snapshot cursor and fails: the wait doubles to 2m.
  feedValue.clock.now = minutes(1);
  expect(await runtime.poll()).toMatchObject({ phase: 'resyncing', reset: { reason: 'automatic', generation: 2 },
    automaticResync: { attempt: 2, nextAttemptAt: at(minutes(3)) } });
  // Attempt 3 fails too: the wait stops at the 3m maximum instead of doubling to 4m.
  feedValue.clock.now = minutes(3);
  expect(await runtime.poll()).toMatchObject({ phase: 'resyncing', automaticResync: { attempt: 3, nextAttemptAt: at(minutes(6)) } });
  // Attempt 4 completes from the same snapshot cursor.
  feedValue.clock.now = minutes(6);
  const recovered = await runtime.poll();
  expect(recovered).toMatchObject({ generation: 2, phase: 'polling', automaticResync: { attempt: 4 } });
  expect(recovered.automaticResync).not.toHaveProperty('nextAttemptAt');
  expect(recovered.automaticResync).not.toHaveProperty('error');
  expect(external.state.snapshotRequests.slice(asked)).toEqual(['2', '2', '2']);
  expect(feedValue.applied.filter(value => value.generation === 2).map(value => value.item.id)).toEqual(['a', 'b', 'c', 'd']);
  expect(feedValue.lifecycle().filter(event => event.event === 'archimancy.feed.resync-started')).toEqual([1, 2, 3, 4].map(attempt =>
    ({ event: 'archimancy.feed.resync-started', feed: 'example.items-automatic.v1', generation: 2, reason: 'automatic', attempt })));
  expect(feedValue.lifecycle().filter(event => event.event === 'archimancy.feed.resync-failed').map(event => Reflect.get(event, 'nextAttemptAt')))
    .toEqual([at(minutes(1)), at(minutes(3)), at(minutes(6))]);
});

it('holds for an operator when the automatic resync budget is spent, until resync() takes over', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 });
  const feedValue = automaticInbox(external, { backoff: { initial: '1m', maximum: '1m' }, budget: { attempts: 2, window: '1h' } });
  const runtime = feedValue.start();
  await runtime.poll();
  external.state.floor = 2;
  external.state.snapshot = [{ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 }];
  external.state.failing = { at: 2, times: 2 };

  expect(await runtime.poll()).toMatchObject({ phase: 'resyncing', automaticResync: { attempt: 1, nextAttemptAt: at(minutes(1)) } });
  feedValue.clock.now = minutes(1);
  // Attempt 2 of 2 fails: no attempt is left in the window, so the feed holds instead of scheduling a third.
  const held = await runtime.poll();
  expect(held).toMatchObject({ generation: 2, phase: 'resyncing', resyncCursor: '2', resetRequired: { reason: 'cursor_expired' },
    automaticResync: { reason: 'cursor_expired', attempt: 2, attempts: 2, error: 'Error: source unavailable' } });
  expect(held.automaticResync).not.toHaveProperty('nextAttemptAt');
  expect(feedValue.lifecycle().slice(-2)).toEqual([
    { event: 'archimancy.feed.resync-failed', feed: 'example.items-automatic.v1', generation: 2, attempt: 2, error: 'Error: source unavailable' },
    { event: 'archimancy.feed.reset-required', feed: 'example.items-automatic.v1', generation: 2, reason: 'cursor_expired', outcome: 'hold' },
  ]);

  // Holding asks the source nothing, even after the window ends: a human decides.
  const asked = external.state.snapshotRequests.length;
  feedValue.clock.now = minutes(180);
  expect(await runtime.poll()).toMatchObject({ phase: 'resyncing', pages: 0, resetRequired: { reason: 'cursor_expired' } });
  expect(external.state.snapshotRequests).toHaveLength(asked);

  // The operator's resync() resumes the generation from its snapshot cursor and clears the hold.
  const resumed = await runtime.resync();
  expect(resumed).toMatchObject({ generation: 2, phase: 'polling', reset: { reason: 'resumed', generation: 2 } });
  expect(resumed.resetRequired).toBeUndefined();
  expect(feedValue.applied.filter(value => value.generation === 2).map(value => value.item.id)).toEqual(['a', 'b', 'c']);
  expect(feedValue.lifecycle().slice(-2)).toEqual([
    { event: 'archimancy.feed.resync-started', feed: 'example.items-automatic.v1', generation: 2, reason: 'resumed' },
    { event: 'archimancy.feed.resync-completed', feed: 'example.items-automatic.v1', generation: 2 },
  ]);
});

it('counts repeated resets in one window against the same budget, so a reset storm ends in a hold', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 });
  external.state.snapshot = [{ id: 'a', value: 1 }];
  const feedValue = automaticInbox(external, { budget: { attempts: 2, window: '1h' } });
  const runtime = feedValue.start();
  await runtime.poll();
  // The source drops the feed's cursor again: everything before the newest item is gone.
  const resetAt = async (time: number) => {
    feedValue.clock.now = time;
    external.log.push({ id: `n${external.log.length}`, value: external.log.length });
    external.state.floor = external.log.length;
    return runtime.poll();
  };

  expect(await resetAt(0)).toMatchObject({ generation: 2, phase: 'polling', automaticResync: { attempt: 1, attempts: 2 } });
  expect(await resetAt(minutes(10))).toMatchObject({ generation: 3, phase: 'polling', automaticResync: { attempt: 2, windowEndsAt: at(minutes(60)) } });
  // The window has ended: the next reset starts a new one.
  expect(await resetAt(minutes(70))).toMatchObject({ generation: 4, phase: 'polling', automaticResync: { attempt: 1, windowEndsAt: at(minutes(130)) } });
  expect(await resetAt(minutes(75))).toMatchObject({ generation: 5, phase: 'polling', automaticResync: { attempt: 2 } });
  // A third reset inside the window holds: no generation starts and the snapshot is not read again.
  const asked = external.state.snapshotRequests.length;
  const held = await resetAt(minutes(80));
  expect(held).toMatchObject({ generation: 5, phase: 'polling', pages: 0, resetRequired: { reason: 'cursor_expired' }, automaticResync: { attempt: 2, attempts: 2 } });
  expect(held.reset).toBeUndefined();
  expect(external.state.snapshotRequests).toHaveLength(asked);
  expect(feedValue.store.snapshot().generations.map(value => value.reason)).toEqual(['initial', 'automatic', 'automatic', 'automatic', 'automatic']);
  expect(feedValue.lifecycle().at(-1)).toEqual({ event: 'archimancy.feed.reset-required', feed: 'example.items-automatic.v1', generation: 5,
    reason: 'cursor_expired', outcome: 'hold' });
  feedValue.clock.now = minutes(500);
  expect(await runtime.poll()).toMatchObject({ generation: 5, pages: 0, resetRequired: { reason: 'cursor_expired' } });
  expect(external.state.snapshotRequests).toHaveLength(asked);
});

it('bounds a source that cannot keep the cursor a resync hands it: one poll spends the budget, then holds', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 });
  external.state.snapshot = [{ id: 'a', value: 1 }];
  const feedValue = automaticInbox(external, { budget: { attempts: 3, window: '1h' } });
  const runtime = feedValue.start();
  await runtime.poll();
  // Every snapshot ends at a cursor the source has already dropped, so each resync is followed by another reset.
  external.state.floor = 5;
  const held = await runtime.poll();
  expect(held).toMatchObject({ generation: 4, phase: 'polling', resetRequired: { reason: 'cursor_expired' }, automaticResync: { attempt: 3, attempts: 3 } });
  expect(external.state.snapshotRequests).toEqual([undefined, undefined, undefined]);
  expect(feedValue.lifecycle().map(event => `${event.event}:${Reflect.get(event, 'outcome') ?? Reflect.get(event, 'attempt') ?? ''}`)).toEqual([
    'archimancy.feed.reset-required:resync', 'archimancy.feed.resync-started:1', 'archimancy.feed.resync-completed:',
    'archimancy.feed.reset-required:resync', 'archimancy.feed.resync-started:2', 'archimancy.feed.resync-completed:',
    'archimancy.feed.reset-required:resync', 'archimancy.feed.resync-started:3', 'archimancy.feed.resync-completed:',
    'archimancy.feed.reset-required:hold',
  ]);
  expect(await runtime.poll()).toMatchObject({ generation: 4, pages: 0, resetRequired: { reason: 'cursor_expired' } });
  expect(external.state.snapshotRequests).toHaveLength(3);
});

it('resumes an automatic resync from its snapshot cursor after a restart, interrupted by its budget or by a failure', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 });
  const feedValue = automaticInbox(external, true, 1);
  await feedValue.start().poll();
  external.state.snapshot = Array.from({ length: 6 }, (_, index) => ({ id: `s${index}`, value: index }));
  external.log.push(...external.state.snapshot);
  external.state.floor = 2;

  // The first poll starts attempt 1 and commits one snapshot page (its resync budget), then the workload restarts.
  expect(await feedValue.start().poll()).toMatchObject({ generation: 2, phase: 'resyncing', resyncCursor: '2', automaticResync: { attempt: 1 } });
  // The restarted workload continues attempt 1 at the snapshot cursor; the page fails and the next try waits 1m.
  external.state.failing = { at: 2, times: 1 };
  expect(await feedValue.start().poll()).toMatchObject({ phase: 'resyncing', resyncCursor: '2',
    automaticResync: { attempt: 1, nextAttemptAt: at(minutes(1)), error: 'Error: source unavailable' } });
  // Restarted again after the backoff, attempt 2 resumes at the same cursor and the next poll finishes it.
  feedValue.clock.now = minutes(1);
  const restarted = feedValue.start();
  expect(await restarted.poll()).toMatchObject({ phase: 'resyncing', resyncCursor: '4', automaticResync: { attempt: 2 } });
  expect(await restarted.poll()).toMatchObject({ generation: 2, phase: 'polling', automaticResync: { attempt: 2 } });
  expect(external.state.snapshotRequests).toEqual([undefined, '2', '2', '4']);
  expect(feedValue.applied.filter(value => value.generation === 2).map(value => value.item.id)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5']);
  expect(feedValue.completed).toEqual([2]);
  expect(feedValue.lifecycle().filter(event => event.event === 'archimancy.feed.resync-started').map(event => Reflect.get(event, 'attempt'))).toEqual([1, 2]);
});

it('declares automatic resync on the feed graph node with its defaults, and refuses an invalid declaration', () => {
  const external = source();
  const { handle } = automaticInbox(external, true);
  expect(handle.graphNode.definition.automaticResync).toEqual({ backoff: { initialSeconds: 60, maximumSeconds: 1_800 }, budget: { attempts: 5, windowSeconds: 86_400 } });
  expect(automaticInbox(external, { backoff: { initial: '30s' }, budget: { attempts: 2 } }).handle.definition.automaticResync)
    .toEqual({ backoff: { initialSeconds: 30, maximumSeconds: 1_800 }, budget: { attempts: 2, windowSeconds: 86_400 } });
  expect(inbox(external).handle.graphNode.definition).not.toHaveProperty('automaticResync');
  expect(() => automaticInbox(external, { backoff: { initial: '30m', maximum: '1m' } })).toThrow('resync.automatic.backoff.initial must not exceed resync.automatic.backoff.maximum');
  expect(() => automaticInbox(external, { budget: { attempts: 0 } })).toThrow('resync.automatic.budget.attempts must be a positive integer');
  expect(() => automaticInbox(external, { budget: { window: 'soon' } })).toThrow('positive duration');
  // typecast: an untyped caller passing an unknown option is refused, not ignored.
  expect(() => automaticInbox(external, { retries: 3 } as unknown as ApplicationFeedAutomaticResyncOptions)).toThrow('resync.automatic takes');
});

it('dedupes a webhook delivery against polling without moving the poll cursor', async () => {
  const external = source();
  const { handle, applied } = inbox(external);
  const store = createDeterministicApplicationFeedStore();
  const runtime = serve(handle, store);

  expect(await runtime.deliver([{ id: 'a', value: 1 }])).toEqual({ generation: 1, handled: 1, duplicates: 0 });
  expect((await handle.state()).cursor).toBeUndefined();
  external.log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 });
  expect(await handle.poll()).toMatchObject({ handled: 1, duplicates: 1, cursor: '2' });
  expect(applied.map(value => `${value.source}:${value.item.id}`)).toEqual(['webhook:a', 'poll:b']);
});

it('prunes polling-generation identities older than the handled retention', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 });
  const { handle } = inbox(external);
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  const now = () => new Date(clock);
  const store = createDeterministicApplicationFeedStore({ now });
  serve(handle, store, now);
  await handle.poll();
  clock += 8 * 86_400_000;
  external.log.push({ id: 'b', value: 2 });
  await handle.poll();
  expect(store.snapshot().handled.map(value => value.key)).toEqual(['b']);
});

it('declares a feed graph node and admits its operations only inside managed execution', async () => {
  for (const dispose of disposers.splice(0)) dispose();
  const { handle } = inbox(source());
  expect(handle.graphNode).toMatchObject({
    id: 'feed.example.items.v1', kind: 'feed', name: 'example.items.v1',
    definition: { id: 'example.items.v1', poll: { every: '30s' }, handledRetentionSeconds: 604_800, maximumPagesPerPoll: 100,
      resyncBudget: { maximumPages: 100, maximumSeconds: 120 } },
    database: { interface: 'TransactionalDatabase', nodeId: 'provider.transactional-database' },
    functionNative: true,
  });
  for (const callback of [handle.graphNode.key, handle.graphNode.fetch, handle.graphNode.resyncPage, handle.graphNode.resyncComplete, handle.graphNode.handler]) {
    expect(callback?.source.trim()).toBeTruthy();
  }
  expect(() => handle.poll()).toThrow('active managed-execution admission');
  expect(() => feed('Bad Id', { ...handle.definition, poll: { fetch: handle.definition.fetch }, resync: { page: handle.definition.resyncPage } })).toThrow('lowercase');
});

it('clears the persisted cursor when fetch or resync returns null, while omitted cursor preserves it', async () => {
  const receivedCursors: (string | undefined)[] = [];
  let mode: 'advance' | 'preserve' | 'clear' = 'advance';
  let resyncClear = false;
  const handle = feed('example.cursor-reset.v1', {
    item: type({ id: 'string', value: 'number' }),
    key: item => item.id,
    poll: {
      every: '30s',
      async fetch({ cursor }): Promise<ApplicationFeedFetchResult<Item>> {
        receivedCursors.push(cursor);
        if (mode === 'advance') {
          return { items: [{ id: 'a', value: 1 }], cursor: 'cursor-1', more: false };
        }
        if (mode === 'preserve') {
          return { items: [], more: false };
        }
        return { items: [], cursor: null, more: false };
      },
    },
    resync: {
      async page(): Promise<ApplicationFeedResyncPage<Item>> {
        return {
          items: [{ id: 'b', value: 2 }],
          cursor: resyncClear ? null : 'resync-done-cursor',
          done: true,
        };
      },
    },
    async handle() {},
  });
  const store = createDeterministicApplicationFeedStore();
  serve(handle, store);

  const first = await handle.poll();
  expect(first.cursor).toBe('cursor-1');
  expect((await handle.state()).cursor).toBe('cursor-1');

  // Omitting cursor (undefined) preserves the previously committed cursor.
  mode = 'preserve';
  const second = await handle.poll();
  expect(second.cursor).toBe('cursor-1');
  expect((await handle.state()).cursor).toBe('cursor-1');

  // Returning cursor: null explicitly clears the persisted cursor.
  mode = 'clear';
  const third = await handle.poll();
  expect(third.cursor).toBeUndefined();
  expect((await handle.state()).cursor).toBeUndefined();

  // Subsequent poll sees cursor: undefined.
  mode = 'advance';
  await handle.poll();
  expect(receivedCursors).toEqual([undefined, 'cursor-1', 'cursor-1', undefined]);
  expect((await handle.state()).cursor).toBe('cursor-1');

  // Resync completing with cursor: null also clears the poll cursor.
  resyncClear = true;
  const resynced = await handle.resync();
  expect(resynced.phase).toBe('polling');
  expect(resynced.cursor).toBeUndefined();
  expect((await handle.state()).cursor).toBeUndefined();
});

it('tells handlers, resync.complete and readers which generation reads serve', async () => {
  const log: Item[] = [{ id: 'a', value: 1 }];
  const snapshot: Item[] = [{ id: 'a', value: 2 }, { id: 'b', value: 3 }];
  let floor = 0;
  const seen: string[] = [];
  const handle = feed('example.serving.v1', {
    item: type({ id: 'string', value: 'number' }),
    key: item => `${item.id}:${item.value}`,
    poll: {
      async fetch({ cursor }): Promise<ApplicationFeedFetchResult<Item>> {
        const position = cursor === undefined ? 0 : Number(cursor);
        if (position < floor) return { reset: { reason: 'cursor_expired' } };
        return { items: log.slice(position), cursor: String(log.length) };
      },
    },
    resync: {
      async page({ cursor }): Promise<ApplicationFeedResyncPage<Item>> {
        const position = cursor === undefined ? 0 : Number(cursor);
        const done = position + 1 >= snapshot.length;
        return { items: snapshot.slice(position, position + 1), cursor: done ? String(log.length) : String(position + 1), done };
      },
      maximumPages: 1,
      async complete({ generation }, context) { seen.push(`complete:${generation}/${context.feed.servingGeneration}`); },
    },
    handle(item, context) { seen.push(`${context.feed.source}:${item.id}:${context.feed.generation}/${context.feed.servingGeneration}`); },
  });
  const store = createDeterministicApplicationFeedStore();
  const runtime = createApplicationFeedRuntime({ definition: handle.definition, store });

  await runtime.poll();
  expect(await runtime.state()).toMatchObject({ generation: 1, servingGeneration: 1, phase: 'polling' });

  // A resync stages generation 2 while reads still serve generation 1, for resync pages and webhooks alike.
  log.push({ id: 'c', value: 4 });
  floor = 2;
  await runtime.resync();
  expect(await runtime.state()).toMatchObject({ generation: 2, servingGeneration: 1, phase: 'resyncing' });
  await runtime.deliver([{ id: 'w', value: 5 }]);
  // A restarted resync abandons generation 2: generation 1 is still the newest completed one.
  await runtime.resync({ restart: true });
  expect(await runtime.state()).toMatchObject({ generation: 3, servingGeneration: 1, phase: 'resyncing' });
  await runtime.poll();
  expect(await runtime.state()).toMatchObject({ generation: 3, servingGeneration: 3, phase: 'polling' });
  expect(seen).toEqual([
    'poll:a:1/1',
    'resync:a:2/1',
    'webhook:w:2/1',
    'resync:a:3/1',
    'resync:b:3/1', 'complete:3/1',
  ]);
});

it('completes each poll, resync and webhook page once, after its handlers, with one page object per page', async () => {
  const external = source();
  external.log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 });
  external.state.snapshot = [{ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 }];
  const pages: { readonly source: string; readonly id: string; readonly sum: number }[] = [];
  const ids: string[] = [];
  const seen = new Set<object>();
  let failNextCompletion = false;
  const handle = feed('example.sums.v1', {
    item: type({ id: 'string', value: 'number' }),
    key: item => item.id,
    poll: { fetch: request => external.fetch(request) },
    resync: { page: request => external.page(request) },
    page: {
      state: () => ({ sum: 0 }),
      complete({ feed: { source }, page }) {
        if (failNextCompletion) { failNextCompletion = false; throw new Error('completion refused'); }
        pages.push({ source, id: page.id, sum: page.state.sum });
      },
    },
    handle(item, { page }) {
      // Every handler of one page sees the same page and state.
      seen.add(page);
      ids.push(page.id);
      page.state.sum += item.value;
    },
  });
  const store = createDeterministicApplicationFeedStore();
  const runtime = createApplicationFeedRuntime({ definition: handle.definition, store });
  disposers.push(installApplicationFeedRuntimeResolver(id => id === handle.definition.id ? runtime : undefined));

  // Two poll pages (the source pages two items at a time), each completed once after both of its items.
  expect(await handle.poll()).toMatchObject({ pages: 2, handled: 3 });
  expect(pages.map(({ source, sum }) => ({ source, sum }))).toEqual([{ source: 'poll', sum: 3 }, { source: 'poll', sum: 3 }]);
  expect(seen.size).toBe(2);
  expect(new Set(ids.slice(0, 2))).toEqual(new Set([pages[0]?.id]));
  expect(pages[0]?.id).not.toBe(pages[1]?.id);

  // A page with only duplicates still completes once, with nothing accumulated.
  expect(await runtime.deliver([{ id: 'w', value: 10 }, { id: 'a', value: 1 }])).toMatchObject({ handled: 1, duplicates: 1 });
  expect(pages.at(-1)).toMatchObject({ source: 'webhook', sum: 10 });
  expect(await runtime.deliver([{ id: 'w', value: 10 }])).toMatchObject({ handled: 0, duplicates: 1 });
  expect(pages.at(-1)).toMatchObject({ source: 'webhook', sum: 0 });

  // A throwing completion rolls the whole page back: nothing handled, no cursor move; the next poll retries the page.
  external.log.push({ id: 'd', value: 4 });
  failNextCompletion = true;
  await expect(handle.poll()).rejects.toThrow('completion refused');
  expect(await handle.state()).toMatchObject({ cursor: '3' });
  expect(store.snapshot().handled.map(value => value.key)).not.toContain('d');
  expect(await handle.poll()).toMatchObject({ cursor: '4', handled: 1 });
  expect(pages.at(-1)).toMatchObject({ source: 'poll', sum: 4 });

  // Each snapshot page completes too, the last one before resync.complete would run.
  const before = pages.length;
  expect(await handle.resync()).toMatchObject({ generation: 2, phase: 'polling', pages: 2, handled: 3 });
  expect(pages.slice(before).map(({ source, sum }) => ({ source, sum }))).toEqual([{ source: 'resync', sum: 3 }, { source: 'resync', sum: 3 }]);
});

it('refuses a page option without complete', () => {
  expect(() => feed('example.page.v1', {
    item: type({ id: 'string' }), key: item => item.id,
    poll: { fetch: async () => ({ items: [] }) }, resync: { page: async () => ({ items: [], done: true }) },
    // @ts-expect-error page requires complete
    page: { state: () => 0 },
    handle() {},
  })).toThrow('page requires complete');
});

it('continues a running resync request after request within one poll occurrence, while it progresses and its admission has time', async () => {
  const admission = (expiresAt: number) => ({ principal: { expiresAt: new Date(expiresAt).toISOString() } }) as unknown as ApplicationAdmissionInvocationContextV1;
  const results = (phases: readonly ('resyncing' | 'polling' | 'waiting')[]) => {
    const calls: number[] = [];
    let index = 0;
    return { calls, feed: { async poll() {
      const phase = phases[Math.min(index, phases.length - 1)] ?? 'polling';
      calls.push(index); index += 1;
      return { generation: 2, phase: phase === 'waiting' ? 'resyncing' as const : phase, pages: phase === 'waiting' ? 0 : 3, handled: 300, duplicates: 0 };
    } } };
  };
  // A resync that needs three requests finishes in one occurrence, then polls once more as part of the last request.
  const running = results(['resyncing', 'resyncing', 'polling']);
  await expect(pollApplicationFeedOccurrence(running.feed, admission(10_000_000), { now: () => 0, requestMs: 300_000 }))
    .resolves.toMatchObject({ phase: 'polling' });
  expect(running.calls).toEqual([0, 1, 2]);
  // A resync that made no progress (a failed automatic attempt waiting for its retry) waits for the next tick.
  const waiting = results(['waiting']);
  await pollApplicationFeedOccurrence(waiting.feed, admission(10_000_000), { now: () => 0, requestMs: 300_000 });
  expect(waiting.calls).toEqual([0]);
  // The occurrence stops when its admission would expire during another request: each request takes 200 s here, and
  // after the fourth (at 800 s) another 300 s request would outlive the admission's 1,000 s.
  let clock = 0;
  const expiring = results(['resyncing']);
  const feed = { async poll() { clock += 200_000; return expiring.feed.poll(); } };
  await pollApplicationFeedOccurrence(feed, admission(1_000_000), { now: () => clock, requestMs: 300_000 });
  expect(expiring.calls).toEqual([0, 1, 2, 3]);
});
