// typecast-file-boundary: The neutral admission fixture stands in for a runtime-issued admission the feed only propagates.
import {
  type ApplicationFeedFetchResult,
  type ApplicationFeedResyncPage,
  createApplicationFeedRuntime,
  createDeterministicApplicationFeedStore,
  feed,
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

/** One change of an entity: its new version and value. */
interface Change { readonly id: string; readonly version: number; readonly value: string }

/**
 * A neutral versioned source: a change log that keeps only positions at or after its replay floor, and a snapshot of
 * every entity's latest change, taken when a resync asks for its first page. The snapshot names the log position it is
 * consistent from (`since`); its done page hands back that same position as the poll cursor.
 */
function versionedSource() {
  const log: Change[] = [];
  // `liveSnapshot`: each page reads the entities as they are now, and the done page names the log's head.
  const state = { floor: 0, pageSize: 2, namesSince: true, liveSnapshot: false, fetches: 0,
    snapshot: undefined as { readonly rows: readonly Change[]; readonly watermark: number } | undefined };
  const latest = (through: number) => [...new Map(log.slice(0, through).map(change => [change.id, change])).values()]
    .sort((left, right) => left.id.localeCompare(right.id));
  return {
    log, state,
    append(...changes: Change[]) { log.push(...changes); },
    async fetch({ cursor }: { readonly cursor: string | undefined }): Promise<ApplicationFeedFetchResult<Change>> {
      state.fetches += 1;
      const position = cursor === undefined ? 0 : Number(cursor);
      if (position < state.floor) return { reset: { reason: 'cursor_expired' } };
      const items = log.slice(position, position + state.pageSize);
      const next = position + items.length;
      return { items, cursor: String(next), more: next < log.length };
    },
    async page({ cursor }: { readonly cursor: string | undefined }): Promise<ApplicationFeedResyncPage<Change>> {
      if (cursor === undefined || state.liveSnapshot) state.snapshot = { rows: latest(log.length), watermark: log.length };
      const snapshot = state.snapshot;
      if (!snapshot) throw new Error('The snapshot starts at its first page.');
      const position = cursor === undefined ? 0 : Number(cursor);
      const items = snapshot.rows.slice(position, position + state.pageSize);
      const next = position + items.length;
      const done = next >= snapshot.rows.length;
      return { items, cursor: done ? String(snapshot.watermark) : String(next), done,
        ...(cursor === undefined && state.namesSince ? { since: String(snapshot.watermark) } : {}) };
    },
  };
}

/** A feed over the versioned source whose handler keeps one row per entity, as a projection does, with no ordering logic of its own. */
function projectionFeed(external: ReturnType<typeof versionedSource>) {
  const rows = new Map<string, { readonly version: number; readonly value: string; readonly generation: number }>();
  const applied: string[] = [];
  const handle = feed('example.versioned.v1', {
    item: type({ id: 'string', version: 'number', value: 'string' }),
    key: change => `${change.id}@${change.version}`,
    entity: change => change.id,
    version: change => change.version,
    poll: { fetch: request => external.fetch(request) },
    // One snapshot page per request, so a resync spans several polls.
    resync: { page: request => external.page(request), maximumPages: 1 },
    async handle(change, context) {
      applied.push(`${context.feed.source}:${context.feed.generation}:${change.id}@${change.version}`);
      rows.set(change.id, { version: change.version, value: change.value, generation: context.feed.generation });
    },
  });
  const runtime = createApplicationFeedRuntime({ definition: handle.definition, store: createDeterministicApplicationFeedStore() });
  return { handle, runtime, rows, applied };
}

const values = (rows: ReturnType<typeof projectionFeed>['rows']) => Object.fromEntries([...rows].map(([id, row]) => [id, `${row.value}@${row.version}`]));

it('completes a resync that outlasts the source replay horizon, and keeps polling after it', async () => {
  const external = versionedSource();
  external.append(...['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, version: 1, value: `${id}1` })));
  const { runtime, rows } = projectionFeed(external);
  await runtime.poll();
  expect(await runtime.resync()).toMatchObject({ generation: 2, phase: 'resyncing', pages: 1 });

  // The resync runs for longer than the source keeps its log: positions before the snapshot's are dropped while it runs.
  external.append({ id: 'a', version: 2, value: 'a2' });
  expect(await runtime.poll()).toMatchObject({ generation: 2, phase: 'resyncing' });
  external.state.floor = external.log.length;
  external.append({ id: 'g', version: 1, value: 'g1' });
  expect(await runtime.poll()).toMatchObject({ generation: 2, phase: 'polling' });

  // Polling continues from where the live deltas reached, not from the snapshot's dropped position.
  external.append({ id: 'b', version: 2, value: 'b2' });
  const after = await runtime.poll();
  expect(after).not.toHaveProperty('resetRequired');
  expect(after).toMatchObject({ generation: 2, phase: 'polling', cursor: String(external.log.length) });
  expect(values(rows)).toMatchObject({ a: 'a2@2', b: 'b2@2', g: 'g1@1' });
});

it('hands deltas to readers while a resync runs, in the generation reads serve and in the one it stages', async () => {
  const external = versionedSource();
  external.append(...['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, version: 1, value: `${id}1` })));
  const { runtime, rows, applied } = projectionFeed(external);
  await runtime.poll();
  await runtime.resync();
  applied.length = 0;

  external.append({ id: 'z', version: 1, value: 'z1' });
  expect(await runtime.poll()).toMatchObject({ generation: 2, phase: 'resyncing' });
  // Readers see the new entity before the resync completes; it is handled in the serving generation first, then the staged one.
  expect(rows.get('z')).toMatchObject({ value: 'z1', generation: 2 });
  expect(applied.filter(entry => entry.startsWith('poll:'))).toEqual(['poll:1:z@1', 'poll:2:z@1']);
  expect(await runtime.state()).toMatchObject({ generation: 2, servingGeneration: 1, phase: 'resyncing', cursor: String(external.log.length) });
});

it('never lets a snapshot row or a replayed change older than an applied change overwrite it', async () => {
  const external = versionedSource();
  external.append(...['a', 'b', 'c', 'd'].map(id => ({ id, version: 1, value: `${id}1` })));
  const { runtime, rows, applied } = projectionFeed(external);
  await runtime.poll();
  // The snapshot is taken now, with 'c' and 'd' at version 1, on its second page.
  await runtime.resync();
  external.append({ id: 'c', version: 2, value: 'c2' });
  // The live change to 'c' is applied before the snapshot page that still holds 'c' at version 1.
  await runtime.poll();
  expect(await runtime.state()).toMatchObject({ phase: 'polling', generation: 2 });
  expect(values(rows)).toMatchObject({ c: 'c2@2', d: 'd1@1' });
  expect(applied).not.toContain('resync:2:c@1');

  // A change replayed out of order, older than the one applied, is skipped too.
  external.append({ id: 'd', version: 3, value: 'd3' }, { id: 'd', version: 2, value: 'd2' });
  const replayed = await runtime.poll();
  expect(values(rows)).toMatchObject({ d: 'd3@3' });
  expect(replayed).toMatchObject({ handled: 1, duplicates: 1 });
});

it('declares entity and version together on the graph node, and refuses a snapshot that names since without them', async () => {
  const external = versionedSource();
  const { handle } = projectionFeed(external);
  expect(handle.graphNode.entity?.source).toContain('change.id');
  expect(handle.graphNode.version?.source).toContain('change.version');
  expect(() => feed('example.half.v1', {
    item: type({ id: 'string', version: 'number', value: 'string' }), key: change => change.id, entity: change => change.id,
    poll: { fetch: request => external.fetch(request) }, resync: { page: request => external.page(request) }, async handle() {},
  })).toThrow('declares entity and version together');

  external.append({ id: 'a', version: 1, value: 'a1' });
  const unversioned = feed('example.unversioned.v1', {
    item: type({ id: 'string', version: 'number', value: 'string' }), key: change => change.id,
    poll: { fetch: request => external.fetch(request) }, resync: { page: request => external.page(request) }, async handle() {},
  });
  const runtime = createApplicationFeedRuntime({ definition: unversioned.definition, store: createDeterministicApplicationFeedStore() });
  await expect(runtime.resync()).rejects.toMatchObject({
    refusal: { feed: 'example.unversioned.v1', action: 'resync', rule: 'resync.page names since only for a feed that declares entity and version' },
  });
});

it('hands every observation of an entity at an unchanged version to the handler, while a stale row still never overwrites a newer change', async () => {
  // An observation changes no entity version: `entity` returns undefined for it, and its own key dedupes it.
  type Event = { readonly kind: 'change' | 'observed'; readonly id: string; readonly version: number; readonly at: string };
  const handled: string[] = [];
  const rows = new Map<string, number>();
  const Events = feed('example.observed.v1', {
    item: type({ kind: "'change' | 'observed'", id: 'string', version: 'number', at: 'string' }),
    key: event => `${event.kind}:${event.id}@${event.version}:${event.at}`,
    entity: event => event.kind === 'change' ? event.id : undefined,
    version: event => event.version,
    poll: { fetch: async () => ({ items: [] }) },
    resync: { page: async () => ({ items: [], done: true }) },
    async handle(event) {
      handled.push(`${event.kind}:${event.id}@${event.version}:${event.at}`);
      if (event.kind === 'change') rows.set(event.id, event.version);
    },
  });
  const runtime = createApplicationFeedRuntime({ definition: Events.definition, store: createDeterministicApplicationFeedStore() });
  const events: Event[] = [
    { kind: 'change', id: 'a', version: 2, at: 't1' },
    { kind: 'observed', id: 'a', version: 2, at: 't2' },
    { kind: 'observed', id: 'a', version: 2, at: 't3' },
  ];
  expect(await runtime.deliver(events)).toMatchObject({ handled: 3, duplicates: 0 });
  // A stale row of the same entity (here a snapshot's older version) is skipped by the version guard; a repeated
  // observation is skipped by its key; a new observation at the same version is handled.
  expect(await runtime.deliver([
    { kind: 'change', id: 'a', version: 1, at: 'snapshot' },
    { kind: 'observed', id: 'a', version: 2, at: 't3' },
    { kind: 'observed', id: 'a', version: 2, at: 't4' },
  ])).toMatchObject({ handled: 1, duplicates: 2 });
  expect(handled).toEqual(['change:a@2:t1', 'observed:a@2:t2', 'observed:a@2:t3', 'observed:a@2:t4']);
  expect(rows.get('a')).toBe(2);
});

it('follows deltas from the cursor polling had while a snapshot that cannot name since runs', async () => {
  const external = versionedSource();
  external.state.namesSince = false;
  external.append(...['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, version: 1, value: `${id}1` })));
  const { runtime, rows, applied } = projectionFeed(external);
  await runtime.poll();
  await runtime.resync();
  applied.length = 0;

  external.append({ id: 'z', version: 1, value: 'z1' }, { id: 'a', version: 2, value: 'a2' });
  expect(await runtime.poll()).toMatchObject({ generation: 2, phase: 'resyncing' });
  // Readers see the changes before the resync completes, and no older snapshot row overwrites them.
  expect(values(rows)).toMatchObject({ z: 'z1@1', a: 'a2@2' });
  expect(applied.filter(entry => entry.startsWith('poll:'))).toEqual(['poll:1:z@1', 'poll:1:a@2', 'poll:2:z@1', 'poll:2:a@2']);
  expect(await runtime.state()).toMatchObject({ phase: 'resyncing', cursor: '8' });
  await runtime.poll();
  // Polling continues from where the deltas reached.
  expect(await runtime.state()).toMatchObject({ generation: 2, phase: 'polling', cursor: '8' });
  expect(values(rows)).toMatchObject({ a: 'a2@2', z: 'z1@1' });
});

it('waits for the snapshot to name since before it follows deltas, when a source reset caused the resync', async () => {
  const external = versionedSource();
  external.state.namesSince = false;
  external.append(...['a', 'b', 'c', 'd'].map(id => ({ id, version: 1, value: `${id}1` })));
  const { runtime, rows } = projectionFeed(external);
  await runtime.poll();
  external.state.floor = external.log.length + 1;
  external.append({ id: 'e', version: 1, value: 'e1' });
  expect(await runtime.poll()).toMatchObject({ resetRequired: { reason: 'cursor_expired' } });
  // The cursor the source refused is not followed: the resync holds no live cursor, and polls fetch nothing until it ends.
  await runtime.resync();
  expect(await runtime.state()).not.toHaveProperty('cursor');
  const fetches = external.state.fetches;
  external.append({ id: 'z', version: 1, value: 'z1' });
  expect(await runtime.poll()).toMatchObject({ generation: 2, phase: 'resyncing' });
  expect(external.state.fetches).toBe(fetches);
  expect(rows.has('z')).toBe(false);
  while ((await runtime.state()).phase === 'resyncing') await runtime.poll();
  // Polling then starts from the snapshot's done cursor and reaches the change made while it ran.
  expect(await runtime.state()).toMatchObject({ generation: 2, phase: 'polling', cursor: String(external.log.length) });
  expect(values(rows)).toMatchObject({ e: 'e1@1', z: 'z1@1' });
});

it('drops the live cursor and finishes the snapshot when the source resets the deltas mid-resync, never restarting it', async () => {
  const external = versionedSource();
  external.state.liveSnapshot = true;
  external.append(...['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, version: 1, value: `${id}1` })));
  const { runtime, rows } = projectionFeed(external);
  await runtime.poll();
  await runtime.resync();
  external.append({ id: 'z', version: 1, value: 'z1' });
  await runtime.poll();
  // The source drops the deltas the resync follows.
  external.state.floor = external.log.length + 1;
  external.append({ id: 'y', version: 1, value: 'y1' });
  const reset = await runtime.poll();
  expect(reset).not.toHaveProperty('resetRequired');
  expect(reset).toMatchObject({ generation: 2, phase: 'resyncing' });
  // Snapshot-only from here: no live cursor, and the snapshot completes in the same generation.
  expect(await runtime.state()).not.toHaveProperty('cursor');
  while ((await runtime.state()).phase === 'resyncing') await runtime.poll();
  // Polling resumes from the snapshot's own done cursor, never from the dropped one.
  expect(await runtime.state()).toMatchObject({ generation: 2, phase: 'polling', cursor: String(external.log.length) });
  expect(await runtime.state()).not.toHaveProperty('resetRequired');
  expect(values(rows)).toMatchObject({ a: 'a1@1', f: 'f1@1', y: 'y1@1', z: 'z1@1' });
});

it('gives a running snapshot a turn in every request while the live deltas still report more', async () => {
  const external = versionedSource();
  external.append(...['a', 'b', 'c', 'd', 'e', 'f'].map(id => ({ id, version: 1, value: `${id}1` })));
  const rows = new Map<string, string>();
  const handle = feed('example.versioned.backlog.v1', {
    item: type({ id: 'string', version: 'number', value: 'string' }),
    key: change => `${change.id}@${change.version}`,
    entity: change => change.id,
    version: change => change.version,
    // Each request takes at most two pages: a backlog longer than that keeps reporting `more`.
    poll: { fetch: request => external.fetch(request), maximumPages: 2 },
    resync: { page: request => external.page(request), maximumPages: 1 },
    async handle(change) { rows.set(change.id, `${change.value}@${change.version}`); },
  });
  const runtime = createApplicationFeedRuntime({ definition: handle.definition, store: createDeterministicApplicationFeedStore() });
  await runtime.poll();
  expect(await runtime.resync()).toMatchObject({ generation: 2, phase: 'resyncing', resyncCursor: '2' });

  // A backlog of live changes larger than any one request follows.
  for (let round = 0; round < 20; round += 1) external.append({ id: `x${round}`, version: 1, value: `x${round}` });
  const first = await runtime.poll();
  // The deltas still have more, and the snapshot advanced anyway.
  expect(Number(first.cursor)).toBeLessThan(external.log.length);
  expect(first).toMatchObject({ phase: 'resyncing', resyncCursor: '4' });
  // The next request completes the snapshot while the deltas still have more.
  const second = await runtime.poll();
  expect(second).toMatchObject({ generation: 2, phase: 'polling' });
  expect(Number(second.cursor)).toBeLessThan(external.log.length);
  while ((await runtime.poll()).cursor !== String(external.log.length)) { /* drain the deltas */ }
  expect(rows.get('f')).toBe('f1@1');
  expect(rows.get('x19')).toBe('x19@1');
});

it('prioritizes lagging live poll deltas over resync pages and resumes full resync once live poll catches up', async () => {
  const external = versionedSource();
  external.append(...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(id => ({ id, version: 1, value: `${id}1` })));
  const rows = new Map<string, string>();
  const pageSources: ('poll' | 'resync' | 'retire')[] = [];
  const handle = feed('example.versioned.poll-priority.v1', {
    item: type({ id: 'string', version: 'number', value: 'string' }),
    key: change => `${change.id}@${change.version}`,
    entity: change => change.id,
    version: change => change.version,
    poll: { fetch: request => external.fetch(request), maximumPages: 10 },
    resync: { page: request => external.page(request), maximumPages: 10 },
    async handle(change) { rows.set(change.id, `${change.value}@${change.version}`); },
  });
  const runtime = createApplicationFeedRuntime({
    definition: handle.definition,
    store: createDeterministicApplicationFeedStore(),
    log(event) {
      if (event.event === 'archimancy.feed.page') pageSources.push(event.source);
    },
  });
  await runtime.poll();
  // Start resync with one initial snapshot page (1 of 4 snapshot pages).
  external.state.pageSize = 2;
  const started = await runtime.resync();
  expect(started).toMatchObject({ generation: 2, phase: 'polling' });

  // Start a multi-page resync where only 1 snapshot page runs per resync budget call, then append a large live backlog.
  const throttledHandle = feed('example.versioned.poll-priority-throttled.v1', {
    item: type({ id: 'string', version: 'number', value: 'string' }),
    key: change => `${change.id}@${change.version}`,
    entity: change => change.id,
    version: change => change.version,
    poll: { fetch: request => external.fetch(request), maximumPages: 10 },
    resync: { page: request => external.page(request), maximumPages: 1 },
    async handle(change) { rows.set(change.id, `${change.value}@${change.version}`); },
  });
  pageSources.length = 0;
  const throttled = createApplicationFeedRuntime({
    definition: throttledHandle.definition,
    store: createDeterministicApplicationFeedStore(),
    log(event) {
      if (event.event === 'archimancy.feed.page') pageSources.push(event.source);
    },
  });
  await throttled.poll();
  expect(await throttled.resync()).toMatchObject({ generation: 2, phase: 'resyncing', resyncCursor: '2' });

  // Append 24 live changes (12 pages at pageSize=2) so live poll is lagging (`more: true`) across the whole request.
  for (let i = 0; i < 24; i += 1) external.append({ id: `live-${i}`, version: 1, value: `v${i}` });
  pageSources.length = 0;
  const firstPoll = await throttled.poll();
  // Live poll gets 8 consecutive pages before giving the snapshot 1 anti-starvation turn, then 1 more live page (9:1, not 1:1).
  expect(pageSources).toEqual(['poll', 'poll', 'poll', 'poll', 'poll', 'poll', 'poll', 'poll', 'resync', 'poll']);
  expect(firstPoll).toMatchObject({ generation: 2, phase: 'resyncing', resyncCursor: '4' });

  // Next poll finishes the remaining 3 live pages (`!more`) and immediately hands the rest of the request back to resync.
  pageSources.length = 0;
  const secondPoll = await throttled.poll();
  expect(pageSources.slice(0, 3)).toEqual(['poll', 'poll', 'poll']);
  expect(pageSources.slice(3)).toContain('resync');
  expect(secondPoll.cursor).toBe(String(external.log.length));

  // Complete any remaining snapshot pages cleanly now that live poll is at the tail.
  while ((await throttled.state()).phase === 'resyncing') await throttled.poll();
  expect(await throttled.state()).toMatchObject({ generation: 2, phase: 'polling', cursor: String(external.log.length) });
  expect(rows.get('live-23')).toBe('v23@1');
  expect(rows.get('h')).toBe('h1@1');
});

it('cancelResync returns a resyncing feed to polling at servingGeneration without losing cursor, is idempotent, and throttled pruneHandled reclaims orphaned rows', async () => {
  const external = versionedSource();
  external.state.pageSize = 2;
  external.append({ id: 'a', version: 1, value: 'a1' });
  external.append({ id: 'b', version: 1, value: 'b1' });
  const rows = new Map<string, string>();
  const handle = feed('neutral.cancel-resync.v1', {
    item: type({ id: 'string', version: 'number', value: 'string' }),
    key: item => `${item.id}@${item.version}`,
    entity: item => item.id,
    version: item => item.version,
    poll: { fetch: request => external.fetch(request), maximumPages: 20 },
    resync: { page: request => external.page(request), maximumPages: 1 },
    async handle(change) { rows.set(change.id, `${change.value}@${change.version}`); },
  });

  const baseStore = createDeterministicApplicationFeedStore();
  let pruneCalls = 0;
  let openTransactions = 0;
  const countingStore: typeof baseStore = {
    ...baseStore,
    transaction(feedId, work) {
      return baseStore.transaction(feedId, async (tx) => {
        openTransactions += 1;
        try {
          return await work(tx);
        } finally {
          openTransactions -= 1;
        }
      });
    },
    pruneHandled(feedId, input) {
      expect(openTransactions).toBe(0);
      pruneCalls += 1;
      return baseStore.pruneHandled ? baseStore.pruneHandled(feedId, input) : Promise.resolve();
    },
  };
  const runtime = createApplicationFeedRuntime({ definition: handle.definition, store: countingStore });

  // Initial poll establishes generation 1 and cursor '2'.
  await runtime.poll();
  expect(await runtime.state()).toMatchObject({ generation: 1, servingGeneration: 1, phase: 'polling', cursor: '2' });

  // Calling cancelResync while already polling is an idempotent no-op.
  expect(await runtime.cancelResync()).toEqual({ cancelled: false, generation: 1, phase: 'polling' });

  // Append more items and start a partial resync into generation 2 (still resyncing).
  external.append({ id: 'c', version: 1, value: 'c1' });
  external.append({ id: 'd', version: 1, value: 'd1' });
  const started = await runtime.resync();
  expect(started).toMatchObject({ generation: 2, phase: 'resyncing', cursor: '2', resyncCursor: '2' });
  expect(baseStore.snapshot().handled.some(entry => entry.generation === 2)).toBe(true);

  // Cancel the stuck resync: returns to polling at servingGeneration (1) while preserving cursor ('2').
  expect(await runtime.cancelResync()).toEqual({ cancelled: true, generation: 1, phase: 'polling' });
  const afterCancel = await runtime.state();
  expect(afterCancel).toMatchObject({ generation: 1, servingGeneration: 1, phase: 'polling', cursor: '2' });
  expect(afterCancel.resyncCursor).toBeUndefined();
  expect(afterCancel.automaticResync).toBeUndefined();
  expect(afterCancel.resetRequired).toBeUndefined();

  // Second cancelResync is idempotent.
  expect(await runtime.cancelResync()).toEqual({ cancelled: false, generation: 1, phase: 'polling' });

  // Append 30 items (15 pages at pageSize=2): throttled pruneHandled runs once at page 10 and once on final page (2 calls, not 15),
  // and reclaims orphaned handled/version rows from cancelled generation 2.
  for (let i = 0; i < 30; i += 1) external.append({ id: `item-${i}`, version: 1, value: `v${i}` });
  pruneCalls = 0;
  const drained = await runtime.poll();
  expect(drained).toMatchObject({ generation: 1, phase: 'polling', pages: 16 });
  expect(pruneCalls).toBe(2);
  expect(baseStore.snapshot().handled.some(entry => entry.generation === 2)).toBe(false);
  expect(baseStore.snapshot().versions.some(entry => entry.generation === 2)).toBe(false);

  // A subsequent resync can start cleanly at generation 2 without PK collisions or stale rows.
  while ((await runtime.resync()).phase === 'resyncing') { /* complete resync */ }
  expect(await runtime.state()).toMatchObject({ generation: 2, servingGeneration: 2, phase: 'polling' });
});
