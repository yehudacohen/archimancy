import { AckPolicy, connect, RetentionPolicy, StorageType } from 'nats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJetStreamEventLog, eventLogSubject, startJetStreamCommandProcessor, startJetStreamEventConsumer } from '@archimancy/runtime-nats';
import { inspectApplicationCommandProcessorConformance } from '../../testing/src/command-processor-conformance.js';
import { inspectApplicationEventLogConformance } from '../../testing/src/event-log-conformance.js';

const liveServers = process.env.ARCHIMANCY_JETSTREAM_SERVERS;
const existingStream = process.env.ARCHIMANCY_JETSTREAM_EXISTING_STREAM;
const stream = existingStream ?? `ARCHIMANCY_V04_TEST_${process.pid}`;
const subjectPrefix = 'archimancy';
const lagConsumer = `archimancy-v04-lag-${process.pid}`;

describe('JetStream EventLog runtime', () => {
  it('maps event contracts and partition keys to bounded deterministic NATS subjects', () => {
    expect(eventLogSubject(subjectPrefix, { contract: { name: 'Account Changed', version: 'v1' }, partitionKey: 'tenant/a:account/1' })).toBe('archimancy.events.account-changed.v1.tenant-a-account-1');
    expect(eventLogSubject(subjectPrefix, { contract: { name: 'Account.Changed', version: 'v1' } })).toBe('archimancy.events.account-changed.v1.unpartitioned');
    expect(eventLogSubject(subjectPrefix, { contract: { name: 'Account.Rename', version: 'v1' }, partitionKey: 'account-1' }, 'commands')).toBe('archimancy.commands.account-rename.v1.account-1');
  });
});

describe.runIf(liveServers)('JetStream EventLog runtime live behavior', () => {
  beforeAll(async () => {
    if (existingStream) return;
    const connection = await connect({ servers: requiredLiveServers() });
    try {
      const manager = await connection.jetstreamManager();
      await manager.streams.add({
        name: stream,
        subjects: [`${subjectPrefix}.>`],
        retention: RetentionPolicy.Limits,
        storage: StorageType.Memory,
        max_msgs: 1_000,
        duplicate_window: 120_000_000_000,
      });
      await manager.consumers.add(stream, { durable_name: lagConsumer, ack_policy: AckPolicy.Explicit, filter_subject: `${subjectPrefix}.events.>` });
    } finally {
      await connection.drain();
    }
  });

  afterAll(async () => {
    if (existingStream) return;
    const connection = await connect({ servers: requiredLiveServers() });
    try {
      const manager = await connection.jetstreamManager();
      await manager.streams.delete(stream);
    } finally {
      await connection.drain();
    }
  });

  it('verifies externally managed stream compatibility and acknowledges duplicate message IDs honestly', async () => {
    if (!liveServers) {
      throw new Error('Live JetStream test requires ARCHIMANCY_JETSTREAM_SERVERS.');
    }
    const eventLog = createJetStreamEventLog({ servers: [liveServers], stream, subjectPrefix });
    const envelope = {
      id: `account-changed-message-${process.pid}`,
      contract: { name: 'account.changed', version: 'v1' },
      payload: { accountId: 'account-1', changed: true },
      partitionKey: 'account-1',
      recordedAt: '2026-07-10T12:00:00.000Z',
    };
    try {
      await expect(eventLog.verify()).resolves.toBeUndefined();
      const first = await eventLog.publish(envelope);
      const duplicate = await eventLog.publish(envelope);
      const commandAck = await eventLog.publish({ ...envelope, id: `${envelope.id}-command`, contract: { name: 'account.followup', version: 'v1' } }, 'commands');
      expect(first).toMatchObject({ stream, duplicate: false, messageId: envelope.id, subject: 'archimancy.events.account-changed.v1.account-1' });
      expect(duplicate).toMatchObject({ stream, duplicate: true, messageId: envelope.id, sequence: first.sequence });
      expect(commandAck).toMatchObject({ stream, duplicate: false, subject: 'archimancy.commands.account-followup.v1.account-1', messageId: `${envelope.id}-command` });
    } finally {
      await eventLog.drain();
    }
  });

  it('fails closed when TypeKro-managed stream subjects do not satisfy the application contract', async () => {
    if (!liveServers) {
      throw new Error('Live JetStream test requires ARCHIMANCY_JETSTREAM_SERVERS.');
    }
    const incompatible = createJetStreamEventLog({ servers: [liveServers], stream, subjectPrefix: 'wrong.prefix' });
    try {
      await expect(incompatible.verify()).rejects.toThrow(/stream-incompatible/);
    } finally {
      await incompatible.drain();
    }
  });

  it('passes the provider-neutral EventLog conformance suite', async () => {
    if (existingStream) return;
    const servers = [requiredLiveServers()];
    let sequence = 0;
    const report = await inspectApplicationEventLogConformance({
      name: 'nats-jetstream',
      transport: 'jetstream',
      async createStream() {
        sequence += 1;
        const name = `ARCHIMANCY_CONFORMANCE_${process.pid}_${sequence}`;
        const prefix = `conformance${process.pid}x${sequence}`;
        const admin = await connect({ servers });
        try {
          await (await admin.jetstreamManager()).streams.add({ name, subjects: [`${prefix}.>`], retention: RetentionPolicy.Limits, storage: StorageType.Memory, duplicate_window: 120_000_000_000 });
        } finally {
          await admin.drain();
        }
        const publisher = createJetStreamEventLog({ servers, stream: name, subjectPrefix: prefix });
        return {
          publisher,
          async startConsumer(options) {
            const consumerAdmin = await connect({ servers });
            try {
              await (await consumerAdmin.jetstreamManager()).consumers.add(name, { durable_name: options.consumer, ack_policy: AckPolicy.Explicit, filter_subject: `${prefix}.${options.channel}.>` });
            } finally {
              await consumerAdmin.drain();
            }
            return startJetStreamEventConsumer({ servers, stream: name, subjectPrefix: prefix, ...options });
          },
          async dispose() {
            await publisher.drain();
            const cleanup = await connect({ servers });
            try {
              await (await cleanup.jetstreamManager()).streams.delete(name);
            } finally {
              await cleanup.drain();
            }
          },
        };
      },
    });
    expect(report.ok, report.checks.filter(({ passed }) => !passed).map(({ id, message }) => `${id}: ${message}`).join('\n')).toBe(true);
  }, 120_000);

  it('passes the provider-neutral command processor conformance suite', async () => {
    if (existingStream) return;
    const servers = [requiredLiveServers()];
    let sequence = 0;
    const report = await inspectApplicationCommandProcessorConformance({
      name: 'nats-jetstream',
      async createStream() {
        sequence += 1;
        const name = `ARCHIMANCY_COMMANDS_${process.pid}_${sequence}`;
        const prefix = `commands${process.pid}x${sequence}`;
        const admin = await connect({ servers });
        try {
          await (await admin.jetstreamManager()).streams.add({ name, subjects: [`${prefix}.>`], retention: RetentionPolicy.Limits, storage: StorageType.Memory, duplicate_window: 120_000_000_000 });
        } finally {
          await admin.drain();
        }
        const publisher = createJetStreamEventLog({ servers, stream: name, subjectPrefix: prefix });
        return {
          publisher,
          startProcessor: (options) => startJetStreamCommandProcessor({ servers, stream: name, subjectPrefix: prefix, ...options,
            // The generated processor's own durable consumer: only the commands its bindings consume.
            ensureConsumer: { filterSubjects: options.bindings.map(({ contract }) => eventLogSubject(prefix, { contract }, 'commands').replace(/\.[^.]+$/u, '.>')),
              ackWaitMs: 5_000, maxDeliver: options.maxAttempts, maxAckPending: 64 } }),
          async dispose() {
            await publisher.drain();
            const cleanup = await connect({ servers });
            try {
              await (await cleanup.jetstreamManager()).streams.delete(name);
            } finally {
              await cleanup.drain();
            }
          },
        };
      },
    });
    expect(report.ok, report.checks.filter(({ passed }) => !passed).map(({ id, message }) => `${id}: ${message}`).join('\n')).toBe(true);
  }, 120_000);

  it('reports inspectable JetStream consumer lag for generated-processor observations', async () => {
    if (!liveServers) throw new Error('Live JetStream test requires ARCHIMANCY_JETSTREAM_SERVERS.');
    const eventLog = createJetStreamEventLog({ servers: [liveServers], stream, subjectPrefix });
    try {
      await eventLog.publish({ id: 'lag-message-1', contract: { name: 'lag.changed', version: 'v1' }, payload: { value: 1 }, recordedAt: '2026-07-11T00:00:00.000Z' });
      if (existingStream) return;
      await expect(eventLog.consumerLag(lagConsumer)).resolves.toEqual(expect.objectContaining({ pending: expect.any(Number), ackPending: 0, redelivered: 0 }));
      expect((await eventLog.consumerLag(lagConsumer)).pending).toBeGreaterThan(0);
    } finally {
      await eventLog.drain();
    }
  });
});

function requiredLiveServers(): string {
  if (!liveServers) {
    throw new Error('Live JetStream test requires ARCHIMANCY_JETSTREAM_SERVERS.');
  }
  return liveServers;
}

describe.runIf(liveServers)('JetStream EventLog stream ensure against an empty server', () => {
  it('creates the stream on verify when ensure is configured, logs the outcome, and leaves it alone the second time', async () => {
    const ensured = `ARCHIMANCY_ENSURE_TEST_${process.pid}`;
    const records: Record<string, unknown>[] = [];
    const log = createJetStreamEventLog({
      servers: requiredLiveServers().split(','), stream: ensured, subjectPrefix: 'ensure.test', ensureStream: { replicas: 1 },
      logger: record => records.push(record),
    });
    const connection = await connect({ servers: requiredLiveServers() });
    try {
      await log.verify();
      await log.verify();
      expect(records).toEqual([{ event: 'archimancy-event-log-stream-ensure', stream: ensured, outcome: 'created' }]);
      const info = await (await connection.jetstreamManager()).streams.info(ensured);
      expect(info.config.subjects).toEqual(['ensure.test.>']);
    } finally {
      await (await connection.jetstreamManager()).streams.delete(ensured).catch(() => undefined);
      await connection.drain();
    }
  });

  it('reconciles an existing durable command consumer when new command subjects are added on upgrade', async () => {
    const upgradeStream = `ARCHIMANCY_CONSUMER_UPGRADE_${process.pid}`;
    const prefix = `upgrade${process.pid}`;
    const durable = `upgrade-commands-${process.pid}`;
    const oldSubject = `${prefix}.commands.item-create.v1.>`;
    const newSubject = `${prefix}.commands.item-archive.v1.>`;
    const admin = await connect({ servers: requiredLiveServers() });
    const publisher = createJetStreamEventLog({ servers: requiredLiveServers().split(','), stream: upgradeStream, subjectPrefix: prefix });
    try {
      const manager = await admin.jetstreamManager();
      await manager.streams.add({
        name: upgradeStream,
        subjects: [`${prefix}.>`],
        retention: RetentionPolicy.Limits,
        storage: StorageType.Memory,
        duplicate_window: 120_000_000_000,
      });
      // Seed an older 1-subject durable consumer (stored by NATS with singular filter_subject).
      await manager.consumers.add(upgradeStream, {
        durable_name: durable,
        ack_policy: AckPolicy.Explicit,
        filter_subject: oldSubject,
        ack_wait: 5_000 * 1_000_000,
        max_deliver: 5,
        max_ack_pending: 64,
      });
      const handled: string[] = [];
      const processor = await startJetStreamCommandProcessor({
        servers: requiredLiveServers().split(','),
        stream: upgradeStream,
        consumer: durable,
        subjectPrefix: prefix,
        ensureConsumer: { filterSubjects: [oldSubject, newSubject], ackWaitMs: 10_000, maxDeliver: 5, maxAckPending: 64 },
        bindings: [
          { bindingId: 'Item-create', contract: { name: 'item.create', version: 'v1' }, execute: async () => { handled.push('create'); }, recordTerminalFailure: async () => undefined },
          { bindingId: 'Item-archive', contract: { name: 'item.archive', version: 'v1' }, execute: async () => { handled.push('archive'); }, recordTerminalFailure: async () => undefined },
        ],
      });
      try {
        await publisher.publish({ id: `create-${process.pid}`, contract: { name: 'item.create', version: 'v1' }, payload: { id: '1' }, partitionKey: '1', recordedAt: '2026-11-30T00:00:00.000Z' }, 'commands');
        await publisher.publish({ id: `archive-${process.pid}`, contract: { name: 'item.archive', version: 'v1' }, payload: { id: '1' }, partitionKey: '1', recordedAt: '2026-11-30T00:00:01.000Z' }, 'commands');
        const deadline = Date.now() + 10_000;
        while (handled.length < 2 && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        expect(handled.sort()).toEqual(['archive', 'create']);
      } finally {
        await processor.drain();
      }
    } finally {
      await publisher.drain();
      await (await admin.jetstreamManager()).streams.delete(upgradeStream).catch(() => undefined);
      await admin.drain();
    }
  }, 30_000);
});
