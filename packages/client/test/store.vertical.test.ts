// typecast-file-boundary: heterogeneous snapshots erase value generics to test cache isolation and hydration.

import { describe, expect, test, vi } from 'vitest';
import type { ApplicationQueryEvent, ApplicationQuerySnapshot, ApplicationQueryTransport } from '../src/protocol.js';
import {
  ApplicationQueryClient,
  applicationQueryInputCanonicalJsonV1Policy,
  queryInputKey,
} from '../src/store.js';

class FakeTransport implements ApplicationQueryTransport {
  readonly snapshots: { query: string; input: unknown }[] = [];
  readonly subscriptions: { query: string; input: unknown; cursor: string; signal: AbortSignal; onEvent: (event: ApplicationQueryEvent) => void; onError: (error: Error) => void }[] = [];
  nextValue: unknown = [{ id: 'card-1', name: 'First' }];
  sequence = 1;
  subscribeFailure: unknown;
  snapshotOverride: ((query: string, input: unknown) => Promise<ApplicationQuerySnapshot>) | undefined;
  async snapshot<TInput, TValue>(query: string, input: TInput): Promise<ApplicationQuerySnapshot<TValue>> {
    this.snapshots.push({ query, input });
    if (this.snapshotOverride) return this.snapshotOverride(query, input) as Promise<ApplicationQuerySnapshot<TValue>>;
    return { kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query, inputKey: queryInputKey(input), value: this.nextValue as TValue, cursor: `cursor-${this.sequence++}`, capability: 'resumableInvalidation', generatedAt: '2026-07-15T12:00:00.000Z' };
  }
  subscribe<TInput>(query: string, input: TInput, cursor: string, options: { signal: AbortSignal; onEvent: (event: ApplicationQueryEvent) => void; onError: (error: Error) => void }): void {
    if (this.subscribeFailure !== undefined) throw this.subscribeFailure;
    this.subscriptions.push({ query, input, cursor, signal: options.signal, onEvent: options.onEvent, onError: options.onError });
  }
}

describe('browser-safe application query client', () => {
  test('derives retained snapshot keys identically through Web and Node byte paths', () => {
    const input = { z: 2, a: [1, 'é'] };
    const retained = 'eyJhIjpbMSwiw6kiXSwieiI6Mn0';
    expect(applicationQueryInputCanonicalJsonV1Policy.name).toBe('application-query-input');
    expect(queryInputKey(input)).toBe(retained);
    expect(Buffer.from('{"a":[1,"é"],"z":2}', 'utf8').toString('base64url')).toBe(retained);
    expect(queryInputKey({ optional: undefined, a: 1 })).toBe(
      'eyJhIjoxLCJvcHRpb25hbCI6bnVsbH0',
    );
    expect(() => queryInputKey({ createdAt: new Date(0) })).toThrow(/cannot represent/);
  });

  test('hydrates an SSR snapshot without a duplicate fetch and resumes from its cursor', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const input = { setId: 'set-1' };
    client.hydrate([{
      kind: 'snapshot',
      protocol: 'archimancy.query/v1alpha1',
      query: 'cards.for-set.v1',
      inputKey: queryInputKey(input),
      value: [{ id: 'card-1', name: 'SSR' }],
      cursor: 'cursor-ssr',
      capability: 'resumableInvalidation',
      generatedAt: '2026-07-15T12:00:00.000Z',
    }]);
    const store = client.query<typeof input, { id: string; name: string }[]>('cards.for-set.v1', input);
    const unsubscribe = store.subscribe(() => undefined);
    await Promise.resolve();
    expect(store.getSnapshot()).toMatchObject({ phase: 'ready', value: [{ id: 'card-1', name: 'SSR' }], cursor: 'cursor-ssr', stale: false });
    expect(transport.snapshots).toHaveLength(0);
    expect(transport.subscriptions).toEqual([expect.objectContaining({ cursor: 'cursor-ssr' })]);
    unsubscribe();
  });

  test('preserves snapshot-only behavior across hydration and disconnects an older stream', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const query = 'cards.list.v1';
    const input = {};
    const signedOut = { ...snapshot(query, input, ['public'], 'public-cursor'), subscriptionBehavior: 'unsupported' as const };
    const store = client.query(query, input);
    const unsubscribe = store.subscribe(() => {});
    try {
      await store.refresh();
      const subscription = transport.subscriptions[0];
      expect(subscription?.signal.aborted).toBe(false);
      transport.snapshotOverride = async () => signedOut;
      await store.refresh();
      expect(subscription?.signal.aborted).toBe(true);
      subscription?.onEvent({
        kind: 'reset', protocol: 'archimancy.query/v1alpha1', query, id: 'late-reset', reason: 'authorizationChanged',
      });
      expect(store.getSnapshot()).toMatchObject({ value: ['public'], cursor: 'public-cursor', phase: 'ready', stale: false });
      expect(transport.snapshots).toHaveLength(2);
      expect(transport.subscriptions).toHaveLength(1);

      const browser = new ApplicationQueryClient(transport);
      browser.hydrate(client.dehydrate());
      expect(browser.dehydrate()).toEqual([signedOut]);
      const hydrated = browser.query(query, input);
      const unmount = hydrated.subscribe(() => {});
      try {
        await hydrated.refresh();
        expect(transport.snapshots).toHaveLength(3);
        expect(transport.subscriptions).toHaveLength(1);
      } finally { unmount(); }

      transport.snapshotOverride = undefined;
      await store.refresh();
      expect(transport.subscriptions).toHaveLength(2);
    } finally { unsubscribe(); }
  });

  test('revalidates a retained snapshot when a dormant query becomes observable again', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const store = client.query<Readonly<Record<string, never>>, readonly { id: string }[]>(
      'workspaces.list.v1',
      {},
    );

    const unsubscribe = store.subscribe(() => undefined);
    await settle();
    expect(store.getSnapshot().value).toEqual([{ id: 'card-1', name: 'First' }]);
    unsubscribe();

    transport.nextValue = [{ id: 'workspace-created-while-inactive' }];
    const unsubscribeAgain = store.subscribe(() => undefined);
    await settle();

    expect(transport.snapshots).toHaveLength(2);
    expect(store.getSnapshot()).toMatchObject({
      phase: 'ready',
      stale: false,
      value: [{ id: 'workspace-created-while-inactive' }],
    });
    unsubscribeAgain();
  });

  test('does not classify a late transport error from an intentional disconnect as reconnecting', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport, {
      reconnect: { initialMs: 0, maxMs: 0, factor: 1 },
    });
    const store = client.query('documents.detail.v1', { id: 'document-1' });
    const unsubscribe = store.subscribe(() => undefined);
    await settle();
    const subscription = transport.subscriptions[0];
    expect(subscription?.signal.aborted).toBe(false);

    unsubscribe();
    expect(subscription?.signal.aborted).toBe(true);
    subscription?.onError(new DOMException('The operation was aborted.', 'AbortError'));
    await settle();

    expect(store.getSnapshot()).toMatchObject({ phase: 'ready', stale: false });
    expect(transport.subscriptions).toHaveLength(1);
  });

  test('accepts a newer hydration snapshot and rejects an older navigation snapshot', () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const input = { setId: 'set-1' };
    const snapshot = (value: string, cursor: string, generatedAt: string): ApplicationQuerySnapshot => ({
      kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: 'cards.for-set.v1',
      inputKey: queryInputKey(input), value, cursor, capability: 'resumableInvalidation', generatedAt,
    });
    const store = client.query<typeof input, string>('cards.for-set.v1', input);
    client.hydrate([snapshot('first', 'cursor-1', '2026-07-15T12:00:00.000Z')]);
    client.hydrate([snapshot('newer', 'cursor-2', '2026-07-15T12:00:01.000Z')]);
    client.hydrate([snapshot('stale', 'cursor-0', '2026-07-15T11:59:59.000Z')]);
    expect(store.getSnapshot()).toMatchObject({ value: 'newer', cursor: 'cursor-2' });
  });

  test('automatically recovers an initial snapshot after a transient provider failure', async () => {
    const transport = new FakeTransport();
    let attempts = 0;
    transport.snapshotOverride = async (query, input) => {
      attempts += 1;
      if (attempts === 1) throw new Error('query provider is starting');
      return snapshot(query, input, [{ id: 'card-recovered' }], 'cursor-recovered');
    };
    const client = new ApplicationQueryClient(transport, {
      reconnect: { initialMs: 0, maxMs: 0, factor: 1 },
    });
    const store = client.query('cards.list.v1', {});
    const states: string[] = [];
    const unsubscribe = store.subscribe(() => states.push(store.getSnapshot().phase));

    await settle();
    await settle();

    expect(transport.snapshots).toHaveLength(2);
    expect(states).toContain('reconnecting');
    expect(store.getSnapshot()).toMatchObject({
      phase: 'ready',
      stale: false,
      value: [{ id: 'card-recovered' }],
      cursor: 'cursor-recovered',
    });
    expect(store.getSnapshot().error).toBeUndefined();
    unsubscribe();
  });

  test('deduplicates invalidations and coalesces authoritative requery', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const store = client.query<{ setId: string }, { id: string; name: string }[]>('cards.for-set.v1', { setId: 'set-1' });
    const unsubscribe = store.subscribe(() => undefined);
    await settle();
    expect(transport.snapshots).toHaveLength(1);
    transport.nextValue = [{ id: 'card-1', name: 'Updated' }];
    const event = { kind: 'invalidate', protocol: 'archimancy.query/v1alpha1', id: 'change-2', sequence: 2, query: 'cards.for-set.v1', cursor: 'cursor-2', models: ['Card'] } as const;
    transport.subscriptions[0]?.onEvent(event);
    transport.subscriptions[0]?.onEvent(event);
    await settle();
    expect(transport.snapshots).toHaveLength(2);
    expect(store.getSnapshot()).toMatchObject({ phase: 'ready', value: [{ id: 'card-1', name: 'Updated' }], stale: false });
    unsubscribe();
  });

  test('does not lose an invalidation that arrives during its authoritative requery', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const input = { postIds: ['post-1'] };
    const store = client.query<typeof input, readonly { id: string; state: string }[]>('media.for-posts.v1', input);
    const unsubscribe = store.subscribe(() => undefined);
    await settle();

    const first = deferred<ApplicationQuerySnapshot>();
    const second = deferred<ApplicationQuerySnapshot>();
    const queued = [first.promise, second.promise];
    transport.snapshotOverride = async () => {
      const snapshot = queued.shift();
      if (!snapshot) throw new Error('Unexpected extra snapshot.');
      return snapshot;
    };
    const subscription = transport.subscriptions[0];
    subscription?.onEvent({ kind: 'invalidate', protocol: 'archimancy.query/v1alpha1', id: 'media:2', sequence: 2, query: 'media.for-posts.v1', cursor: 'event-cursor-2', models: ['Media'] });
    await Promise.resolve();
    subscription?.onEvent({ kind: 'invalidate', protocol: 'archimancy.query/v1alpha1', id: 'media:3', sequence: 3, query: 'media.for-posts.v1', cursor: 'event-cursor-3', models: ['Media'] });
    first.resolve(snapshot('media.for-posts.v1', input, [{ id: 'media-1', state: 'uploaded' }], 'snapshot-cursor-2'));
    await settle();

    expect(transport.snapshots).toHaveLength(3);
    expect(store.getSnapshot()).toMatchObject({ value: [{ id: 'media-1', state: 'uploaded' }], cursor: 'event-cursor-3', stale: true });
    second.resolve(snapshot('media.for-posts.v1', input, [{ id: 'media-1', state: 'ready' }], 'snapshot-cursor-3'));
    await settle();

    expect(store.getSnapshot()).toMatchObject({ value: [{ id: 'media-1', state: 'ready' }], cursor: 'snapshot-cursor-3', stale: false });
    unsubscribe();
  });

  test('ignores duplicate and out-of-order provider sequences independently of event-id formatting', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const store = client.query('cards.list.v1', {});
    const unsubscribe = store.subscribe(() => undefined);
    await settle();
    const subscription = transport.subscriptions[0];
    const beforeKeepalive = store.getSnapshot();
    subscription?.onEvent({ kind: 'keepalive', protocol: 'archimancy.query/v1alpha1', id: 'opaque-new', sequence: 8, query: 'cards.list.v1', cursor: 'cursor-8' });
    subscription?.onEvent({ kind: 'invalidate', protocol: 'archimancy.query/v1alpha1', id: 'opaque-old', sequence: 7, query: 'cards.list.v1', cursor: 'cursor-7', models: ['Card'] });
    await settle();
    expect(store.getSnapshot()).toBe(beforeKeepalive);
    expect(client.dehydrate()[0]?.cursor).toBe('cursor-8');
    expect(transport.snapshots).toHaveLength(1);
    unsubscribe();
  });

  test('advances the live cursor silently on steady keepalive without bumping revision or notifying subscribers', async () => {
    vi.useFakeTimers({ now: Date.parse(SNAPSHOT_GENERATED_AT) + 200 });
    try {
      const transport = new FakeTransport();
      const client = new ApplicationQueryClient(transport, {
        staleTimeMs: 30_000,
        reconnect: { initialMs: 0, maxMs: 0, factor: 1 },
      });
      client.hydrate([snapshot('cards.list.v1', {}, [{ id: 'card-1', name: 'First' }], 'cursor-1')]);
      const store = client.query('cards.list.v1', {});
      let notifications = 0;
      const unsubscribe = store.subscribe(() => { notifications += 1; });
      await vi.advanceTimersByTimeAsync(0);

      const steady = store.getSnapshot();
      const notificationsBefore = notifications;
      expect(steady).toMatchObject({ phase: 'ready', stale: false, cursor: 'cursor-1' });

      transport.subscriptions[0]?.onEvent({
        kind: 'keepalive',
        protocol: 'archimancy.query/v1alpha1',
        id: 'ka-2',
        sequence: 2,
        query: 'cards.list.v1',
        cursor: 'cursor-2',
      });
      transport.subscriptions[0]?.onEvent({
        kind: 'keepalive',
        protocol: 'archimancy.query/v1alpha1',
        id: 'ka-3',
        sequence: 3,
        query: 'cards.list.v1',
        cursor: 'cursor-3',
      });
      await vi.advanceTimersByTimeAsync(0);

      // Published snapshot stays immutable and subscribers are never re-rendered.
      expect(store.getSnapshot()).toBe(steady);
      expect(store.getSnapshot().revision).toBe(steady.revision);
      expect(store.getSnapshot().cursor).toBe('cursor-1');
      expect(notifications).toBe(notificationsBefore);
      // Dehydration and reconnect resume from the latest silent keepalive cursor.
      expect(client.dehydrate()[0]?.cursor).toBe('cursor-3');

      unsubscribe();
      const remount = store.subscribe(() => { notifications += 1; });
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.subscriptions.map(({ cursor }) => cursor)).toEqual(['cursor-1', 'cursor-3']);
      expect(transport.snapshots).toHaveLength(0);
      remount();
    } finally {
      vi.useRealTimers();
    }
  });

  test('returns a retained snapshot to ready after a resumed stream keepalive', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport, {
      reconnect: { initialMs: 0, maxMs: 0, factor: 1 },
    });
    const store = client.query('cards.list.v1', {});
    let notifications = 0;
    const unsubscribe = store.subscribe(() => { notifications += 1; });
    await settle();

    transport.subscriptions[0]?.onError(new Error('connection reset'));
    // A live-update failure after a confirmed read is not a read error.
    expect(store.getSnapshot()).toMatchObject({
      phase: 'reconnecting',
      stale: true,
      value: [{ id: 'card-1', name: 'First' }],
      updatesError: expect.any(Error),
    });
    expect(store.getSnapshot().error).toBeUndefined();
    const notificationsWhileReconnecting = notifications;
    await settle();
    expect(transport.subscriptions).toHaveLength(2);

    transport.subscriptions[1]?.onEvent({
      kind: 'keepalive',
      protocol: 'archimancy.query/v1alpha1',
      id: 'resume-confirmed',
      sequence: 2,
      query: 'cards.list.v1',
      cursor: 'cursor-2',
    });
    expect(notifications).toBe(notificationsWhileReconnecting + 1);
    expect(store.getSnapshot()).toMatchObject({
      phase: 'ready',
      stale: false,
      cursor: 'cursor-2',
      value: [{ id: 'card-1', name: 'First' }],
    });
    expect(store.getSnapshot().error).toBeUndefined();
    expect(store.getSnapshot().updatesError).toBeUndefined();
    unsubscribe();
  });

  test('never subscribes for a snapshot-only read, and keeps a failed read as a read error', async () => {
    const transport = new FakeTransport();
    const base = transport.snapshot.bind(transport);
    transport.snapshotOverride = async (query, input) => {
      transport.snapshotOverride = undefined;
      return { ...await base(query, input), subscriptionBehavior: 'unsupported' };
    };
    const client = new ApplicationQueryClient(transport, { reconnect: { initialMs: 0, maxMs: 0, factor: 1 } });
    const store = client.query('cards.list.v1', {});
    const unsubscribe = store.subscribe(() => undefined);
    await settle();
    expect(store.getSnapshot()).toMatchObject({ phase: 'ready', stale: false, value: [{ id: 'card-1', name: 'First' }] });
    expect(transport.subscriptions).toHaveLength(0);
    transport.snapshotOverride = async () => { throw new Error('read failed'); };
    await expect(store.refresh()).rejects.toThrow('read failed');
    expect(store.getSnapshot().error?.message).toContain('read failed');
    expect(store.getSnapshot().updatesError).toBeUndefined();
    expect(transport.subscriptions).toHaveLength(0);
    unsubscribe();
  });

  test('normalizes a hostile synchronous transport subscription failure', async () => {
    const hostile = new Proxy({}, { getPrototypeOf() { throw new Error('hostile prototype trap'); } });
    const transport = new FakeTransport();
    transport.snapshotOverride = async () => { throw hostile; };
    const client = new ApplicationQueryClient(transport);
    const store = client.query('cards.list.v1', {});
    const unsubscribe = store.subscribe(() => undefined);
    const failure = await store.refresh().then(() => undefined, error => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error & { readonly cause?: unknown }).cause).toBe(hostile);
    expect(['error', 'reconnecting']).toContain(store.getSnapshot().phase);
    expect(store.getSnapshot().error).toBe(failure);
    unsubscribe();
  });

  test('normalizes a hostile asynchronous transport subscription callback failure', async () => {
    const hostile = new Proxy({}, { getPrototypeOf() { throw new Error('hostile prototype trap'); } });
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const input = {};
    client.hydrate([snapshot('cards.list.v1', input, [], 'cursor-1')]);
    transport.subscriptions.length = 0;
    const store = client.query('cards.list.v1', input);
    const unsubscribe = store.subscribe(() => undefined);
    // typecast: deliberately violate the transport callback contract to exercise the public normalizer.
    transport.subscriptions[0]?.onError(hostile as never);
    expect(store.getSnapshot().updatesError).toBeInstanceOf(Error);
    expect((store.getSnapshot().updatesError as Error & { readonly cause?: unknown }).cause).toBe(hostile);
    expect(store.getSnapshot().error).toBeUndefined();
    unsubscribe();
  });

  test('honors a structured server retry hint instead of the generic reconnect delay', async () => {
    vi.useFakeTimers();
    try {
      const transport = new FakeTransport();
      const client = new ApplicationQueryClient(transport, {
        reconnect: { initialMs: 250, maxMs: 10_000, factor: 2 },
      });
      const store = client.query('cards.list.v1', {});
      const unsubscribe = store.subscribe(() => undefined);
      await Promise.resolve();
      await Promise.resolve();
      expect(transport.subscriptions).toHaveLength(1);

      transport.subscriptions[0]?.onError(
        Object.assign(new Error('subscription limit'), { retryAfterSeconds: 5 }),
      );
      expect(store.getSnapshot()).toMatchObject({ phase: 'reconnecting', stale: true });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(transport.subscriptions).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(transport.subscriptions).toHaveLength(2);
      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  test('requeries when a provider revision advances at the same database sequence', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const store = client.query('timeline.home.v1', { viewerId: 'viewer-1' });
    const unsubscribe = store.subscribe(() => undefined);
    await settle();

    const subscription = transport.subscriptions[0];
    subscription?.onEvent({
      kind: 'invalidate',
      protocol: 'archimancy.query/v1alpha1',
      id: 'timeline.home.v1:8:live:10',
      sequence: 8,
      query: 'timeline.home.v1',
      cursor: 'cursor-database-8-provider-10',
      models: ['Post'],
    });
    await settle();
    expect(transport.snapshots).toHaveLength(2);

    transport.nextValue = [{ id: 'post-2', name: 'Projected' }];
    subscription?.onEvent({
      kind: 'invalidate',
      protocol: 'archimancy.query/v1alpha1',
      id: 'timeline.home.v1:8:live:11',
      sequence: 8,
      query: 'timeline.home.v1',
      cursor: 'cursor-database-8-provider-11',
      models: ['Post'],
    });
    await settle();

    expect(transport.snapshots).toHaveLength(3);
    expect(store.getSnapshot()).toMatchObject({
      value: [{ id: 'post-2', name: 'Projected' }],
      cursor: 'cursor-3',
      stale: false,
    });
    unsubscribe();
  });

  test('resets by discarding the cursor and obtaining a new authoritative snapshot', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const store = client.query('cards.list.v1', {});
    const unsubscribe = store.subscribe(() => undefined);
    await settle();
    transport.nextValue = [{ id: 'card-2' }];
    transport.subscriptions[0]?.onEvent({ kind: 'reset', protocol: 'archimancy.query/v1alpha1', id: 'reset-1', query: 'cards.list.v1', reason: 'retentionGap' });
    await settle();
    expect(transport.snapshots).toHaveLength(2);
    expect(store.getSnapshot()).toMatchObject({ value: [{ id: 'card-2' }], stale: false });
    unsubscribe();
  });

  test('does not re-read a hydrated snapshot-only query on mount until it reaches staleTimeMs', async () => {
    vi.useFakeTimers({ now: Date.parse(SNAPSHOT_GENERATED_AT) + 200 });
    try {
      const transport = new FakeTransport();
      const server = { ...snapshot('cards.list.v1', {}, ['server'], 'server-cursor'), subscriptionBehavior: 'unsupported' as const };
      transport.snapshotOverride = async () => server;
      const browser = new ApplicationQueryClient(transport, { staleTimeMs: 30_000 });
      browser.hydrate([server]);
      const store = browser.query('cards.list.v1', {});
      const unmount = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(0);
      expect(store.getSnapshot()).toMatchObject({ phase: 'ready', value: ['server'], stale: false });
      unmount();
      await vi.advanceTimersByTimeAsync(10_000);
      const remount = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(0);
      remount();
      await vi.advanceTimersByTimeAsync(20_000);
      const stale = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(1);
      expect(transport.subscriptions).toHaveLength(0);
      stale();

      // Without a stale time every snapshot-only mount re-reads, as before.
      const eager = new ApplicationQueryClient(transport);
      eager.hydrate([server]);
      const eagerUnmount = eager.query('cards.list.v1', {}).subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(2);
      eagerUnmount();
    } finally {
      vi.useRealTimers();
    }
  });

  test('keeps a fresh hydrated snapshot when its subscription refuses the server-issued cursor', async () => {
    vi.useFakeTimers({ now: Date.parse(SNAPSHOT_GENERATED_AT) + 200 });
    try {
      const transport = new FakeTransport();
      const browser = new ApplicationQueryClient(transport, { staleTimeMs: 30_000 });
      browser.hydrate([snapshot('cards.list.v1', {}, ['server'], 'server-cursor')]);
      const store = browser.query('cards.list.v1', {});
      const unmount = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.subscriptions.map(({ cursor }) => cursor)).toEqual(['server-cursor']);

      transport.subscriptions[0]?.onEvent({ kind: 'reset', protocol: 'archimancy.query/v1alpha1', id: 'reset-cursor', query: 'cards.list.v1', reason: 'cursorInvalid' });
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.subscriptions[0]?.signal.aborted).toBe(true);
      expect(transport.snapshots).toHaveLength(0);
      expect(store.getSnapshot()).toMatchObject({ phase: 'ready', value: ['server'], stale: false });
      expect(store.getSnapshot().cursor).toBeUndefined();

      await vi.advanceTimersByTimeAsync(29_700);
      expect(transport.snapshots).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(transport.snapshots).toHaveLength(1);
      expect(transport.subscriptions.map(({ cursor }) => cursor)).toEqual(['server-cursor', 'cursor-1']);
      expect(store.getSnapshot()).toMatchObject({ phase: 'ready', cursor: 'cursor-1', stale: false });

      // A reset that says the answer may differ re-reads at once.
      transport.subscriptions[1]?.onEvent({ kind: 'reset', protocol: 'archimancy.query/v1alpha1', id: 'reset-context', query: 'cards.list.v1', reason: 'contextChanged' });
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(2);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  test('resumes a fresh dormant query from its cursor instead of re-reading it', async () => {
    vi.useFakeTimers({ now: Date.parse(SNAPSHOT_GENERATED_AT) + 200 });
    try {
      const transport = new FakeTransport();
      const client = new ApplicationQueryClient(transport, { staleTimeMs: 30_000 });
      client.hydrate([snapshot('cards.list.v1', {}, ['server'], 'server-cursor')]);
      const store = client.query('cards.list.v1', {});
      store.subscribe(() => undefined)();
      await vi.advanceTimersByTimeAsync(5_000);
      const unmount = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(0);
      expect(transport.subscriptions.map(({ cursor }) => cursor)).toEqual(['server-cursor', 'server-cursor']);
      unmount();
      await vi.advanceTimersByTimeAsync(30_000);
      const stale = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(1);
      stale();
    } finally {
      vi.useRealTimers();
    }
  });

  test('refuses a stale time that is not a finite non-negative duration', () => {
    for (const staleTimeMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new ApplicationQueryClient(new FakeTransport(), { staleTimeMs })).toThrow('staleTimeMs');
      expect(() => new ApplicationQueryClient(new FakeTransport()).query('cards.list.v1', {}, { staleTimeMs })).toThrow('staleTimeMs');
    }
  });

  test('supports live: false snapshot-only queries with manual refresh and zero transport subscriptions', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    const store = client.query('cards.list.v1', {}, { live: false });
    const unmount = store.subscribe(() => undefined);
    await settle();
    expect(transport.snapshots).toHaveLength(1);
    expect(transport.subscriptions).toHaveLength(0);
    expect(store.getSnapshot()).toMatchObject({ phase: 'ready', value: [{ id: 'card-1' }], stale: false });

    transport.nextValue = [{ id: 'card-2' }];
    await store.refresh();
    expect(transport.snapshots).toHaveLength(2);
    expect(transport.subscriptions).toHaveLength(0);
    expect(store.getSnapshot()).toMatchObject({ phase: 'ready', value: [{ id: 'card-2' }], stale: false });
    unmount();
  });

  test('honors per-query staleTimeMs with live: false on hydrated queries without redundant fetches', async () => {
    vi.useFakeTimers({ now: Date.parse(SNAPSHOT_GENERATED_AT) + 200 });
    try {
      const transport = new FakeTransport();
      const server = snapshot('cards.list.v1', {}, ['server'], 'server-cursor');
      transport.snapshotOverride = async () => snapshot('cards.list.v1', {}, ['refreshed'], 'cursor-refreshed');
      const client = new ApplicationQueryClient(transport, { staleTimeMs: 0 });
      client.hydrate([server]);

      const store = client.query('cards.list.v1', {}, { live: false, staleTimeMs: 30_000 });
      const unmount = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(0);
      expect(transport.subscriptions).toHaveLength(0);
      expect(store.getSnapshot()).toMatchObject({ phase: 'ready', value: ['server'], stale: false });
      unmount();

      await vi.advanceTimersByTimeAsync(15_000);
      const remount = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(0);
      expect(transport.subscriptions).toHaveLength(0);
      remount();

      await vi.advanceTimersByTimeAsync(15_000);
      const stale = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(1);
      expect(transport.subscriptions).toHaveLength(0);
      expect(store.getSnapshot()).toMatchObject({ phase: 'ready', value: ['refreshed'], stale: false });
      stale();
    } finally {
      vi.useRealTimers();
    }
  });

  test('refcounts mixed live: false and live: true subscribers on the same query key', async () => {
    vi.useFakeTimers({ now: Date.parse(SNAPSHOT_GENERATED_AT) + 200 });
    try {
      const transport = new FakeTransport();
      const client = new ApplicationQueryClient(transport, { staleTimeMs: 0 });
      client.hydrate([snapshot('cards.list.v1', {}, ['server'], 'server-cursor')]);

      const staticStore = client.query('cards.list.v1', {}, { live: false, staleTimeMs: 30_000 });
      const liveStore = client.query('cards.list.v1', {}, { live: true });

      const unsubStatic = staticStore.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(0);
      expect(transport.subscriptions).toHaveLength(0);

      const unsubLive = liveStore.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.subscriptions).toHaveLength(1);
      expect(transport.subscriptions[0]?.cursor).toBe('server-cursor');
      expect(transport.subscriptions[0]?.signal.aborted).toBe(false);

      unsubLive();
      expect(transport.subscriptions[0]?.signal.aborted).toBe(true);
      expect(staticStore.getSnapshot()).toMatchObject({ phase: 'ready', value: ['server'], stale: false });

      // Re-mounting a live subscriber reconnects cleanly.
      const unsubLiveAgain = liveStore.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.subscriptions).toHaveLength(2);
      expect(transport.subscriptions[1]?.signal.aborted).toBe(false);

      unsubStatic();
      expect(transport.subscriptions[1]?.signal.aborted).toBe(false);
      unsubLiveAgain();
      expect(transport.subscriptions[1]?.signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test('keeps a shared listener notified when only the live subscriber unmounts', async () => {
    const transport = new FakeTransport();
    const client = new ApplicationQueryClient(transport);
    client.hydrate([snapshot('cards.list.v1', {}, ['server'], 'server-cursor')]);

    let notifications = 0;
    const sharedListener = () => { notifications += 1; };
    const staticStore = client.query('cards.list.v1', {}, { live: false, staleTimeMs: 30_000 });
    const liveStore = client.query('cards.list.v1', {}, { live: true });

    const unsubStatic = staticStore.subscribe(sharedListener);
    const unsubLive = liveStore.subscribe(sharedListener);
    await settle();
    expect(transport.subscriptions).toHaveLength(1);

    // Calling unsubscribe twice must be idempotent and not drop staticStore's subscription.
    unsubLive();
    unsubLive();
    expect(transport.subscriptions[0]?.signal.aborted).toBe(true);

    const before = notifications;
    transport.nextValue = [{ id: 'card-updated' }];
    await staticStore.refresh();
    expect(notifications).toBeGreaterThan(before);
    expect(transport.subscriptions).toHaveLength(1);
    unsubStatic();
  });

  test('cancels a pending no-cursor stale timer when the last live subscriber unmounts', async () => {
    vi.useFakeTimers({ now: Date.parse(SNAPSHOT_GENERATED_AT) + 200 });
    try {
      const transport = new FakeTransport();
      const client = new ApplicationQueryClient(transport, { staleTimeMs: 30_000 });
      client.hydrate([snapshot('cards.list.v1', {}, ['server'], 'server-cursor')]);

      const staticStore = client.query('cards.list.v1', {}, { live: false, staleTimeMs: 30_000 });
      const liveStore = client.query('cards.list.v1', {}, { live: true, staleTimeMs: 5_000 });

      const unsubStatic = staticStore.subscribe(() => undefined);
      const unsubLive = liveStore.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.subscriptions).toHaveLength(1);

      transport.subscriptions[0]?.onEvent({
        kind: 'reset',
        protocol: 'archimancy.query/v1alpha1',
        id: 'reset-cursor-1',
        query: 'cards.list.v1',
        reason: 'cursorExpired',
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.snapshots).toHaveLength(0);

      // Unmount live subscriber before its 5s timer fires.
      unsubLive();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(transport.snapshots).toHaveLength(0);
      expect(transport.subscriptions).toHaveLength(1);
      expect(transport.subscriptions[0]?.signal.aborted).toBe(true);
      unsubStatic();
    } finally {
      vi.useRealTimers();
    }
  });

  test('reschedules pending stale timer earlier when a shorter staleTimeMs subscriber joins and restores longer interval on unmount', async () => {
    const startNow = Date.parse(SNAPSHOT_GENERATED_AT);
    vi.useFakeTimers({ now: startNow });
    try {
      const transport = new FakeTransport();
      const client = new ApplicationQueryClient(transport, { staleTimeMs: 60_000 });
      client.hydrate([snapshot('cards.list.v1', {}, ['server'], 'server-cursor')]);

      const longStore = client.query('cards.list.v1', {}, { live: true, staleTimeMs: 60_000 });
      const shortStore = client.query('cards.list.v1', {}, { live: true, staleTimeMs: 10_000 });
      const unsubLong = longStore.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);

      transport.subscriptions[0]?.onEvent({
        kind: 'reset',
        protocol: 'archimancy.query/v1alpha1',
        id: 'reset-long',
        query: 'cards.list.v1',
        reason: 'cursorExpired',
      });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(transport.snapshots).toHaveLength(0);

      // Joining with shorter staleTimeMs (10s) reschedules refresh for T0 + 10s (5s from now).
      const unsubShort = shortStore.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(transport.snapshots).toHaveLength(0);

      // Unsubscribing the 10s subscriber restores the 60s deadline (T0 + 60s).
      unsubShort();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(transport.snapshots).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(48_999);
      expect(transport.snapshots).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(2);
      expect(transport.snapshots).toHaveLength(1);

      // Re-joining with shorter staleTimeMs (10s) while keeping it mounted fires early at 10s.
      const unsubShort2 = shortStore.subscribe(() => undefined);
      const t1 = Date.now();
      client.hydrate([{ ...snapshot('cards.list.v1', {}, ['fresh'], 'fresh-cursor'), generatedAt: new Date(t1).toISOString() }]);
      transport.subscriptions[1]?.onEvent({
        kind: 'reset',
        protocol: 'archimancy.query/v1alpha1',
        id: 'reset-early',
        query: 'cards.list.v1',
        reason: 'cursorExpired',
      });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(transport.snapshots).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(transport.snapshots).toHaveLength(2);
      unsubShort2();
      unsubLong();
      longStore.dispose();
      expect(vi.getTimerCount()).toBe(0);

      // Fresh client: joining with a shorter staleTimeMs after its window already elapsed refreshes immediately with zero dangling timers.
      const t2 = Date.now();
      const transport2 = new FakeTransport();
      const client2 = new ApplicationQueryClient(transport2, { staleTimeMs: 60_000 });
      client2.hydrate([{ ...snapshot('cards.list.v1', {}, ['s2'], 'cursor-2'), generatedAt: new Date(t2).toISOString() }]);
      const longStore2 = client2.query('cards.list.v1', {}, { live: true, staleTimeMs: 60_000 });
      const shortStore2 = client2.query('cards.list.v1', {}, { live: true, staleTimeMs: 5_000 });
      const unsubLong2 = longStore2.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      transport2.subscriptions[0]?.onEvent({
        kind: 'reset',
        protocol: 'archimancy.query/v1alpha1',
        id: 'reset-immediate',
        query: 'cards.list.v1',
        reason: 'cursorExpired',
      });
      await vi.advanceTimersByTimeAsync(12_000);
      expect(transport2.snapshots).toHaveLength(0);
      const unsubShortImmediate = shortStore2.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport2.snapshots).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);

      unsubShortImmediate();
      unsubLong2();
      longStore2.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('explicit refresh clears staleRefreshDueAt so a subsequent backoff timer is not clobbered by a new live subscriber', async () => {
    const startNow = Date.parse(SNAPSHOT_GENERATED_AT);
    vi.useFakeTimers({ now: startNow });
    try {
      const transport = new FakeTransport();
      const client = new ApplicationQueryClient(transport, {
        staleTimeMs: 60_000,
        reconnect: { initialMs: 5_000, maxMs: 10_000, factor: 2 },
      });
      client.hydrate([{ ...snapshot('cards.list.v1', {}, ['initial'], 'c0'), generatedAt: new Date(startNow).toISOString() }]);

      const longStore = client.query('cards.list.v1', {}, { live: true, staleTimeMs: 60_000 });
      const shortStore = client.query('cards.list.v1', {}, { live: true, staleTimeMs: 10_000 });
      const unsubLong = longStore.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);

      // Schedule a 60s stale-refresh timer via cursorExpired.
      transport.subscriptions[0]?.onEvent({
        kind: 'reset',
        protocol: 'archimancy.query/v1alpha1',
        id: 'reset-before-refresh',
        query: 'cards.list.v1',
        reason: 'cursorExpired',
      });
      await vi.advanceTimersByTimeAsync(0);

      // Explicit refresh fails, replacing the stale timer with a 5s backoff timer.
      const originalSnapshot = transport.snapshot.bind(transport);
      transport.snapshot = async () => {
        throw new Error('transient backend outage');
      };
      await expect(longStore.refresh()).rejects.toThrow('transient backend outage');

      // A new live subscriber with shorter staleTimeMs (10s) must NOT clobber the 5s backoff timer.
      transport.snapshot = originalSnapshot;
      const unsubShort = shortStore.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(transport.snapshots).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(transport.snapshots).toHaveLength(1);

      unsubShort();
      unsubLong();
      longStore.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const SNAPSHOT_GENERATED_AT = '2026-07-15T12:00:00.000Z';

function snapshot(query: string, input: unknown, value: unknown, cursor: string): ApplicationQuerySnapshot {
  return { kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query, inputKey: queryInputKey(input), value, cursor, capability: 'resumableInvalidation', generatedAt: SNAPSHOT_GENERATED_AT };
}

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve: (value) => resolve?.(value) };
}
