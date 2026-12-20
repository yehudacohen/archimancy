import { describe, expect, it } from 'vitest';
import {
  type HatchetDurableEventAckClient,
  type HatchetDurableEventSender,
  serializeHatchetDurableEventAcks,
} from '../src/index.js';

interface SimulatedAck {
  readonly eventIndex: number;
  readonly nodeId: number;
}

interface SimulatedEventPayload {
  readonly eventIndex: number;
  readonly label: string;
  readonly delayMs?: number;
  readonly failAsync?: Error;
  readonly failSync?: Error;
}

function readSimulatedEventPayload(event: unknown): SimulatedEventPayload {
  if (!event || typeof event !== 'object') {
    throw new Error('Expected simulated event payload object');
  }
  const eventIndex = Reflect.get(event, 'eventIndex');
  const label = Reflect.get(event, 'label');
  const delayMs = Reflect.get(event, 'delayMs');
  const failAsync = Reflect.get(event, 'failAsync');
  const failSync = Reflect.get(event, 'failSync');
  if (typeof eventIndex !== 'number' || typeof label !== 'string') {
    throw new Error('Invalid simulated event payload');
  }
  return {
    eventIndex,
    label,
    ...(typeof delayMs === 'number' ? { delayMs } : {}),
    ...(failAsync instanceof Error ? { failAsync } : {}),
    ...(failSync instanceof Error ? { failSync } : {}),
  };
}

/**
 * Mirrors `@hatchet-dev/typescript-sdk`'s `DurableListenerClient` ack map:
 * `_pendingEventAcks` is keyed only by `${durableTaskExternalId}:${invocationCount}`.
 */
function createSingleSlotAckListener() {
  const pendingEventAcks = new Map<string, {
    resolve: (value: SimulatedAck) => void;
    reject: (error: unknown) => void;
  }>();
  let overwrittenCount = 0;
  let nextNodeId = 1;
  const startedOrder: string[] = [];

  const listener: HatchetDurableEventSender & {
    readonly overwrittenCount: () => number;
    readonly startedOrder: readonly string[];
  } = {
    overwrittenCount: () => overwrittenCount,
    startedOrder,
    sendEvent(durableTaskExternalId, invocationCount, event) {
      const payload = readSimulatedEventPayload(event);
      startedOrder.push(payload.label);
      if (payload.failSync) {
        throw payload.failSync;
      }
      const key = `${durableTaskExternalId}:${invocationCount}`;
      if (pendingEventAcks.has(key)) {
        overwrittenCount += 1;
      }
      const nodeId = nextNodeId++;
      return new Promise<SimulatedAck>((resolve, reject) => {
        pendingEventAcks.set(key, { resolve, reject });
        setTimeout(() => {
          const current = pendingEventAcks.get(key);
          if (!current) return;
          pendingEventAcks.delete(key);
          if (payload.failAsync) {
            current.reject(payload.failAsync);
            return;
          }
          current.resolve({ eventIndex: payload.eventIndex, nodeId });
        }, payload.delayMs ?? 5);
      });
    },
  };
  return { listener };
}

describe('serializeHatchetDurableEventAcks', () => {
  it('serializes concurrent Promise.all sendEvent calls for the same invocation without overwriting pending acks', async () => {
    const { listener } = createSingleSlotAckListener();
    const client: HatchetDurableEventAckClient = { durableListener: listener };
    serializeHatchetDurableEventAcks(client);

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        listener.sendEvent('task-run-1', 1, {
          eventIndex: index,
          label: `child-${index}`,
          delayMs: 3,
        }),
      ),
    );

    expect(listener.overwrittenCount()).toBe(0);
    expect(listener.startedOrder).toEqual([
      'child-0',
      'child-1',
      'child-2',
      'child-3',
      'child-4',
      'child-5',
    ]);
    expect(results).toEqual([
      { eventIndex: 0, nodeId: 1 },
      { eventIndex: 1, nodeId: 2 },
      { eventIndex: 2, nodeId: 3 },
      { eventIndex: 3, nodeId: 4 },
      { eventIndex: 4, nodeId: 5 },
      { eventIndex: 5, nodeId: 6 },
    ]);
  });

  it('keeps different (durableTaskExternalId, invocationCount) keys concurrent', async () => {
    const inFlight: string[] = [];
    let maxConcurrent = 0;
    const listener: HatchetDurableEventSender = {
      async sendEvent(durableTaskExternalId, invocationCount, event) {
        const tag = `${durableTaskExternalId}:${invocationCount}:${String(event)}`;
        inFlight.push(tag);
        maxConcurrent = Math.max(maxConcurrent, inFlight.length);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight.splice(inFlight.indexOf(tag), 1);
        return tag;
      },
    };
    serializeHatchetDurableEventAcks({ durableListener: listener });

    const results = await Promise.all([
      listener.sendEvent('task-run-a', 1, 'first'),
      listener.sendEvent('task-run-b', 1, 'second'),
      listener.sendEvent('task-run-a', 2, 'replay'),
    ]);

    expect(maxConcurrent).toBe(3);
    expect(results).toEqual([
      'task-run-a:1:first',
      'task-run-b:1:second',
      'task-run-a:2:replay',
    ]);
  });

  it('continues processing subsequent queued calls after async and sync rejections', async () => {
    const { listener } = createSingleSlotAckListener();
    serializeHatchetDurableEventAcks({ durableListener: listener });

    const settled = await Promise.allSettled([
      listener.sendEvent('task-run-err', 1, { eventIndex: 0, label: 'ok-0', delayMs: 2 }),
      listener.sendEvent('task-run-err', 1, { eventIndex: 1, label: 'async-err', delayMs: 2, failAsync: new Error('stream disconnected') }),
      listener.sendEvent('task-run-err', 1, { eventIndex: 2, label: 'sync-err', failSync: new Error('sync encode failure') }),
      listener.sendEvent('task-run-err', 1, { eventIndex: 3, label: 'ok-3', delayMs: 2 }),
    ]);

    expect(listener.overwrittenCount()).toBe(0);
    expect(settled[0]).toEqual({ status: 'fulfilled', value: { eventIndex: 0, nodeId: 1 } });
    expect(settled[1]).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: 'stream disconnected' }) });
    expect(settled[2]).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: 'sync encode failure' }) });
    expect(settled[3]).toEqual({ status: 'fulfilled', value: { eventIndex: 3, nodeId: 3 } });

    // A fresh call after the chain drains starts cleanly with no leaked state.
    const next = await listener.sendEvent('task-run-err', 1, { eventIndex: 4, label: 'ok-4', delayMs: 2 });
    expect(next).toEqual({ eventIndex: 4, nodeId: 4 });
  });

  it('is idempotent when applied repeatedly to the same client', async () => {
    const { listener } = createSingleSlotAckListener();
    const client: HatchetDurableEventAckClient = { durableListener: listener };
    serializeHatchetDurableEventAcks(client);
    const wrapped = listener.sendEvent;
    serializeHatchetDurableEventAcks(client);
    expect(listener.sendEvent).toBe(wrapped);

    const out = await listener.sendEvent('task-run-idem', 1, { eventIndex: 0, label: 'only', delayMs: 2 });
    expect(out).toEqual({ eventIndex: 0, nodeId: 1 });
  });
});
