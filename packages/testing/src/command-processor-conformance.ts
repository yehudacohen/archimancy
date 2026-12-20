import type { ApplicationModelCommandDeliveryOptions } from '@archimancy/archimancy';
import type { ApplicationMessageEnvelope } from '@archimancy/archimancy/dsl';
import type { ApplicationEventLogPublisher } from '@archimancy/archimancy/event-log-runtime';
import {
  type ApplicationCommandProcessorBinding,
  type ApplicationCommandTerminalFailure,
  DurableCommandRejectedError,
  type RunningApplicationCommandProcessor,
} from '@archimancy/archimancy/processor-runtime';

export interface ApplicationCommandProcessorConformanceOptions {
  readonly consumer: string;
  readonly bindings: readonly ApplicationCommandProcessorBinding[];
  readonly maxAttempts: number;
  readonly retryDelayMs: number;
  readonly concurrency: number;
}

/** One isolated stream, created fresh for every check. */
export interface ApplicationCommandProcessorConformanceStream {
  /** Publishes commands on the `commands` channel, as the outbox relay does. */
  readonly publisher: ApplicationEventLogPublisher;
  /** Starts a durable command processor, provisioning its provider-side cursor when the provider requires it. */
  startProcessor(options: ApplicationCommandProcessorConformanceOptions): Promise<RunningApplicationCommandProcessor>;
  dispose(): Promise<void>;
}

export interface ApplicationCommandProcessorConformanceAdapter {
  readonly name: string;
  createStream(): Promise<ApplicationCommandProcessorConformanceStream>;
  /** Upper bound for one asynchronous delivery observation. Defaults to 10 seconds. */
  readonly settleTimeoutMs?: number;
}

export interface ApplicationCommandProcessorConformanceCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly message: string;
}

export interface ApplicationCommandProcessorConformanceReport {
  readonly protocol: 'archimancy.commandProcessorConformance/v1alpha1';
  readonly provider: string;
  readonly ok: boolean;
  readonly checks: readonly ApplicationCommandProcessorConformanceCheck[];
}

interface ConformanceContract { readonly name: string; readonly version: string }
const rename: ConformanceContract = { name: 'conformance.item.rename', version: 'v1' };
const archive: ConformanceContract = { name: 'conformance.item.archive', version: 'v1' };

/**
 * Provider-neutral durable model-command processing over an EventLog: a
 * command is acknowledged only after its binding resolves, a slow command
 * does not hold back later ones while a slot is free, only bound
 * commands execute, retries carry the physical attempt, durable domain
 * rejections are not retried, an exhausted command records its terminal
 * result exactly once, and the processor's cursor resumes after a restart.
 * Every command transport runs this exact suite.
 */
export async function inspectApplicationCommandProcessorConformance(
  adapter: ApplicationCommandProcessorConformanceAdapter,
): Promise<ApplicationCommandProcessorConformanceReport> {
  const timeoutMs = adapter.settleTimeoutMs ?? 10_000;
  const checks: ApplicationCommandProcessorConformanceCheck[] = [];
  const check = async (id: string, execute: (stream: ApplicationCommandProcessorConformanceStream, track: (processor: RunningApplicationCommandProcessor) => void) => Promise<void>) => {
    const started = performance.now();
    const processors: RunningApplicationCommandProcessor[] = [];
    let stream: ApplicationCommandProcessorConformanceStream | undefined;
    try {
      stream = await adapter.createStream();
      await execute(stream, (processor) => processors.push(processor));
      checks.push({ id, passed: true, durationMs: performance.now() - started, message: `${id} passed.` });
    } catch (cause) {
      checks.push({ id, passed: false, durationMs: performance.now() - started, message: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      await Promise.allSettled(processors.map((processor) => processor.drain()));
      await stream?.dispose();
    }
  };
  const processor = async (
    stream: ApplicationCommandProcessorConformanceStream,
    track: (processor: RunningApplicationCommandProcessor) => void,
    options: Partial<ApplicationCommandProcessorConformanceOptions> & Pick<ApplicationCommandProcessorConformanceOptions, 'consumer' | 'bindings'>,
  ) => {
    const running = await stream.startProcessor({ maxAttempts: 5, retryDelayMs: 10, concurrency: 1, ...options });
    track(running);
    return running;
  };

  await check('acknowledged-after-the-binding-resolves', async (stream, track) => {
    const executed: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await stream.publisher.publish(command('ack-1'), 'commands');
    await processor(stream, track, { consumer: 'ack', bindings: [binding('items', rename, async (_input, delivery) => {
      executed.push(delivery.id);
      await gate;
    })] });
    await eventually(() => executed.length === 1, timeoutMs, 'Command execution');
    const pending = await stream.publisher.consumerLag('ack');
    exact(pending.ackPending, 1, 'A command whose binding has not resolved stays outstanding');
    release();
    await settled(stream.publisher, 'ack', timeoutMs);
    exact(JSON.stringify(executed), JSON.stringify(['ack-1']), 'The command executes once');
  });

  await check('a-slow-command-does-not-hold-back-later-commands', async (stream, track) => {
    const executed: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await stream.publisher.publish(command('slow-1'), 'commands');
    await processor(stream, track, { consumer: 'slots', concurrency: 2, bindings: [binding('items', rename, async (_input, delivery) => {
      executed.push(delivery.id);
      if (delivery.id === 'slow-1') await gate;
    })] });
    try {
      await eventually(() => executed.includes('slow-1'), timeoutMs, 'Slow command execution');
      // Published while the slow command still runs: a free slot takes it now.
      await stream.publisher.publish({ ...command('fast-1'), partitionKey: 'item-2', payload: { itemId: 'item-2' } }, 'commands');
      await eventually(() => executed.includes('fast-1'), timeoutMs, 'A later command while an earlier one is still running');
    } finally {
      release();
    }
    await settled(stream.publisher, 'slots', timeoutMs);
    exact(JSON.stringify(executed), JSON.stringify(['slow-1', 'fast-1']), 'Each command executes once');
  });

  await check('only-bound-commands-execute', async (stream, track) => {
    const executed: string[] = [];
    await stream.publisher.publish({ ...command('other-1'), contract: archive }, 'commands');
    await stream.publisher.publish(command('bound-1'), 'commands');
    await stream.publisher.publish(command('event-1'), 'events');
    await processor(stream, track, { consumer: 'bound', bindings: [binding('items', rename, async (_input, delivery) => { executed.push(delivery.id); })] });
    await eventually(() => executed.includes('bound-1'), timeoutMs, 'Bound command');
    await settled(stream.publisher, 'bound', timeoutMs);
    exact(JSON.stringify(executed), JSON.stringify(['bound-1']), 'Unbound commands and events never reach the binding');
  });

  await check('retry-attempts-reach-the-binding', async (stream, track) => {
    const attempts: number[] = [];
    await stream.publisher.publish(command('retry-1'), 'commands');
    await processor(stream, track, { consumer: 'retry', bindings: [binding('items', rename, async (_input, delivery) => {
      attempts.push(delivery.attempt ?? 0);
      if (attempts.length < 3) throw new Error('transient');
    })] });
    await eventually(() => attempts.length === 3, timeoutMs, 'Third attempt');
    await settled(stream.publisher, 'retry', timeoutMs);
    exact(JSON.stringify(attempts), JSON.stringify([1, 2, 3]), 'Each redelivery carries the next physical attempt');
  });

  await check('durable-rejections-are-not-retried', async (stream, track) => {
    let calls = 0;
    await stream.publisher.publish(command('reject-1'), 'commands');
    await processor(stream, track, { consumer: 'reject', bindings: [binding('items', rename, async () => {
      calls += 1;
      throw new DurableCommandRejectedError({ name: 'conformanceRejected', payload: { itemId: 'item-1' } }, false, {
        commandId: 'reject-1', correlationId: 'reject-1', target: { model: 'ConformanceItem', key: 'item-1' }, phase: 'rejected',
        replayed: false, resultRevision: 'result-1', stateRevision: { authority: 'model', model: 'ConformanceItem', target: 'item-1', revision: 'revision-1' },
      });
    })] });
    await eventually(() => calls === 1, timeoutMs, 'Rejected command');
    await settled(stream.publisher, 'reject', timeoutMs);
    exact(calls, 1, 'A durable rejection is the command result, not a failure');
  });

  await check('exhausted-command-records-its-terminal-result-once', async (stream, track) => {
    const failures: ApplicationCommandTerminalFailure[] = [];
    let calls = 0;
    await stream.publisher.publish(command('exhausted-1'), 'commands');
    await processor(stream, track, { consumer: 'exhausted', maxAttempts: 2, bindings: [binding('items', rename, async () => {
      calls += 1;
      throw new Error('permanent');
    }, async (_input, _delivery, failure) => { failures.push(failure); })] });
    await eventually(() => failures.length === 1, timeoutMs, 'Terminal result');
    await settled(stream.publisher, 'exhausted', timeoutMs);
    exact(calls, 2, 'Every allowed attempt runs');
    exact(JSON.stringify(failures), JSON.stringify([{ code: 'processing_failed', attempts: 2 }]), 'The terminal result is recorded once');
  });

  await check('durable-cursor-resumes-after-restart', async (stream, track) => {
    const executed: string[] = [];
    const bindings = [binding('items', rename, async (_input, delivery) => { executed.push(delivery.id); })];
    await stream.publisher.publish(command('resume-1'), 'commands');
    const first = await processor(stream, track, { consumer: 'resume', bindings });
    await eventually(() => executed.length === 1, timeoutMs, 'Command before restart');
    await settled(stream.publisher, 'resume', timeoutMs);
    await first.drain();
    await stream.publisher.publish(command('resume-2'), 'commands');
    await processor(stream, track, { consumer: 'resume', bindings });
    await eventually(() => executed.length === 2, timeoutMs, 'Command after restart');
    await settled(stream.publisher, 'resume', timeoutMs);
    exact(JSON.stringify(executed), JSON.stringify(['resume-1', 'resume-2']), 'Acknowledged commands are not redelivered after restart');
  });

  return Object.freeze({
    protocol: 'archimancy.commandProcessorConformance/v1alpha1',
    provider: adapter.name,
    ok: checks.every(({ passed }) => passed),
    checks: Object.freeze(checks.map((item) => Object.freeze(item))),
  });
}

function command(id: string): ApplicationMessageEnvelope<object> {
  return { id, contract: rename, payload: { itemId: 'item-1' }, partitionKey: 'item-1', recordedAt: '2026-11-30T00:00:00.000Z' };
}

function binding(
  bindingId: string,
  bound: ConformanceContract,
  execute: (input: object, delivery: ApplicationModelCommandDeliveryOptions) => Promise<void>,
  recordTerminalFailure: ApplicationCommandProcessorBinding['recordTerminalFailure'] = async () => undefined,
): ApplicationCommandProcessorBinding {
  return { bindingId, contract: bound, execute, recordTerminalFailure };
}

async function settled(publisher: ApplicationEventLogPublisher, consumer: string, timeoutMs: number): Promise<void> {
  await eventually(async () => {
    const lag = await publisher.consumerLag(consumer);
    return lag.pending === 0 && lag.ackPending === 0;
  }, timeoutMs, `Processor ${consumer} settlement`);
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
