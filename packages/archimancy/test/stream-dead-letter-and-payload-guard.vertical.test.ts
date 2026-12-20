// typecast-file-boundary: test double adapts PGlite transactions and neutral event fixtures to runtime contracts.
import { PGlite, type Transaction } from '@electric-sql/pglite';
import {
  app,
  ApplicationEventPayloadTooLargeError,
  assertApplicationEventPayloadSize,
  createPostgresApplicationStream,
  createPostgresApplicationStreamProcessorStore,
  DEFAULT_APPLICATION_EVENT_MAX_PAYLOAD_BYTES,
  event,
  installApplicationTelemetryRuntimeResolver,
  PostgresApplicationStreamDeadLetterRepository,
  runApplicationStreamBatchProcessor,
  runApplicationStreamProcessor,
  type ApplicationRuntimeModelContract,
  type ApplicationStreamBinding,
  type ApplicationStreamDeliveryAdmitter,
  type ApplicationTelemetryRuntime,
} from '@archimancy/archimancy';
import { localApplicationFrameworkPostgresSchema } from '@archimancy/compiler/local-framework-schema';
import {
  applicationAdmissionInvocationView,
  createApplicationAdmissionContextV1,
  createApplicationExecutionPrincipalV1,
  validateApplicationAdmissionContextV1WithoutReceipt,
  withApplicationAdmissionExecutionV1,
} from '@archimancy/core';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import {
  executePostgresModelCommand,
  type PostgresModelCommandEventDefinition,
} from '../src/model-command-postgres-runtime.js';
import type {
  ApplicationPostgresSql,
  ApplicationPostgresTransactionSql,
} from '../src/postgres-runtime-contract.js';

function createPgliteSql(database: PGlite): ApplicationPostgresSql {
  const wrap = (
    client: PGlite | Transaction,
  ): ApplicationPostgresTransactionSql => ({
    async unsafe(query, parameters) {
      if (query.includes('pg_advisory_xact_lock(')) return [];
      const result = await client.query<Record<string, unknown>>(query, [...(parameters ?? [])]);
      return result.rows;
    },
    json: (value) => JSON.stringify(value),
  });
  return {
    ...wrap(database),
    begin: (operation) => database.transaction((transaction) => operation(wrap(transaction))),
    end: async () => undefined,
  };
}

const admitDelivery: ApplicationStreamDeliveryAdmitter<object> = ({
  envelope: delivery,
  attempt,
  signal,
}) => {
  if (signal.aborted) throw new Error('test delivery aborted');
  const workloadIdentity = {
    id: 'identity:neutral:workload:stream-processor',
    kind: 'workload' as const,
    issuer: 'archimancy://neutral',
    subject: 'stream-processor',
  };
  const executionId = `stream-processor:${delivery.id}`;
  const deadline = new Date(Date.now() + 60_000).toISOString();
  const cancellationRevision = `active:${executionId}`;
  const principal = createApplicationExecutionPrincipalV1({
    application: 'neutral',
    executionKind: 'processor',
    executionId,
    attempt,
    workloadIdentity,
    causalPrincipal: { id: workloadIdentity.id, identity: workloadIdentity, grantIds: [] },
    envelopes: [],
    trustedContextDigest: delivery.contextDigest ?? 'neutral-context',
    audience: ['stream-processor'],
    catalogRevision: 'catalog-v1',
    authorityRevision: 'authority-v1',
    deadline,
    cancellationRevision,
    authenticationMethod: 'test-stream-delivery',
  });
  return applicationAdmissionInvocationView(
    validateApplicationAdmissionContextV1WithoutReceipt(
      withApplicationAdmissionExecutionV1(
        createApplicationAdmissionContextV1({
          admission: {
            principal,
            trustedContext: delivery.trustedContext ?? {},
          },
          operation: {
            id: 'archimancy://processors/neutral/operations/deliver',
            transport: 'broker',
          },
          correlationId: delivery.id,
        }),
        {
          causationId: delivery.id,
          deadline,
          cancellation: { revision: cancellationRevision },
          delivery: { id: delivery.id, source: 'test-stream' },
        },
      ),
    ),
  );
};

function neutralStreamBinding(): ApplicationStreamBinding<{ readonly itemId: string; readonly blob?: string }> {
  const application = app('neutral-stream-application');
  const database = application.database.postgres('neutral-db', { schema: {} });
  return application.stream(
    event('items.updated.v1', { payload: type({ itemId: 'string', 'blob?': 'string' }) }),
    {
      database,
      retention: { maxAgeSeconds: 3_600 },
      partitionBy: (payload) => payload.itemId,
      authorize: async () => true,
    },
  );
}

function neutralModelContract(name: string, tableName: string): ApplicationRuntimeModelContract {
  return {
    name,
    tableName,
    provider: 'postgres',
    database: 'application',
    clusterName: 'application-db',
    secretName: 'application-db-app',
    secretKey: 'uri',
    connectionEnvName: 'ARCHIMANCY_TRANSACTIONAL_DATABASE_APPLICATION_DATABASE_URL',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
  };
}

const ItemUpdatedEvent = {
  ...event('items.updated.v1', { payload: type({ itemId: 'string', blob: 'string' }) }),
  partition: () => 'item-big',
} satisfies PostgresModelCommandEventDefinition;

describe('stream processor dead-lettering, operations replay, and producer payload guard', () => {
  it('fails loudly at producer event write time when serialized payload exceeds the 1 MiB limit', async () => {
    expect(DEFAULT_APPLICATION_EVENT_MAX_PAYLOAD_BYTES).toBe(1_048_576);

    const oversized = { itemId: 'item-oversized', blob: 'x'.repeat(1_071_223) };
    let caught: unknown;
    try {
      assertApplicationEventPayloadSize(oversized, {
        contractName: 'items.updated',
        contractVersion: 'v1',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApplicationEventPayloadTooLargeError);
    expect(caught).toMatchObject({
      code: 'ARCHIMANCY_EVENT_PAYLOAD_TOO_LARGE',
      contractName: 'items.updated',
      contractVersion: 'v1',
      maxPayloadBytes: 1_048_576,
    });
    if (!(caught instanceof ApplicationEventPayloadTooLargeError)) {
      throw new Error('Expected ApplicationEventPayloadTooLargeError.');
    }
    expect(caught.payloadBytes).toBeGreaterThan(1_048_576);

    // Also prove real Postgres model-command emission fails loudly and rolls back cleanly.
    const database = new PGlite();
    await database.exec(localApplicationFrameworkPostgresSchema());
    await database.exec(`CREATE TABLE neutral_items (
      id text PRIMARY KEY,
      spec jsonb NOT NULL DEFAULT '{}'::jsonb,
      status jsonb,
      revision text NOT NULL DEFAULT '1',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    const sql = createPgliteSql(database);
    const model = neutralModelContract('NeutralItem', 'neutral_items');
    const bigBody = 'y'.repeat(1_060_000);

    await expect(
      sql.begin((transaction) =>
        executePostgresModelCommand({
          bindingId: 'neutral.items.update',
          operation: 'update',
          command: { name: 'models.NeutralItem.update', version: 'v1' },
          schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
          model,
          models: [model],
          ordering: 'serial',
          retry: { mode: 'never' },
          history: false,
          outbox: [ItemUpdatedEvent],
          commands: [],
          missing: 'initialize',
          initialize: () => ({ blob: '' }),
          message: { id: 'cmd-big-1', input: { blob: bigBody }, targetKey: 'item-big', idempotencyKey: 'cmd-big-1' },
          transaction,
          async handler(target, _input, context) {
            target.patch({ spec: { blob: 'ok' } });
            context.emit(ItemUpdatedEvent, { itemId: 'item-big', blob: bigBody });
            return { ok: true };
          },
        }),
      ),
    ).rejects.toMatchObject({
      code: 'ARCHIMANCY_EVENT_PAYLOAD_TOO_LARGE',
      contractName: 'items.updated',
      contractVersion: 'v1',
      maxPayloadBytes: 1_048_576,
    });

    const outboxCount = await database.query('SELECT count(*)::int AS count FROM archimancy_event_outbox');
    const streamCount = await database.query('SELECT count(*)::int AS count FROM archimancy_public_stream_events');
    expect(outboxCount.rows).toEqual([{ count: 0 }]);
    expect(streamCount.rows).toEqual([{ count: 0 }]);
  }, 30_000);

  it('dead-letters pre-existing oversized and poison events without pausing, processes subsequent valid events, and supports Operations inspection and replay', async () => {
    const database = new PGlite();
    await database.exec(localApplicationFrameworkPostgresSchema());
    const sql = createPgliteSql(database);
    const stream = neutralStreamBinding();
    const processorName = 'neutral-artwork-capture';
    const streamName = 'items.updated.v1';

    // Seed a realistic backlog directly into archimancy_public_stream_events:
    // seq 1: valid
    // seq 2: pre-existing oversized (> 1 MiB) event
    // seq 3: schema-invalid poison event
    // seq 4: valid
    const oversizedPayload = { itemId: 'item-2', blob: 'z'.repeat(1_071_223) };
    const seededEvents = [
      { id: 'evt-valid-1', partitionKey: 'p-1', payload: { itemId: 'item-1' } },
      { id: 'evt-oversized-2', partitionKey: 'p-2', payload: oversizedPayload },
      { id: 'evt-poison-3', partitionKey: 'p-3', payload: { wrongField: 123 } },
      { id: 'evt-valid-4', partitionKey: 'p-4', payload: { itemId: 'item-4' } },
    ];
    for (const entry of seededEvents) {
      await database.query(
        `INSERT INTO archimancy_public_stream_events
  (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at)
VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, NULL, now())`,
        [
          entry.id,
          'items.updated',
          'v1',
          entry.partitionKey,
          JSON.stringify({ id: entry.id, contract: { name: 'items.updated', version: 'v1' } }),
          JSON.stringify(entry.payload),
        ],
      );
    }

    const countedMetrics: Array<{ readonly metric: string; readonly value: number; readonly attributes?: Readonly<Record<string, string | number | boolean>> }> = [];
    const loggedEvents: Array<{ readonly severity: string; readonly event: string; readonly fields?: Readonly<Record<string, unknown>> }> = [];
    const telemetryRuntime: ApplicationTelemetryRuntime = {
      async run(_boundary, execute) {
        return execute();
      },
      count(metric, value = 1, attributes) {
        countedMetrics.push({ metric, value, ...(attributes === undefined ? {} : { attributes }) });
      },
      record() {},
      capture() {
        return undefined;
      },
      log(severity, eventName, fields) {
        loggedEvents.push({ severity, event: eventName, ...(fields === undefined ? {} : { fields }) });
      },
    };
    const restoreTelemetry = installApplicationTelemetryRuntimeResolver(() => telemetryRuntime);

    const store = createPostgresApplicationStreamProcessorStore({ sql });
    const source = createPostgresApplicationStream({
      stream,
      sql,
      principal: { id: `archimancy:processor:${processorName}` },
      includeTrustedContext: true,
      internalConsumer: { kind: 'processor', name: processorName },
    });
    const handledItemIds: string[] = [];

    try {
      // Even with failure: 'pause', oversized & poison events must dead-letter and NEVER pause the processor.
      const result = await runApplicationStreamProcessor({
        processor: processorName,
        streamName,
        source,
        store,
        admit: admitDelivery,
        handle: async (payload) => {
          handledItemIds.push(payload.itemId);
        },
        concurrency: 2,
        retry: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
        failure: 'pause',
        timeoutMs: 2_000,
        maxInputBytes: DEFAULT_APPLICATION_EVENT_MAX_PAYLOAD_BYTES,
      });

      expect(result).toMatchObject({
        processed: 2,
        deadLettered: 2,
        checkpoint: 4,
        exhausted: true,
      });
      expect(handledItemIds.sort()).toEqual(['item-1', 'item-4']);
    } finally {
      restoreTelemetry();
    }

    // Verify telemetry counter & structured warning logs were emitted for both dead letters.
    const dlqMetrics = countedMetrics.filter(
      (entry) => entry.metric === 'archimancy.stream_processor.dead_letter',
    );
    expect(dlqMetrics).toHaveLength(2);
    expect(dlqMetrics.map((entry) => entry.attributes?.['error.type']).sort()).toEqual([
      'ARCHIMANCY_STREAM_PAYLOAD_TOO_LARGE',
      'ARCHIMANCY_STREAM_POISON_EVENT',
    ]);
    expect(loggedEvents.filter((entry) => entry.event === 'archimancy.stream-processor.dead-lettered')).toHaveLength(2);

    // Inspect dead letters via Operations repository.
    const operationsDlq = new PostgresApplicationStreamDeadLetterRepository(sql);
    expect(await operationsDlq.count({ processor: processorName })).toBe(2);
    const listed = await operationsDlq.list({ processor: processorName });
    expect(listed).toHaveLength(2);

    const oversizedRecord = await operationsDlq.get(processorName, streamName, 'evt-oversized-2');
    expect(oversizedRecord).toBeDefined();
    expect(oversizedRecord?.diagnostic).toMatchObject({
      code: 'ARCHIMANCY_STREAM_PAYLOAD_TOO_LARGE',
      processorName,
      contractName: 'items.updated',
      contractVersion: 'v1',
      eventId: 'evt-oversized-2',
      sequence: 2,
      maxPayloadBytes: DEFAULT_APPLICATION_EVENT_MAX_PAYLOAD_BYTES,
    });
    expect(oversizedRecord?.diagnostic?.payloadBytes).toBeGreaterThan(DEFAULT_APPLICATION_EVENT_MAX_PAYLOAD_BYTES);

    const poisonRecord = await operationsDlq.get(processorName, streamName, 'evt-poison-3');
    expect(poisonRecord?.diagnostic).toMatchObject({
      code: 'ARCHIMANCY_STREAM_POISON_EVENT',
      processorName,
      contractName: 'items.updated',
      contractVersion: 'v1',
      eventId: 'evt-poison-3',
      sequence: 3,
    });

    // Replay oversized event #2 via Operations stream re-enqueue with trimmed payload -> live processor consumes it cleanly.
    const reenqueued = await operationsDlq.replay({
      processor: processorName,
      stream: streamName,
      eventId: 'evt-oversized-2',
      payloadOverride: { itemId: 'item-2-repaired' },
    });
    expect(reenqueued.mode).toBe('reenqueued');
    expect(reenqueued.replaySequence).toBe(5);
    expect(await operationsDlq.count({ processor: processorName })).toBe(1);

    const replayDrain = await runApplicationStreamProcessor({
      processor: processorName,
      streamName,
      source,
      store,
      admit: admitDelivery,
      handle: async (payload) => {
        handledItemIds.push(payload.itemId);
      },
      concurrency: 1,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 2_000,
      maxInputBytes: DEFAULT_APPLICATION_EVENT_MAX_PAYLOAD_BYTES,
    });
    expect(replayDrain).toMatchObject({
      processed: 1,
      deadLettered: 0,
      checkpoint: 5,
      exhausted: true,
    });
    expect(handledItemIds).toContain('item-2-repaired');

    // Replay poison event #3 via Operations direct callback mode -> removes dead letter after success.
    const directReplayed: string[] = [];
    const direct = await operationsDlq.replay({
      processor: processorName,
      stream: streamName,
      eventId: 'evt-poison-3',
      payloadOverride: { itemId: 'item-3-repaired' },
      execute: async (record) => {
        const value = record.payload && typeof record.payload === 'object' ? Reflect.get(record.payload, 'itemId') : undefined;
        directReplayed.push(String(value));
      },
    });
    expect(direct.mode).toBe('direct');
    expect(directReplayed).toEqual(['item-3-repaired']);
    expect(await operationsDlq.count({ processor: processorName })).toBe(0);
  }, 30_000);

  it('dead-letters oversized frozen batches without pausing batch processors', async () => {
    const database = new PGlite();
    await database.exec(localApplicationFrameworkPostgresSchema());
    const sql = createPgliteSql(database);
    const store = createPostgresApplicationStreamProcessorStore({ sql });
    const processorName = 'neutral-batch-worker';
    const streamName = 'items.updated.v1';

    const allEvents = [
      {
        id: 'evt-batch-big-1',
        stream: { name: 'items.updated', version: 'v1' },
        sequence: 1,
        partitionKey: 'p-1',
        recordedAt: '2026-01-01T00:00:00.000Z',
        payload: { itemId: 'big', blob: 'a'.repeat(4_096) },
      },
      {
        id: 'evt-batch-ok-2',
        stream: { name: 'items.updated', version: 'v1' },
        sequence: 2,
        partitionKey: 'p-2',
        recordedAt: '2026-01-01T00:00:00.000Z',
        payload: { itemId: 'ok' },
      },
    ];
    const source = {
      async read(after: number) {
        const items = allEvents.filter((entry) => entry.sequence > after);
        const nextSequence = items.at(-1)?.sequence ?? after;
        return { items, nextSequence, exhausted: true, retentionFloor: 0 };
      },
    };
    const handled: string[] = [];
    const result = await runApplicationStreamBatchProcessor<{ readonly itemId: string; readonly blob?: string }>({
      processor: processorName,
      streamName,
      source,
      store,
      admit: admitDelivery,
      handle: async (batch) => {
        for (const entry of batch.events) handled.push(entry.value.itemId);
      },
      concurrency: 1,
      maxItems: 10,
      maxBytes: 1_024,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 2_000,
      maxInputBytes: 1_024,
    });

    expect(result).toMatchObject({
      processed: 1,
      deadLettered: 1,
      checkpoint: 2,
      exhausted: true,
    });
    expect(handled).toEqual(['ok']);
    const listed = await store.listDeadLetters?.({ processor: processorName });
    expect(listed).toHaveLength(1);
    expect(listed?.[0]?.diagnostic).toMatchObject({
      code: 'ARCHIMANCY_STREAM_PAYLOAD_TOO_LARGE',
      eventId: 'evt-batch-big-1',
    });
  }, 30_000);
});
