import { createHash } from 'node:crypto';
import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';
import type { ApplicationEventConsumerBinding } from '@archimancy/archimancy/event-log-runtime';
import { describe, expect, test } from 'vitest';
import { startRivetDeliveryLoopInternal } from '../src/delivery-loop.js';
import { startRivetEventConsumerInternal } from '../src/event-consumer.js';
import {
  createRivetEventLogInternal,
  defaultRivetEventLane,
  maxRivetEventShards,
  rivetEventShardIndex,
  rivetEventStreamKey,
} from '../src/event-log.js';
import {
  applicationEventStream,
  type RivetEventAppend,
  type RivetEventDelivery,
  type RivetEventPull,
  type RivetEventSettlement,
  rivetEventStreamProtocol,
  rivetEventStreamSleepTimeoutMs,
} from '../src/event-stream-actor.js';
import type { RivetClient } from '../src/host.js';

interface StoredMessage {
  readonly sequence: number;
  readonly messageId: string;
  readonly channel: string;
  readonly subject: string;
  readonly envelope: string;
}

interface InflightDelivery {
  readonly sequence: number;
  deliveryCount: number;
  availableAt: number;
}

interface FakeShardState {
  readonly key: readonly string[];
  readonly messages: StoredMessage[];
  readonly messageIds: Map<string, number>;
  readonly consumers: Map<string, { readonly channel: string; cursor: number }>;
  readonly deliveries: Map<string, Map<number, InflightDelivery>>;
  pullCount: number;
  appendCount: number;
  appendBatchCount: number;
  appendBatchSizes: number[];
  appendBatchByteSizes: number[];
  ackCount: number;
  nakCount: number;
  termCount: number;
  deadLetterCount: number;
  nextSequence: number;
}

/**
 * In-memory multi-actor fake matching `applicationEventStream`'s exact
 * append/pull/ack/nak/term/deadLetter/lag protocol across arbitrary actor keys.
 */
function createInMemoryRivetEventCluster(options: {
  readonly now?: () => number;
  readonly failPullForKey?: (key: string) => Error | undefined;
} = {}) {
  const now = options.now ?? (() => Date.now());
  const shards = new Map<string, FakeShardState>();
  const keyOf = (key: readonly string[]) => JSON.stringify(key);

  const ensureShard = (key: readonly string[]): FakeShardState => {
    const id = keyOf(key);
    let state = shards.get(id);
    if (!state) {
      state = {
        key: [...key],
        messages: [],
        messageIds: new Map(),
        consumers: new Map(),
        deliveries: new Map(),
        pullCount: 0,
        appendCount: 0,
        appendBatchCount: 0,
        appendBatchSizes: [],
        appendBatchByteSizes: [],
        ackCount: 0,
        nakCount: 0,
        termCount: 0,
        deadLetterCount: 0,
        nextSequence: 1,
      };
      shards.set(id, state);
    }
    return state;
  };

  const client = {
    applicationEventStream: {
      getOrCreate(rawKey: readonly string[]) {
        const keyId = keyOf(rawKey);
        return {
          async describe() {
            ensureShard(rawKey);
            return { protocol: rivetEventStreamProtocol };
          },
          async append(request: RivetEventAppend) {
            const state = ensureShard(rawKey);
            state.appendCount += 1;
            const existing = state.messageIds.get(request.messageId);
            if (existing !== undefined) {
              return { sequence: existing, duplicate: true, subject: request.subject };
            }
            const sequence = state.nextSequence;
            state.nextSequence += 1;
            state.messageIds.set(request.messageId, sequence);
            state.messages.push({
              sequence,
              messageId: request.messageId,
              channel: request.channel,
              subject: request.subject,
              envelope: request.envelope,
            });
            return { sequence, duplicate: false, subject: request.subject };
          },
          async appendBatch(requests: readonly RivetEventAppend[]) {
            const state = ensureShard(rawKey);
            state.appendBatchCount += 1;
            state.appendBatchSizes.push(requests.length);
            state.appendBatchByteSizes.push(Buffer.byteLength(JSON.stringify(requests), 'utf8'));
            return requests.map((request) => {
              const existing = state.messageIds.get(request.messageId);
              if (existing !== undefined) {
                return { sequence: existing, duplicate: true, subject: request.subject };
              }
              const sequence = state.nextSequence;
              state.nextSequence += 1;
              state.messageIds.set(request.messageId, sequence);
              state.messages.push({
                sequence,
                messageId: request.messageId,
                channel: request.channel,
                subject: request.subject,
                envelope: request.envelope,
              });
              return { sequence, duplicate: false, subject: request.subject };
            });
          },
          async pull(request: RivetEventPull): Promise<readonly RivetEventDelivery[]> {
            const state = ensureShard(rawKey);
            state.pullCount += 1;
            const injectedFailure = options.failPullForKey?.(keyId);
            if (injectedFailure) throw injectedFailure;
            const currentNow = now();
            let consumer = state.consumers.get(request.consumer);
            if (!consumer) {
              consumer = { channel: request.channel, cursor: 0 };
              state.consumers.set(request.consumer, consumer);
            } else if (consumer.channel !== request.channel) {
              throw Object.assign(new Error('consumer_incompatible'), { code: 'consumer_incompatible' });
            }
            let inflight = state.deliveries.get(request.consumer);
            if (!inflight) {
              inflight = new Map();
              state.deliveries.set(request.consumer, inflight);
            }
            const out: RivetEventDelivery[] = [];
            for (const entry of [...inflight.values()].sort((a, b) => a.sequence - b.sequence)) {
              if (out.length >= request.max) break;
              if (entry.availableAt <= currentNow) {
                entry.deliveryCount += 1;
                entry.availableAt = currentNow + request.ackWaitMs;
                const msg = state.messages.find((candidate) => candidate.sequence === entry.sequence);
                if (msg) {
                  out.push({
                    sequence: msg.sequence,
                    deliveryCount: entry.deliveryCount,
                    subject: msg.subject,
                    envelope: msg.envelope,
                  });
                }
              }
            }
            const remaining = request.max - out.length;
            if (remaining > 0) {
              const fresh = state.messages.filter(
                (msg) =>
                  msg.channel === request.channel
                  && msg.sequence > consumer.cursor
                  && (!request.subjects || request.subjects.length === 0 || request.subjects.some((p) => msg.subject.startsWith(p))),
              ).slice(0, remaining);
              for (const msg of fresh) {
                inflight.set(msg.sequence, {
                  sequence: msg.sequence,
                  deliveryCount: 1,
                  availableAt: currentNow + request.ackWaitMs,
                });
                out.push({
                  sequence: msg.sequence,
                  deliveryCount: 1,
                  subject: msg.subject,
                  envelope: msg.envelope,
                });
                consumer.cursor = msg.sequence;
              }
            }
            return out;
          },
          async ack(settlement: RivetEventSettlement) {
            const state = ensureShard(rawKey);
            const inflight = state.deliveries.get(settlement.consumer);
            const entry = inflight?.get(settlement.sequence);
            if (!entry || entry.deliveryCount !== settlement.deliveryCount) return false;
            inflight?.delete(settlement.sequence);
            state.ackCount += 1;
            return true;
          },
          async nak(settlement: RivetEventSettlement & { readonly delayMs: number }) {
            const state = ensureShard(rawKey);
            const inflight = state.deliveries.get(settlement.consumer);
            const entry = inflight?.get(settlement.sequence);
            if (!entry || entry.deliveryCount !== settlement.deliveryCount) return false;
            entry.availableAt = now() + settlement.delayMs;
            state.nakCount += 1;
            return true;
          },
          async term(settlement: RivetEventSettlement) {
            const state = ensureShard(rawKey);
            const inflight = state.deliveries.get(settlement.consumer);
            const entry = inflight?.get(settlement.sequence);
            if (!entry || entry.deliveryCount !== settlement.deliveryCount) return false;
            inflight?.delete(settlement.sequence);
            state.termCount += 1;
            return true;
          },
          async deadLetter(request: RivetEventSettlement & { readonly deadLetter: RivetEventAppend }) {
            const state = ensureShard(rawKey);
            const inflight = state.deliveries.get(request.consumer);
            const entry = inflight?.get(request.sequence);
            if (!entry || entry.deliveryCount !== request.deliveryCount) return false;
            const sequence = state.nextSequence;
            state.nextSequence += 1;
            state.messageIds.set(request.deadLetter.messageId, sequence);
            state.messages.push({
              sequence,
              messageId: request.deadLetter.messageId,
              channel: request.deadLetter.channel,
              subject: request.deadLetter.subject,
              envelope: request.deadLetter.envelope,
            });
            inflight?.delete(request.sequence);
            state.deadLetterCount += 1;
            return true;
          },
          async lag(consumerName: string) {
            const state = ensureShard(rawKey);
            const consumer = state.consumers.get(consumerName);
            if (!consumer) {
              throw Object.assign(new Error(`Event-stream consumer ${consumerName} does not exist.`), { code: 'consumer_missing' });
            }
            const pending = state.messages.filter(
              (msg) => msg.channel === consumer.channel && msg.sequence > consumer.cursor,
            ).length;
            const inflight = [...(state.deliveries.get(consumerName)?.values() ?? [])];
            const ackPending = inflight.length;
            const redelivered = inflight.filter((entry) => entry.deliveryCount > 1).length;
            return { pending, ackPending, redelivered };
          },
        };
      },
    },
    async dispose() {},
  };

  // typecast: structural in-memory actor stub matching RivetClient.applicationEventStream.
  const typedClient = client as unknown as RivetClient;
  const lease = {
    client: typedClient,
    async release() {},
  };

  return {
    shards,
    client: typedClient,
    adapters: {
      acquireHost: async () => lease,
      acquireClient: () => lease,
    },
    acquireHost: async () => lease,
  };
}

function envelope(id: string, partitionKey: string, seq: number, laneTag = 'default'): ApplicationMessageEnvelope<object> {
  return {
    id,
    contract: { name: 'neutral.order.changed', version: 'v1' },
    partitionKey,
    recordedAt: '2026-12-14T00:00:00.000Z',
    payload: { partitionKey, seq, laneTag },
  };
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for condition.');
}

describe('sharded and multi-lane Rivet event streams', () => {
  test('preserves exact [stream] actor key for shards=1 default lane and derives deterministic sha256(partitionKey) % K keys otherwise', () => {
    expect(rivetEventStreamKey('events')).toEqual(['events']);
    expect(rivetEventStreamKey('events', defaultRivetEventLane, 'subject-1', 1)).toEqual(['events']);

    const expectedShard = createHash('sha256').update('subject-42').digest().readUInt32BE(0) % 8;
    expect(rivetEventShardIndex('subject-42', 8)).toBe(expectedShard);
    expect(rivetEventStreamKey('orders', 'hot', 'subject-42', 8)).toEqual(['orders', 'hot', String(expectedShard)]);
    expect(rivetEventStreamKey('orders', 'bulk', 'subject-42', 1)).toEqual(['orders', 'bulk', '0']);

    expect(() => rivetEventShardIndex('k', 0)).toThrow(/between 1 and 64/u);
    expect(() => rivetEventShardIndex('k', maxRivetEventShards + 1)).toThrow(/between 1 and 64/u);
    expect(() => rivetEventStreamKey('orders', 'bad lane', 'k', 4)).toThrow(/lane names/u);
  });

  test('validates publisher shards/lanes and rejects undeclared publish lanes', async () => {
    const cluster = createInMemoryRivetEventCluster();
    expect(() => createRivetEventLogInternal({ endpoint: 'http://127.0.0.1:6420', stream: 'events', shards: 0 }, cluster.adapters)).toThrow(/between 1 and 64/u);
    expect(() => createRivetEventLogInternal({ endpoint: 'http://127.0.0.1:6420', stream: 'events', lanes: [] }, cluster.adapters)).toThrow(/non-empty array/u);
    expect(() => createRivetEventLogInternal({ endpoint: 'http://127.0.0.1:6420', stream: 'events', lanes: ['hot', 'hot'] }, cluster.adapters)).toThrow(/duplicate lane/u);

    const publisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'events', shards: 4, lanes: ['hot', 'bulk'] },
      cluster.adapters,
    );
    await expect(publisher.publish(envelope('m1', 'k1', 1), 'events', { lane: 'unknown' })).rejects.toThrow(/not declared/u);
    await publisher.drain();
  });

  test('shards=1 default lane stays 100% compatible on actor key [stream] and consumerLag shape', async () => {
    const cluster = createInMemoryRivetEventCluster();
    const publisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'legacy-stream' },
      cluster.adapters,
    );
    await publisher.verify();
    await publisher.publish(envelope('legacy-1', 'entity-a', 1));
    expect([...cluster.shards.keys()]).toEqual([JSON.stringify(['legacy-stream'])]);

    const seen: string[] = [];
    const binding: ApplicationEventConsumerBinding = {
      bindingId: 'legacy-binding',
      contract: { name: 'neutral.order.changed', version: 'v1' },
      execute: async (msg) => { seen.push(msg.id); },
    };
    const consumer = await startRivetEventConsumerInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'legacy-stream', consumer: 'legacy-consumer', bindings: [binding], pollIntervalMs: 10 },
      cluster.acquireHost,
    );
    await waitUntil(() => seen.length === 1);
    const lag = await publisher.consumerLag('legacy-consumer');
    expect(lag).toEqual({ pending: 0, ackPending: 0, redelivered: 0 });
    expect('byLane' in lag).toBe(false);
    await consumer.drain();
    await publisher.drain();
  });

  test('fans out across K shard actors while preserving strict per-partitionKey FIFO ordering and exact per-shard settlement', async () => {
    const cluster = createInMemoryRivetEventCluster();
    const shardCount = 4;
    const publisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'orders', shards: shardCount },
      cluster.adapters,
    );

    const partitionCount = 10;
    const perPartitionCount = 6;
    for (let seq = 1; seq <= perPartitionCount; seq += 1) {
      for (let p = 0; p < partitionCount; p += 1) {
        const key = `entity-${p}`;
        await publisher.publish(envelope(`${key}-seq-${seq}`, key, seq));
      }
    }

    // Multiple distinct shard actors received traffic.
    expect(cluster.shards.size).toBeGreaterThanOrEqual(3);
    expect(cluster.shards.size).toBeLessThanOrEqual(shardCount);

    const observedByPartition = new Map<string, number[]>();
    const totalExpected = partitionCount * perPartitionCount;
    let processed = 0;

    // Concurrency=1 per consumer guarantees sequential handling of pulled batches from each shard;
    // even with concurrency=4 across 4 shards, per-shard deliveries pulled sequentially preserve FIFO when
    // each partition stays on its deterministic shard. Verify with concurrency=1 per shard (1 worker per shardSubset).
    const consumers = await Promise.all(
      [0, 1, 2, 3].map((shard) =>
        startRivetEventConsumerInternal(
          {
            endpoint: 'http://127.0.0.1:6420',
            stream: 'orders',
            shards: shardCount,
            shardSubset: [shard],
            consumer: 'orders-worker',
            concurrency: 1,
            pollIntervalMs: 10,
            bindings: [{
              bindingId: 'order-projector',
              contract: { name: 'neutral.order.changed', version: 'v1' },
              execute: async (msg) => {
                // typecast: payload shape matches the synthetic envelope emitted by this test.
                const payload = msg.payload as { partitionKey: string; seq: number };
                const list = observedByPartition.get(payload.partitionKey) ?? [];
                list.push(payload.seq);
                observedByPartition.set(payload.partitionKey, list);
                processed += 1;
              },
            }],
          },
          cluster.acquireHost,
        )),
    );

    await waitUntil(() => processed === totalExpected);
    for (let p = 0; p < partitionCount; p += 1) {
      expect(observedByPartition.get(`entity-${p}`)).toEqual([1, 2, 3, 4, 5, 6]);
    }
    const totalAcks = [...cluster.shards.values()].reduce((sum, s) => sum + s.ackCount, 0);
    expect(totalAcks).toBe(totalExpected);

    await Promise.all(consumers.map((consumer) => consumer.drain()));
    await publisher.drain();
  });

  test('drains higher-priority lanes ("hot") completely before pulling lower-priority lanes ("bulk") and aggregates per-lane lag', async () => {
    const cluster = createInMemoryRivetEventCluster();
    const publisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'catalog', shards: 4, lanes: ['hot', 'bulk'] },
      cluster.adapters,
    );

    // Enqueue 12 bulk messages first, then 8 hot messages.
    for (let i = 1; i <= 12; i += 1) {
      await publisher.publish(envelope(`bulk-${i}`, `bulk-entity-${i}`, i, 'bulk'), 'events', { lane: 'bulk' });
    }
    for (let i = 1; i <= 8; i += 1) {
      await publisher.publish(envelope(`hot-${i}`, `hot-entity-${i}`, i, 'hot'), 'events', { lane: 'hot' });
    }

    // Before any consumer has polled, consumerLag fails with consumer_missing.
    await expect(publisher.consumerLag('catalog-consumer')).rejects.toMatchObject({ code: 'consumer_missing' });

    const order: string[] = [];
    const consumer = await startRivetEventConsumerInternal(
      {
        endpoint: 'http://127.0.0.1:6420',
        stream: 'catalog',
        shards: 4,
        lanes: ['hot', 'bulk'],
        consumer: 'catalog-consumer',
        concurrency: 2,
        pollIntervalMs: 10,
        bindings: [{
          bindingId: 'catalog-projector',
          contract: { name: 'neutral.order.changed', version: 'v1' },
          execute: async (msg) => {
            // typecast: payload shape matches the synthetic envelope emitted by this test.
            const payload = msg.payload as { laneTag: string };
            order.push(payload.laneTag);
          },
        }],
      },
      cluster.acquireHost,
    );

    await waitUntil(() => order.length === 20);
    // All 8 'hot' messages were pulled and handled before any 'bulk' message.
    expect(order.slice(0, 8)).toEqual(Array(8).fill('hot'));
    expect(order.slice(8)).toEqual(Array(12).fill('bulk'));

    const lag = await publisher.consumerLag('catalog-consumer');
    expect(lag).toEqual({
      pending: 0,
      ackPending: 0,
      redelivered: 0,
      byLane: {
        hot: { pending: 0, ackPending: 0, redelivered: 0 },
        bulk: { pending: 0, ackPending: 0, redelivered: 0 },
      },
    });

    await consumer.drain();
    await publisher.drain();
  });

  test('settles nak/deadLetter on exact owning shard, isolates failing shards, and reports accurate multi-shard pending/ackPending/redelivered lag', async () => {
    let failingShardKey = '';
    let failCount = 0;
    const cluster = createInMemoryRivetEventCluster({
      failPullForKey: (key) => {
        if (key === failingShardKey && failCount < 2) {
          failCount += 1;
          return new Error('transient shard overload');
        }
        return undefined;
      },
    });
    const publisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'work', shards: 4, lanes: ['hot', 'bulk'] },
      cluster.adapters,
    );

    const healthyKey = 'healthy-subject';
    const retryKey = 'retry-subject';
    const poisonKey = 'poison-subject';
    const healthyShard = rivetEventShardIndex(healthyKey, 4);
    const otherShard = (healthyShard + 1) % 4;
    failingShardKey = JSON.stringify(['work', 'hot', String(otherShard)]);

    await publisher.publish(envelope('healthy-1', healthyKey, 1, 'hot'), 'events', { lane: 'hot' });
    await publisher.publish(envelope('retry-1', retryKey, 1, 'hot'), 'events', { lane: 'hot' });
    await publisher.publish(envelope('poison-1', poisonKey, 1, 'bulk'), 'events', { lane: 'bulk' });

    let retryAttempts = 0;
    const ackedIds: string[] = [];
    const logs: Array<Readonly<Record<string, unknown>>> = [];
    const consumer = await startRivetEventConsumerInternal(
      {
        endpoint: 'http://127.0.0.1:6420',
        stream: 'work',
        shards: 4,
        lanes: ['hot', 'bulk'],
        consumer: 'work-consumer',
        maxAttempts: 2,
        retryDelayMs: 5,
        concurrency: 2,
        pollIntervalMs: 10,
        logger: (entry) => { logs.push(entry); },
        bindings: [{
          bindingId: 'work-handler',
          contract: { name: 'neutral.order.changed', version: 'v1' },
          execute: async (msg) => {
            if (msg.id === 'retry-1' && retryAttempts === 0) {
              retryAttempts += 1;
              throw new Error('first attempt failed');
            }
            if (msg.id === 'poison-1') {
              throw new Error('permanent failure');
            }
            ackedIds.push(msg.id);
          },
        }],
      },
      cluster.acquireHost,
    );

    await waitUntil(() =>
      ackedIds.includes('healthy-1')
      && ackedIds.includes('retry-1')
      && logs.some((entry) => entry.event === 'archimancy-event-dead-lettered' && entry.messageId === 'poison-1'),
    );

    // Retry message nak'd once and succeeded on its owning shard; poison message dead-lettered on its owning shard.
    const retryShardState = cluster.shards.get(JSON.stringify(['work', 'hot', String(rivetEventShardIndex(retryKey, 4))]));
    const poisonShardState = cluster.shards.get(JSON.stringify(['work', 'bulk', String(rivetEventShardIndex(poisonKey, 4))]));
    expect(retryShardState?.nakCount).toBe(1);
    expect(retryShardState?.ackCount).toBeGreaterThanOrEqual(1);
    expect(poisonShardState?.deadLetterCount).toBe(1);

    // Publish 2 new bulk messages while consumer is draining to verify aggregated pending lag.
    await consumer.drain();
    await publisher.publish(envelope('pending-1', 'p-a', 1, 'bulk'), 'events', { lane: 'bulk' });
    await publisher.publish(envelope('pending-2', 'p-b', 2, 'bulk'), 'events', { lane: 'bulk' });

    const lag = await publisher.consumerLag('work-consumer');
    expect(lag.pending).toBe(2);
    expect(lag.byLane?.hot?.pending).toBe(0);
    expect(lag.byLane?.bulk?.pending).toBe(2);
    await publisher.drain();
  });

  test('applies adaptive idle backoff on quiet shards and respects shardSubset', async () => {
    const cluster = createInMemoryRivetEventCluster();
    const loop = await startRivetDeliveryLoopInternal(
      {
        connection: { endpoint: 'http://127.0.0.1:6420', pool: 'events' },
        stream: 'quiet',
        shards: 4,
        shardSubset: [1, 3],
        pull: { consumer: 'subset-consumer', channel: 'events', ackWaitMs: 5_000 },
        concurrency: 2,
        pollIntervalMs: 25,
        maxIdlePollIntervalMs: 400,
        log: () => {},
      },
      async () => {},
      cluster.acquireHost,
    );

    await new Promise((resolve) => setTimeout(resolve, 260));
    await loop.drain();

    // Only shards 1 and 3 were polled.
    const polledKeys = [...cluster.shards.keys()].sort();
    expect(polledKeys).toEqual([
      JSON.stringify(['quiet', 'default', '1']),
      JSON.stringify(['quiet', 'default', '3']),
    ]);
    // With exponential backoff (25 -> 50 -> 100 -> 200ms over 260ms), each idle shard polls <= 6 times (vs ~10+ unthrottled).
    for (const state of cluster.shards.values()) {
      expect(state.pullCount).toBeGreaterThanOrEqual(2);
      expect(state.pullCount).toBeLessThanOrEqual(6);
    }
  });

  test('applies adaptive idle backoff on single-target loops as well', async () => {
    const cluster = createInMemoryRivetEventCluster();
    const loop = await startRivetDeliveryLoopInternal(
      {
        connection: { endpoint: 'http://127.0.0.1:6420', pool: 'events' },
        stream: 'quiet-single',
        pull: { consumer: 'single-consumer', channel: 'events', ackWaitMs: 5_000 },
        concurrency: 1,
        pollIntervalMs: 25,
        log: () => {},
      },
      async () => {},
      cluster.acquireHost,
    );

    await new Promise((resolve) => setTimeout(resolve, 260));
    await loop.drain();

    const state = cluster.shards.get(JSON.stringify(['quiet-single']));
    expect(state).toBeDefined();
    // Default idle backoff (25 -> 50 -> 100 -> 200ms capped at 200ms = 25*8) polls <= 6 times over 260ms (vs ~10+ without backoff).
    expect(state?.pullCount ?? 0).toBeGreaterThanOrEqual(2);
    expect(state?.pullCount ?? 0).toBeLessThanOrEqual(6);
  });

  test('publishBatch groups by shard, preserves input order & idempotency, and cuts RPC count >= 10x on a 50-event batch', async () => {
    const cluster = createInMemoryRivetEventCluster();
    const publisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'batched', shards: 4 },
      cluster.adapters,
    );

    const envelopes = Array.from({ length: 50 }, (_, i) => ({
      id: `batch-evt-${i}`,
      contract: { name: 'neutral.batched', version: 'v1' },
      partitionKey: `entity-${i}`,
      recordedAt: '2026-01-01T00:00:00.000Z',
      payload: { index: i },
    }));

    const firstAcks = await publisher.publishBatch(envelopes, 'events');
    expect(firstAcks).toHaveLength(50);
    expect(firstAcks.map((ack) => ack.messageId)).toEqual(envelopes.map((env) => env.id));
    expect(firstAcks.every((ack) => ack.duplicate === false)).toBe(true);

    const totalAppendRpcs = [...cluster.shards.values()].reduce((sum, s) => sum + s.appendCount + s.appendBatchCount, 0);
    // 50 events across 4 shards take at most 4 appendBatch RPCs (>= 12.5x fewer than 50 single appends).
    expect(totalAppendRpcs).toBeLessThanOrEqual(4);
    expect(50 / totalAppendRpcs).toBeGreaterThanOrEqual(10);

    // Repeating the batch is 100% idempotent with identical sequences.
    const secondAcks = await publisher.publishBatch(envelopes, 'events');
    expect(secondAcks.every((ack) => ack.duplicate === true)).toBe(true);
    expect(secondAcks.map((ack) => ack.sequence)).toEqual(firstAcks.map((ack) => ack.sequence));

    // Per-shard ordering matches input order for events mapped to the same shard.
    const byShard = new Map<number, number[]>();
    for (let i = 0; i < envelopes.length; i += 1) {
      const shard = rivetEventShardIndex(`entity-${i}`, 4);
      const list = byShard.get(shard) ?? [];
      list.push(Number(firstAcks[i]?.sequence));
      byShard.set(shard, list);
    }
    for (const seqs of byShard.values()) {
      expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, idx) => idx + 1));
    }
  });

  test('2-step zero-drop cutover drains legacy [stream] at highest priority alongside shards: 8 and reports legacy consumerLag', async () => {
    const cluster = createInMemoryRivetEventCluster();
    const legacyPublisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'cutover', shards: 1 },
      cluster.adapters,
    );
    const shardedPublisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'cutover', shards: 8, drainLegacyStream: true },
      cluster.adapters,
    );

    // Incumbent pods write 6 events to legacy [cutover]; new pods write 16 events across 8 shards.
    for (let i = 0; i < 6; i += 1) {
      await legacyPublisher.publish({
        id: `legacy-${i}`,
        contract: { name: 'neutral.cutover', version: 'v1' },
        partitionKey: `legacy-key-${i}`,
        recordedAt: '2026-01-01T00:00:00.000Z',
        payload: { origin: 'legacy', i },
      });
    }
    for (let i = 0; i < 16; i += 1) {
      await shardedPublisher.publish({
        id: `sharded-${i}`,
        contract: { name: 'neutral.cutover', version: 'v1' },
        partitionKey: `sharded-key-${i}`,
        recordedAt: '2026-01-01T00:00:00.000Z',
        payload: { origin: 'sharded', i },
      });
    }

    const delivered: string[] = [];
    const binding: ApplicationEventConsumerBinding = {
      bindingId: 'cutover-consumer',
      contract: { name: 'neutral.cutover', version: 'v1' },
      async execute(envelope: ApplicationMessageEnvelope<object>) {
        delivered.push(envelope.id);
      },
    };

    const consumer = await startRivetEventConsumerInternal(
      {
        endpoint: 'http://127.0.0.1:6420',
        pool: 'events',
        stream: 'cutover',
        shards: 8,
        drainLegacyStream: true,
        consumer: 'cutover-group',
        bindings: [binding],
        concurrency: 2,
        pollIntervalMs: 10,
      },
      cluster.acquireHost,
    );

    const deadline = Date.now() + 5_000;
    while (delivered.length < 22 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await consumer.drain();

    expect(delivered).toHaveLength(22);
    // All 6 legacy events were drained first at highest priority before sharded traffic.
    expect(delivered.slice(0, 6)).toEqual(['legacy-0', 'legacy-1', 'legacy-2', 'legacy-3', 'legacy-4', 'legacy-5']);
    expect(new Set(delivered.slice(6))).toEqual(new Set(Array.from({ length: 16 }, (_, i) => `sharded-${i}`)));

    // consumerLag exposes legacy lag reaching 0 cleanly.
    const drainedLag = await shardedPublisher.consumerLag('cutover-group');
    expect(drainedLag.legacy).toEqual({ pending: 0, ackPending: 0, redelivered: 0 });
    expect(drainedLag.pending).toBe(0);
    expect(drainedLag.ackPending).toBe(0);

    // A new legacy write during overlapping rollout immediately shows up in consumerLag.legacy.
    await legacyPublisher.publish({
      id: 'legacy-late',
      contract: { name: 'neutral.cutover', version: 'v1' },
      partitionKey: 'legacy-late',
      recordedAt: '2026-01-01T00:00:01.000Z',
      payload: { origin: 'legacy-late' },
    });
    const lagWithLate = await shardedPublisher.consumerLag('cutover-group');
    expect(lagWithLate.legacy).toEqual({ pending: 1, ackPending: 0, redelivered: 0 });
    expect(lagWithLate.pending).toBe(1);
  });

  test('publishBatch splits large payloads by UTF-8 byte budget, isolates oversized single envelopes, and preserves 256-count cap for small envelopes', async () => {
    const maxBatchBytes = 2 * 1024 * 1024;
    const cluster = createInMemoryRivetEventCluster();
    const publisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'byte-bounded', shards: 1 },
      cluster.adapters,
    );

    // 1. Six ~700 KiB envelopes (~4.2 MiB total) on one shard must split into 3 batches <= 2 MiB each
    // (never sending a single >4 MiB RPC that hits Rivet's default message size ceiling).
    const largePayload = 'a'.repeat(700 * 1024);
    const largeEnvelopes = Array.from({ length: 6 }, (_, i) => ({
      id: `large-${i}`,
      contract: { name: 'neutral.large', version: 'v1' },
      partitionKey: 'same-shard',
      recordedAt: '2026-01-01T00:00:00.000Z',
      payload: { data: largePayload, index: i },
    }));
    const largeAcks = await publisher.publishBatch(largeEnvelopes, 'events');
    expect(largeAcks.map((ack) => ack.messageId)).toEqual(largeEnvelopes.map((env) => env.id));
    expect(largeAcks.map((ack) => ack.sequence)).toEqual([1, 2, 3, 4, 5, 6]);
    const shardState = [...cluster.shards.values()][0];
    expect(shardState?.appendBatchSizes).toEqual([2, 2, 2]);
    expect(shardState?.appendBatchByteSizes.every((bytes) => bytes <= maxBatchBytes)).toBe(true);

    // 2. A single envelope exceeding the 2 MiB batch byte budget sandwiched between small envelopes
    // must still be published cleanly as its own 1-item batch (no drop, no hang, no bloat into neighbors).
    const cluster2 = createInMemoryRivetEventCluster();
    const publisher2 = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'oversized-single', shards: 1 },
      cluster2.adapters,
    );
    const mixedEnvelopes = [
      {
        id: 'before',
        contract: { name: 'neutral.mixed', version: 'v1' },
        partitionKey: 'same',
        recordedAt: '2026-01-01T00:00:00.000Z',
        payload: { kind: 'small' },
      },
      {
        id: 'huge',
        contract: { name: 'neutral.mixed', version: 'v1' },
        partitionKey: 'same',
        recordedAt: '2026-01-01T00:00:00.000Z',
        payload: { data: 'z'.repeat(2_300 * 1024) },
      },
      {
        id: 'after',
        contract: { name: 'neutral.mixed', version: 'v1' },
        partitionKey: 'same',
        recordedAt: '2026-01-01T00:00:00.000Z',
        payload: { kind: 'small' },
      },
    ];
    const mixedAcks = await publisher2.publishBatch(mixedEnvelopes, 'events');
    expect(mixedAcks.map((ack) => ack.messageId)).toEqual(['before', 'huge', 'after']);
    expect(mixedAcks.map((ack) => ack.sequence)).toEqual([1, 2, 3]);
    expect([...cluster2.shards.values()][0]?.appendBatchSizes).toEqual([1, 1, 1]);

    // 3. Multi-byte UTF-8 payloads size by UTF-8 bytes (not JS string length).
    // Each 2-byte UTF-8 char x 500 KiB = ~1 MiB UTF-8 (~512k UTF-16 code units): 3 items exceed 2 MiB and split cleanly.
    const cluster3 = createInMemoryRivetEventCluster();
    const publisher3 = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'utf8-bounded', shards: 1 },
      cluster3.adapters,
    );
    const utf8Payload = 'é'.repeat(500 * 1024); // ~1 MiB UTF-8 each, 512k UTF-16 code units
    const utf8Envelopes = Array.from({ length: 3 }, (_, i) => ({
      id: `utf8-${i}`,
      contract: { name: 'neutral.utf8', version: 'v1' },
      partitionKey: 'same',
      recordedAt: '2026-01-01T00:00:00.000Z',
      payload: { text: utf8Payload, index: i },
    }));
    const utf8Acks = await publisher3.publishBatch(utf8Envelopes, 'events');
    expect(utf8Acks.map((ack) => ack.messageId)).toEqual(['utf8-0', 'utf8-1', 'utf8-2']);
    expect([...cluster3.shards.values()][0]?.appendBatchByteSizes.every((bytes) => bytes <= maxBatchBytes)).toBe(true);
    expect([...cluster3.shards.values()][0]?.appendBatchCount).toBeGreaterThanOrEqual(2);

    // 4. Small envelopes still pack up to the full 256-item count cap per batch.
    const cluster4 = createInMemoryRivetEventCluster();
    const publisher4 = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'count-capped', shards: 1 },
      cluster4.adapters,
    );
    const smallEnvelopes = Array.from({ length: 300 }, (_, i) => ({
      id: `small-${i}`,
      contract: { name: 'neutral.small', version: 'v1' },
      partitionKey: 'same',
      recordedAt: '2026-01-01T00:00:00.000Z',
      payload: { index: i },
    }));
    const smallAcks = await publisher4.publishBatch(smallEnvelopes, 'events');
    expect(smallAcks).toHaveLength(300);
    expect([...cluster4.shards.values()][0]?.appendBatchSizes).toEqual([256, 44]);
  });

  test('keeps applicationEventStream shards warm via sleepTimeout without deprecated noSleep', () => {
    expect(rivetEventStreamSleepTimeoutMs).toBe(3_600_000);
    // typecast: inspects rivetkit actor options directly in unit test.
    const options = (applicationEventStream as unknown as {
      config: { options?: { sleepTimeout?: number; noSleep?: boolean } };
    }).config.options;
    expect(options?.sleepTimeout).toBe(rivetEventStreamSleepTimeoutMs);
    expect(options?.noSleep).toBe(false);
  });

  test('isolates per-shard publishBatch failures and attaches partial acknowledgements for healthy shards', async () => {
    const partialSymbol = Symbol.for('archimancy.eventLog.partialAcknowledgements');
    const keyShard0 = Array.from({ length: 64 }, (_, i) => `k-${i}`).find((k) => rivetEventShardIndex(k, 2) === 0);
    const keyShard1 = Array.from({ length: 64 }, (_, i) => `k-${i}`).find((k) => rivetEventShardIndex(k, 2) === 1);
    if (!keyShard0 || !keyShard1) throw new Error('Could not find distinct shard keys.');

    const baseClient = createInMemoryRivetEventCluster();
    let failShard0 = false;
    const client = {
      applicationEventStream: {
        getOrCreate(rawKey: string[]) {
          const handle = baseClient.client.applicationEventStream.getOrCreate(rawKey);
          const isShard1 = rawKey[2] === '1';
          const isShard0 = rawKey[2] === '0';
          return {
            ...handle,
            async appendBatch(requests: readonly RivetEventAppend[]) {
              if (isShard1) throw new Error('shard-1 deadline exceeded');
              if (isShard0 && failShard0) throw new Error('shard-0 unavailable');
              return handle.appendBatch(requests);
            },
          };
        },
      },
      async dispose() {},
    };
    // typecast: structural in-memory actor stub matching RivetClient.applicationEventStream.
    const lease = { client: client as unknown as RivetClient, async release() {} };
    const publisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'isolated', shards: 2 },
      { acquireHost: async () => lease, acquireClient: () => lease },
    );

    // Partial success: shard 0 succeeds, shard 1 fails.
    const batch = [envelope('e0', keyShard0, 1), envelope('e1', keyShard1, 2)];
    let caughtPartial: unknown;
    try {
      await publisher.publishBatch(batch, 'events');
    } catch (error) {
      caughtPartial = error;
    }
    expect(caughtPartial).toBeInstanceOf(Error);
    expect(String(caughtPartial)).toContain('shard-1 deadline exceeded');
    const attached = caughtPartial && typeof caughtPartial === 'object'
      ? Reflect.get(caughtPartial, partialSymbol)
      : undefined;
    expect(Array.isArray(attached)).toBe(true);
    // typecast: narrows runtime-checked sparse partial acknowledgements array in test assertion.
    const partialEntries = attached as unknown[];
    expect(partialEntries[0]).toMatchObject({ messageId: 'e0', duplicate: false });
    expect(partialEntries[1]).toBeUndefined();

    // Total failure: both shards fail, so no partial acknowledgements are attached.
    failShard0 = true;
    let caughtAllFailed: unknown;
    try {
      await publisher.publishBatch(batch, 'events');
    } catch (error) {
      caughtAllFailed = error;
    }
    expect(caughtAllFailed).toBeInstanceOf(Error);
    const attachedNone = caughtAllFailed && typeof caughtAllFailed === 'object'
      ? Reflect.get(caughtAllFailed, partialSymbol)
      : undefined;
    expect(attachedNone).toBeUndefined();
  });

  test('re-attaches partial acknowledgements on reused errors and skips non-extensible errors safely', async () => {
    const partialSymbol = Symbol.for('archimancy.eventLog.partialAcknowledgements');
    const keyShard0 = Array.from({ length: 64 }, (_, i) => `k-${i}`).find((k) => rivetEventShardIndex(k, 2) === 0);
    const keyShard1 = Array.from({ length: 64 }, (_, i) => `k-${i}`).find((k) => rivetEventShardIndex(k, 2) === 1);
    if (!keyShard0 || !keyShard1) throw new Error('Could not find distinct shard keys.');

    const baseClient = createInMemoryRivetEventCluster();
    let activeError: Error = new Error('reused shard-1 failure');
    const client = {
      applicationEventStream: {
        getOrCreate(rawKey: string[]) {
          const handle = baseClient.client.applicationEventStream.getOrCreate(rawKey);
          const isShard1 = rawKey[2] === '1';
          return {
            ...handle,
            async appendBatch(requests: readonly RivetEventAppend[]) {
              if (isShard1) throw activeError;
              return handle.appendBatch(requests);
            },
          };
        },
      },
      async dispose() {},
    };
    // typecast: structural in-memory actor stub matching RivetClient.applicationEventStream.
    const lease = { client: client as unknown as RivetClient, async release() {} };
    const publisher = createRivetEventLogInternal(
      { endpoint: 'http://127.0.0.1:6420', stream: 'reused-error', shards: 2 },
      { acquireHost: async () => lease, acquireClient: () => lease },
    );

    const firstBatch = [envelope('r0', keyShard0, 1), envelope('r1', keyShard1, 2)];
    await expect(publisher.publishBatch(firstBatch, 'events')).rejects.toBe(activeError);
    const firstAttached = Reflect.get(activeError, partialSymbol);
    expect(Array.isArray(firstAttached)).toBe(true);
    // typecast: narrows runtime-checked sparse partial acknowledgements array in test assertion.
    expect((firstAttached as unknown[])[0]).toMatchObject({ messageId: 'r0', duplicate: false });

    const secondBatch = [envelope('r2', keyShard0, 3), envelope('r3', keyShard1, 4)];
    await expect(publisher.publishBatch(secondBatch, 'events')).rejects.toBe(activeError);
    const secondAttached = Reflect.get(activeError, partialSymbol);
    expect(Array.isArray(secondAttached)).toBe(true);
    // typecast: narrows runtime-checked sparse partial acknowledgements array in test assertion.
    expect((secondAttached as unknown[])[0]).toMatchObject({ messageId: 'r2', duplicate: false });

    activeError = Object.freeze(new Error('frozen shard-1 failure'));
    const thirdBatch = [envelope('r4', keyShard0, 5), envelope('r5', keyShard1, 6)];
    await expect(publisher.publishBatch(thirdBatch, 'events')).rejects.toBe(activeError);
    expect(Reflect.get(activeError, partialSymbol)).toBeUndefined();
  });
});
