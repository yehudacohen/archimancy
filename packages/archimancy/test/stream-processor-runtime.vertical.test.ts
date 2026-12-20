// typecast-file-boundary: adversarial stream fixtures deliberately restore provider records and callback generics after explicit shape checks.
import { type ApplicationEventBatch, type ApplicationFrozenStreamBatchGroup, type ApplicationReplayPage, type ApplicationStreamDeliveryAdmitter, ApplicationStreamProcessorPausedError, ApplicationStreamProcessorRetentionGapError, type ApplicationStreamProcessorStore, type ApplicationTelemetryBoundary, type ApplicationTelemetryRuntime, createPostgresApplicationStreamProcessorStore, installApplicationTelemetryRuntimeResolver, runApplicationStreamBatchProcessor, runApplicationStreamProcessor } from '@archimancy/archimancy';
import { applicationAdmissionInvocationView, applicationCausalPrincipalContext, createApplicationAdmissionContextV1, createApplicationExecutionPrincipalV1, createApplicationTelemetryEnvelopeV1, validateApplicationAdmissionContextV1WithoutReceipt, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { describe, expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { localApplicationFrameworkPostgresSchema } from '@archimancy/compiler/local-framework-schema';
import { applicationStreamSubmittedInput } from '../src/stream-processor-runtime.js';
import { PGlite } from '@electric-sql/pglite';

function envelope(sequence: number) {
  return {
    id: `event-${sequence}`,
    stream: { name: 'posts.published', version: 'v1' },
    sequence,
    partitionKey: 'author-1',
    recordedAt: '2026-01-01T00:00:00.000Z',
    contextDigest: 'a'.repeat(64),
    changeScopes: {
      global: 'b'.repeat(64),
      'context:tenantId': 'c'.repeat(64),
    },
    principal: testApplicationPrincipal('author-1', { authorityRevision: 'authz-v1' }),
    trustedContext: { tenantId: 'tenant-1' },
    payload: { postId: `post-${sequence}` },
  };
}

function telemetry(sequence: number) {
  const span = sequence.toString(16).padStart(16, '0');
  return createApplicationTelemetryEnvelopeV1({
    traceparent: `00-0123456789abcdef0123456789abcdef-${span}-01`,
    identity: {
      application: 'test',
      environment: 'test',
      target: 'local',
      operation: 'posts.publish',
      execution: `publish:event-${sequence}`,
      attempt: 1,
      instance: `event-${sequence}`,
    },
  });
}

interface RecordedTelemetryMetric {
  readonly metric: string;
  readonly value: number;
  readonly attributes?: Readonly<Record<string, string | number | boolean>>;
}

interface RecordedTelemetryCompletion {
  readonly boundary: ApplicationTelemetryBoundary;
  readonly result: 'error' | 'ok';
  readonly errorType?: string;
}

function recordingTelemetryRuntime(
  boundaries: ApplicationTelemetryBoundary[],
  metrics: RecordedTelemetryMetric[] = [],
  completions: RecordedTelemetryCompletion[] = [],
): ApplicationTelemetryRuntime {
  return {
    async run(boundary, execute) {
      boundaries.push(boundary);
      try {
        const result = await execute();
        completions.push({ boundary, result: 'ok' });
        return result;
      } catch (error) {
        completions.push({
          boundary,
          result: 'error',
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
        throw error;
      }
    },
    log() {},
    count() {},
    record(metric, value, attributes) {
      metrics.push({ metric, value, ...(attributes ? { attributes } : {}) });
    },
    capture() { return undefined; },
  };
}

const admitStreamDelivery: ApplicationStreamDeliveryAdmitter<{
  readonly postId: string;
}> = ({ envelope: delivery, attempt, signal }) => {
  if (signal.aborted) throw new Error('test delivery aborted');
  const workloadIdentity = {
    id: 'identity:test:workload:stream-processor',
    kind: 'workload' as const,
    issuer: 'archimancy://test',
    subject: 'stream-processor',
  };
  const causal = delivery.principal
    ? applicationCausalPrincipalContext(delivery.principal)
    : { id: workloadIdentity.id, identity: workloadIdentity, grantIds: [] };
  const executionId = `stream-processor:${delivery.id}`;
  const deadline = new Date(Date.now() + 60_000).toISOString();
  const cancellationRevision = `active:${executionId}`;
  const principal = createApplicationExecutionPrincipalV1({
    application: 'test',
    executionKind: 'processor',
    executionId,
    attempt,
    workloadIdentity,
    causalPrincipal: causal,
    envelopes: [],
    trustedContextDigest: delivery.contextDigest ?? delivery.principal?.trustedContextDigest ?? 'test-context',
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
            id: 'archimancy://processors/test/operations/deliver',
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

function store() {
  let checkpoint = 0;
  const deadLetters: string[] = [];
  const value: ApplicationStreamProcessorStore = {
    async prepare() {},
    async checkpoint() { return checkpoint; },
    async advance(_processor, _stream, sequence) { checkpoint = Math.max(checkpoint, sequence); },
    async deadLetter(_processor, _stream, event) { deadLetters.push(event.id); },
    async close() {},
  };
  return { value, deadLetters, checkpoint: () => checkpoint };
}

function batchStore() {
  let checkpoint = 0;
  let group: ApplicationFrozenStreamBatchGroup<{ postId: string }> | undefined;
  const deadLetters: string[] = [];
  const value: ApplicationStreamProcessorStore = {
    async prepare() {},
    async checkpoint() { return checkpoint; },
    async advance(_processor, _stream, sequence) { checkpoint = Math.max(checkpoint, sequence); },
    async deadLetter(_processor, _stream, event) { deadLetters.push(event.id); },
    async pendingBatchGroup() { return group; },
    async freezeBatchGroup(_processor, _stream, candidate) {
      group ??= candidate as ApplicationFrozenStreamBatchGroup<{ postId: string }>;
      return group;
    },
    async markBatchComplete(_processor, _stream, groupId, batchId) {
      if (!group || group.id !== groupId) throw new Error('unknown group');
      group = {
        ...group,
        completedBatchIds: [...new Set([...group.completedBatchIds, batchId])],
      };
    },
    async completeBatchGroup(_processor, _stream, groupId, sequence) {
      if (!group || group.id !== groupId || group.batches.some((batch) => !group?.completedBatchIds.includes(batch.id))) {
        throw new Error('incomplete group');
      }
      group = undefined;
      checkpoint = Math.max(checkpoint, sequence);
    },
    async close() {},
  };
  return {
    value,
    deadLetters,
    checkpoint: () => checkpoint,
    pending: () => group,
  };
}

function pglite(database: PGlite): ApplicationPostgresSql {
  const unsafe = async (query: string, parameters: readonly unknown[] = []) => (await database.query<Record<string, unknown>>(query, [...parameters])).rows;
  return { unsafe, async end() {},
    begin: async (operation) => database.transaction(async (connection) => operation({ json: value => value,
      unsafe: async (query, parameters = []) => (await connection.query<Record<string, unknown>>(query, [...parameters])).rows })) };
}

describe('PostgreSQL stream processor store tables', () => {
  it('refuses an unmigrated database without creating any table', async () => {
    const database = new PGlite();
    await expect(createPostgresApplicationStreamProcessorStore({ sql: pglite(database) }).prepare()).rejects.toThrow(/^STREAM_PROCESSOR_SCHEMA_MISSING/u);
    expect((await database.query("SELECT count(*)::integer AS count FROM pg_tables WHERE tablename LIKE 'archimancy_%'")).rows).toEqual([{ count: 0 }]);
  });

  it('uses the tables the framework migration creates', async () => {
    const database = new PGlite();
    await database.exec(localApplicationFrameworkPostgresSchema());
    const store = createPostgresApplicationStreamProcessorStore({ sql: pglite(database) });
    await store.prepare();
    expect(await store.checkpoint('neutral-processor', 'neutral.stream.v1')).toBe(0);
    await store.advance('neutral-processor', 'neutral.stream.v1', 7);
    expect(await store.checkpoint('neutral-processor', 'neutral.stream.v1')).toBe(7);
  });
});

describe('durable replay stream processor runtime', () => {
  it('persists batch manifests and dead letters as structured JSONB values', async () => {
    const calls: Array<{ readonly query: string; readonly parameters: readonly unknown[] }> = [];
    const json = (value: unknown) => ({ __postgresJson: value });
    const execute = async (query: string, parameters: readonly unknown[] = []) => {
      calls.push({ query, parameters });
      if (query.includes('to_regclass')) return [{ present: 3 }];
      if (query.includes('SELECT group_id') && query.includes('FOR UPDATE')) return [];
      if (query.includes('RETURNING group_id')) return [{ group_id: 'batch-group-1' }];
      return [];
    };
    const transaction: ApplicationPostgresTransactionSql = {
      unsafe: execute,
      json,
    };
    const sql: ApplicationPostgresSql = {
      unsafe: execute,
      begin: async (operation) => operation(transaction),
      async end() {},
    };
    const processorStore = createPostgresApplicationStreamProcessorStore({ sql });
    const event = envelope(1);
    const batch = {
      id: 'batch-1',
      partition: event.partitionKey,
      firstSequence: 1,
      lastSequence: 1,
      events: [event],
    };
    const group = {
      id: 'batch-group-1',
      firstSequence: 1,
      lastSequence: 1,
      batches: [batch],
      completedBatchIds: [],
    };

    await Promise.all([
      processorStore.prepare(),
      processorStore.prepare(),
      processorStore.prepare(),
    ]);
    await processorStore.deadLetter('batch-worker', 'posts.published.v1', event, 2, 'failed');
    await processorStore.freezeBatchGroup?.('batch-worker', 'posts.published.v1', group);
    await processorStore.markBatchComplete?.(
      'batch-worker',
      'posts.published.v1',
      group.id,
      batch.id,
    );

    // The framework migration creates the tables: preparing checks them once and creates or locks nothing.
    expect(calls.filter(({ query }) => query.includes('to_regclass'))).toHaveLength(1);
    expect(calls.some(({ query }) => /^\s*(?:CREATE|ALTER)\b|batches #>> '\{\}'|pg_advisory_xact_lock/u.test(query))).toBe(false);
    const deadLetter = calls.find(({ query }) =>
      query.includes('INSERT INTO archimancy_stream_processor_dead_letters'));
    expect(deadLetter?.parameters[6]).toEqual(json(event.payload));
    const frozen = calls.find(({ query }) =>
      query.includes('INSERT INTO archimancy_stream_processor_batch_groups'));
    expect(frozen?.parameters[5]).toEqual(json(group.batches));
    const completed = calls.find(({ query }) =>
      query.includes('SET completed_batch_ids = CASE'));
    expect(completed?.parameters[3]).toEqual(json([{ id: batch.id }]));
    expect(completed?.parameters[4]).toEqual(json([batch.id]));
  });

  it('uses stable event idempotency keys and advances only after a terminal batch', async () => {
    const checkpoints = store();
    const observed: Array<{ readonly idempotencyKey: string; readonly version: string; readonly contextDigest?: string; readonly globalChangeScope?: string; readonly principal?: string; readonly tenant?: string }> = [];
    const source = { async read(): Promise<ApplicationReplayPage<{ postId: string }>> { return { items: [envelope(1), envelope(2)], nextSequence: 2, exhausted: true, retentionFloor: 0 }; } };
    const result = await runApplicationStreamProcessor({
      processor: 'timeline', streamName: 'posts.published.v1', source, store: checkpoints.value,
      admit: admitStreamDelivery,
      handle: async (_payload, context) => {
        observed.push({
          idempotencyKey: context.idempotencyKey,
          version: context.event.stream.version,
          ...(context.event.contextDigest ? { contextDigest: context.event.contextDigest } : {}),
          ...(context.event.changeScopes?.global ? { globalChangeScope: context.event.changeScopes.global } : {}),
          ...(context.principal ? { principal: context.principal.id } : {}),
          ...(typeof context.trustedContext.tenantId === 'string' ? { tenant: context.trustedContext.tenantId } : {}),
        });
      },
      concurrency: 2,
      retry: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause', timeoutMs: 1_000, maxInputBytes: 1_000,
    });
    expect(result).toEqual({ processed: 2, deadLettered: 0, checkpoint: 2, exhausted: true });
    expect(observed).toEqual([
      { idempotencyKey: 'event-1', version: 'v1', contextDigest: 'a'.repeat(64), globalChangeScope: 'b'.repeat(64), principal: 'author-1', tenant: 'tenant-1' },
      { idempotencyKey: 'event-2', version: 'v1', contextDigest: 'a'.repeat(64), globalChangeScope: 'b'.repeat(64), principal: 'author-1', tenant: 'tenant-1' },
    ]);
    expect(checkpoints.checkpoint()).toBe(2);
  });

  it('links every asynchronous processor attempt to the durable producer carrier and preserves retry identity', async () => {
    const parent = telemetry(1);
    const boundaries: ApplicationTelemetryBoundary[] = [];
    const metrics: RecordedTelemetryMetric[] = [];
    const completions: RecordedTelemetryCompletion[] = [];
    const dispose = installApplicationTelemetryRuntimeResolver(
      () => recordingTelemetryRuntime(boundaries, metrics, completions),
    );
    const persisted = store();
    let attempts = 0;
    try {
      await runApplicationStreamProcessor({
        processor: 'timeline',
        streamName: 'posts.published.v1',
        source: {
          async read() {
            return {
              items: [{ ...envelope(1), telemetry: parent }],
              nextSequence: 1,
              exhausted: true,
              retentionFloor: 0,
            };
          },
        },
        store: persisted.value,
        admit: admitStreamDelivery,
        handle: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error('retry once');
        },
        concurrency: 1,
        retry: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
        failure: 'pause',
        timeoutMs: 1_000,
        maxInputBytes: 1_000,
      });
    } finally {
      dispose();
    }

    expect(boundaries).toHaveLength(2);
    expect(boundaries.map((boundary) => ({
      kind: boundary.kind,
      identity: boundary.identity,
      execution: boundary.execution,
      instance: boundary.instance,
      attempt: boundary.attempt,
      invocation: boundary.invocation,
      relationship: boundary.relationship,
      links: boundary.links,
    }))).toEqual([
      {
        kind: 'processor',
        identity: 'timeline',
        execution: 'processor:timeline:event-1',
        instance: 'event-1',
        attempt: 1,
        invocation: 'live',
        relationship: 'asynchronous',
        links: [parent],
      },
      {
        kind: 'processor',
        identity: 'timeline',
        execution: 'processor:timeline:event-1',
        instance: 'event-1',
        attempt: 2,
        invocation: 'retry',
        relationship: 'asynchronous',
        links: [parent],
      },
    ]);
    expect(completions.map(({ result, errorType }) => ({ result, errorType }))).toEqual([
      { result: 'error', errorType: 'Error' },
      { result: 'ok', errorType: undefined },
    ]);
    expect(metrics).toHaveLength(2);
    expect(metrics.every(({ metric, value }) => metric === 'archimancy.delivery.lag' && value >= 0)).toBe(true);
    expect(metrics.map(({ attributes }) => attributes?.['archimancy.result'])).toEqual(['error', 'ok']);
  });

  it('classifies explicit history replay without relabeling its physical retry', async () => {
    const boundaries: ApplicationTelemetryBoundary[] = [];
    const dispose = installApplicationTelemetryRuntimeResolver(
      () => recordingTelemetryRuntime(boundaries),
    );
    let attempts = 0;
    try {
      await runApplicationStreamProcessor({
        processor: 'timeline-replay',
        streamName: 'posts.published.v1',
        source: {
          async read() {
            return {
              items: [envelope(1)],
              nextSequence: 1,
              exhausted: true,
              retentionFloor: 0,
            };
          },
        },
        store: store().value,
        admit: admitStreamDelivery,
        handle: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error('retry replay');
        },
        concurrency: 1,
        retry: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
        failure: 'pause',
        timeoutMs: 1_000,
        maxInputBytes: 1_000,
        invocation: 'replay',
      });
    } finally {
      dispose();
    }
    expect(boundaries.map(({ attempt, invocation }) => ({ attempt, invocation }))).toEqual([
      { attempt: 1, invocation: 'replay' },
      { attempt: 2, invocation: 'retry' },
    ]);
  });

  it('retains bounded producer fan-in as links on one frozen batch attempt', async () => {
    const parents = [telemetry(1), telemetry(2)] as const;
    const boundaries: ApplicationTelemetryBoundary[] = [];
    const dispose = installApplicationTelemetryRuntimeResolver(
      () => recordingTelemetryRuntime(boundaries),
    );
    const persisted = batchStore();
    try {
      await runApplicationStreamBatchProcessor({
        processor: 'timeline-batch',
        streamName: 'posts.published.v1',
        source: {
          async read() {
            return {
              items: [
                { ...envelope(1), telemetry: parents[0] },
                { ...envelope(2), telemetry: parents[1] },
              ],
              nextSequence: 2,
              exhausted: true,
              retentionFloor: 0,
            };
          },
        },
        store: persisted.value,
        admit: admitStreamDelivery,
        handle: async () => {},
        concurrency: 1,
        retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
        failure: 'pause',
        timeoutMs: 1_000,
        maxInputBytes: 10_000,
        maxItems: 10,
        maxBytes: 5_000,
        maxBatches: 1,
      });
    } finally {
      dispose();
    }

    expect(boundaries).toHaveLength(1);
    expect(boundaries[0]).toMatchObject({
      kind: 'processor',
      identity: 'timeline-batch',
      attempt: 1,
      invocation: 'live',
      relationship: 'asynchronous',
      links: parents,
    });
  });

  it('preserves event order within each partition while processing independent partitions concurrently', async () => {
    const checkpoints = store();
    let releaseFirstPartition: (() => void) | undefined;
    const firstPartitionGate = new Promise<void>((resolve) => {
      releaseFirstPartition = resolve;
    });
    let confirmSecondPartition: (() => void) | undefined;
    const secondPartitionFinished = new Promise<void>((resolve) => {
      confirmSecondPartition = resolve;
    });
    const calls: string[] = [];
    const source = {
      async read(): Promise<ApplicationReplayPage<{ postId: string }>> {
        return {
          items: [
            { ...envelope(1), partitionKey: 'author-a' },
            { ...envelope(2), partitionKey: 'author-a' },
            { ...envelope(3), partitionKey: 'author-b' },
            { ...envelope(4), partitionKey: 'author-b' },
          ],
          nextSequence: 4,
          exhausted: true,
          retentionFloor: 0,
        };
      },
    };
    const running = runApplicationStreamProcessor({
      processor: 'partitioned-timeline',
      streamName: 'posts.published.v1',
      source,
      store: checkpoints.value,
      admit: admitStreamDelivery,
      handle: async (_payload, context) => {
        const key = `${context.event.partitionKey}:${context.event.sequence}`;
        calls.push(`start:${key}`);
        if (context.event.sequence === 1) await firstPartitionGate;
        calls.push(`finish:${key}`);
        if (context.event.sequence === 4) confirmSecondPartition?.();
      },
      concurrency: 2,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 1_000,
    });

    await secondPartitionFinished;
    expect(calls).toEqual([
      'start:author-a:1',
      'start:author-b:3',
      'finish:author-b:3',
      'start:author-b:4',
      'finish:author-b:4',
    ]);
    expect(calls).not.toContain('start:author-a:2');
    releaseFirstPartition?.();

    await expect(running).resolves.toEqual({
      processed: 4,
      deadLettered: 0,
      checkpoint: 4,
      exhausted: true,
    });
    expect(calls.indexOf('finish:author-a:1')).toBeLessThan(
      calls.indexOf('start:author-a:2'),
    );
    expect(calls.indexOf('finish:author-b:3')).toBeLessThan(
      calls.indexOf('start:author-b:4'),
    );
  });

  it('does not execute later events from a paused partition before replay', async () => {
    const checkpoints = store();
    const invoked: number[] = [];
    const source = {
      async read(): Promise<ApplicationReplayPage<{ postId: string }>> {
        return {
          items: [
            { ...envelope(1), partitionKey: 'author-a' },
            { ...envelope(2), partitionKey: 'author-a' },
            { ...envelope(3), partitionKey: 'author-b' },
          ],
          nextSequence: 3,
          exhausted: true,
          retentionFloor: 0,
        };
      },
    };
    await expect(
      runApplicationStreamProcessor({
        processor: 'partitioned-failure',
        streamName: 'posts.published.v1',
        source,
        store: checkpoints.value,
        admit: admitStreamDelivery,
        handle: async (_payload, context) => {
          invoked.push(context.event.sequence);
          if (context.event.sequence === 1) throw new Error('pause author-a');
        },
        concurrency: 2,
        retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
        failure: 'pause',
        timeoutMs: 1_000,
        maxInputBytes: 1_000,
      }),
    ).rejects.toMatchObject({
      eventId: 'event-1',
    });
    expect(invoked).toContain(1);
    expect(invoked).toContain(3);
    expect(invoked).not.toContain(2);
    expect(checkpoints.checkpoint()).toBe(0);
  });

  it('dead-letters only after bounded retries and otherwise pauses without advancing', async () => {
    const source = { async read(): Promise<ApplicationReplayPage<{ postId: string }>> { return { items: [envelope(1)], nextSequence: 1, exhausted: true, retentionFloor: 0 }; } };
    const dead = store();
    await expect(runApplicationStreamProcessor({ processor: 'timeline', streamName: 'posts.published.v1', source, store: dead.value, admit: admitStreamDelivery, handle: async () => { throw new Error('boom'); }, concurrency: 1, retry: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 1, factor: 2 }, failure: 'deadLetter', timeoutMs: 1_000, maxInputBytes: 1_000 })).resolves.toMatchObject({ deadLettered: 1, checkpoint: 1 });
    expect(dead.deadLetters).toEqual(['event-1']);

    const paused = store();
    const privateFailure = 'processor-private-credential-must-not-leak';
    const pausedFailure = await runApplicationStreamProcessor({ processor: 'timeline', streamName: 'posts.published.v1', source, store: paused.value, admit: admitStreamDelivery, handle: async () => { throw new Error(privateFailure); }, concurrency: 1, retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 }, failure: 'pause', timeoutMs: 1_000, maxInputBytes: 1_000 }).catch((error: unknown) => error);
    expect(pausedFailure).toBeInstanceOf(ApplicationStreamProcessorPausedError);
    expect(pausedFailure).toMatchObject({ detail: 'Processor attempt failed (Error).' });
    expect(JSON.stringify(pausedFailure)).not.toContain(privateFailure);
    expect(paused.checkpoint()).toBe(0);
  });

  it('never invokes the handler when broker delivery provenance is substituted', async () => {
    const checkpoints = store();
    const substituted = {
      ...envelope(1),
      contextDigest: 'substituted-context',
      trustedContext: { tenantId: 'tenant-2', secret: 'must-not-cross' },
    };
    const source = {
      async read(): Promise<ApplicationReplayPage<{ postId: string }>> {
        return {
          items: [substituted],
          nextSequence: 1,
          exhausted: true,
          retentionFloor: 0,
        };
      },
    };
    let handled = false;
    await expect(runApplicationStreamProcessor({
      processor: 'timeline',
      streamName: 'posts.published.v1',
      source,
      store: checkpoints.value,
      admit: async (request) => {
        if (request.envelope.contextDigest !== 'a'.repeat(64)) {
          throw Object.assign(
            new Error('trustedContext=must-not-be-observed'),
            { code: 'ADMISSION_CONTEXT_INVALID' },
          );
        }
        return admitStreamDelivery(request);
      },
      handle: async () => {
        handled = true;
      },
      concurrency: 1,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 1_000,
    })).rejects.toMatchObject({
      name: 'ApplicationStreamProcessorPausedError',
      detail: 'Admission rejected: ADMISSION_CONTEXT_INVALID',
    });
    expect(handled).toBe(false);
    expect(checkpoints.checkpoint()).toBe(0);
  });

  it('rehydrates inert event payloads for every admitted delivery attempt', async () => {
    const checkpoints = store();
    const inert = envelope(1);
    let decodes = 0;
    let attempts = 0;
    const order: string[] = [];
    const decodedAdmissions: object[] = [];
    const handledAdmissions: object[] = [];
    const source = {
      async read(): Promise<ApplicationReplayPage<{ postId: string }>> {
        return { items: [inert], nextSequence: 1, exhausted: true, retentionFloor: 0 };
      },
    };
    await expect(runApplicationStreamProcessor({
      processor: 'signal-handler',
      streamName: 'review-decision.v1',
      source,
      store: checkpoints.value,
      admit: async (request) => {
        order.push(`admit:${request.attempt}`);
        return admitStreamDelivery(request);
      },
      decodePayload: async (payload, context) => {
        decodes += 1;
        order.push(`decode:${decodes}`);
        decodedAdmissions.push(context.admission);
        expect(payload).toBe(inert.payload);
        expect(context.event.id).toBe('event-1');
        expect(context.principal?.id).toBe('author-1');
        return { ...payload, approve: async () => 'approved' } as typeof payload;
      },
      handle: async (payload, context) => {
        attempts += 1;
        order.push(`handle:${attempts}`);
        handledAdmissions.push(context.admission);
        expect(typeof Reflect.get(payload, 'approve')).toBe('function');
        expect(applicationStreamSubmittedInput(context)).toEqual({ postId: 'post-1' });
        expect(() => applicationStreamSubmittedInput({ ...context })).toThrow('submitted-input-unavailable');
        const copy = applicationStreamSubmittedInput(context);
        if (!copy || typeof copy !== 'object' || Array.isArray(copy)) throw new Error('Expected inert payload object.');
        Reflect.set(copy, 'postId', 'changed-copy');
        expect(applicationStreamSubmittedInput(context)).toEqual({ postId: 'post-1' });
        if (attempts === 1) throw new Error('retry after authority changed');
      },
      concurrency: 1,
      retry: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 1_000,
    })).resolves.toMatchObject({ processed: 1, checkpoint: 1 });
    expect(decodes).toBe(2);
    expect(order).toEqual([
      'admit:1',
      'decode:1',
      'handle:1',
      'admit:2',
      'decode:2',
      'handle:2',
    ]);
    expect(handledAdmissions[0]).toBe(decodedAdmissions[0]);
    expect(handledAdmissions[1]).toBe(decodedAdmissions[1]);
    expect(handledAdmissions[0]).not.toBe(handledAdmissions[1]);
    expect(inert.payload).toEqual({ postId: 'post-1' });
  });

  it('never decodes or invokes a delivery whose canonical admission exceeded the handler deadline', async () => {
    const checkpoints = store();
    let decoded = false;
    let handled = false;
    await expect(runApplicationStreamProcessor({
      processor: 'bounded-admission',
      streamName: 'posts.published.v1',
      source: {
        async read() {
          return {
            items: [envelope(1)],
            nextSequence: 1,
            exhausted: true,
            retentionFloor: 0,
          };
        },
      },
      store: checkpoints.value,
      admit: async (request) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return admitStreamDelivery(request);
      },
      decodePayload: async (payload) => {
        decoded = true;
        return payload;
      },
      handle: async () => {
        handled = true;
      },
      concurrency: 1,
      retry: {
        maxAttempts: 1,
        initialDelayMs: 1,
        maxDelayMs: 1,
        factor: 2,
      },
      failure: 'pause',
      timeoutMs: 1,
      maxInputBytes: 1_000,
    })).rejects.toBeInstanceOf(ApplicationStreamProcessorPausedError);
    expect(decoded).toBe(false);
    expect(handled).toBe(false);
    expect(checkpoints.checkpoint()).toBe(0);
  });

  it('does not confuse a globally allocated first event sequence with retention, but fails closed for an actual deletion watermark', async () => {
    const globallyInterleaved = store();
    await expect(runApplicationStreamProcessor({
      processor: 'timeline',
      streamName: 'posts.published.v1',
      source: { async read() { return { items: [envelope(2)], nextSequence: 2, exhausted: true, retentionFloor: 0 }; } },
      store: globallyInterleaved.value,
      admit: admitStreamDelivery,
      handle: async () => undefined,
      concurrency: 1,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 1_000,
    })).resolves.toMatchObject({ processed: 1, checkpoint: 2 });

    const actuallyTrimmed = store();
    await expect(runApplicationStreamProcessor({
      processor: 'timeline',
      streamName: 'posts.published.v1',
      source: { async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 2 }; } },
      store: actuallyTrimmed.value,
      admit: admitStreamDelivery,
      handle: async () => undefined,
      concurrency: 1,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 1_000,
    })).rejects.toBeInstanceOf(ApplicationStreamProcessorRetentionGapError);
  });

  it('freezes exact partition batches and resumes only unfinished membership after failure', async () => {
    const persisted = batchStore();
    let sourceReads = 0;
    const source = {
      async read(after: number): Promise<ApplicationReplayPage<{ postId: string }>> {
        sourceReads += 1;
        const items = [
          { ...envelope(1), partitionKey: 'author-a' },
          { ...envelope(2), partitionKey: 'author-b' },
          { ...envelope(3), partitionKey: 'author-a' },
          { ...envelope(4), partitionKey: 'author-b' },
        ].filter((event) => event.sequence > after);
        return { items, nextSequence: 4, exhausted: true, retentionFloor: 0 };
      },
    };
    const calls: Array<{ readonly id: string; readonly partition?: string; readonly values: readonly string[]; readonly frozen: boolean }> = [];
    let failAuthorA = true;
    const options = {
      processor: 'bulk-index',
      streamName: 'posts.published.v1',
      source,
      store: persisted.value,
      admit: admitStreamDelivery,
      handle: async (batch: ApplicationEventBatch<{ postId: string }>) => {
        calls.push({
          id: batch.id,
          ...(batch.partition ? { partition: batch.partition } : {}),
          values: batch.events.map((event) => event.value.postId),
          frozen: Object.isFrozen(batch) && Object.isFrozen(batch.events),
        });
        if (batch.partition === 'author-a' && failAuthorA) {
          failAuthorA = false;
          throw new Error('temporary index failure');
        }
      },
      concurrency: 2,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause' as const,
      timeoutMs: 1_000,
      maxInputBytes: 10_000,
      maxItems: 2,
      maxBytes: 5_000,
      maxBatches: 1,
    };

    await expect(runApplicationStreamBatchProcessor(options)).rejects.toBeInstanceOf(ApplicationStreamProcessorPausedError);
    expect(persisted.checkpoint()).toBe(0);
    expect(persisted.pending()?.completedBatchIds).toHaveLength(1);

    await expect(runApplicationStreamBatchProcessor(options)).resolves.toMatchObject({
      processed: 2,
      checkpoint: 4,
      exhausted: false,
    });
    expect(sourceReads).toBe(1);
    expect(calls.filter((call) => call.partition === 'author-a')).toHaveLength(2);
    expect(calls.filter((call) => call.partition === 'author-b')).toHaveLength(1);
    expect(calls.every((call) => call.frozen)).toBe(true);
    expect(calls.find((call) => call.partition === 'author-a')?.values).toEqual(['post-1', 'post-3']);
    expect(calls.find((call) => call.partition === 'author-b')?.values).toEqual(['post-2', 'post-4']);
  });

  it('keeps frozen batch manifests inert and decodes each event only for invocation', async () => {
    const persisted = batchStore();
    const source = {
      async read(): Promise<ApplicationReplayPage<{ postId: string }>> {
        return {
          items: [envelope(1)],
          nextSequence: 1,
          exhausted: true,
          retentionFloor: 0,
        };
      },
    };
    let observedCallable = false;
    let decodedAdmission: object | undefined;
    let handledAdmission: object | undefined;
    const result = await runApplicationStreamBatchProcessor({
      processor: 'signal-batch',
      streamName: 'review-decision.v1',
      source,
      store: persisted.value,
      admit: admitStreamDelivery,
      decodePayload: async (payload, context) => {
        decodedAdmission = context.admission;
        return ({ ...payload, approve: async () => 'approved' }) as typeof payload;
      },
      handle: async (batch, context) => {
        const value = batch.events[0]?.value;
        handledAdmission = batch.events[0]?.admission;
        observedCallable =
          value !== undefined
          && typeof Reflect.get(value, 'approve') === 'function';
        expect(applicationStreamSubmittedInput(context)).toMatchObject({
          id: batch.id, events: [{ id: 'event-1', payload: { postId: 'post-1' } }],
        });
        expect(JSON.stringify(applicationStreamSubmittedInput(context))).not.toContain('approve');
        expect(JSON.stringify(applicationStreamSubmittedInput(context))).not.toContain('admission');
      },
      concurrency: 1,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 10_000,
      maxItems: 10,
      maxBytes: 5_000,
      maxBatches: 1,
    });
    expect(result).toMatchObject({ processed: 1, checkpoint: 1 });
    expect(observedCallable).toBe(true);
    expect(handledAdmission).toBe(decodedAdmission);
    expect(persisted.pending()).toBeUndefined();
  });

  it('advances across empty filtered pages without inventing a frozen batch', async () => {
    const persisted = batchStore();
    const reads: number[] = [];
    const source = {
      async read(after: number): Promise<ApplicationReplayPage<{ postId: string }>> {
        reads.push(after);
        if (after === 0) {
          return { items: [], nextSequence: 4, exhausted: false, retentionFloor: 0 };
        }
        return {
          items: [{ ...envelope(5), partitionKey: 'author-a' }],
          nextSequence: 5,
          exhausted: true,
          retentionFloor: 0,
        };
      },
    };
    const handled: string[] = [];

    const result = await runApplicationStreamBatchProcessor({
      processor: 'filtered-batch',
      streamName: 'catalog.v1',
      source,
      store: persisted.value,
      admit: admitStreamDelivery,
      handle: async (batch) => {
        handled.push(...batch.events.map((event) => event.value.postId));
      },
      concurrency: 1,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 10_000,
      maxItems: 10,
      maxBytes: 5_000,
      maxBatches: 2,
    });

    expect(reads).toEqual([0, 4]);
    expect(handled).toEqual(['post-5']);
    expect(result).toEqual({ processed: 1, deadLettered: 0, checkpoint: 5, exhausted: true });
    expect(persisted.checkpoint()).toBe(5);
    expect(persisted.pending()).toBeUndefined();
  });

  it('takes over a processor lease after a dead holder expires, fences stale writes, and reports wait reasons', async () => {
    const database = new PGlite();
    await database.exec(localApplicationFrameworkPostgresSchema());
    const processorStore = createPostgresApplicationStreamProcessorStore({ sql: pglite(database) });
    await processorStore.prepare();

    // Dead holder claims lease with a short TTL and never renews.
    const initial = await processorStore.claimLease?.('neutral-reactions', 'posts.published.v1', 'pod-dead-a', 150);
    expect(initial).toMatchObject({ acquired: true, owner: 'pod-dead-a', fence: 1 });
    if (!initial?.acquired) throw new Error('expected initial lease acquisition');

    // Replacement worker observes the unexpired lease and reports exact waitingOn diagnostics.
    const phases: Array<{ readonly phase: string; readonly waitingOn?: Readonly<Record<string, unknown>> }> = [];
    const source = {
      async read(after: number): Promise<ApplicationReplayPage<{ postId: string }>> {
        if (after >= 2) return { items: [], nextSequence: after, exhausted: true, retentionFloor: 0 };
        return { items: [envelope(1), envelope(2)], nextSequence: 2, exhausted: true, retentionFloor: 0 };
      },
    };
    const handled: string[] = [];
    const blocked = await runApplicationStreamProcessor({
      processor: 'neutral-reactions',
      streamName: 'posts.published.v1',
      source,
      store: processorStore,
      admit: admitStreamDelivery,
      handle: async (payload) => { handled.push(payload.postId); },
      lease: { owner: 'pod-replacement-b', ttlMs: 150 },
      onPhase: (update) => phases.push(update),
      concurrency: 1,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 10_000,
      maxBatches: 1,
    });
    expect(blocked).toMatchObject({
      processed: 0,
      checkpoint: 0,
      leaseAcquired: false,
      leaseHolder: 'pod-dead-a',
      leaseFence: 1,
    });
    expect(handled).toEqual([]);
    expect(phases).toContainEqual(expect.objectContaining({
      phase: 'waiting-for-lease',
      waitingOn: expect.objectContaining({
        reason: 'processor-lease',
        processor: 'neutral-reactions',
        stream: 'posts.published.v1',
        holder: 'pod-dead-a',
        fence: 1,
      }),
    }));

    // Once the bounded TTL elapses, the replacement atomically takes over with monotonic fence 2.
    await new Promise((resolve) => setTimeout(resolve, 220));
    const takenOver = await runApplicationStreamProcessor({
      processor: 'neutral-reactions',
      streamName: 'posts.published.v1',
      source,
      store: processorStore,
      admit: admitStreamDelivery,
      handle: async (payload) => { handled.push(payload.postId); },
      lease: { owner: 'pod-replacement-b', ttlMs: 5_000 },
      concurrency: 1,
      retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 10_000,
      maxBatches: 1,
    });
    expect(takenOver).toMatchObject({
      processed: 2,
      checkpoint: 2,
      exhausted: true,
      leaseAcquired: true,
      leaseOwner: 'pod-replacement-b',
      leaseFence: 2,
    });
    expect(handled).toEqual(['post-1', 'post-2']);

    // Stale holder waking up with old fence 1 is fenced out of checkpoint and batch writes.
    await expect(
      processorStore.advance('neutral-reactions', 'posts.published.v1', 99, { owner: 'pod-dead-a', fence: 1 }),
    ).rejects.toMatchObject({ code: 'ARCHIMANCY_STREAM_PROCESSOR_LEASE_LOST' });
    await expect(
      processorStore.freezeBatchGroup?.('neutral-reactions', 'posts.published.v1', {
        id: 'stale-group',
        firstSequence: 3,
        lastSequence: 3,
        batches: [{ id: 'stale-batch', firstSequence: 3, lastSequence: 3, events: [envelope(3)] }],
        completedBatchIds: [],
      }, { owner: 'pod-dead-a', fence: 1 }),
    ).rejects.toMatchObject({ code: 'ARCHIMANCY_STREAM_PROCESSOR_LEASE_LOST' });
    expect(await processorStore.checkpoint('neutral-reactions', 'posts.published.v1')).toBe(2);

    // Graceful release lets the next worker take over immediately without waiting for TTL.
    await processorStore.releaseLease?.('neutral-reactions', 'posts.published.v1', 'pod-replacement-b', 2);
    const immediate = await processorStore.claimLease?.('neutral-reactions', 'posts.published.v1', 'pod-next-c', 30_000);
    expect(immediate).toMatchObject({ acquired: true, owner: 'pod-next-c', fence: 3 });
  }, 30_000);

  it('aborts an in-flight handler without dead-lettering when its lease renewal fails', async () => {
    const database = new PGlite();
    await database.exec(localApplicationFrameworkPostgresSchema());
    const processorStore = createPostgresApplicationStreamProcessorStore({ sql: pglite(database) });
    await processorStore.prepare();

    const source = {
      async read(): Promise<ApplicationReplayPage<{ postId: string }>> {
        return { items: [envelope(1)], nextSequence: 1, exhausted: true, retentionFloor: 0 };
      },
    };
    let handlerAborted = false;
    await expect(runApplicationStreamProcessor({
      processor: 'neutral-evicted',
      streamName: 'posts.published.v1',
      source,
      store: processorStore,
      admit: admitStreamDelivery,
      handle: async (_payload, context) => {
        // Simulate another worker stealing the lease while this handler is stalled.
        await database.query(
          "UPDATE archimancy_stream_processor_checkpoints SET lease_owner = 'pod-winner', lease_fence = 2, lease_expires_at = now() + interval '30 seconds' WHERE processor = $1 AND stream = $2",
          ['neutral-evicted', 'posts.published.v1'],
        );
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => resolve(), 2_000);
          context.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            handlerAborted = true;
            reject(new Error('aborted by lease loss'));
          }, { once: true });
        });
      },
      lease: { owner: 'pod-stalled', ttlMs: 180 },
      concurrency: 1,
      retry: { maxAttempts: 3, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
      failure: 'deadLetter',
      timeoutMs: 5_000,
      maxInputBytes: 10_000,
      maxBatches: 1,
    })).rejects.toMatchObject({ code: 'ARCHIMANCY_STREAM_PROCESSOR_LEASE_LOST' });

    expect(handlerAborted).toBe(true);
    expect(await processorStore.checkpoint('neutral-evicted', 'posts.published.v1')).toBe(0);
    const deadLetters = await database.query('SELECT count(*)::int AS count FROM archimancy_stream_processor_dead_letters');
    expect(deadLetters.rows).toEqual([{ count: 0 }]);
  });

  it('surfaces underlying error name, code, and sanitized bounded message on ApplicationStreamProcessorPausedError while redacting secrets', async () => {
    const source = {
      async read(): Promise<ApplicationReplayPage<{ postId: string }>> {
        return { items: [envelope(1)], nextSequence: 1, exhausted: true, retentionFloor: 0 };
      },
    };
    const logged: string[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map((arg) => String(arg)).join(' '));
    });

    try {
      // 1. Structured error with name, code, and safe message surfaces all three in pause detail + metadata.
      const conflictError = Object.assign(
        new Error('Actor neutral.queue command enqueue idempotency key conflict.'),
        { name: 'ApplicationActorIdempotencyConflictError', code: 'ACTOR_IDEMPOTENCY_CONFLICT', status: 409 },
      );
      const conflictPaused = await runApplicationStreamProcessor({
        processor: 'timeline',
        streamName: 'posts.published.v1',
        source,
        store: store().value,
        admit: admitStreamDelivery,
        handle: async () => { throw conflictError; },
        concurrency: 1,
        retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
        failure: 'pause',
        timeoutMs: 1_000,
        maxInputBytes: 1_000,
      }).catch((error: unknown) => error);

      expect(conflictPaused).toBeInstanceOf(ApplicationStreamProcessorPausedError);
      expect(conflictPaused).toMatchObject({
        errorName: 'ApplicationActorIdempotencyConflictError',
        errorCode: 'ACTOR_IDEMPOTENCY_CONFLICT',
        detail: 'Processor attempt failed (ApplicationActorIdempotencyConflictError; code=ACTOR_IDEMPOTENCY_CONFLICT; status=409): Actor neutral.queue command enqueue idempotency key conflict.',
      });
      expect((conflictPaused as Error).cause).toBe(conflictError); // typecast: verified Error instance above.

      const structuredLog = logged
        .map((line) => {
          try { return JSON.parse(line) as Record<string, unknown>; } catch { return undefined; } // typecast: parsed JSON log.
        })
        .find((entry) => entry?.event === 'archimancy-stream-processor-attempt-failed');
      expect(structuredLog).toMatchObject({
        event: 'archimancy-stream-processor-attempt-failed',
        processor: 'timeline',
        stream: 'posts.published.v1',
        eventId: 'event-1',
        errorName: 'ApplicationActorIdempotencyConflictError',
        errorCode: 'ACTOR_IDEMPOTENCY_CONFLICT',
      });

      // 2. Secret-bearing messages redact Bearer tokens, URI passwords, JWTs, and secret= values while preserving context.
      const secretPaused = await runApplicationStreamProcessor({
        processor: 'timeline',
        streamName: 'posts.published.v1',
        source,
        store: store().value,
        admit: admitStreamDelivery,
        handle: async () => {
          throw new Error(
            'Upstream call failed: Bearer topSecretBearer123 uri=postgres://admin:superPass99@db.local:5432/app jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signatureVal123456 token=rawTok987',
          );
        },
        concurrency: 1,
        retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
        failure: 'pause',
        timeoutMs: 1_000,
        maxInputBytes: 1_000,
      }).catch((error: unknown) => error);

      expect(secretPaused).toBeInstanceOf(ApplicationStreamProcessorPausedError);
      const secretDetail = (secretPaused as ApplicationStreamProcessorPausedError).detail; // typecast: verified instance above.
      expect(secretDetail).toContain('Upstream call failed');
      expect(secretDetail).toContain('Bearer [REDACTED]');
      expect(secretDetail).toContain('postgres://[REDACTED]@db.local:5432/app');
      expect(secretDetail).not.toContain('topSecretBearer123');
      expect(secretDetail).not.toContain('superPass99');
      expect(secretDetail).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(secretDetail).not.toContain('rawTok987');

      // 3. Overly long messages are strictly bounded (<= 240 chars in the message suffix).
      const longPaused = await runApplicationStreamProcessor({
        processor: 'timeline',
        streamName: 'posts.published.v1',
        source,
        store: store().value,
        admit: admitStreamDelivery,
        handle: async () => {
          throw new Error(`validation failed: ${'detail '.repeat(80)}`);
        },
        concurrency: 1,
        retry: { maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
        failure: 'pause',
        timeoutMs: 1_000,
        maxInputBytes: 1_000,
      }).catch((error: unknown) => error);

      expect(longPaused).toBeInstanceOf(ApplicationStreamProcessorPausedError);
      const longDetail = (longPaused as ApplicationStreamProcessorPausedError).detail; // typecast: verified instance above.
      expect(longDetail.startsWith('Processor attempt failed (Error): validation failed:')).toBe(true);
      expect(longDetail.endsWith('...')).toBe(true);
      expect(longDetail.length).toBeLessThanOrEqual('Processor attempt failed (Error): '.length + 240);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('emits retrying phase with attempt detail during transient retries and restores processing phase on recovery', async () => {
    const phases: Array<{ readonly phase: string; readonly waitingOn?: Record<string, unknown> }> = [];
    const heartbeats: Array<{ readonly ok: boolean; readonly fence: number }> = [];
    let attempts = 0;
    const baseStore = store().value;
    const leasedStore = {
      ...baseStore,
      async claimLease(_processor: string, _stream: string, owner: string, ttlMs: number) {
        return { acquired: true as const, owner, fence: 7, expiresAt: new Date(Date.now() + ttlMs).toISOString() };
      },
      async renewLease(_processor: string, _stream: string, _owner: string, _fence: number, ttlMs: number) {
        return { renewed: true as const, expiresAt: new Date(Date.now() + ttlMs).toISOString() };
      },
    };
    const result = await runApplicationStreamProcessor({
      processor: 'timeline-retry-phase',
      streamName: 'posts.published.v1',
      source: {
        async read(): Promise<ApplicationReplayPage<{ postId: string }>> {
          return { items: [envelope(1)], nextSequence: 1, exhausted: true, retentionFloor: 0 };
        },
      },
      store: leasedStore,
      admit: admitStreamDelivery,
      lease: { owner: 'owner-retry-1', ttlMs: 1_000 },
      onPhase: (update) => phases.push(update),
      onLeaseHeartbeat: (heartbeat) => heartbeats.push({ ok: heartbeat.ok, fence: heartbeat.fence }),
      handle: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('transient downstream timeout');
      },
      concurrency: 1,
      retry: { maxAttempts: 4, initialDelayMs: 5, maxDelayMs: 10, factor: 2 },
      failure: 'pause',
      timeoutMs: 1_000,
      maxInputBytes: 1_000,
    });

    expect(result).toMatchObject({ processed: 1, deadLettered: 0, checkpoint: 1, exhausted: true });
    expect(attempts).toBe(3);
    expect(heartbeats[0]).toEqual({ ok: true, fence: 7 });
    expect(phases.filter((entry) => entry.phase === 'retrying')).toMatchObject([
      {
        phase: 'retrying',
        waitingOn: {
          reason: 'handler-retry',
          processor: 'timeline-retry-phase',
          stream: 'posts.published.v1',
          eventId: 'event-1',
          attempt: 1,
          maxAttempts: 4,
        },
      },
      {
        phase: 'retrying',
        waitingOn: {
          reason: 'handler-retry',
          processor: 'timeline-retry-phase',
          stream: 'posts.published.v1',
          eventId: 'event-1',
          attempt: 2,
          maxAttempts: 4,
        },
      },
    ]);
    expect(phases.at(-1)?.phase).toBe('advancing');
  });
});
