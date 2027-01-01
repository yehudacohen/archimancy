import { describe, expect, it } from 'vitest';
import { ApplicationEventLogRefusalError } from '../src/event-log-refusal.js';
import {
  relayPostgresCommandOutbox,
  relayPostgresEventOutbox,
} from '../src/postgres-outbox-runtime.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

function makeOutboxRows(count: number, prefix: string) {
  return Array.from({ length: count }, (_, index) => {
    const id = `${prefix}-${String(index + 1).padStart(3, '0')}`;
    return {
      id,
      envelope: {
        id,
        kind: 'event',
        contract: { name: 'neutral.changed', version: 'v1' },
        partitionKey: 'p1',
        occurredAt: '2026-01-01T00:00:00.000Z',
        payload: { index },
      },
    };
  });
}

function createFakeOutboxSql(rows: readonly { readonly id: string; readonly envelope: Record<string, unknown> }[]) {
  const updates: Array<{ readonly query: string; readonly ids: readonly string[] }> = [];
  const sql: ApplicationPostgresSql = {
    unsafe: async (query: string, parameters?: readonly unknown[]) => {
      if (query.startsWith('SELECT ') || query.startsWith('WITH probe AS MATERIALIZED')) return [...rows];
      if (query.startsWith('UPDATE ')) {
        const raw = parameters?.[0];
        const ids = Array.isArray(raw) ? raw.map(entry => String(entry)) : [];
        updates.push({ query, ids });
        return [];
      }
      throw new Error(`Unexpected SQL in test double: ${query}`);
    },
    begin: async () => {
      throw new Error('Unexpected transaction in outbox relay test double');
    },
    end: async () => {},
  };
  return { sql, updates };
}

describe('Postgres outbox relay batched publication acknowledgement', () => {
  it('batches published_at updates in chunks of 25 for event outbox drains', async () => {
    const rows = makeOutboxRows(60, 'evt');
    const { sql, updates } = createFakeOutboxSql(rows);
    const publishedIds: string[] = [];

    const result = await relayPostgresEventOutbox({
      sql,
      limit: 100,
      eventLog: {
        async publish(envelope) {
          publishedIds.push(envelope.id);
          return {
            stream: 'NEUTRAL',
            sequence: publishedIds.length,
            duplicate: publishedIds.length % 10 === 0,
            subject: 'neutral.events.changed.v1',
            messageId: envelope.id,
          };
        },
      },
    });

    expect(result).toEqual({
      selected: 60,
      published: 60,
      duplicates: 6,
      messageIds: rows.map(row => row.id),
    });
    expect(updates).toHaveLength(3);
    expect(updates.map(entry => entry.ids.length)).toEqual([25, 25, 10]);
    expect(updates.every(entry => entry.query === 'UPDATE archimancy_event_outbox SET published_at = now() WHERE id = ANY($1::text[]) AND published_at IS NULL')).toBe(true);
    expect(updates.flatMap(entry => entry.ids)).toEqual(rows.map(row => row.id));
  });

  it('flushes already-acknowledged command outbox rows before rethrowing a mid-batch failure', async () => {
    const rows = makeOutboxRows(15, 'cmd');
    const { sql, updates } = createFakeOutboxSql(rows);

    await expect(
      relayPostgresCommandOutbox({
        sql,
        limit: 100,
        eventLog: {
          async publish(envelope) {
            if (envelope.id === 'cmd-012') throw new Error('neutral-transport-interrupted');
            return {
              stream: 'NEUTRAL',
              sequence: 1,
              duplicate: false,
              subject: 'neutral.commands.run.v1',
              messageId: envelope.id,
            };
          },
        },
      }),
    ).rejects.toThrow('neutral-transport-interrupted');

    expect(updates).toHaveLength(1);
    expect(updates[0]?.query).toBe('UPDATE archimancy_command_outbox SET published_at = now() WHERE id = ANY($1::text[]) AND published_at IS NULL');
    expect(updates[0]?.ids).toEqual(rows.slice(0, 11).map(row => row.id));
  });

  it('leaves the failing row unpublished when onPublishAcknowledged throws', async () => {
    const rows = makeOutboxRows(3, 'ack');
    const { sql, updates } = createFakeOutboxSql(rows);

    await expect(
      relayPostgresEventOutbox({
        sql,
        limit: 100,
        eventLog: {
          async publish(envelope) {
            return {
              stream: 'NEUTRAL',
              sequence: 1,
              duplicate: false,
              subject: 'neutral.events.changed.v1',
              messageId: envelope.id,
            };
          },
        },
        onPublishAcknowledged(ack) {
          if (ack.messageId === 'ack-002') throw new Error('neutral-post-ack-crash');
        },
      }),
    ).rejects.toThrow('neutral-post-ack-crash');

    expect(updates).toHaveLength(1);
    expect(updates[0]?.ids).toEqual(['ack-001']);
  });

  it('drains a 3,200-event backlog in bounded batches while yielding to keep probes strictly under timeout', async () => {
    const totalEvents = 3_200;
    const batchSize = 100;
    const probeTimeoutMs = 500;
    const pending = makeOutboxRows(totalEvents, 'backlog');
    const publishedSet = new Set<string>();
    const updateBatches: number[] = [];
    const sql: ApplicationPostgresSql = {
      unsafe: async (query: string, parameters?: readonly unknown[]) => {
        if (query.startsWith('SELECT ') || query.startsWith('WITH probe AS MATERIALIZED')) {
          const limit = typeof parameters?.[0] === 'number' ? parameters[0] : batchSize;
          return pending.filter(row => !publishedSet.has(row.id)).slice(0, limit);
        }
        if (query.startsWith('UPDATE ')) {
          const raw = parameters?.[0];
          const ids = Array.isArray(raw) ? raw.map(entry => String(entry)) : [];
          updateBatches.push(ids.length);
          for (const id of ids) publishedSet.add(id);
          return [];
        }
        throw new Error(`Unexpected SQL in backlog test double: ${query}`);
      },
      begin: async () => {
        throw new Error('Unexpected transaction in backlog test double');
      },
      end: async () => {},
    };

    // Simulate a live off-work-path probe loop checking event-loop responsiveness
    // and heartbeat freshness concurrently while the 3,200-event backlog drains.
    let lastHeartbeatAt = Date.now();
    let progressTicks = 0;
    let probeChecks = 0;
    let maxProbeLagMs = 0;
    let maxHeartbeatAgeMs = 0;
    let probeExpectedAt = Date.now() + 5;
    const probeTimer = setInterval(() => {
      const now = Date.now();
      const lagMs = Math.max(0, now - probeExpectedAt);
      if (lagMs > maxProbeLagMs) maxProbeLagMs = lagMs;
      const ageMs = now - lastHeartbeatAt;
      if (ageMs > maxHeartbeatAgeMs) maxHeartbeatAgeMs = ageMs;
      probeChecks += 1;
      probeExpectedAt = now + 5;
    }, 5);

    let totalPublished = 0;
    let passes = 0;
    try {
      while (true) {
        const result = await relayPostgresEventOutbox({
          sql,
          limit: batchSize,
          eventLog: {
            async publish(envelope) {
              // Simulate small per-event work without blocking the event loop
              // across chunks (e.g. async transport/storage round-trip).
              if (Number(Reflect.get(envelope.payload, 'index')) % 25 === 0) {
                await new Promise<void>(resolve => setTimeout(resolve, 1));
              }
              return {
                stream: 'NEUTRAL',
                sequence: totalPublished + 1,
                duplicate: false,
                subject: 'neutral.events.changed.v1',
                messageId: envelope.id,
              };
            },
          },
          onProgress: () => {
            lastHeartbeatAt = Date.now();
            progressTicks += 1;
          },
        });
        if (result.selected === 0) break;
        totalPublished += result.published;
        passes += 1;
      }
    } finally {
      clearInterval(probeTimer);
    }

    expect(totalPublished).toBe(totalEvents);
    expect(publishedSet.size).toBe(totalEvents);
    expect(pending.filter(row => !publishedSet.has(row.id))).toHaveLength(0);
    expect(passes).toBe(32);
    expect(updateBatches).toHaveLength(128);
    expect(updateBatches.every(size => size === 25)).toBe(true);
    expect(progressTicks).toBe(128);
    expect(probeChecks).toBeGreaterThan(0);
    expect(maxProbeLagMs).toBeLessThan(probeTimeoutMs);
    expect(maxHeartbeatAgeMs).toBeLessThan(probeTimeoutMs);
  });

  it('stops mid-batch when aborted and flushes already-acknowledged rows cleanly', async () => {
    const rows = makeOutboxRows(40, 'abort');
    const { sql, updates } = createFakeOutboxSql(rows);
    const controller = new AbortController();
    let seen = 0;

    const result = await relayPostgresEventOutbox({
      sql,
      limit: 100,
      signal: controller.signal,
      eventLog: {
        async publish(envelope) {
          seen += 1;
          if (seen === 10) controller.abort();
          return {
            stream: 'NEUTRAL',
            sequence: seen,
            duplicate: false,
            subject: 'neutral.events.changed.v1',
            messageId: envelope.id,
          };
        },
      },
    });

    expect(result.selected).toBe(40);
    expect(result.published).toBe(10);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.ids).toEqual(rows.slice(0, 10).map(row => row.id));
  });

  it('publishes distinct partitions concurrently while preserving strict FIFO within each partition', async () => {
    const rows = Array.from({ length: 4 }, (_, partitionIndex) =>
      [1, 2].map((seq) => {
        const partitionKey = `p${partitionIndex}`;
        const id = `${partitionKey}-${seq}`;
        return {
          id,
          partition_key: partitionKey,
          envelope: {
            id,
            kind: 'command',
            contract: { name: 'neutral.run', version: 'v1' },
            partitionKey,
            occurredAt: '2026-01-01T00:00:00.000Z',
            payload: { seq },
          },
        };
      }),
    ).flat();
    const { sql, updates } = createFakeOutboxSql(rows);
    const orderByPartition = new Map<string, string[]>();
    let inFlight = 0;
    let peakInFlight = 0;
    const started = Date.now();

    const result = await relayPostgresCommandOutbox({
      sql,
      limit: 100,
      maxConcurrentPartitions: 4,
      eventLog: {
        async publish(envelope) {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          try {
            await new Promise((resolve) => setTimeout(resolve, 60));
            const key = envelope.partitionKey ?? '';
            const seen = orderByPartition.get(key) ?? [];
            seen.push(envelope.id);
            orderByPartition.set(key, seen);
            return {
              stream: 'NEUTRAL',
              sequence: seen.length,
              duplicate: false,
              subject: 'neutral.commands.run.v1',
              messageId: envelope.id,
            };
          } finally {
            inFlight -= 1;
          }
        },
      },
    });

    const elapsedMs = Date.now() - started;
    expect(result.selected).toBe(8);
    expect(result.published).toBe(8);
    expect(peakInFlight).toBeGreaterThanOrEqual(4);
    // 4 partitions × 2 rows × 60ms = 480ms sequentially; concurrently ~120ms.
    expect(elapsedMs).toBeLessThan(350);
    for (let i = 0; i < 4; i += 1) {
      expect(orderByPartition.get(`p${i}`)).toEqual([`p${i}-1`, `p${i}-2`]);
    }
    expect(updates.flatMap(entry => entry.ids).sort()).toEqual(rows.map(row => row.id).sort());
  });

  it('caps partition concurrency at maxConcurrentPartitions and flushes sibling acks on partial failure', async () => {
    const rows = ['a', 'b', 'c', 'd'].map((partitionKey) => ({
      id: `${partitionKey}-1`,
      partition_key: partitionKey,
      envelope: {
        id: `${partitionKey}-1`,
        kind: 'command',
        contract: { name: 'neutral.run', version: 'v1' },
        partitionKey,
        occurredAt: '2026-01-01T00:00:00.000Z',
        payload: {},
      },
    }));
    const { sql, updates } = createFakeOutboxSql(rows);
    let inFlight = 0;
    let peakInFlight = 0;

    await expect(
      relayPostgresCommandOutbox({
        sql,
        limit: 100,
        maxConcurrentPartitions: 2,
        eventLog: {
          async publish(envelope) {
            inFlight += 1;
            peakInFlight = Math.max(peakInFlight, inFlight);
            try {
              await new Promise((resolve) => setTimeout(resolve, 25));
              if (envelope.id === 'b-1') throw new Error('neutral-partition-failure');
              return {
                stream: 'NEUTRAL',
                sequence: 1,
                duplicate: false,
                subject: 'neutral.commands.run.v1',
                messageId: envelope.id,
              };
            } finally {
              inFlight -= 1;
            }
          },
        },
      }),
    ).rejects.toThrow('neutral-partition-failure');

    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(updates.flatMap(entry => entry.ids)).toContain('a-1');
    expect(updates.flatMap(entry => entry.ids)).not.toContain('b-1');
  });

  it('waits for all workers and flushes sibling acknowledgements when refusal persistence throws', async () => {
    const rows = [
      {
        id: 'pA-1',
        partition_key: 'pA',
        envelope: {
          id: 'pA-1', kind: 'command', contract: { name: 'neutral.run', version: 'v1' },
          partitionKey: 'pA', occurredAt: '2026-01-01T00:00:00.000Z', payload: {},
        },
      },
      {
        id: 'pB-1',
        partition_key: 'pB',
        envelope: {
          id: 'pB-1', kind: 'command', contract: { name: 'neutral.run', version: 'v1' },
          partitionKey: 'pB', occurredAt: '2026-01-01T00:00:00.000Z', payload: {},
        },
      },
      {
        id: 'pB-2',
        partition_key: 'pB',
        envelope: {
          id: 'pB-2', kind: 'command', contract: { name: 'neutral.run', version: 'v1' },
          partitionKey: 'pB', occurredAt: '2026-01-01T00:00:00.000Z', payload: {},
        },
      },
    ];
    const updates: string[][] = [];
    let activeWorkers = 0;
    let settledBeforeReject = false;
    const publishedIds: string[] = [];
    const sql: ApplicationPostgresSql = {
      unsafe: async (query: string, parameters?: readonly unknown[]) => {
        if (query.startsWith('SELECT ') || query.startsWith('WITH probe AS MATERIALIZED')) return [...rows];
        if (query.includes('SET published_at = now(), refusal =')) {
          throw new Error('neutral-refusal-write-failed');
        }
        if (query.startsWith('UPDATE ')) {
          const raw = parameters?.[0];
          updates.push(Array.isArray(raw) ? raw.map(entry => String(entry)) : []);
          return [];
        }
        throw new Error(`Unexpected SQL: ${query}`);
      },
      begin: async () => {
        throw new Error('Unexpected transaction');
      },
      end: async () => {},
    };

    const rejection = relayPostgresCommandOutbox({
      sql,
      limit: 100,
      maxConcurrentPartitions: 2,
      eventLog: {
        async publish(envelope) {
          activeWorkers += 1;
          try {
            if (envelope.id === 'pA-1') {
              await new Promise((resolve) => setTimeout(resolve, 10));
              throw new ApplicationEventLogRefusalError('archimancy-eventlog-message-refused', 'Refused.');
            }
            await new Promise((resolve) => setTimeout(resolve, 40));
            publishedIds.push(envelope.id);
            return {
              stream: 'NEUTRAL',
              sequence: 1,
              duplicate: false,
              subject: 'neutral.commands.run.v1',
              messageId: envelope.id,
            };
          } finally {
            activeWorkers -= 1;
          }
        },
      },
    }).catch((error: unknown) => {
      settledBeforeReject = activeWorkers === 0;
      throw error;
    });

    await expect(rejection).rejects.toThrow('neutral-refusal-write-failed');
    expect(settledBeforeReject).toBe(true);
    expect(publishedIds).toEqual(['pB-1']);
    expect(updates.flat()).toEqual(['pB-1']);
  });

  it('falls back to default concurrency when maxConcurrentPartitions is non-finite', async () => {
    const rows = ['p1', 'p2'].map((partitionKey) => ({
      id: `${partitionKey}-1`,
      partition_key: partitionKey,
      envelope: {
        id: `${partitionKey}-1`, kind: 'command', contract: { name: 'neutral.run', version: 'v1' },
        partitionKey, occurredAt: '2026-01-01T00:00:00.000Z', payload: {},
      },
    }));
    for (const invalidConcurrency of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0]) {
      const { sql, updates } = createFakeOutboxSql(rows);
      const result = await relayPostgresCommandOutbox({
        sql,
        limit: 100,
        maxConcurrentPartitions: invalidConcurrency,
        eventLog: {
          async publish(envelope) {
            return {
              stream: 'NEUTRAL',
              sequence: 1,
              duplicate: false,
              subject: 'neutral.commands.run.v1',
              messageId: envelope.id,
            };
          },
        },
      });
      expect(result.published).toBe(2);
      expect(updates.flatMap(entry => entry.ids).sort()).toEqual(['p1-1', 'p2-1']);
    }
  });

  it('uses publishBatch when available and falls back per-partition on permanent batch refusal', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({
      id: `evt-${i}`,
      partition_key: `part-${i}`,
      envelope: {
        id: `evt-${i}`,
        kind: 'event',
        contract: { name: 'neutral.updated', version: 'v1' },
        partitionKey: `part-${i}`,
        occurredAt: '2026-01-01T00:00:00.000Z',
        payload: { i },
      },
    }));
    const { sql, updates } = createFakeOutboxSql(rows);
    let batchCalls = 0;
    let singleCalls = 0;
    const result = await relayPostgresEventOutbox({
      sql,
      limit: 100,
      eventLog: {
        async publish(envelope) {
          singleCalls += 1;
          if (envelope.id === 'evt-3') {
            throw new ApplicationEventLogRefusalError('archimancy-eventlog-message-refused', 'too large');
          }
          return {
            stream: 'NEUTRAL',
            sequence: singleCalls,
            duplicate: false,
            subject: 'events.neutral.updated.v1',
            messageId: envelope.id,
          };
        },
        async publishBatch(envelopes) {
          batchCalls += 1;
          if (envelopes.some((e) => e.id === 'evt-3')) {
            throw new ApplicationEventLogRefusalError('archimancy-eventlog-message-refused', 'batch contains refused event');
          }
          return envelopes.map((envelope, index) => ({
            stream: 'NEUTRAL',
            sequence: index + 1,
            duplicate: false,
            subject: 'events.neutral.updated.v1',
            messageId: envelope.id,
          }));
        },
      },
    });
    // Chunk 1 (25 rows) hit a refusal in publishBatch and fell back to pinpoint evt-3;
    // Chunk 2 (5 rows) succeeded in 1 publishBatch call with 0 single calls.
    expect(batchCalls).toBe(2);
    expect(singleCalls).toBe(25);
    expect(result.published).toBe(29);
    expect(result.refused).toEqual([{ messageId: 'evt-3', code: 'archimancy-eventlog-message-refused' }]);
    expect(updates.flatMap((entry) => entry.ids)).toHaveLength(29);
  });

  it('commits healthy shard rows when publishBatch fails partially and replays only unacknowledged rows on refusal', async () => {
    const partialSymbol = Symbol.for('archimancy.eventLog.partialAcknowledgements');
    const cmdRows = makeOutboxRows(4, 'cmd');
    const { sql: cmdSql, updates: cmdUpdates } = createFakeOutboxSql(cmdRows);

    await expect(
      relayPostgresCommandOutbox({
        sql: cmdSql,
        limit: 100,
        eventLog: {
          async publish() {
            throw new Error('should not fall back to sequential publish on transient partial error');
          },
          async publishBatch(envelopes) {
            const partial = envelopes.map((envelope, index) => (
              index % 2 === 0
                ? { stream: 'NEUTRAL', sequence: index + 1, duplicate: false, subject: 'commands.neutral', messageId: envelope.id }
                : undefined
            ));
            const error = new Error('shard-1 stalled');
            Object.defineProperty(error, partialSymbol, { value: partial });
            throw error;
          },
        },
      }),
    ).rejects.toThrow('shard-1 stalled');

    expect(cmdUpdates.flatMap((entry) => entry.ids)).toEqual(['cmd-001', 'cmd-003']);

    // On a permanent refusal with partial acknowledgements, only unacknowledged rows are replayed
    // (using distinct partition keys so refusing evt-002 does not halt evt-004's sibling partition).
    const evtRows = makeOutboxRows(4, 'evt').map((row, index) => ({
      ...row,
      partition_key: `p${index + 1}`,
      envelope: { ...row.envelope, partitionKey: `p${index + 1}` },
    }));
    const { sql: evtSql, updates: evtUpdates } = createFakeOutboxSql(evtRows);
    const singlePublished: string[] = [];
    const result = await relayPostgresEventOutbox({
      sql: evtSql,
      limit: 100,
      eventLog: {
        async publish(envelope) {
          singlePublished.push(envelope.id);
          if (envelope.id === 'evt-002') {
            throw new ApplicationEventLogRefusalError('archimancy-eventlog-message-refused', 'bad payload');
          }
          return { stream: 'NEUTRAL', sequence: 10, duplicate: false, subject: 'events.neutral', messageId: envelope.id };
        },
        async publishBatch(envelopes) {
          const partial = envelopes.map((envelope, index) => (
            index === 0 || index === 2
              ? { stream: 'NEUTRAL', sequence: index + 1, duplicate: false, subject: 'events.neutral', messageId: envelope.id }
              : undefined
          ));
          const error = new ApplicationEventLogRefusalError('archimancy-eventlog-message-refused', 'partial refusal');
          Object.defineProperty(error, partialSymbol, { value: partial });
          throw error;
        },
      },
    });
    expect(singlePublished).toEqual(['evt-002', 'evt-004']);
    expect(result.published).toBe(3);
    expect(result.refused).toEqual([{ messageId: 'evt-002', code: 'archimancy-eventlog-message-refused' }]);
    expect(evtUpdates.flatMap((entry) => entry.ids).sort()).toEqual(['evt-001', 'evt-003', 'evt-004']);
  });
});
