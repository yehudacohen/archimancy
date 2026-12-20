import {
  type ApplicationTelemetryBoundary,
  type ApplicationTelemetryRuntime,
  installApplicationTelemetryRuntimeResolver,
} from '@archimancy/archimancy';
import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';
import type {
  ApplicationEventConsumerBinding,
  ApplicationEventDeliveryAttempt,
  ApplicationEventLogPublisher,
  RunningApplicationEventConsumer,
} from '@archimancy/archimancy/event-log-runtime';

export interface ApplicationEventLogConformanceConsumerOptions {
  readonly consumer: string;
  readonly channel: 'events' | 'dead-letter';
  readonly bindings: readonly ApplicationEventConsumerBinding[];
  readonly maxAttempts: number;
  readonly retryDelayMs: number;
  readonly concurrency: number;
}

/** One isolated stream, created fresh for every check. */
export interface ApplicationEventLogConformanceStream {
  readonly publisher: ApplicationEventLogPublisher;
  /** Starts a durable consumer, provisioning its provider-side cursor when the provider requires it. */
  startConsumer(options: ApplicationEventLogConformanceConsumerOptions): Promise<RunningApplicationEventConsumer>;
  dispose(): Promise<void>;
}

export interface ApplicationEventLogConformanceAdapter {
  readonly name: string;
  readonly transport: ApplicationEventDeliveryAttempt['transport'];
  createStream(): Promise<ApplicationEventLogConformanceStream>;
  /** Upper bound for one asynchronous delivery observation. Defaults to 10 seconds. */
  readonly settleTimeoutMs?: number;
}

export interface ApplicationEventLogConformanceCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly message: string;
}

export interface ApplicationEventLogConformanceReport {
  readonly protocol: 'archimancy.eventLogConformance/v1alpha1';
  readonly provider: string;
  readonly ok: boolean;
  readonly checks: readonly ApplicationEventLogConformanceCheck[];
}

interface ConformanceContract { readonly name: string; readonly version: string }
const contract: ConformanceContract = { name: 'conformance.item.changed', version: 'v1' };
const commandContract: ConformanceContract = { name: 'conformance.item.rename', version: 'v1' };

/**
 * Provider-neutral EventLog behavior: publication acknowledgement and
 * deduplication, channel isolation, ordered at-least-once delivery that is
 * acknowledged only after the binding resolves, retry attempts, dead letters,
 * consumer lag and durable cursor resume. Providers run this exact suite
 * before adding their own lifecycle and infrastructure evidence.
 */
export async function inspectApplicationEventLogConformance(
  adapter: ApplicationEventLogConformanceAdapter,
): Promise<ApplicationEventLogConformanceReport> {
  const timeoutMs = adapter.settleTimeoutMs ?? 10_000;
  const checks: ApplicationEventLogConformanceCheck[] = [];
  const check = async (id: string, execute: (stream: ApplicationEventLogConformanceStream, cleanup: (consumer: RunningApplicationEventConsumer) => void) => Promise<void>) => {
    const started = performance.now();
    const consumers: RunningApplicationEventConsumer[] = [];
    let stream: ApplicationEventLogConformanceStream | undefined;
    try {
      stream = await adapter.createStream();
      await execute(stream, (consumer) => consumers.push(consumer));
      checks.push({ id, passed: true, durationMs: performance.now() - started, message: `${id} passed.` });
    } catch (cause) {
      checks.push({ id, passed: false, durationMs: performance.now() - started, message: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      await Promise.allSettled(consumers.map((consumer) => consumer.drain()));
      await stream?.dispose();
    }
  };
  const consumer = async (
    stream: ApplicationEventLogConformanceStream,
    track: (consumer: RunningApplicationEventConsumer) => void,
    options: Partial<ApplicationEventLogConformanceConsumerOptions> & Pick<ApplicationEventLogConformanceConsumerOptions, 'consumer' | 'bindings'>,
  ) => {
    const running = await stream.startConsumer({ channel: 'events', maxAttempts: 5, retryDelayMs: 10, concurrency: 1, ...options });
    track(running);
    return running;
  };

  await check('publish-acknowledgement-and-deduplication', async ({ publisher }) => {
    await publisher.verify();
    const first = await publisher.publish(envelope('dedupe-1'));
    const duplicate = await publisher.publish(envelope('dedupe-1'));
    const second = await publisher.publish(envelope('dedupe-2'));
    exact(first.messageId, 'dedupe-1', 'First acknowledgement message id');
    exact(first.duplicate, false, 'First acknowledgement duplicate flag');
    exact(typeof first.stream === 'string' && first.stream.length > 0, true, 'Acknowledged stream identity');
    exact(duplicate.duplicate, true, 'Repeated message id duplicate flag');
    exact(String(duplicate.sequence), String(first.sequence), 'Duplicate acknowledgement position');
    exact(duplicate.stream, first.stream, 'Duplicate acknowledgement stream');
    exact(second.duplicate, false, 'Distinct message duplicate flag');
    exact(String(second.sequence) !== String(first.sequence), true, 'Distinct messages receive distinct positions');
  });

  await check('channel-isolation', async (stream, track) => {
    const command = await stream.publisher.publish({ ...envelope('command-1'), contract: commandContract }, 'commands');
    const event = await stream.publisher.publish(envelope('event-1'));
    exact(command.subject !== event.subject, true, 'Command and event routing subjects differ');
    const received: string[] = [];
    await consumer(stream, track, {
      consumer: 'channel-isolation',
      bindings: [binding('items', contract, async (message) => { received.push(message.id); }), binding('renames', commandContract, async (message) => { received.push(message.id); })],
    });
    await eventually(() => received.includes('event-1'), timeoutMs, 'Event delivery');
    await settled(stream.publisher, 'channel-isolation', timeoutMs);
    exact(JSON.stringify(received), JSON.stringify(['event-1']), 'Events consumer must not receive command-channel messages');
  });

  await check('ordered-delivery-acknowledged-after-resolution', async (stream, track) => {
    const received: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    for (const id of ['ordered-1', 'ordered-2', 'ordered-3']) await stream.publisher.publish({ ...envelope(id), partitionKey: 'item-1' });
    await consumer(stream, track, {
      consumer: 'ordered',
      bindings: [binding('items', contract, async (message) => { received.push(message.id); if (message.id === 'ordered-1') await gate; })],
    });
    await eventually(() => received.length === 1, timeoutMs, 'First delivery');
    await eventually(async () => {
      const lag = await stream.publisher.consumerLag('ordered');
      return lag.ackPending >= 1;
    }, timeoutMs, 'Unresolved delivery reported as acknowledgement-pending');
    exact(received.length, 1, 'Concurrency-one consumer must not deliver past an unresolved message');
    release();
    await eventually(() => received.length === 3, timeoutMs, 'Remaining deliveries');
    exact(JSON.stringify(received), JSON.stringify(['ordered-1', 'ordered-2', 'ordered-3']), 'Delivery order');
    await settled(stream.publisher, 'ordered', timeoutMs);
  });

  await check('retry-attempts-reach-the-event-boundary', async (stream, track) => {
    const boundaries: ApplicationTelemetryBoundary[] = [];
    const telemetry: ApplicationTelemetryRuntime = {
      async run(boundary, execute) { boundaries.push(boundary); return execute(); },
      capture: () => undefined, log() {}, count() {}, record() {},
    };
    const dispose = installApplicationTelemetryRuntimeResolver(() => telemetry);
    try {
      let failures = 0;
      let succeeded = false;
      await stream.publisher.publish(envelope('retry-1'));
      await consumer(stream, track, {
        consumer: 'retry',
        bindings: [binding('retrying', contract, async () => {
          if (failures < 2) { failures += 1; throw new Error('transient'); }
          succeeded = true;
        })],
      });
      await eventually(() => succeeded, timeoutMs, 'Delivery after two retries');
      await settled(stream.publisher, 'retry', timeoutMs);
    } finally {
      dispose();
    }
    const attempts = boundaries.filter(({ kind, identity }) => kind === 'event' && identity === 'retrying');
    exact(JSON.stringify(attempts.map(({ attempt, invocation }) => [attempt, invocation])), JSON.stringify([[1, 'live'], [2, 'retry'], [3, 'retry']]), 'Event attempts');
    exact(attempts.every(({ attributes }) => attributes?.['archimancy.event.transport'] === adapter.transport), true, 'Event transport attribute');
  });

  await check('dead-letter-after-exhausted-attempts', async (stream, track) => {
    let attempts = 0;
    const deadLetters: ApplicationMessageEnvelope<object>[] = [];
    await stream.publisher.publish(envelope('poison-1'));
    await consumer(stream, track, {
      consumer: 'poison',
      maxAttempts: 2,
      bindings: [binding('history', contract, async () => { attempts += 1; throw new Error('credential private-value must not escape'); })],
    });
    await consumer(stream, track, {
      consumer: 'poison-dead-letters',
      channel: 'dead-letter',
      bindings: [binding('dead-letter-audit', contract, async (message) => { deadLetters.push(message); })],
    });
    await eventually(() => deadLetters.length === 1, timeoutMs, 'Dead letter');
    await settled(stream.publisher, 'poison', timeoutMs);
    exact(attempts, 2, 'Attempts before dead-lettering');
    const [deadLetter] = deadLetters;
    exact(deadLetter?.id, 'poison-1:dead-letter', 'Dead-letter id');
    exact(deadLetter?.causationId, 'poison-1', 'Dead-letter causation');
    exact(deadLetter?.routing?.deadLetterBinding, 'history', 'Dead-letter binding');
    exact(deadLetter?.routing?.failureType, 'Error', 'Dead-letter failure type');
    exact(JSON.stringify(deadLetters).includes('private-value'), false, 'Failure detail must not be recorded');
  });

  await check('unbound-contracts-are-retired', async (stream, track) => {
    const received: string[] = [];
    await stream.publisher.publish({ ...envelope('unbound-1'), contract: { name: 'conformance.unknown', version: 'v1' } });
    await stream.publisher.publish(envelope('bound-1'));
    await consumer(stream, track, { consumer: 'unbound', bindings: [binding('items', contract, async (message) => { received.push(message.id); })] });
    await eventually(() => received.includes('bound-1'), timeoutMs, 'Bound delivery');
    await settled(stream.publisher, 'unbound', timeoutMs);
    exact(JSON.stringify(received), JSON.stringify(['bound-1']), 'Only bound contracts execute');
  });

  await check('durable-cursor-resumes-after-restart', async (stream, track) => {
    const received: string[] = [];
    const bindings = [binding('items', contract, async (message) => { received.push(message.id); })];
    await stream.publisher.publish(envelope('resume-1'));
    const first = await consumer(stream, track, { consumer: 'resume', bindings });
    await eventually(() => received.length === 1, timeoutMs, 'Delivery before restart');
    await settled(stream.publisher, 'resume', timeoutMs);
    await first.drain();
    await stream.publisher.publish(envelope('resume-2'));
    await consumer(stream, track, { consumer: 'resume', bindings });
    await eventually(() => received.length === 2, timeoutMs, 'Delivery after restart');
    await settled(stream.publisher, 'resume', timeoutMs);
    exact(JSON.stringify(received), JSON.stringify(['resume-1', 'resume-2']), 'Acknowledged messages are not redelivered after restart');
  });

  return Object.freeze({
    protocol: 'archimancy.eventLogConformance/v1alpha1',
    provider: adapter.name,
    ok: checks.every(({ passed }) => passed),
    checks: Object.freeze(checks.map((item) => Object.freeze(item))),
  });
}

function envelope(id: string): ApplicationMessageEnvelope<object> {
  return { id, contract, payload: { itemId: 'item-1' }, recordedAt: '2026-11-17T00:00:00.000Z' };
}

function binding(
  bindingId: string,
  bound: ConformanceContract,
  execute: (envelope: ApplicationMessageEnvelope<object>) => Promise<void>,
): ApplicationEventConsumerBinding {
  return { bindingId, contract: bound, execute };
}

async function settled(publisher: ApplicationEventLogPublisher, consumer: string, timeoutMs: number): Promise<void> {
  await eventually(async () => {
    const lag = await publisher.consumerLag(consumer);
    return lag.pending === 0 && lag.ackPending === 0;
  }, timeoutMs, `Consumer ${consumer} settlement`);
}

async function eventually(condition: () => boolean | Promise<boolean>, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return;
    if (Date.now() > deadline) throw new Error(`${label} was not observed within ${timeoutMs}ms.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function exact(actual: unknown, expected: unknown, label: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${label} expected ${JSON.stringify(expected)} but received ${JSON.stringify(actual)}.`);
  }
}
