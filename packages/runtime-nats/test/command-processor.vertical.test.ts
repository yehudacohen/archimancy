import type { ApplicationCommandObservation } from '@archimancy/archimancy/dsl';
import { DurableCommandRejectedError } from '@archimancy/archimancy/processor-runtime';
import { createApplicationTelemetryEnvelopeV1 } from '@archimancy/core';
import { consumeJetStreamCommandMessages, describeJetStreamFailure, ensureJetStreamCommandConsumer, ensureJetStreamStream, handleJetStreamCommandMessage, type JetStreamCommandConsumerEnsureManager } from '@archimancy/runtime-nats';
import { AckPolicy, type ConsumerConfig, DeliverPolicy, ReplayPolicy, StringCodec } from 'nats';
import { describe, expect, it, vi } from 'vitest';

const codec = StringCodec();

describe('generated JetStream command processor runtime', () => {
  it('creates a missing stream, leaves an existing one alone and tolerates a concurrent create', async () => {
    const wanted = { subjects: ['events.>'], replicas: 1 };
    // The current client reports a missing stream through its API error code, not its message.
    const notFound = Object.assign(new Error('stream not found'), { code: 404, apiError: () => ({ code: 404, err_code: 10059 }) });
    const missing = { info: vi.fn(async () => { throw notFound; }), add: vi.fn(async () => ({})) };
    await expect(ensureJetStreamStream({ streams: missing }, 'EVENTS', wanted)).resolves.toBe('created');
    expect(missing.add).toHaveBeenCalledWith(expect.objectContaining({ name: 'EVENTS', subjects: ['events.>'], num_replicas: 1 }));
    const present = { info: vi.fn(async () => ({})), add: vi.fn() };
    await expect(ensureJetStreamStream({ streams: present }, 'EVENTS', wanted)).resolves.toBe('exists');
    expect(present.add).not.toHaveBeenCalled();
    const racing = { info: vi.fn(async () => { throw notFound; }), add: vi.fn(async () => { throw Object.assign(new Error('x'), { apiError: () => ({ err_code: 10058 }) }); }) };
    await expect(ensureJetStreamStream({ streams: racing }, 'EVENTS', wanted)).resolves.toBe('exists');
    const denied = Object.assign(new Error('Authorization Violation'), { code: 403, apiError: () => ({ err_code: 10039 }) });
    const refused = { info: vi.fn(async () => { throw notFound; }), add: vi.fn(async () => { throw denied; }) };
    await expect(ensureJetStreamStream({ streams: refused }, 'EVENTS', wanted)).rejects.toBe(denied);
    expect(describeJetStreamFailure(denied)).toEqual({ code: 10039, error: 'Authorization Violation' });
  });

  it('reconciles durable command consumer filter_subjects and mutable policy across rolling upgrades without failing on consumer already exists', async () => {
    // Faithfully simulates NATS 2.11 + nats v2 jsmconsumer_api.js behavior:
    // - stores a 1-subject consumer as singular filter_subject
    // - rejects add() on an existing consumer with differing config (10148 consumer already exists)
    // - merges update() via Object.assign(ci.config, cfg) + JSON serialization and rejects 10138 if both filter_subject and filter_subjects survive.
    let stored: ConsumerConfig | undefined;
    const consumerNotFound = () => Object.assign(new Error('consumer not found'), { code: 404, apiError: () => ({ code: 404, err_code: 10014 }) });
    const consumerExists = () => Object.assign(new Error('consumer already exists'), { code: 400, apiError: () => ({ code: 400, err_code: 10148 }) });
    const normalizeStored = (raw: Partial<ConsumerConfig>): ConsumerConfig => {
      // typecast: JSON round-trip strips undefined keys identically to nats v2 wire serialization.
      const serialized = JSON.parse(JSON.stringify(raw)) as Partial<ConsumerConfig>;
      if (serialized.filter_subject !== undefined && serialized.filter_subjects !== undefined) {
        throw Object.assign(new Error('consumer cannot have both filter_subject and filter_subjects'), { code: 400, apiError: () => ({ code: 400, err_code: 10138 }) });
      }
      const subjects = serialized.filter_subjects ?? (serialized.filter_subject ? [serialized.filter_subject] : []);
      const singleSubject = subjects.length === 1 ? subjects[0] : undefined;
      const base: ConsumerConfig = {
        durable_name: serialized.durable_name ?? 'app-commands',
        ack_policy: serialized.ack_policy ?? AckPolicy.Explicit,
        deliver_policy: serialized.deliver_policy ?? DeliverPolicy.All,
        replay_policy: serialized.replay_policy ?? ReplayPolicy.Instant,
        ...(serialized.ack_wait !== undefined ? { ack_wait: serialized.ack_wait } : {}),
        ...(serialized.max_deliver !== undefined ? { max_deliver: serialized.max_deliver } : {}),
        ...(serialized.max_ack_pending !== undefined ? { max_ack_pending: serialized.max_ack_pending } : {}),
        ...(singleSubject !== undefined ? { filter_subject: singleSubject } : subjects.length > 1 ? { filter_subjects: [...subjects] } : {}),
      };
      return base;
    };
    const info = vi.fn(async () => {
      if (!stored) throw consumerNotFound();
      return { config: structuredClone(stored) };
    });
    const add = vi.fn(async (_stream: string, cfg: Partial<ConsumerConfig>) => {
      const candidate = normalizeStored(cfg);
      if (stored && JSON.stringify(stored) !== JSON.stringify(candidate)) throw consumerExists();
      stored = candidate;
      return { config: structuredClone(stored) };
    });
    const update = vi.fn(async (_stream: string, _durable: string, cfg: Partial<ConsumerConfig>) => {
      if (!stored) throw consumerNotFound();
      const merged = Object.assign(structuredClone(stored), cfg);
      stored = normalizeStored(merged);
      return { config: structuredClone(stored) };
    });
    const manager: JetStreamCommandConsumerEnsureManager = { consumers: { info, add, update } };

    // 1. First deploy creates a single-subject consumer (stored by NATS as singular filter_subject).
    const v1 = { filterSubjects: ['app.commands.account-rename.v1.>'], ackWaitMs: 30_000, maxDeliver: 5, maxAckPending: 64 };
    await expect(ensureJetStreamCommandConsumer(manager, 'APP_EVENTS', 'app-commands', v1)).resolves.toBe('created');
    expect(stored?.filter_subject).toBe('app.commands.account-rename.v1.>');
    expect(stored?.filter_subjects).toBeUndefined();

    // 2. Restart with identical config is a no-op (zero add/update RPCs).
    add.mockClear();
    update.mockClear();
    await expect(ensureJetStreamCommandConsumer(manager, 'APP_EVENTS', 'app-commands', v1)).resolves.toBe('exists');
    expect(add).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();

    // 3. Rolling upgrade adds a second command subject: clears prior singular filter_subject and updates in-place without 10138 or 10148.
    const v2 = {
      filterSubjects: ['app.commands.account-rename.v1.>', 'app.commands.account-archive.v1.>'],
      ackWaitMs: 45_000,
      maxDeliver: 7,
      maxAckPending: 128,
    };
    await expect(ensureJetStreamCommandConsumer(manager, 'APP_EVENTS', 'app-commands', v2)).resolves.toBe('updated');
    expect(add).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledOnce();
    expect(stored?.filter_subject).toBeUndefined();
    expect(stored?.filter_subjects).toEqual(['app.commands.account-rename.v1.>', 'app.commands.account-archive.v1.>']);
    expect(stored?.ack_wait).toBe(45_000 * 1_000_000);
    expect(stored?.max_deliver).toBe(7);
    expect(stored?.max_ack_pending).toBe(128);

    // 4. Reordered subjects with identical policy stays a no-op.
    update.mockClear();
    await expect(ensureJetStreamCommandConsumer(manager, 'APP_EVENTS', 'app-commands', {
      ...v2,
      filterSubjects: [...v2.filterSubjects].reverse(),
    })).resolves.toBe('exists');
    expect(update).not.toHaveBeenCalled();

    // 5. Concurrent startup race: info reports missing, then add hits 10148 consumer already exists -> re-reads info and reconciles.
    let raceInfoCalls = 0;
    const racingManager: JetStreamCommandConsumerEnsureManager = {
      consumers: {
        info: vi.fn(async () => {
          raceInfoCalls += 1;
          if (raceInfoCalls === 1) throw consumerNotFound();
          return { config: normalizeStored({ durable_name: 'app-commands', ack_policy: AckPolicy.Explicit, deliver_policy: DeliverPolicy.All, replay_policy: ReplayPolicy.Instant, ack_wait: 30_000 * 1_000_000, max_deliver: 5, max_ack_pending: 64, filter_subjects: [...v1.filterSubjects] }) };
        }),
        add: vi.fn(async () => { throw consumerExists(); }),
        update: vi.fn(async (_stream, _durable, cfg) => {
          const base = normalizeStored({ durable_name: 'app-commands', ack_policy: AckPolicy.Explicit, deliver_policy: DeliverPolicy.All, replay_policy: ReplayPolicy.Instant, ack_wait: 30_000 * 1_000_000, max_deliver: 5, max_ack_pending: 64, filter_subjects: [...v1.filterSubjects] });
          return { config: normalizeStored(Object.assign(base, cfg)) };
        }),
      },
    };
    await expect(ensureJetStreamCommandConsumer(racingManager, 'APP_EVENTS', 'app-commands', v2)).resolves.toBe('updated');
    expect(racingManager.consumers.update).toHaveBeenCalledOnce();

    // 6. Incompatible immutable policy fails fast instead of silently looping or deleting state.
    const incompatibleManager: JetStreamCommandConsumerEnsureManager = {
      consumers: {
        info: vi.fn(async () => ({
          config: {
            durable_name: 'app-commands',
            ack_policy: AckPolicy.None,
            deliver_policy: DeliverPolicy.All,
            replay_policy: ReplayPolicy.Instant,
          },
        })),
        add: vi.fn(),
        update: vi.fn(),
      },
    };
    await expect(ensureJetStreamCommandConsumer(incompatibleManager, 'APP_EVENTS', 'app-commands', v2))
      .rejects.toThrow(/archimancy-command-consumer-incompatible.*ack_policy=none/u);

    // 7. Non-not-found errors (e.g. stream not found 10059) propagate untouched for startup retry.
    const streamMissing = Object.assign(new Error('stream not found'), { code: 404, apiError: () => ({ code: 404, err_code: 10059 }) });
    const missingStreamManager: JetStreamCommandConsumerEnsureManager = {
      consumers: { info: vi.fn(async () => { throw streamMissing; }), add: vi.fn(), update: vi.fn() },
    };
    await expect(ensureJetStreamCommandConsumer(missingStreamManager, 'APP_EVENTS', 'app-commands', v2)).rejects.toBe(streamMissing);
  });

  it('acks only after the selected materialized binding commits', async () => {
    const calls: string[] = [];
    const telemetry = telemetryCarrier('command-ingress');
    const message = fakeMessage({ ...commandEnvelope(), telemetry }, 1, calls);
    const execute = vi.fn(async () => { calls.push('commit'); });

    await expect(handleJetStreamCommandMessage(message, fakeJetStream(), {
      bindings: [{ bindingId: 'Account-account.rename.v1', contract: { name: 'account.rename', version: 'v1' }, execute, recordTerminalFailure: async () => undefined }],
      subjectPrefix: 'archimancy',
    })).resolves.toBe('acked');

    expect(execute).toHaveBeenCalledWith({ accountId: 'account-1', displayName: 'Grace' }, expect.objectContaining({ id: 'message-1', attempt: 1, recordedAt: '2026-07-10T12:00:00.000Z', expectedRevision: 'revision-expected', targetKey: 'routed-account', idempotencyKey: 'outbox-request', telemetry }));
    expect(calls).toEqual(['commit', 'ack']);
  });

  it('naks retryable failures with bounded exponential delay', async () => {
    const calls: string[] = [];
    const message = fakeMessage(commandEnvelope(), 3, calls);

    await expect(handleJetStreamCommandMessage(message, fakeJetStream(), {
      bindings: [{ bindingId: 'Account-account.rename.v1', contract: { name: 'account.rename', version: 'v1' }, execute: async () => { throw new Error('database unavailable'); }, recordTerminalFailure: async () => undefined }],
      subjectPrefix: 'archimancy',
      maxAttempts: 5,
      retryDelayMs: 100,
      maxRetryDelayMs: 1_000,
    })).resolves.toBe('retried');

    expect(calls).toEqual(['nak:400']);
  });

  it.each([
    ['unique violation', { code: '23505', constraint_name: 'items_name_key', table_name: 'items' }, { reason: 'unique_violation', sqlState: '23505', constraint: 'items_name_key', table: 'items' }],
    ['foreign key violation', { code: '23503', constraint_name: 'items_owner_fkey', table_name: 'items' }, { reason: 'foreign_key_violation', sqlState: '23503', constraint: 'items_owner_fkey', table: 'items' }],
    ['check violation', { code: '23514', constraint_name: 'items_quantity_check', table_name: 'items' }, { reason: 'check_violation', sqlState: '23514', constraint: 'items_quantity_check', table: 'items' }],
    ['not-null violation', { code: '23502', table_name: 'items', column_name: 'name' }, { reason: 'not_null_violation', sqlState: '23502', table: 'items', column: 'name' }],
    ['permission denial', { code: '42501', message: 'permission denied for table items' }, { reason: 'permission_denied', sqlState: '42501', table: 'items' }],
  ] as const)('records a %s as a typed terminal refusal on the first delivery instead of retrying', async (_label, fields, refusal) => {
    const calls: string[] = [];
    const logs: Readonly<Record<string, unknown>>[] = [];
    const message = fakeMessage(commandEnvelope(), 1, calls);
    const recordTerminalFailure = vi.fn(async () => { calls.push('record'); });
    // The driver error arrives wrapped, as a query builder or handler would rethrow it.
    const driverError = Object.assign(new Error('driver detail with private row values'), { detail: 'Key (name)=(private) already exists.' }, fields);
    const execute = async () => { throw new Error('handler failed', { cause: driverError }); };

    await expect(handleJetStreamCommandMessage(message, fakeJetStream(), {
      bindings: [{ bindingId: 'Account-account.rename.v1', contract: { name: 'account.rename', version: 'v1' }, execute, recordTerminalFailure }],
      subjectPrefix: 'archimancy',
      maxAttempts: 5,
      logger: (record) => logs.push(record),
    })).resolves.toBe('acked');

    expect(recordTerminalFailure).toHaveBeenCalledOnce();
    expect(recordTerminalFailure).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ attempt: 1 }), { code: 'database_refused', attempts: 1, refusal });
    expect(calls).toEqual(['record', 'ack']);
    expect(JSON.stringify(logs)).not.toContain('private');
    expect(logs).toContainEqual(expect.objectContaining({ event: 'archimancy-command-database-refused', refusal }));
  });

  it.each([
    ['serialization failure', { code: '40001' }],
    ['deadlock', { code: '40P01' }],
    ['connection loss', { code: '08006' }],
    ['socket reset', { code: 'ECONNRESET' }],
  ] as const)('keeps a %s retryable', async (_label, fields) => {
    const calls: string[] = [];
    const message = fakeMessage(commandEnvelope(), 1, calls);
    const recordTerminalFailure = vi.fn(async () => undefined);

    await expect(handleJetStreamCommandMessage(message, fakeJetStream(), {
      bindings: [{ bindingId: 'Account-account.rename.v1', contract: { name: 'account.rename', version: 'v1' }, execute: async () => { throw Object.assign(new Error('transient'), fields); }, recordTerminalFailure }],
      subjectPrefix: 'archimancy',
      maxAttempts: 5,
      retryDelayMs: 100,
    })).resolves.toBe('retried');

    expect(recordTerminalFailure).not.toHaveBeenCalled();
    expect(calls).toEqual(['nak:100']);
  });

  it('acks durable domain rejections instead of retrying expected application decisions', async () => {
    const calls: string[] = [];
    const logs: Readonly<Record<string, unknown>>[] = [];
    const message = fakeMessage(commandEnvelope(), 2, calls);

    await expect(handleJetStreamCommandMessage(message, fakeJetStream(), {
      bindings: [{
        bindingId: 'Account-account.rename.v1',
        contract: { name: 'account.rename', version: 'v1' },
        execute: async () => { throw new DurableCommandRejectedError({ name: 'accountClosed', payload: { accountId: 'account-1' } }, true, commandObservation('rejected', true)); },
        recordTerminalFailure: async () => undefined,
      }],
      subjectPrefix: 'archimancy',
      logger: (record) => logs.push(record),
    })).resolves.toBe('acked');

    expect(calls).toEqual(['ack']);
    expect(logs).toContainEqual(expect.objectContaining({ event: 'archimancy-command-rejected', replayed: true, rejection: { name: 'accountClosed', payload: { accountId: 'account-1' } }, observation: commandObservation('rejected', true) }));
  });

  it('logs the durable command observation after commit and before acknowledging delivery', async () => {
    const calls: string[] = [];
    const logs: Readonly<Record<string, unknown>>[] = [];
    const observation = commandObservation('completed', false);
    const message = fakeMessage(commandEnvelope(), 1, calls);

    await expect(handleJetStreamCommandMessage(message, fakeJetStream(), {
      bindings: [{ bindingId: 'Account-account.rename.v1', contract: { name: 'account.rename', version: 'v1' }, execute: async () => ({ observation }), recordTerminalFailure: async () => undefined }],
      subjectPrefix: 'archimancy',
      logger: (record) => logs.push(record),
    })).resolves.toBe('acked');

    expect(logs).toContainEqual(expect.objectContaining({ event: 'archimancy-command-processed', observation }));
    expect(calls).toEqual(['ack']);
  });

  it('publishes a stable dead letter before terminating exhausted delivery', async () => {
    const calls: string[] = [];
    const published: { subject: string; body: unknown; messageId?: string }[] = [];
    const message = fakeMessage(commandEnvelope(), 5, calls);

    await expect(handleJetStreamCommandMessage(message, fakeJetStream(published), {
      bindings: [{ bindingId: 'Account-account.rename.v1', contract: { name: 'account.rename', version: 'v1' }, execute: async () => { throw new Error('constraint failed'); }, recordTerminalFailure: async (_input, _delivery, failure) => { calls.push(`record:${failure.code}:${failure.attempts}`); } }],
      subjectPrefix: 'archimancy',
      maxAttempts: 5,
    })).resolves.toBe('terminated');

    expect(published).toEqual([expect.objectContaining({ subject: 'archimancy.dead-letter.account-account-rename-v1', messageId: 'message-1:dead-letter', body: expect.objectContaining({ id: 'message-1:dead-letter', causationId: 'message-1' }) })]);
    expect(calls).toEqual(['record:processing_failed:5', 'term:archimancy command attempts exhausted']);
  });

  it('does not terminate an exhausted delivery until its durable failure result is recorded', async () => {
    const calls: string[] = [];
    const published: { subject: string; body: unknown; messageId?: string }[] = [];
    const message = fakeMessage(commandEnvelope(), 5, calls);
    await expect(handleJetStreamCommandMessage(message, fakeJetStream(published), {
      bindings: [{
        bindingId: 'Account-account.rename.v1', contract: { name: 'account.rename', version: 'v1' },
        execute: async () => { throw new Error('constraint failed'); },
        recordTerminalFailure: async () => { throw new Error('result database unavailable'); },
      }],
      subjectPrefix: 'archimancy', maxAttempts: 5,
    })).rejects.toThrow(/result database unavailable/);
    expect(published).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it('fails malformed and ambiguously routed messages closed without invoking handlers', async () => {
    const malformedCalls: string[] = [];
    const malformed = fakeMessage({ nope: true }, 1, malformedCalls);
    const execute = vi.fn(async () => undefined);
    // typecast: preserve literal binding identifiers so this fixture matches the public processor contract.
    const options = {
      bindings: [{ bindingId: 'Account-account.rename.v1', contract: { name: 'account.rename', version: 'v1' }, execute, recordTerminalFailure: async () => undefined }],
      subjectPrefix: 'archimancy',
    } as const;

    await expect(handleJetStreamCommandMessage(malformed, fakeJetStream(), options)).resolves.toBe('terminated');
    const mismatchedCalls: string[] = [];
    const mismatched = fakeMessage({ ...commandEnvelope(), routing: { binding: 'Other-binding' } }, 1, mismatchedCalls);
    await expect(handleJetStreamCommandMessage(mismatched, fakeJetStream(), options)).resolves.toBe('terminated');

    expect(execute).not.toHaveBeenCalled();
    expect(malformedCalls).toEqual(['term:invalid archimancy command envelope']);
    expect(mismatchedCalls).toEqual(['term:unknown archimancy command binding']);
  });

  it('revalidates a durable authorization receipt before executing protected effects', async () => {
    const calls: string[] = [];
    const execute = vi.fn(async () => undefined);
    const message = fakeMessage({
      ...commandEnvelope(),
      authorizationReceipt: authorizationReceipt(),
    }, 1, calls);

    await expect(handleJetStreamCommandMessage(message, fakeJetStream(), {
      bindings: [{
        bindingId: 'Account-account.rename.v1',
        contract: { name: 'account.rename', version: 'v1' },
        execute,
        revalidateAuthorization: async (receipt, boundary, delivery) => {
          expect(receipt.id).toBe('receipt-1');
          expect(boundary).toBe('execution');
          expect(delivery.authorizationReceipt).toEqual(receipt);
          return { allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED', message: 'revoked' };
        },
        releaseAuthorization: async (receipt, envelopeId) => {
          expect(receipt.id).toBe('receipt-1');
          calls.push(`release:${envelopeId}`);
        },
        recordTerminalFailure: async (_input, _delivery, failure) => {
          calls.push(`record:${failure.code}:${failure.attempts}`);
        },
      }],
      subjectPrefix: 'archimancy',
    })).resolves.toBe('acked');

    expect(execute).not.toHaveBeenCalled();
    expect(calls).toEqual(['record:authorization_denied:1', 'release:message-1', 'ack']);
  });

  it('runs different deliveries with bounded concurrency and waits for every in-flight commit', async () => {
    let active = 0;
    let maximum = 0;
    const completed: string[] = [];
    const values = ['one', 'two', 'three', 'four'];
    const messages = values.map((id) => fakeMessage({ ...commandEnvelope(), id }, 1, []));
    const stream = {
      async *[Symbol.asyncIterator]() {
        for (const message of messages) yield message;
      },
    };
    const connection = { isClosed: () => false, flush: vi.fn(async () => undefined) };
    await consumeJetStreamCommandMessages(
      // typecast: the focused async-iterable fixture supplies the message surface consumed by the runtime.
      stream as never,
      // typecast: the runtime only requires isClosed and flush from this focused connection fixture.
      connection as never,
      // typecast: dead-letter publication is not reached in this successful-concurrency fixture.
      fakeJetStream() as never,
      {
        bindings: [{
          bindingId: 'Account-account.rename.v1',
          contract: { name: 'account.rename', version: 'v1' },
          async execute(_input, delivery) {
            active += 1;
            maximum = Math.max(maximum, active);
            await new Promise((resolve) => setTimeout(resolve, 10));
            completed.push(delivery.id);
            active -= 1;
          },
          async recordTerminalFailure() {},
        }],
        servers: [],
        stream: 'ARCHIMANCY_EVENTS',
        consumer: 'account-commands',
        subjectPrefix: 'archimancy',
        concurrency: 2,
      },
    );

    expect(maximum).toBe(2);
    expect(completed.sort()).toEqual([...values].sort());
    expect(connection.flush).toHaveBeenCalledOnce();
  });
});

function commandEnvelope(): object {
  return {
    id: 'message-1',
    contract: { name: 'account.rename', version: 'v1' },
    payload: { accountId: 'account-1', displayName: 'Grace' },
    partitionKey: 'accountId=account-1',
    recordedAt: '2026-07-10T12:00:00.000Z',
    expectedRevision: 'revision-expected',
    routing: { binding: 'Account-account.rename.v1', targetKey: 'routed-account', idempotencyKey: 'outbox-request' },
  };
}

function telemetryCarrier(execution: string) {
  return createApplicationTelemetryEnvelopeV1({
    traceparent: '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01',
    identity: {
      application: 'catalog',
      environment: 'test',
      target: 'kubernetes',
      operation: 'command:account.rename.v1',
      execution,
      attempt: 1,
    },
  });
}

function authorizationReceipt(): object {
  return {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1',
    application: 'test',
    id: 'receipt-1',
    operationId: 'archimancy://models/Account/operations/rename',
    operationVersion: 'v1',
    catalogRevision: 'catalog-1',
    authorityRevision: 'authority-1',
    principal: {
      id: 'principal-1',
      identity: { id: 'identity-1', kind: 'human', issuer: 'test', subject: 'user-1' },
      kind: 'human',
      authenticationMethod: 'test',
      audience: ['accounts'],
      trustedContextDigest: 'sha256:context',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
      admittedAt: '2026-07-29T00:00:00.000Z',
    },
    trustedContextDigest: 'sha256:context',
    matchedPermissionIds: ['permission:rename'],
    matchedGrantIds: ['grant:rename'],
    inputDigest: 'sha256:input',
    target: { kind: 'target', model: 'Account', identity: { id: 'account-1' } },
    scopeEvidence: [],
    audience: 'accounts',
    transport: 'event',
    admittedAt: '2026-07-29T00:00:00.000Z',
  };
}

function commandObservation(phase: 'completed' | 'rejected', replayed: boolean): ApplicationCommandObservation {
  return {
    commandId: 'message-1',
    correlationId: 'message-1',
    target: { model: 'Account', key: 'account-1' },
    phase,
    replayed,
    resultRevision: 'result-revision-1',
    stateRevision: { authority: 'model', model: 'Account', target: 'account-1', revision: 'revision-1' },
  };
}

function fakeMessage(value: object, deliveryCount: number, calls: string[]) {
  return {
    data: codec.encode(JSON.stringify(value)),
    subject: 'archimancy.commands.account-rename.v1.account-1',
    // typecast: the processor reads only deliveryCount from NATS DeliveryInfo in this focused fixture.
    info: { deliveryCount } as never,
    ack: () => calls.push('ack'),
    nak: (delay?: number) => calls.push(`nak:${delay}`),
    term: (reason?: string) => calls.push(`term:${reason}`),
  };
}

function fakeJetStream(published: { subject: string; body: unknown; messageId?: string }[] = []) {
  return {
    async publish(subject: string, data: Uint8Array, options?: { readonly msgID?: string }) {
      published.push({ subject, body: JSON.parse(codec.decode(data)), ...(options?.msgID ? { messageId: options.msgID } : {}) });
      // typecast: the processor ignores PubAck contents after durable dead-letter publication succeeds.
      return {} as never;
    },
  };
}
