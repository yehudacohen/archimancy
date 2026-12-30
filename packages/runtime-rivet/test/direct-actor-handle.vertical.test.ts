// typecast-file-boundary: narrow fake Rivet clients exercise direct-ID handle caching without spawning an engine.
import { describe, expect, test } from 'vitest';
import { startRivetDeliveryLoopInternal } from '../src/delivery-loop.js';
import {
  BoundedDirectActorIdCache,
  DEFAULT_DIRECT_ACTOR_ID_CACHE_MAX_ENTRIES,
  invokeDirectActor,
  isRivetStaleActorHandleError,
  resolveAndCallExistingActor,
} from '../src/direct-actor-handle.js';
import { rivetEventStream } from '../src/event-log.js';
import { rivetEventStreamProtocol } from '../src/event-stream-actor.js';
import type { RivetClient } from '../src/host.js';

function createCountingEventStreamClient(options: {
  readonly actorIds?: string[];
  readonly onRpc?: (method: string, actorId: string, callIndex: number) => void;
  readonly resolveDelayMs?: number;
} = {}) {
  const actorIds = [...(options.actorIds ?? ['actor-1'])];
  let currentIdIndex = 0;
  let getOrCreateCalls = 0;
  let resolveCalls = 0;
  let getForIdCalls = 0;
  const directCalls: { method: string; actorId: string }[] = [];
  const dynamicCalls: { method: string; key: string[] }[] = [];
  let rpcCounter = 0;

  const currentActorId = () => actorIds[Math.min(currentIdIndex, actorIds.length - 1)] ?? 'actor-1';
  const advanceActorId = () => {
    if (currentIdIndex < actorIds.length - 1) currentIdIndex += 1;
  };

  const makeMethods = (record: (method: string) => string) => ({
    async describe() {
      record('describe');
      return { protocol: rivetEventStreamProtocol };
    },
    async append() {
      record('append');
      return { sequence: rpcCounter, duplicate: false, subject: 'events.item.v1.k' };
    },
    async appendBatch(requests: readonly unknown[]) {
      record('appendBatch');
      return requests.map((_, index) => ({ sequence: rpcCounter + index, duplicate: false, subject: 'events.item.v1.k' }));
    },
    async pull() {
      record('pull');
      return [];
    },
    async ack() {
      record('ack');
      return true;
    },
    async nak() {
      record('nak');
      return true;
    },
    async term() {
      record('term');
      return true;
    },
    async deadLetter() {
      record('deadLetter');
      return true;
    },
    async lag() {
      record('lag');
      return { pending: 0, ackPending: 0, redelivered: 0 };
    },
  });

  const client = {
    applicationEventStream: {
      getOrCreate(key: string[]) {
        getOrCreateCalls += 1;
        return {
          async resolve() {
            resolveCalls += 1;
            if (options.resolveDelayMs) {
              await new Promise((resolve) => setTimeout(resolve, options.resolveDelayMs));
            }
            return currentActorId();
          },
          ...makeMethods((method) => {
            rpcCounter += 1;
            dynamicCalls.push({ method, key: [...key] });
            options.onRpc?.(method, 'dynamic', rpcCounter);
            return 'dynamic';
          }),
        };
      },
      getForId(actorId: string) {
        getForIdCalls += 1;
        return makeMethods((method) => {
          rpcCounter += 1;
          directCalls.push({ method, actorId });
          options.onRpc?.(method, actorId, rpcCounter);
          return actorId;
        });
      },
    },
  } as unknown as RivetClient;

  return {
    client,
    advanceActorId,
    get getOrCreateCalls() { return getOrCreateCalls; },
    get resolveCalls() { return resolveCalls; },
    get getForIdCalls() { return getForIdCalls; },
    directCalls,
    dynamicCalls,
  };
}

describe('Rivet direct-ID actor handle cache', () => {
  test('resolves once via getOrCreate().resolve() and routes all repeated stream RPCs through getForId', async () => {
    const fake = createCountingEventStreamClient({ actorIds: ['stream-actor-a'] });
    const stream = rivetEventStream(fake.client, 'orders', { lane: 'hot', shard: 0, shards: 4 });

    await stream.describe();
    await stream.append({
      messageId: 'm-1',
      channel: 'events',
      subject: 'events.order.v1.a',
      envelope: '{}',
      retentionMs: 60_000,
    });
    await stream.pull({ consumer: 'c1', channel: 'events', max: 10, ackWaitMs: 30_000 });
    await stream.ack({ consumer: 'c1', sequence: 1, deliveryCount: 1 });
    await stream.lag('c1');

    expect(fake.getOrCreateCalls).toBe(1);
    expect(fake.resolveCalls).toBe(1);
    expect(fake.dynamicCalls).toEqual([]);
    expect(fake.directCalls).toEqual([
      { method: 'describe', actorId: 'stream-actor-a' },
      { method: 'append', actorId: 'stream-actor-a' },
      { method: 'pull', actorId: 'stream-actor-a' },
      { method: 'ack', actorId: 'stream-actor-a' },
      { method: 'lag', actorId: 'stream-actor-a' },
    ]);
  });

  test('coalesces concurrent first resolutions into a single getOrCreate().resolve()', async () => {
    const fake = createCountingEventStreamClient({ actorIds: ['stream-actor-b'], resolveDelayMs: 25 });
    const stream = rivetEventStream(fake.client, 'orders');

    await Promise.all([
      stream.pull({ consumer: 'c1', channel: 'events', max: 1, ackWaitMs: 30_000 }),
      stream.pull({ consumer: 'c1', channel: 'events', max: 1, ackWaitMs: 30_000 }),
      stream.lag('c1'),
      stream.describe(),
    ]);

    expect(fake.getOrCreateCalls).toBe(1);
    expect(fake.resolveCalls).toBe(1);
    expect(fake.dynamicCalls).toEqual([]);
    expect(fake.directCalls).toHaveLength(4);
    expect(fake.directCalls.every((entry) => entry.actorId === 'stream-actor-b')).toBe(true);
  });

  test('evicts stale cached actor ID, re-resolves once, and retries once across stale lifecycle codes', async () => {
    const staleCodes = ['not_found', 'not_configured', 'stopping', 'destroying', 'destroyed_evicted'] as const;
    for (const code of staleCodes) {
      let failedOnce = false;
      const fake = createCountingEventStreamClient({
        actorIds: ['actor-old', 'actor-new'],
        onRpc(method, actorId) {
          if (method === 'pull' && actorId === 'actor-old' && !failedOnce) {
            failedOnce = true;
            fake.advanceActorId();
            throw Object.assign(new Error(`actor ${code}`), { group: 'actor', code });
          }
        },
      });
      const stream = rivetEventStream(fake.client, 'orders');

      // Warm cache on actor-old.
      await stream.describe();
      expect(fake.getOrCreateCalls).toBe(1);

      // Next RPC hits stale error on actor-old -> evicts -> re-resolves actor-new -> retries once.
      const result = await stream.pull({ consumer: 'c1', channel: 'events', max: 5, ackWaitMs: 30_000 });
      expect(result).toEqual([]);
      expect(fake.getOrCreateCalls).toBe(2);
      expect(fake.resolveCalls).toBe(2);

      // Subsequent RPC uses cached actor-new with zero extra resolutions.
      await stream.ack({ consumer: 'c1', sequence: 1, deliveryCount: 1 });
      expect(fake.getOrCreateCalls).toBe(2);
      expect(fake.resolveCalls).toBe(2);
      expect(fake.directCalls.at(-1)).toEqual({ method: 'ack', actorId: 'actor-new' });
    }
  });

  test('does not evict or retry non-stale application, infrastructure, or ambiguous errors', async () => {
    const nonStaleErrors = [
      Object.assign(new Error('business validation failed'), { group: 'user', code: 'invalid_input' }),
      Object.assign(new Error('namespace missing'), { group: 'namespace', code: 'not_found' }),
      Object.assign(new Error('pool missing'), { group: 'pool', code: 'not_found' }),
      Object.assign(new Error('runner missing'), { group: 'runner', code: 'not_found' }),
      Object.assign(new Error('reply dropped'), { group: 'actor', code: 'dropped_reply' }),
      Object.assign(new Error('actor starting'), { group: 'actor', code: 'starting' }),
      new Error('network timeout'),
    ];

    for (const error of nonStaleErrors) {
      expect(isRivetStaleActorHandleError(error)).toBe(false);
      const fake = createCountingEventStreamClient({
        actorIds: ['actor-stable', 'actor-other'],
        onRpc(method) {
          if (method === 'pull') throw error;
        },
      });
      const stream = rivetEventStream(fake.client, 'orders');
      await stream.describe();
      await expect(stream.pull({ consumer: 'c1', channel: 'events', max: 1, ackWaitMs: 30_000 })).rejects.toBe(error);
      // Only the initial describe() resolution occurred; no eviction or retry happened.
      expect(fake.getOrCreateCalls).toBe(1);
      expect(fake.resolveCalls).toBe(1);
      expect(fake.directCalls.filter((entry) => entry.method === 'pull')).toHaveLength(1);
    }
  });

  test('evicts least-recently-used entries above maxEntries and protects newer IDs on compare-and-evict', () => {
    expect(DEFAULT_DIRECT_ACTOR_ID_CACHE_MAX_ENTRIES).toBe(4_096);
    const cache = new BoundedDirectActorIdCache(3);
    cache.set('k1', 'id-1');
    cache.set('k2', 'id-2');
    cache.set('k3', 'id-3');
    // Touch k1 so k2 becomes least-recently-used.
    expect(cache.get('k1')).toBe('id-1');
    cache.set('k4', 'id-4');
    expect(cache.size).toBe(3);
    expect(cache.get('k2')).toBeUndefined();
    expect(cache.get('k1')).toBe('id-1');
    expect(cache.get('k3')).toBe('id-3');
    expect(cache.get('k4')).toBe('id-4');

    // A stale eviction for an older ID must not remove a newer cached ID.
    cache.set('k1', 'id-1-new');
    expect(cache.evictIfMatches('k1', 'id-1')).toBe(false);
    expect(cache.get('k1')).toBe('id-1-new');
    expect(cache.evictIfMatches('k1', 'id-1-new')).toBe(true);
    expect(cache.get('k1')).toBeUndefined();
  });

  test('falls back cleanly when client test double omits getForId or resolve', async () => {
    let dynamicCalls = 0;
    const minimalClient: {
      minimalActor: {
        getOrCreate: () => { ping(): Promise<string>; resolve?: () => Promise<string> };
      };
    } = {
      minimalActor: {
        getOrCreate: () => ({
          async ping() {
            dynamicCalls += 1;
            return 'pong';
          },
        }),
      },
    };
    const result = await invokeDirectActor({
      client: minimalClient,
      accessor: minimalClient.minimalActor,
      key: ['k'],
      cacheKey: '["minimalActor",["k"]]',
      invoke: (handle) => handle.ping(),
    });
    expect(result).toBe('pong');
    expect(dynamicCalls).toBe(1);
  });

  test('resolveAndCallExistingActor avoids a second dynamic gateway lookup after resolve()', async () => {
    const calls: string[] = [];
    const accessor: {
      get(key: string[]): { resolve(): Promise<string>; observe(): Promise<string> };
      getForId(actorId: string): { resolve?: () => Promise<string>; observe(): Promise<string> };
    } = {
      get(key: string[]) {
        calls.push(`get:${key.join('/')}`);
        return {
          async resolve() {
            calls.push('resolve');
            return 'run-actor-123';
          },
          async observe() {
            calls.push('dynamic:observe');
            return 'dynamic';
          },
        };
      },
      getForId(actorId: string) {
        calls.push(`getForId:${actorId}`);
        return {
          async observe() {
            calls.push(`direct:observe:${actorId}`);
            return 'direct';
          },
        };
      },
    };

    const outcome = await resolveAndCallExistingActor(accessor, ['wf', 'r1'], (handle) => handle.observe());
    expect(outcome).toBe('direct');
    expect(calls).toEqual(['get:wf/r1', 'resolve', 'getForId:run-actor-123', 'direct:observe:run-actor-123']);
  });

  test('delivery loop resolves each shard actor once across repeated pull and ack cycles', async () => {
    let pullCount = 0;
    const fake = createCountingEventStreamClient({
      actorIds: ['shard-actor-0'],
    });
    // Override pull to yield 2 deliveries across the first 2 polls, then empty.
    const originalGetForId = fake.client.applicationEventStream.getForId.bind(fake.client.applicationEventStream);
    fake.client.applicationEventStream.getForId = (actorId: string) => {
      const base = originalGetForId(actorId);
      return {
        ...base,
        async pull() {
          fake.directCalls.push({ method: 'pull', actorId });
          pullCount += 1;
          if (pullCount <= 2) {
            return [{
              sequence: pullCount,
              deliveryCount: 1,
              subject: 'events.item.v1.a',
              envelope: JSON.stringify({ id: `m-${pullCount}` }),
            }];
          }
          return [];
        },
      };
    };

    const loop = await startRivetDeliveryLoopInternal(
      {
        connection: { endpoint: 'http://127.0.0.1:6420', namespace: 'test' },
        stream: 'orders',
        shards: 1,
        pull: { consumer: 'worker', channel: 'events', ackWaitMs: 30_000 },
        concurrency: 2,
        pollIntervalMs: 10,
        log: () => {},
      },
      async (delivery, stream) => {
        await stream.ack({ consumer: 'worker', sequence: delivery.sequence, deliveryCount: delivery.deliveryCount });
      },
      async () => ({ client: fake.client, async release() {} }),
    );

    const deadline = Date.now() + 2_000;
    while (pullCount < 4 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await loop.drain();

    expect(fake.getOrCreateCalls).toBe(1);
    expect(fake.resolveCalls).toBe(1);
    expect(fake.dynamicCalls).toEqual([]);
    expect(fake.directCalls.filter((entry) => entry.method === 'pull').length).toBeGreaterThanOrEqual(4);
    expect(fake.directCalls.filter((entry) => entry.method === 'ack')).toHaveLength(2);
  });
});
