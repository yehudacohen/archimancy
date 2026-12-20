export interface HatchetDurableEventSender {
  sendEvent(
    durableTaskExternalId: string,
    invocationCount: number,
    event: unknown,
  ): Promise<unknown>;
}

export interface HatchetDurableEventAckClient {
  readonly durableListener?: HatchetDurableEventSender;
}

const serializedListeners = new WeakSet<object>();

/**
 * Serializes in-flight durable event-log ack submissions per
 * `(durableTaskExternalId, invocationCount)` on a Hatchet SDK client.
 *
 * The Hatchet TypeScript SDK's `DurableListenerClient.sendEvent()` stores
 * pending acks in a single map keyed only by
 * `${durableTaskExternalId}:${invocationCount}`. Concurrent durable calls
 * from the same invocation (for example `Promise.all([context.child(...), ...])`)
 * overwrite earlier pending entries before their acks return, leaving earlier
 * promises permanently unsettled while child runs complete. Serializing only
 * `sendEvent` keeps child execution and `waitForCallback` (keyed by
 * `(taskId, invocationCount, branchId, nodeId)`) concurrent while guaranteeing
 * deterministic FIFO ack handling without overwriting in-flight entries.
 */
export function serializeHatchetDurableEventAcks<TClient extends HatchetDurableEventAckClient>(
  client: TClient,
): TClient {
  const listener = client?.durableListener;
  if (!listener || typeof listener !== 'object' || typeof listener.sendEvent !== 'function') {
    return client;
  }
  if (serializedListeners.has(listener)) return client;
  serializedListeners.add(listener);

  const originalSendEvent = listener.sendEvent;
  const chains = new Map<string, Promise<void>>();

  listener.sendEvent = function serializedSendEvent(
    this: HatchetDurableEventSender,
    durableTaskExternalId: string,
    invocationCount: number,
    event: unknown,
  ): Promise<unknown> {
    const key = `${durableTaskExternalId}:${invocationCount}`;
    const invoke = (): Promise<unknown> => {
      try {
        return Promise.resolve(Reflect.apply(originalSendEvent, this, [
          durableTaskExternalId,
          invocationCount,
          event,
        ]));
      } catch (error) {
        return Promise.reject(error);
      }
    };
    const previous = chains.get(key);
    const result = previous ? previous.then(invoke) : invoke();
    const tail = result.then(() => undefined, () => undefined);
    chains.set(key, tail);
    void tail.finally(() => {
      if (chains.get(key) === tail) chains.delete(key);
    });
    return result;
  };

  return client;
}
