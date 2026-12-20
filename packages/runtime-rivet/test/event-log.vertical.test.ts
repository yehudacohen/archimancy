import { createApplicationEventLogPublisherFromEnvironmentWithAdapters } from '@archimancy/archimancy/event-log-runtime';
import { createRivetApplicationActorRuntime, createRivetEventLog, rivetCommandSubjects, rivetEventSubject, startRivetCommandProcessor, startRivetEventConsumer } from '@archimancy/runtime-rivet';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inspectApplicationCommandProcessorConformance } from '../../testing/src/command-processor-conformance.js';
import { inspectApplicationEventLogConformance } from '../../testing/src/event-log-conformance.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

describe('Rivet event-log routing', () => {
  it('maps contracts and partition keys to bounded deterministic subjects', () => {
    expect(rivetEventSubject({ contract: { name: 'Account Changed', version: 'v1' }, partitionKey: 'tenant/a:account/1' })).toBe('events.account-changed.v1.tenant-a-account-1');
    expect(rivetEventSubject({ contract: { name: 'Account.Rename', version: 'v1' } }, 'commands')).toBe('commands.account-rename.v1.unpartitioned');
  });

  it('files each bound command under the subject prefix its publisher writes', () => {
    const subjects = rivetCommandSubjects([{ contract: { name: 'Account.Rename', version: 'v1' } }, { contract: { name: 'account.rename', version: 'v1' } }]);
    expect(subjects).toEqual(['commands.account-rename.v1.']);
    expect(rivetEventSubject({ contract: { name: 'Account.Rename', version: 'v1' }, partitionKey: 'a' }, 'commands').startsWith(subjects[0] ?? '-')).toBe(true);
  });

  it('rejects endpoints that embed credentials before joining an engine', () => {
    const publisher = createRivetEventLog({ endpoint: 'http://user:secret@127.0.0.1:1', stream: 'events' });
    return expect(publisher.verify()).rejects.toThrow(/without embedded credentials/u);
  });
});

describe('Rivet event log on a local engine', () => {
  let engine: LocalRivetEngine | undefined;
  const connection = () => {
    if (!engine) throw new Error('Local Rivet engine did not start.');
    return engine.connection;
  };

  beforeAll(async () => {
    engine = await startLocalRivetEngine();
  }, 90_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('rejoins the engine after every lease is released and keeps the stream durable', async () => {
    const message = { id: 'rejoin-1', contract: { name: 'item.changed', version: 'v1' }, payload: { id: 'item-1' }, recordedAt: '2026-11-17T00:00:00.000Z' };
    const first = createRivetEventLog({ ...connection(), stream: `rejoin-${process.pid}` });
    const published = await first.publish(message);
    await first.drain();
    const second = createRivetEventLog({ ...connection(), stream: `rejoin-${process.pid}` });
    try {
      await expect(second.publish(message)).resolves.toMatchObject({ duplicate: true, sequence: published.sequence });
    } finally {
      await second.drain();
    }
  }, 60_000);

  it('passes the provider-neutral EventLog conformance suite', async () => {
    // A long-lived workload stays joined as an actor host; keep one lease so
    // each isolated check does not re-register this process with the engine.
    const host = createRivetEventLog({ ...connection(), stream: `host-${process.pid}` });
    await host.verify();
    let sequence = 0;
    const report = await inspectApplicationEventLogConformance({
      name: 'rivet',
      transport: 'rivet',
      async createStream() {
        sequence += 1;
        const stream = `conformance-${process.pid}-${sequence}`;
        const publisher = createRivetEventLog({ ...connection(), stream });
        return {
          publisher,
          startConsumer: (options) => startRivetEventConsumer({ ...connection(), stream, ...options, pollIntervalMs: 20 }),
          dispose: () => publisher.drain(),
        };
      },
    }).finally(() => host.drain());
    expect(report.checks.map(({ id }) => id)).toEqual([
      'publish-acknowledgement-and-deduplication',
      'channel-isolation',
      'ordered-delivery-acknowledged-after-resolution',
      'retry-attempts-reach-the-event-boundary',
      'dead-letter-after-exhausted-attempts',
      'unbound-contracts-are-retired',
      'durable-cursor-resumes-after-restart',
    ]);
    expect(report.ok, report.checks.filter(({ passed }) => !passed).map(({ id, message }) => `${id}: ${message}`).join('\n')).toBe(true);
  }, 120_000);

  it('passes the provider-neutral command processor conformance suite', async () => {
    const host = createRivetEventLog({ ...connection(), stream: `command-host-${process.pid}` });
    await host.verify();
    let sequence = 0;
    const report = await inspectApplicationCommandProcessorConformance({
      name: 'rivet',
      async createStream() {
        sequence += 1;
        const stream = `commands-${process.pid}-${sequence}`;
        const publisher = createRivetEventLog({ ...connection(), stream });
        return {
          publisher,
          startProcessor: (options) => startRivetCommandProcessor({ ...connection(), stream, ...options, pollIntervalMs: 20 }),
          dispose: () => publisher.drain(),
        };
      },
    }).finally(() => host.drain());
    expect(report.checks.map(({ id }) => id)).toEqual([
      'acknowledged-after-the-binding-resolves',
      'a-slow-command-does-not-hold-back-later-commands',
      'only-bound-commands-execute',
      'retry-attempts-reach-the-binding',
      'durable-rejections-are-not-retried',
      'exhausted-command-records-its-terminal-result-once',
      'durable-cursor-resumes-after-restart',
    ]);
    expect(report.ok, report.checks.filter(({ passed }) => !passed).map(({ id, message }) => `${id}: ${message}`).join('\n')).toBe(true);
  }, 120_000);

  it('retires an exhausted command as a dead letter only after its terminal result is recorded', async () => {
    const stream = `dead-letter-${process.pid}`;
    const publisher = createRivetEventLog({ ...connection(), stream });
    const recorded: string[] = [];
    const deadLetters: string[] = [];
    const contract = { name: 'item.rename', version: 'v1' };
    const processor = await startRivetCommandProcessor({ ...connection(), stream, consumer: 'renames', maxAttempts: 1, pollIntervalMs: 20, bindings: [{
      bindingId: 'items-rename', contract,
      async execute() { throw new Error('private row value'); },
      async recordTerminalFailure(_input, delivery, failure) { recorded.push(`${delivery.id}:${failure.code}`); },
    }] });
    const observer = await startRivetEventConsumer({ ...connection(), stream, consumer: 'dead-letters', channel: 'dead-letter', pollIntervalMs: 20,
      bindings: [{ bindingId: 'observer', contract, async execute(envelope) { deadLetters.push(JSON.stringify(envelope)); } }] });
    try {
      await publisher.publish({ id: 'rename-1', contract, payload: { id: 'item-1' }, recordedAt: '2026-11-30T00:00:00.000Z' }, 'commands');
      await expect.poll(() => deadLetters.length, { timeout: 15_000 }).toBe(1);
      expect(recorded).toEqual(['rename-1:processing_failed']);
      expect(JSON.parse(deadLetters[0] ?? '{}')).toMatchObject({ id: 'rename-1:dead-letter', causationId: 'rename-1', routing: { deadLetterBinding: 'items-rename', failureType: 'Error' } });
      expect(deadLetters[0]).not.toContain('private row value');
      await expect.poll(() => publisher.consumerLag('renames'), { timeout: 10_000 }).toMatchObject({ pending: 0, ackPending: 0 });
    } finally {
      await processor.drain();
      await observer.drain();
      await publisher.drain();
    }
  }, 30_000);

  it('keeps application actors and event streams in separate node pools', async () => {
    const actors = await createRivetApplicationActorRuntime({ ...connection(), pool: 'shared-pool', deliverAlarm: async () => undefined });
    try {
      const streams = createRivetEventLog({ ...connection(), pool: 'shared-pool', stream: `pools-${process.pid}` });
      await expect(streams.verify()).rejects.toThrow(/already hosts actors in this process/u);
      await streams.drain();
    } finally {
      await actors.close();
    }
  }, 30_000);

  it('is selected through the framework event-log transport binding', async () => {
    const { endpoint, namespace, token } = connection();
    const stream = `selected-${process.pid}`;
    const selected: unknown[] = [];
    const publisher = createApplicationEventLogPublisherFromEnvironmentWithAdapters({
      connectionName: 'rivet-selection',
      environment: {
        ARCHIMANCY_EVENT_TRANSPORT: 'rivet',
        ARCHIMANCY_RIVET_ENDPOINT: endpoint,
        ARCHIMANCY_RIVET_NAMESPACE: namespace,
        ARCHIMANCY_RIVET_TOKEN: token,
        ARCHIMANCY_RIVET_STREAM: stream,
        ARCHIMANCY_RIVET_EVENT_POOL: 'stream-pool',
      },
    }, {
      async nats() { throw new Error('JetStream must not load for a Rivet binding.'); },
      async kinesis() { throw new Error('Kinesis must not load for a Rivet binding.'); },
      async rivet(options) {
        selected.push({ ...options, token: options.token === token ? 'selected-token' : 'unexpected-token' });
        return createRivetEventLog(options);
      },
    });
    try {
      await publisher.verify();
      await expect(publisher.publish({ id: 'selected-1', contract: { name: 'item.changed', version: 'v1' }, payload: { id: 'item-1' }, recordedAt: '2026-11-17T00:00:00.000Z' }))
        .resolves.toMatchObject({ stream, duplicate: false, messageId: 'selected-1', subject: 'events.item-changed.v1.unpartitioned' });
    } finally {
      await publisher.drain();
    }
    expect(selected).toEqual([{ endpoint, namespace, pool: 'stream-pool', stream, token: 'selected-token' }]);
  }, 30_000);

  it('fails closed on missing consumers and on rebinding a consumer to another channel', async () => {
    const stream = `fail-closed-${process.pid}`;
    const publisher = createRivetEventLog({ ...connection(), stream });
    try {
      await expect(publisher.consumerLag('never-declared')).rejects.toThrow(/does not exist/u);
      const bindings = [{ bindingId: 'items', contract: { name: 'item.changed', version: 'v1' }, async execute() {} }];
      const events = await startRivetEventConsumer({ ...connection(), stream, consumer: 'rebound', bindings, pollIntervalMs: 20 });
      await expect.poll(() => publisher.consumerLag('rebound').then(() => true, () => false), { timeout: 10_000 }).toBe(true);
      await events.drain();
      const deadLetters = await startRivetEventConsumer({ ...connection(), stream, consumer: 'rebound', channel: 'dead-letter', bindings, pollIntervalMs: 20 });
      await expect(deadLetters.closed).rejects.toThrow(/bound to another channel/u);
      await deadLetters.drain().catch(() => undefined);
    } finally {
      await publisher.drain();
    }
  }, 30_000);

  it('registers, pulls, and settles command processors subscribed to more than 64 subject prefixes', async () => {
    const stream = `many-subjects-${process.pid}`;
    const publisher = createRivetEventLog({ ...connection(), stream });
    const handled: string[] = [];
    const bindings = Array.from({ length: 128 }, (_, index) => {
      const contract = { name: `neutral.command-${index}`, version: 'v1' };
      return {
        bindingId: `binding-${index}`,
        contract,
        async execute(_input: unknown, delivery: { readonly id: string }) {
          handled.push(`${index}:${delivery.id}`);
        },
        async recordTerminalFailure() {},
      };
    });
    expect(rivetCommandSubjects(bindings)).toHaveLength(128);
    const processor = await startRivetCommandProcessor({
      ...connection(),
      stream,
      consumer: 'many-subject-processor',
      pollIntervalMs: 20,
      bindings,
    });
    try {
      await publisher.publish({
        id: 'unbound-skip-1',
        contract: { name: 'neutral.unbound-command', version: 'v1' },
        payload: { ignored: true },
        recordedAt: '2026-12-01T00:00:00.000Z',
      }, 'commands');
      await publisher.publish({
        id: 'match-first',
        contract: { name: 'neutral.command-0', version: 'v1' },
        payload: { slot: 0 },
        recordedAt: '2026-12-01T00:00:01.000Z',
      }, 'commands');
      await publisher.publish({
        id: 'match-last',
        contract: { name: 'neutral.command-127', version: 'v1' },
        payload: { slot: 127 },
        recordedAt: '2026-12-01T00:00:02.000Z',
      }, 'commands');
      await expect.poll(() => handled.length, { timeout: 15_000 }).toBe(2);
      expect(handled).toEqual(['0:match-first', '127:match-last']);
      await expect.poll(() => publisher.consumerLag('many-subject-processor'), { timeout: 10_000 })
        .toMatchObject({ pending: 0, ackPending: 0 });
    } finally {
      await processor.drain();
      await publisher.drain();
    }
  }, 60_000);
});
