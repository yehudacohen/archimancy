// typecast-file-boundary: stream envelope payloads are schema-authoritative and regain their declared payload generic after runtime decoding.

import { applicationPostgresStreamProcessorTables } from '@archimancy/deployment-contract';
import { postgresFrameworkTablesPresent } from '@archimancy/runtime/postgres-schema';
import { createHash } from 'node:crypto';
import { canonicalJsonV1String, canonicalJsonV1Value, type ApplicationAdmissionInvocationContextV1, type JsonValue } from '@archimancy/core';
import { applicationAdmissionRejectionCodeV1 } from '@archimancy/core/admission';
import {
  type ApplicationStreamDeadLetterDiagnostic,
  type ApplicationStreamDeadLetterRecord,
  type CountApplicationStreamDeadLettersOptions,
  formatApplicationStreamDeadLetterError,
  type ListApplicationStreamDeadLettersOptions,
  PostgresApplicationStreamDeadLetterRepository,
  type ReplayApplicationStreamDeadLetterOptions,
  type ReplayApplicationStreamDeadLetterResult,
  splitStreamContractNameAndVersion,
} from '@archimancy/operations';
import type { ApplicationEventBatch, ApplicationStreamBatchContext, ApplicationStreamProcessContext } from './application-reactive.js';
import { countApplicationTelemetry, logApplicationTelemetry, recordApplicationTelemetry, runApplicationTelemetryBoundary } from './application-telemetry-runtime.js';
import type { ApplicationPostgresSql } from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';
import type { ApplicationReplayableStream, ApplicationStreamEnvelope } from './projection-runtime-clickhouse.js';

const streamSubmittedInputs = new WeakMap<object, string>();

/** @internal Inert persisted input for native receipts, never hydrated capabilities or current admission. */
export function applicationStreamSubmittedInput(context: object): JsonValue {
  const canonical = streamSubmittedInputs.get(context);
  if (canonical === undefined) {
    throw new Error('archimancy-stream-submitted-input-unavailable: No original delivery input is bound to this execution.');
  }
  return canonicalJsonV1Value(JSON.parse(canonical));
}

export interface ApplicationStreamProcessorStore {
  prepare(): Promise<void>;
  checkpoint(processor: string, stream: string): Promise<number>;
  advance(
    processor: string,
    stream: string,
    sequence: number,
    lease?: { readonly owner: string; readonly fence: number },
  ): Promise<void>;
  deadLetter(processor: string, stream: string, envelope: ApplicationStreamEnvelope, attempts: number, error: string): Promise<void>;
  listDeadLetters?(options?: ListApplicationStreamDeadLettersOptions): Promise<readonly ApplicationStreamDeadLetterRecord[]>;
  getDeadLetter?(processor: string, stream: string, eventId: string): Promise<ApplicationStreamDeadLetterRecord | undefined>;
  countDeadLetters?(options?: CountApplicationStreamDeadLettersOptions): Promise<number>;
  replayDeadLetter?(options: ReplayApplicationStreamDeadLetterOptions): Promise<ReplayApplicationStreamDeadLetterResult>;
  dismissDeadLetter?(processor: string, stream: string, eventId: string): Promise<boolean>;
  pendingBatchGroup?(processor: string, stream: string): Promise<ApplicationFrozenStreamBatchGroup<object> | undefined>;
  freezeBatchGroup?(
    processor: string,
    stream: string,
    group: ApplicationFrozenStreamBatchGroup<object>,
    lease?: { readonly owner: string; readonly fence: number },
  ): Promise<ApplicationFrozenStreamBatchGroup<object>>;
  markBatchComplete?(
    processor: string,
    stream: string,
    groupId: string,
    batchId: string,
    lease?: { readonly owner: string; readonly fence: number },
  ): Promise<void>;
  completeBatchGroup?(
    processor: string,
    stream: string,
    groupId: string,
    sequence: number,
    lease?: { readonly owner: string; readonly fence: number },
  ): Promise<void>;
  claimLease?(
    processor: string,
    stream: string,
    owner: string,
    ttlMs: number,
    expectedFence?: number,
  ): Promise<
    | { readonly acquired: true; readonly owner: string; readonly fence: number; readonly expiresAt: string }
    | { readonly acquired: false; readonly holder: string; readonly fence: number; readonly expiresAt: string }
  >;
  renewLease?(
    processor: string,
    stream: string,
    owner: string,
    fence: number,
    ttlMs: number,
  ): Promise<{ readonly renewed: boolean; readonly expiresAt?: string }>;
  releaseLease?(processor: string, stream: string, owner: string, fence: number): Promise<void>;
  close(): Promise<void>;
}

export interface ApplicationFrozenStreamBatch<TPayload extends object> {
  readonly id: string;
  readonly partition?: string;
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly events: readonly ApplicationStreamEnvelope<TPayload>[];
}

export interface ApplicationFrozenStreamBatchGroup<TPayload extends object> {
  readonly id: string;
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly batches: readonly ApplicationFrozenStreamBatch<TPayload>[];
  readonly completedBatchIds: readonly string[];
}

export interface PostgresApplicationStreamProcessorStoreOptions {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  /** Upper bound on PostgreSQL row/table lock waits inside store transactions. Defaults to 5000ms. */
  readonly lockTimeoutMs?: number;
}

/**
 * Decodes a persisted stream payload for an admitted server execution.
 *
 * The replay log and frozen batch manifests always retain their inert JSON
 * representation. Capability-bearing values, such as workflow signals, are
 * rehydrated for each delivery attempt so expiry and authority are evaluated
 * against current state. Projection runtimes deliberately do not expose this
 * seam.
 */
export type ApplicationStreamPayloadDecoder<
  TPersisted extends object,
  TDecoded extends object = TPersisted,
> = (
  payload: TPersisted,
  context: {
    readonly admission: ApplicationAdmissionInvocationContextV1;
    readonly event: {
      readonly id: string;
      readonly stream: { readonly name: string; readonly version: string };
      readonly sequence: number;
      readonly recordedAt: string;
      readonly partitionKey: string;
      readonly contextDigest?: string;
    };
    readonly principal?: ApplicationStreamEnvelope<TPersisted>['principal'];
    readonly trustedContext: Readonly<Record<string, import('@archimancy/core').JsonValue>>;
    readonly signal: AbortSignal;
  },
) => TDecoded | Promise<TDecoded>;

export interface ApplicationStreamDeliveryAdmissionRequest<
  TPayload extends object = object,
> {
  readonly envelope: ApplicationStreamEnvelope<TPayload>;
  readonly attempt: number;
  readonly signal: AbortSignal;
}

export type ApplicationStreamDeliveryAdmitter<TPayload extends object = object> = (
  request: ApplicationStreamDeliveryAdmissionRequest<TPayload>,
) =>
  | ApplicationAdmissionInvocationContextV1
  | Promise<ApplicationAdmissionInvocationContextV1>;

const defaultProcessorStoreLockTimeoutMs = 5_000;
const defaultProcessorLeaseTtlMs = 30_000;

function normalizeProcessorLockTimeoutMs(value: number | undefined): number {
  const lockTimeoutMs = value ?? defaultProcessorStoreLockTimeoutMs;
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 100 || lockTimeoutMs > 60_000) {
    throw new Error('Stream processor store lockTimeoutMs must be an integer between 100 and 60000.');
  }
  return lockTimeoutMs;
}

function normalizeProcessorLeaseTtlMs(value: number | undefined): number {
  const ttlMs = value ?? defaultProcessorLeaseTtlMs;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 100 || ttlMs > 600_000) {
    throw new Error('Stream processor lease ttlMs must be an integer between 100 and 600000.');
  }
  return ttlMs;
}

function isoLeaseTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
  }
  return new Date(0).toISOString();
}

function createStreamProcessorLeaseLostError(processor: string, owner: string, fence: number): Error {
  return Object.assign(
    new Error(`Stream processor ${processor} lost lease fence ${fence} for owner ${owner}.`),
    {
      name: 'ApplicationStreamProcessorLeaseLostError',
      code: 'ARCHIMANCY_STREAM_PROCESSOR_LEASE_LOST',
      processor,
      owner,
      fence,
    },
  );
}

export function createPostgresApplicationStreamProcessorStore(options: PostgresApplicationStreamProcessorStoreOptions): ApplicationStreamProcessorStore {
  if (!options.sql && !options.databaseUrl) throw new Error('PostgreSQL stream processor store requires sql or databaseUrl.');
  const lockTimeoutMs = normalizeProcessorLockTimeoutMs(options.lockTimeoutMs);
  const ownsClient = !options.sql;
  const sql = options.sql ? Promise.resolve(options.sql) : createApplicationPostgresSql(options.databaseUrl as string);
  let preparation: Promise<void> | undefined;
  // The application's framework migration creates the store's tables; it only checks them,
  // so a processor workload's own login role needs no CREATE on the schema.
  async function prepareStore() {
    if (!await postgresFrameworkTablesPresent(await sql, applicationPostgresStreamProcessorTables)) {
      throw new Error(`STREAM_PROCESSOR_SCHEMA_MISSING: ${applicationPostgresStreamProcessorTables.join(', ')} are not migrated.`);
    }
  }
  async function assertLeaseHeld(
    transaction: import('./postgres-runtime-contract.js').ApplicationPostgresTransactionSql,
    processor: string,
    stream: string,
    lease: { readonly owner: string; readonly fence: number },
  ): Promise<void> {
    const held = await transaction.unsafe(
      'SELECT 1 FROM archimancy_stream_processor_checkpoints WHERE processor = $1 AND stream = $2 AND lease_owner = $3 AND lease_fence = $4 FOR SHARE',
      [processor, stream, lease.owner, lease.fence],
    );
    if (held.length !== 1) throw createStreamProcessorLeaseLostError(processor, lease.owner, lease.fence);
  }
  return {
    prepare() {
      preparation ??= prepareStore().catch((cause: unknown) => {
        preparation = undefined;
        throw cause;
      });
      return preparation;
    },
    async checkpoint(processor, stream) {
      const rows = await (await sql).unsafe('SELECT sequence FROM archimancy_stream_processor_checkpoints WHERE processor = $1 AND stream = $2', [processor, stream]);
      const sequence = Number(rows[0]?.sequence ?? 0);
      if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error(`Stream processor ${processor} returned an invalid checkpoint.`);
      return sequence;
    },
    async claimLease(processor, stream, owner, ttlMs, expectedFence) {
      if (typeof owner !== 'string' || owner.trim().length === 0) throw new Error('Stream processor lease owner must be a non-empty string.');
      const normalizedTtlMs = normalizeProcessorLeaseTtlMs(ttlMs);
      if (expectedFence !== undefined && (!Number.isSafeInteger(expectedFence) || expectedFence < 0)) {
        throw new Error('Stream processor lease expectedFence must be a non-negative safe integer.');
      }
      return (await sql).begin(async (transaction) => {
        await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${lockTimeoutMs}ms`]);
        const claimed = await transaction.unsafe(
          `INSERT INTO archimancy_stream_processor_checkpoints
  (processor, stream, sequence, lease_owner, lease_fence, lease_expires_at, updated_at)
VALUES
  ($1, $2, 0, $3, 1, now() + ($4::double precision * interval '1 millisecond'), now())
ON CONFLICT (processor, stream) DO UPDATE SET
  lease_owner = EXCLUDED.lease_owner,
  lease_fence = CASE
    WHEN archimancy_stream_processor_checkpoints.lease_owner = EXCLUDED.lease_owner
      AND archimancy_stream_processor_checkpoints.lease_expires_at IS NOT NULL
      AND archimancy_stream_processor_checkpoints.lease_expires_at > now()
      AND ($5::bigint IS NULL OR archimancy_stream_processor_checkpoints.lease_fence = $5::bigint)
    THEN archimancy_stream_processor_checkpoints.lease_fence
    ELSE archimancy_stream_processor_checkpoints.lease_fence + 1
  END,
  lease_expires_at = EXCLUDED.lease_expires_at,
  updated_at = now()
WHERE
  archimancy_stream_processor_checkpoints.lease_owner IS NULL
  OR archimancy_stream_processor_checkpoints.lease_expires_at IS NULL
  OR archimancy_stream_processor_checkpoints.lease_expires_at <= now()
  OR (
    archimancy_stream_processor_checkpoints.lease_owner = EXCLUDED.lease_owner
    AND ($5::bigint IS NULL OR archimancy_stream_processor_checkpoints.lease_fence = $5::bigint)
  )
RETURNING lease_owner, lease_fence, lease_expires_at`,
          [processor, stream, owner, normalizedTtlMs, expectedFence ?? null],
        );
        if (claimed[0]) {
          return {
            acquired: true as const,
            owner: String(claimed[0].lease_owner),
            fence: Number(claimed[0].lease_fence),
            expiresAt: isoLeaseTimestamp(claimed[0].lease_expires_at),
          };
        }
        const current = await transaction.unsafe(
          'SELECT lease_owner, lease_fence, lease_expires_at FROM archimancy_stream_processor_checkpoints WHERE processor = $1 AND stream = $2',
          [processor, stream],
        );
        return {
          acquired: false as const,
          holder: String(current[0]?.lease_owner ?? 'unknown'),
          fence: Number(current[0]?.lease_fence ?? 0),
          expiresAt: isoLeaseTimestamp(current[0]?.lease_expires_at),
        };
      });
    },
    async renewLease(processor, stream, owner, fence, ttlMs) {
      const normalizedTtlMs = normalizeProcessorLeaseTtlMs(ttlMs);
      return (await sql).begin(async (transaction) => {
        await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${lockTimeoutMs}ms`]);
        const rows = await transaction.unsafe(
          `UPDATE archimancy_stream_processor_checkpoints
SET lease_expires_at = now() + ($5::double precision * interval '1 millisecond'),
    updated_at = now()
WHERE processor = $1 AND stream = $2 AND lease_owner = $3 AND lease_fence = $4
RETURNING lease_expires_at`,
          [processor, stream, owner, fence, normalizedTtlMs],
        );
        return rows[0]
          ? { renewed: true, expiresAt: isoLeaseTimestamp(rows[0].lease_expires_at) }
          : { renewed: false };
      });
    },
    async releaseLease(processor, stream, owner, fence) {
      await (await sql).begin(async (transaction) => {
        await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${lockTimeoutMs}ms`]);
        await transaction.unsafe(
          `UPDATE archimancy_stream_processor_checkpoints
SET lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
WHERE processor = $1 AND stream = $2 AND lease_owner = $3 AND lease_fence = $4`,
          [processor, stream, owner, fence],
        );
      });
    },
    async advance(processor, stream, sequence, lease) {
      if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error(`Stream processor ${processor} checkpoint must be a non-negative safe integer.`);
      if (lease) {
        const rows = await (await sql).begin(async (transaction) => {
          await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${lockTimeoutMs}ms`]);
          return transaction.unsafe(
            `UPDATE archimancy_stream_processor_checkpoints
SET sequence = greatest(sequence, $3), updated_at = now()
WHERE processor = $1 AND stream = $2 AND lease_owner = $4 AND lease_fence = $5
RETURNING sequence`,
            [processor, stream, sequence, lease.owner, lease.fence],
          );
        });
        if (rows.length !== 1) throw createStreamProcessorLeaseLostError(processor, lease.owner, lease.fence);
        return;
      }
      await (await sql).unsafe(`INSERT INTO archimancy_stream_processor_checkpoints (processor, stream, sequence, updated_at)
VALUES ($1, $2, $3, now())
ON CONFLICT (processor, stream) DO UPDATE SET sequence = greatest(archimancy_stream_processor_checkpoints.sequence, EXCLUDED.sequence), updated_at = now()`, [processor, stream, sequence]);
    },
    async deadLetter(processor, stream, envelope, attempts, error) {
      await (await sql).begin(async (transaction) => {
        await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${lockTimeoutMs}ms`]);
        await transaction.unsafe(`INSERT INTO archimancy_stream_processor_dead_letters (processor, stream, event_id, sequence, partition_key, recorded_at, payload, attempts, error)
VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::jsonb, $8, $9)
ON CONFLICT (processor, stream, event_id) DO UPDATE SET attempts = greatest(archimancy_stream_processor_dead_letters.attempts, EXCLUDED.attempts), error = EXCLUDED.error, failed_at = now()`, [processor, stream, envelope.id, envelope.sequence, envelope.partitionKey, envelope.recordedAt, transaction.json(envelope.payload), attempts, error.slice(0, 4_000)]);
      });
    },
    async listDeadLetters(listOptions) {
      return new PostgresApplicationStreamDeadLetterRepository(await sql).list(listOptions);
    },
    async getDeadLetter(processor, stream, eventId) {
      return new PostgresApplicationStreamDeadLetterRepository(await sql).get(processor, stream, eventId);
    },
    async countDeadLetters(countOptions) {
      return new PostgresApplicationStreamDeadLetterRepository(await sql).count(countOptions);
    },
    async replayDeadLetter(replayOptions) {
      return new PostgresApplicationStreamDeadLetterRepository(await sql).replay(replayOptions);
    },
    async dismissDeadLetter(processor, stream, eventId) {
      return new PostgresApplicationStreamDeadLetterRepository(await sql).dismiss(processor, stream, eventId);
    },
    async pendingBatchGroup(processor: string, stream: string) {
      const rows = await (await sql).unsafe(
        'SELECT group_id, first_sequence, last_sequence, batches, completed_batch_ids FROM archimancy_stream_processor_batch_groups WHERE processor = $1 AND stream = $2',
        [processor, stream],
      );
      return rows[0] ? postgresFrozenBatchGroup(rows[0]) : undefined;
    },
    async freezeBatchGroup(processor: string, stream: string, group: ApplicationFrozenStreamBatchGroup<object>, lease) {
      return (await sql).begin(async (transaction) => {
        await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${lockTimeoutMs}ms`]);
        if (lease) await assertLeaseHeld(transaction, processor, stream, lease);
        const existing = await transaction.unsafe(
          'SELECT group_id, first_sequence, last_sequence, batches, completed_batch_ids FROM archimancy_stream_processor_batch_groups WHERE processor = $1 AND stream = $2 FOR UPDATE',
          [processor, stream],
        );
        if (existing[0]) return postgresFrozenBatchGroup(existing[0]);
        await transaction.unsafe(
          `INSERT INTO archimancy_stream_processor_batch_groups
  (processor, stream, group_id, first_sequence, last_sequence, batches, completed_batch_ids)
VALUES ($1, $2, $3, $4, $5, $6::jsonb, '[]'::jsonb)`,
          [processor, stream, group.id, group.firstSequence, group.lastSequence, transaction.json(group.batches)],
        );
        return group;
      });
    },
    async markBatchComplete(processor, stream, groupId, batchId, lease) {
      const rows = await (await sql).begin(async (transaction) => {
        await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${lockTimeoutMs}ms`]);
        if (lease) await assertLeaseHeld(transaction, processor, stream, lease);
        return transaction.unsafe(
          `UPDATE archimancy_stream_processor_batch_groups
SET completed_batch_ids = CASE
  WHEN completed_batch_ids @> $5::jsonb THEN completed_batch_ids
  ELSE completed_batch_ids || $5::jsonb
END
WHERE processor = $1 AND stream = $2 AND group_id = $3
  AND batches @> $4::jsonb
RETURNING group_id`,
          [
            processor,
            stream,
            groupId,
            transaction.json([{ id: batchId }]),
            transaction.json([batchId]),
          ],
        );
      });
      if (rows.length !== 1) throw new Error(`Frozen stream batch ${batchId} is missing or no longer owned by ${processor}.`);
    },
    async completeBatchGroup(processor, stream, groupId, sequence, lease) {
      await (await sql).begin(async (transaction) => {
        await transaction.unsafe('SELECT set_config($1, $2, true)', ['lock_timeout', `${lockTimeoutMs}ms`]);
        const rows = await transaction.unsafe(
          'SELECT batches, completed_batch_ids FROM archimancy_stream_processor_batch_groups WHERE processor = $1 AND stream = $2 AND group_id = $3 FOR UPDATE',
          [processor, stream, groupId],
        );
        const group = rows[0];
        const batches = Array.isArray(group?.batches) ? group.batches : [];
        const completed = new Set(Array.isArray(group?.completed_batch_ids) ? group.completed_batch_ids : []);
        if (batches.length === 0 || batches.some((batch) => !completed.has(Reflect.get(batch, 'id')))) {
          throw new Error(`Frozen stream batch group ${groupId} cannot advance before every batch completes.`);
        }
        await transaction.unsafe(
          'DELETE FROM archimancy_stream_processor_batch_groups WHERE processor = $1 AND stream = $2 AND group_id = $3',
          [processor, stream, groupId],
        );
        if (lease) {
          const updated = await transaction.unsafe(
            `UPDATE archimancy_stream_processor_checkpoints
SET sequence = greatest(sequence, $3), updated_at = now()
WHERE processor = $1 AND stream = $2 AND lease_owner = $4 AND lease_fence = $5
RETURNING sequence`,
            [processor, stream, sequence, lease.owner, lease.fence],
          );
          if (updated.length !== 1) throw createStreamProcessorLeaseLostError(processor, lease.owner, lease.fence);
          return;
        }
        await transaction.unsafe(`INSERT INTO archimancy_stream_processor_checkpoints (processor, stream, sequence, updated_at)
VALUES ($1, $2, $3, now())
ON CONFLICT (processor, stream) DO UPDATE SET sequence = greatest(archimancy_stream_processor_checkpoints.sequence, EXCLUDED.sequence), updated_at = now()`, [processor, stream, sequence]);
      });
    },
    async close() { if (ownsClient) await (await sql).end({ timeout: 5 }); },
  };
}

function postgresFrozenBatchGroup(row: Readonly<Record<string, unknown>>): ApplicationFrozenStreamBatchGroup<object> {
  const id = row.group_id;
  const firstSequence = Number(row.first_sequence);
  const lastSequence = Number(row.last_sequence);
  const batches = row.batches;
  const completedBatchIds = row.completed_batch_ids;
  if (typeof id !== 'string' || !Number.isSafeInteger(firstSequence) || !Number.isSafeInteger(lastSequence) || !Array.isArray(batches) || !Array.isArray(completedBatchIds) || !completedBatchIds.every((value) => typeof value === 'string')) {
    throw new Error('PostgreSQL returned an invalid frozen stream batch-group manifest.');
  }
  return {
    id,
    firstSequence,
    lastSequence,
    // typecast: event payloads are validated by the replay source before they
    // enter this framework-owned manifest.
    batches: batches as readonly ApplicationFrozenStreamBatch<object>[],
    completedBatchIds: completedBatchIds as readonly string[],
  };
}

export interface RunApplicationStreamProcessorOptions<
  TPersisted extends object,
  TDecoded extends object = TPersisted,
> {
  readonly processor: string;
  readonly streamName: string;
  readonly source: ApplicationReplayableStream<TPersisted>;
  readonly store: ApplicationStreamProcessorStore;
  readonly handle: (payload: TDecoded, context: ApplicationStreamProcessContext) => void | Promise<void>;
  readonly admit: ApplicationStreamDeliveryAdmitter<TPersisted>;
  readonly decodePayload?: ApplicationStreamPayloadDecoder<TPersisted, TDecoded>;
  readonly concurrency: number;
  readonly retry: { readonly maxAttempts: number; readonly initialDelayMs: number; readonly maxDelayMs: number; readonly factor: number };
  readonly failure: 'pause' | 'deadLetter';
  readonly timeoutMs: number;
  readonly maxInputBytes: number;
  /** Classifies an explicitly requested history replay; ordinary restart recovery remains live delivery. */
  readonly invocation?: 'live' | 'replay';
  readonly batchSize?: number;
  readonly maxBatches?: number;
  /** Optional bounded lease ownership and monotonic fencing for multi-replica or crash takeover. */
  readonly lease?: { readonly owner: string; readonly ttlMs?: number; readonly fence?: number };
  /** Optional phase observer for readiness diagnostics. */
  readonly onPhase?: (update: {
    readonly phase: 'preparing' | 'acquiring-lease' | 'waiting-for-lease' | 'reading-stream' | 'processing' | 'retrying' | 'advancing';
    readonly waitingOn?: {
      readonly reason: string;
      readonly processor: string;
      readonly stream: string;
      readonly holder?: string;
      readonly fence?: number;
      readonly expiresAt?: string;
      readonly eventId?: string;
      readonly attempt?: number;
      readonly maxAttempts?: number;
      readonly detail?: string;
    };
  }) => void;
  /** Optional lease heartbeat observer for readiness diagnostics during slow or retrying handlers. */
  readonly onLeaseHeartbeat?: (heartbeat: {
    readonly owner: string;
    readonly fence: number;
    readonly expiresAt: string;
    readonly ok: boolean;
  }) => void;
}

interface ActiveProcessorLeaseSession {
  readonly token: { readonly owner: string; readonly fence: number };
  readonly signal: AbortSignal;
  expiresAt: string;
  assertActive(): void;
  stop(): void;
}

interface ActiveRetryEntry {
  readonly eventId: string;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly detail: string;
}

function createRetryPhaseReporter(
  processor: string,
  stream: string,
  onPhase?: RunApplicationStreamProcessorOptions<object>['onPhase'],
) {
  const active = new Map<string, ActiveRetryEntry>();
  const emit = () => {
    const first = active.values().next().value;
    if (first) {
      onPhase?.({
        phase: 'retrying',
        waitingOn: {
          reason: 'handler-retry',
          processor,
          stream,
          eventId: first.eventId,
          attempt: first.attempt,
          maxAttempts: first.maxAttempts,
          detail: first.detail,
        },
      });
    } else {
      onPhase?.({ phase: 'processing' });
    }
  };
  return {
    markRetrying(entry: ActiveRetryEntry) {
      active.set(entry.eventId, entry);
      emit();
    },
    clear(eventId: string, emitProcessingIfEmpty = true) {
      if (!active.delete(eventId)) return;
      if (active.size > 0 || emitProcessingIfEmpty) emit();
    },
  };
}

function startActiveProcessorLeaseSession(
  store: ApplicationStreamProcessorStore,
  processor: string,
  streamName: string,
  owner: string,
  fence: number,
  expiresAt: string,
  ttlMs: number,
  onLeaseHeartbeat?: RunApplicationStreamProcessorOptions<object>['onLeaseHeartbeat'],
): ActiveProcessorLeaseSession {
  const controller = new AbortController();
  let lost = false;
  let currentExpiresAt = expiresAt;
  onLeaseHeartbeat?.({ owner, fence, expiresAt: currentExpiresAt, ok: true });
  const intervalMs = Math.max(50, Math.floor(ttlMs / 3));
  const timer = store.renewLease
    ? setInterval(() => {
        void store.renewLease?.(processor, streamName, owner, fence, ttlMs).then(
          (result) => {
            if (!result.renewed) {
              lost = true;
              onLeaseHeartbeat?.({ owner, fence, expiresAt: currentExpiresAt, ok: false });
              controller.abort();
            } else {
              if (result.expiresAt) currentExpiresAt = result.expiresAt;
              onLeaseHeartbeat?.({ owner, fence, expiresAt: currentExpiresAt, ok: true });
            }
          },
          () => {
            onLeaseHeartbeat?.({ owner, fence, expiresAt: currentExpiresAt, ok: false });
            const expiresMs = Date.parse(currentExpiresAt);
            if (Number.isFinite(expiresMs) && Date.now() >= expiresMs) {
              lost = true;
              controller.abort();
            }
          },
        );
      }, intervalMs)
    : undefined;
  timer?.unref();
  return {
    token: { owner, fence },
    signal: controller.signal,
    get expiresAt() { return currentExpiresAt; },
    set expiresAt(value: string) { currentExpiresAt = value; },
    assertActive() {
      if (lost || controller.signal.aborted) throw createStreamProcessorLeaseLostError(processor, owner, fence);
    },
    stop() {
      if (timer) clearInterval(timer);
    },
  };
}

export async function runApplicationStreamProcessor<
  TPersisted extends object,
  TDecoded extends object = TPersisted,
>(options: RunApplicationStreamProcessorOptions<TPersisted, TDecoded>): Promise<{
  readonly processed: number;
  readonly deadLettered: number;
  readonly checkpoint: number;
  readonly exhausted: boolean;
  readonly leaseAcquired?: boolean;
  readonly leaseOwner?: string;
  readonly leaseHolder?: string;
  readonly leaseFence?: number;
  readonly leaseExpiresAt?: string;
}> {
  const batchSize = options.batchSize ?? Math.min(1_000, Math.max(1, options.concurrency * 8));
  const maxBatches = options.maxBatches ?? 100;
  if (!Number.isSafeInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 64) throw new Error('Stream processor concurrency must be between 1 and 64.');
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1_000) throw new Error('Stream processor batchSize must be between 1 and 1000.');
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > 10_000) throw new Error('Stream processor maxBatches must be between 1 and 10000.');
  options.onPhase?.({ phase: 'preparing' });
  await options.store.prepare();
  let leaseSession: ActiveProcessorLeaseSession | undefined;
  if (options.lease && options.store.claimLease) {
    const ttlMs = normalizeProcessorLeaseTtlMs(options.lease.ttlMs);
    options.onPhase?.({ phase: 'acquiring-lease' });
    const claim = await options.store.claimLease(options.processor, options.streamName, options.lease.owner, ttlMs, options.lease.fence);
    if (!claim.acquired) {
      options.onPhase?.({
        phase: 'waiting-for-lease',
        waitingOn: {
          reason: 'processor-lease',
          processor: options.processor,
          stream: options.streamName,
          holder: claim.holder,
          fence: claim.fence,
          expiresAt: claim.expiresAt,
        },
      });
      const currentCheckpoint = await options.store.checkpoint(options.processor, options.streamName);
      return {
        processed: 0,
        deadLettered: 0,
        checkpoint: currentCheckpoint,
        exhausted: true,
        leaseAcquired: false,
        leaseHolder: claim.holder,
        leaseFence: claim.fence,
        leaseExpiresAt: claim.expiresAt,
      };
    }
    leaseSession = startActiveProcessorLeaseSession(
      options.store,
      options.processor,
      options.streamName,
      claim.owner,
      claim.fence,
      claim.expiresAt,
      ttlMs,
      options.onLeaseHeartbeat,
    );
  }
  const retryReporter = createRetryPhaseReporter(options.processor, options.streamName, options.onPhase);
  try {
    let checkpoint = await options.store.checkpoint(options.processor, options.streamName);
    let processed = 0;
    let deadLettered = 0;
    for (let batch = 0; batch < maxBatches; batch += 1) {
      leaseSession?.assertActive();
      options.onPhase?.({ phase: 'reading-stream' });
      const page = await options.source.read(checkpoint, batchSize);
      if (page.retentionFloor > checkpoint) throw new ApplicationStreamProcessorRetentionGapError(options.processor, options.streamName, checkpoint, page.retentionFloor);
      if (page.items.length > 0) options.onPhase?.({ phase: 'processing' });
      const results = await processPartitionedEnvelopes(
        page.items,
        options.concurrency,
        (envelope) => processEnvelope(options, envelope, leaseSession, retryReporter),
        leaseSession?.signal,
      );
      leaseSession?.assertActive();
      const failed = results.find((result) => result.state === 'failed');
      if (failed?.state === 'failed') {
        throw new ApplicationStreamProcessorPausedError(options.processor, failed.eventId, failed.error, failed.meta);
      }
      processed += results.filter((result) => result.state === 'processed').length;
      deadLettered += results.filter((result) => result.state === 'deadLettered').length;
      checkpoint = page.nextSequence;
      options.onPhase?.({ phase: 'advancing' });
      await options.store.advance(options.processor, options.streamName, checkpoint, leaseSession?.token);
      if (page.exhausted) {
        return leaseSession
          ? {
              processed,
              deadLettered,
              checkpoint,
              exhausted: true,
              leaseAcquired: true,
              leaseOwner: leaseSession.token.owner,
              leaseFence: leaseSession.token.fence,
              leaseExpiresAt: leaseSession.expiresAt,
            }
          : { processed, deadLettered, checkpoint, exhausted: true };
      }
    }
    return leaseSession
      ? {
          processed,
          deadLettered,
          checkpoint,
          exhausted: false,
          leaseAcquired: true,
          leaseOwner: leaseSession.token.owner,
          leaseFence: leaseSession.token.fence,
          leaseExpiresAt: leaseSession.expiresAt,
        }
      : { processed, deadLettered, checkpoint, exhausted: false };
  } finally {
    leaseSession?.stop();
  }
}

export interface RunApplicationStreamBatchProcessorOptions<
  TPersisted extends object,
  TDecoded extends object = TPersisted,
> {
  readonly processor: string;
  readonly streamName: string;
  readonly source: ApplicationReplayableStream<TPersisted>;
  readonly store: ApplicationStreamProcessorStore;
  readonly handle: (batch: ApplicationEventBatch<TDecoded>, context: ApplicationStreamBatchContext) => void | Promise<void>;
  readonly admit: ApplicationStreamDeliveryAdmitter<TPersisted>;
  readonly decodePayload?: ApplicationStreamPayloadDecoder<TPersisted, TDecoded>;
  readonly retry: RunApplicationStreamProcessorOptions<TPersisted>['retry'];
  readonly failure: RunApplicationStreamProcessorOptions<TPersisted>['failure'];
  readonly timeoutMs: number;
  readonly maxInputBytes: number;
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly concurrency: number;
  readonly maxBatches?: number;
  /** Classifies an explicitly requested history replay; frozen retry attempts remain retries. */
  readonly invocation?: 'live' | 'replay';
  /** Optional bounded lease ownership and monotonic fencing for multi-replica or crash takeover. */
  readonly lease?: { readonly owner: string; readonly ttlMs?: number; readonly fence?: number };
  /** Optional phase observer for readiness diagnostics. */
  readonly onPhase?: RunApplicationStreamProcessorOptions<TPersisted, TDecoded>['onPhase'];
  /** Optional lease heartbeat observer for readiness diagnostics during slow or retrying handlers. */
  readonly onLeaseHeartbeat?: RunApplicationStreamProcessorOptions<TPersisted, TDecoded>['onLeaseHeartbeat'];
}

export async function runApplicationStreamBatchProcessor<
  TPersisted extends object,
  TDecoded extends object = TPersisted,
>(
  options: RunApplicationStreamBatchProcessorOptions<TPersisted, TDecoded>,
): Promise<{
  readonly processed: number;
  readonly deadLettered: number;
  readonly checkpoint: number;
  readonly exhausted: boolean;
  readonly leaseAcquired?: boolean;
  readonly leaseOwner?: string;
  readonly leaseHolder?: string;
  readonly leaseFence?: number;
  readonly leaseExpiresAt?: string;
}> {
  const maxBatches = options.maxBatches ?? 100;
  if (!Number.isSafeInteger(options.maxItems) || options.maxItems < 1 || options.maxItems > 1_000) throw new Error('Stream batch processor maxItems must be between 1 and 1000.');
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 1) throw new Error('Stream batch processor maxBytes must be a positive safe integer.');
  if (!Number.isSafeInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 64) throw new Error('Stream batch processor concurrency must be between 1 and 64.');
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > 10_000) throw new Error('Stream batch processor maxBatches must be between 1 and 10000.');
  if (!options.store.pendingBatchGroup || !options.store.freezeBatchGroup || !options.store.markBatchComplete || !options.store.completeBatchGroup) {
    throw new Error('Stream batch processor store does not support durable frozen manifests.');
  }
  options.onPhase?.({ phase: 'preparing' });
  await options.store.prepare();
  let leaseSession: ActiveProcessorLeaseSession | undefined;
  if (options.lease && options.store.claimLease) {
    const ttlMs = normalizeProcessorLeaseTtlMs(options.lease.ttlMs);
    options.onPhase?.({ phase: 'acquiring-lease' });
    const claim = await options.store.claimLease(options.processor, options.streamName, options.lease.owner, ttlMs, options.lease.fence);
    if (!claim.acquired) {
      options.onPhase?.({
        phase: 'waiting-for-lease',
        waitingOn: {
          reason: 'processor-lease',
          processor: options.processor,
          stream: options.streamName,
          holder: claim.holder,
          fence: claim.fence,
          expiresAt: claim.expiresAt,
        },
      });
      const currentCheckpoint = await options.store.checkpoint(options.processor, options.streamName);
      return {
        processed: 0,
        deadLettered: 0,
        checkpoint: currentCheckpoint,
        exhausted: true,
        leaseAcquired: false,
        leaseHolder: claim.holder,
        leaseFence: claim.fence,
        leaseExpiresAt: claim.expiresAt,
      };
    }
    leaseSession = startActiveProcessorLeaseSession(
      options.store,
      options.processor,
      options.streamName,
      claim.owner,
      claim.fence,
      claim.expiresAt,
      ttlMs,
      options.onLeaseHeartbeat,
    );
  }
  const retryReporter = createRetryPhaseReporter(options.processor, options.streamName, options.onPhase);
  try {
    let checkpoint = await options.store.checkpoint(options.processor, options.streamName);
    let processed = 0;
    let deadLettered = 0;
    for (let index = 0; index < maxBatches; index += 1) {
      leaseSession?.assertActive();
      options.onPhase?.({ phase: 'reading-stream' });
      // typecast: the stream source validates every payload before the
      // provider-neutral store restores this processor's frozen manifest.
      let group = await options.store.pendingBatchGroup(options.processor, options.streamName) as ApplicationFrozenStreamBatchGroup<TPersisted> | undefined;
      let exhausted = false;
      if (!group) {
        const page = await options.source.read(
          checkpoint,
          Math.min(1_000, options.maxItems * options.concurrency),
        );
        if (page.retentionFloor > checkpoint) throw new ApplicationStreamProcessorRetentionGapError(options.processor, options.streamName, checkpoint, page.retentionFloor);
        const frozen = freezeStreamBatchGroup(
          options.processor,
          options.streamName,
          page.items,
          options.maxItems,
          options.maxBytes,
          options.concurrency,
        );
        if (!frozen) {
          checkpoint = page.nextSequence;
          options.onPhase?.({ phase: 'advancing' });
          await options.store.advance(options.processor, options.streamName, checkpoint, leaseSession?.token);
          if (page.exhausted) {
            return leaseSession
              ? {
                  processed,
                  deadLettered,
                  checkpoint,
                  exhausted: true,
                  leaseAcquired: true,
                  leaseOwner: leaseSession.token.owner,
                  leaseFence: leaseSession.token.fence,
                  leaseExpiresAt: leaseSession.expiresAt,
                }
              : { processed, deadLettered, checkpoint, exhausted: true };
          }
          continue;
        }
        exhausted = page.exhausted && frozen.lastSequence === page.nextSequence;
        group = await options.store.freezeBatchGroup(
          options.processor,
          options.streamName,
          frozen as ApplicationFrozenStreamBatchGroup<object>,
          leaseSession?.token,
        ) as ApplicationFrozenStreamBatchGroup<TPersisted>;
      }
      const completed = new Set(group.completedBatchIds);
      const pending = group.batches.filter((batch) => !completed.has(batch.id));
      if (pending.length > 0) options.onPhase?.({ phase: 'processing' });
      const results = await concurrentMap(pending, options.concurrency, async (batch) => {
        leaseSession?.assertActive();
        const result = await processFrozenBatch(options, batch, leaseSession, retryReporter);
        if (result.state !== 'failed') {
          leaseSession?.assertActive();
          await options.store.markBatchComplete?.(
            options.processor,
            options.streamName,
            group.id,
            batch.id,
            leaseSession?.token,
          );
        }
        return { batch, result };
      });
      leaseSession?.assertActive();
      const failed = results.find(({ result }) => result.state === 'failed');
      if (failed?.result.state === 'failed') {
        throw new ApplicationStreamProcessorPausedError(
          options.processor,
          failed.batch.id,
          failed.result.error,
          failed.result.meta,
        );
      }
      processed += results
        .filter(({ result }) => result.state === 'processed')
        .reduce((sum, { batch }) => sum + batch.events.length, 0);
      deadLettered += results
        .filter(({ result }) => result.state === 'deadLettered')
        .reduce((sum, { batch }) => sum + batch.events.length, 0);
      checkpoint = group.lastSequence;
      options.onPhase?.({ phase: 'advancing' });
      await options.store.completeBatchGroup(options.processor, options.streamName, group.id, checkpoint, leaseSession?.token);
      if (exhausted) {
        return leaseSession
          ? {
              processed,
              deadLettered,
              checkpoint,
              exhausted: true,
              leaseAcquired: true,
              leaseOwner: leaseSession.token.owner,
              leaseFence: leaseSession.token.fence,
              leaseExpiresAt: leaseSession.expiresAt,
            }
          : { processed, deadLettered, checkpoint, exhausted: true };
      }
    }
    return leaseSession
      ? {
          processed,
          deadLettered,
          checkpoint,
          exhausted: false,
          leaseAcquired: true,
          leaseOwner: leaseSession.token.owner,
          leaseFence: leaseSession.token.fence,
          leaseExpiresAt: leaseSession.expiresAt,
        }
      : { processed, deadLettered, checkpoint, exhausted: false };
  } finally {
    leaseSession?.stop();
  }
}

function partitionOrderedBatches<TPayload extends object>(
  events: readonly ApplicationStreamEnvelope<TPayload>[],
  maxItems: number,
  maxBytes: number,
  concurrency: number,
): readonly (readonly ApplicationStreamEnvelope<TPayload>[])[] {
  const batches = new Map<string, { events: ApplicationStreamEnvelope<TPayload>[]; bytes: number }>();
  for (const event of events) {
    let batch = batches.get(event.partitionKey);
    if (!batch) {
      if (batches.size >= concurrency) break;
      batch = { events: [], bytes: 0 };
      batches.set(event.partitionKey, batch);
    }
    const eventBytes = Buffer.byteLength(JSON.stringify(event));
    if (
      batch.events.length >= maxItems
      || (batch.events.length > 0 && batch.bytes + eventBytes > maxBytes)
    ) {
      break;
    }
    batch.events.push(event);
    batch.bytes += eventBytes;
  }
  return [...batches.values()].map((batch) => batch.events);
}

function freezeStreamBatchGroup<TPayload extends object>(
  processor: string,
  stream: string,
  events: readonly ApplicationStreamEnvelope<TPayload>[],
  maxItems: number,
  maxBytes: number,
  concurrency: number,
): ApplicationFrozenStreamBatchGroup<TPayload> | undefined {
  const partitions = partitionOrderedBatches(events, maxItems, maxBytes, concurrency);
  const included = partitions.flat();
  const first = included[0];
  const last = included.reduce<ApplicationStreamEnvelope<TPayload> | undefined>(
    (latest, event) => !latest || event.sequence > latest.sequence ? event : latest,
    undefined,
  );
  if (!first || !last) return undefined;
  const batches = partitions.map((partition) => freezeStreamBatch(processor, stream, partition));
  const orderedMembership = [...included].sort(
    (left, right) => left.sequence - right.sequence,
  );
  const identity = createHash('sha256')
    .update(JSON.stringify({
      processor,
      stream,
      membership: orderedMembership.map((event) => [event.id, event.sequence]),
    }))
    .digest('hex');
  return Object.freeze({
    id: `batch-group-${identity}`,
    firstSequence: orderedMembership[0]?.sequence ?? first.sequence,
    lastSequence: last.sequence,
    batches: Object.freeze(batches),
    completedBatchIds: Object.freeze([]),
  });
}

function freezeStreamBatch<TPayload extends object>(
  processor: string,
  stream: string,
  events: readonly ApplicationStreamEnvelope<TPayload>[],
): ApplicationFrozenStreamBatch<TPayload> {
  const first = events[0];
  const last = events[events.length - 1];
  if (!first || !last) throw new Error('Cannot freeze an empty stream batch.');
  const identity = createHash('sha256')
    .update(JSON.stringify({
      processor,
      stream,
      partition: first.partitionKey,
      membership: events.map((event) => [event.id, event.sequence]),
    }))
    .digest('hex');
  return Object.freeze({
    id: `batch-${identity}`,
    partition: first.partitionKey,
    firstSequence: first.sequence,
    lastSequence: last.sequence,
    events: Object.freeze([...events]),
  });
}

async function processFrozenBatch<
  TPersisted extends object,
  TDecoded extends object,
>(
  options: RunApplicationStreamBatchProcessorOptions<TPersisted, TDecoded>,
  frozen: ApplicationFrozenStreamBatch<TPersisted>,
  leaseSession?: ActiveProcessorLeaseSession,
  retryReporter?: ReturnType<typeof createRetryPhaseReporter>,
): Promise<ProcessResult> {
  const poisonEvent = frozen.events.find((event) => event.poison !== undefined);
  if (poisonEvent?.poison) {
    return deadLetterUnrecoverableBatch(options, frozen, {
      code: 'ARCHIMANCY_STREAM_POISON_EVENT',
      message: poisonEvent.poison.message,
    });
  }
  let inputBytes: number;
  let submittedInput: string;
  try {
    const serialized = JSON.stringify(frozen.events);
    if (serialized === undefined) {
      return deadLetterUnrecoverableBatch(options, frozen, {
        code: 'ARCHIMANCY_STREAM_POISON_EVENT',
        message: `Batch ${frozen.id} could not be serialized as JSON.`,
      });
    }
    inputBytes = Buffer.byteLength(serialized, 'utf8');
    if (inputBytes > options.maxInputBytes) {
      return deadLetterUnrecoverableBatch(options, frozen, {
        code: 'ARCHIMANCY_STREAM_PAYLOAD_TOO_LARGE',
        message: `Batch is ${inputBytes} bytes and exceeds the ${options.maxInputBytes}-byte processor limit.`,
        payloadBytes: inputBytes,
        maxPayloadBytes: options.maxInputBytes,
      });
    }
    submittedInput = canonicalJsonV1String(frozen);
  } catch (error) {
    return deadLetterUnrecoverableBatch(options, frozen, {
      code: 'ARCHIMANCY_STREAM_POISON_EVENT',
      message: `Batch ${frozen.id} payload is malformed: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
  let lastError = 'unknown stream batch processor failure';
  let lastMeta: StreamProcessorErrorMetadata | undefined;
  for (let attempt = 1; attempt <= options.retry.maxAttempts; attempt += 1) {
    leaseSession?.assertActive();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
    const onLeaseAbort = () => controller.abort();
    leaseSession?.signal.addEventListener('abort', onLeaseAbort, { once: true });
    try {
      await runApplicationTelemetryBoundary({
        kind: 'processor',
        identity: options.processor,
        execution: `processor:${options.processor}:${frozen.id}`,
        definition: options.processor,
        instance: frozen.id,
        occurrence: frozen.id,
        attempt,
        invocation: attempt > 1 ? 'retry' : options.invocation ?? 'live',
        relationship: 'asynchronous',
        links: frozen.events.flatMap((event) => event.telemetry ? [event.telemetry] : []),
        attributes: {
          'archimancy.stream': options.streamName,
          'archimancy.batch.size': frozen.events.length,
          'archimancy.delivery.lag': streamProcessorDeliveryLagSeconds(
            frozen.events.map((event) => event.recordedAt),
          ),
        },
      }, async () => {
        const values = await Promise.all(frozen.events.map(async (event) => {
          const admission = await options.admit({
            envelope: event,
            attempt,
            signal: controller.signal,
          });
          controller.signal.throwIfAborted();
          return {
            event,
            admission,
            value: await decodeStreamPayload(
              options.decodePayload,
              event.payload,
              streamPayloadDecodeContext(event, controller.signal, admission),
            ),
          };
        }));
        controller.signal.throwIfAborted();
        const batch = Object.freeze({
          id: frozen.id,
          events: Object.freeze(values.map(({ event, admission, value }) => Object.freeze({
            admission,
            id: event.id,
            stream: event.stream,
            sequence: event.sequence,
            recordedAt: event.recordedAt,
            partitionKey: event.partitionKey,
            ...(event.contextDigest ? { contextDigest: event.contextDigest } : {}),
            ...(event.changeScopes ? { changeScopes: event.changeScopes } : {}),
            ...(event.principal ? { principal: event.principal } : {}),
            trustedContext: Object.freeze({ ...(event.trustedContext ?? {}) }),
            value,
          }))),
          ...(frozen.partition ? { partition: frozen.partition } : {}),
          firstSequence: String(frozen.firstSequence),
          lastSequence: String(frozen.lastSequence),
        }) satisfies ApplicationEventBatch<TDecoded>;
        const context: ApplicationStreamBatchContext = {
          batch: {
            id: frozen.id,
            ...(frozen.partition ? { partition: frozen.partition } : {}),
            firstSequence: String(frozen.firstSequence),
            lastSequence: String(frozen.lastSequence),
          },
          schedules: Object.freeze({}),
          workflows: Object.freeze({}),
          tasks: Object.freeze({}),
          idempotencyKey: frozen.id,
          attempt,
          signal: controller.signal,
        };
        streamSubmittedInputs.set(context, submittedInput);
        await options.handle(batch, context);
      });
      recordStreamProcessorDeliveryLag(options.processor, frozen.events.map((event) => event.recordedAt), 'ok');
      retryReporter?.clear(frozen.id);
      return { state: 'processed', eventId: frozen.id };
    } catch (error) {
      if (leaseSession?.signal.aborted) {
        retryReporter?.clear(frozen.id, false);
        throw createStreamProcessorLeaseLostError(options.processor, leaseSession.token.owner, leaseSession.token.fence);
      }
      recordStreamProcessorDeliveryLag(options.processor, frozen.events.map((event) => event.recordedAt), 'error');
      const failure = controller.signal.aborted
        ? {
            detail: `Timed out after ${options.timeoutMs}ms`,
            meta: { errorName: 'TimeoutError', errorCode: 'ARCHIMANCY_STREAM_PROCESSOR_TIMEOUT', cause: error },
          }
        : describeStreamProcessorError(error);
      lastError = failure.detail;
      lastMeta = failure.meta;
      logStreamProcessorAttemptFailure({
        processor: options.processor,
        stream: options.streamName,
        eventId: frozen.id,
        attempt,
        maxAttempts: options.retry.maxAttempts,
        detail: failure.detail,
        meta: failure.meta,
      });
      if (attempt < options.retry.maxAttempts) {
        retryReporter?.markRetrying({
          eventId: frozen.id,
          attempt,
          maxAttempts: options.retry.maxAttempts,
          detail: failure.detail,
        });
      }
    } finally {
      clearTimeout(timeout);
      leaseSession?.signal.removeEventListener('abort', onLeaseAbort);
    }
    if (attempt < options.retry.maxAttempts) await sleep(Math.min(options.retry.maxDelayMs, options.retry.initialDelayMs * options.retry.factor ** (attempt - 1)), leaseSession?.signal);
  }
  retryReporter?.clear(frozen.id, false);
  return terminalBatchFailure(options, frozen, options.retry.maxAttempts, lastError, lastMeta);
}

async function terminalBatchFailure<
  TPersisted extends object,
  TDecoded extends object,
>(
  options: RunApplicationStreamBatchProcessorOptions<TPersisted, TDecoded>,
  frozen: ApplicationFrozenStreamBatch<TPersisted>,
  attempts: number,
  error: string,
  meta?: StreamProcessorErrorMetadata,
): Promise<ProcessResult> {
  if (options.failure === 'pause') return { state: 'failed', eventId: frozen.id, error, ...(meta ? { meta } : {}) };
  await Promise.all(frozen.events.map(async (event) => {
    const diagnostic = buildStreamDeadLetterDiagnostic(options.processor, options.streamName, event, {
      code: 'ARCHIMANCY_STREAM_PROCESSOR_FAILED',
      message: `Batch ${frozen.id}: ${error}`,
    });
    await options.store.deadLetter(
      options.processor,
      options.streamName,
      event,
      attempts,
      formatApplicationStreamDeadLetterError(diagnostic),
    );
    recordStreamProcessorDeadLetterTelemetry(diagnostic);
  }));
  return { state: 'deadLettered', eventId: frozen.id };
}

interface StreamProcessorErrorMetadata {
  readonly errorName?: string;
  readonly errorCode?: string;
  readonly cause?: unknown;
}

type ProcessResult =
  | { readonly state: 'processed'; readonly eventId: string }
  | { readonly state: 'deadLettered'; readonly eventId: string }
  | { readonly state: 'failed'; readonly eventId: string; readonly error: string; readonly meta?: StreamProcessorErrorMetadata };

async function processEnvelope<
  TPersisted extends object,
  TDecoded extends object,
>(
  options: RunApplicationStreamProcessorOptions<TPersisted, TDecoded>,
  envelope: ApplicationStreamEnvelope<TPersisted>,
  leaseSession?: ActiveProcessorLeaseSession,
  retryReporter?: ReturnType<typeof createRetryPhaseReporter>,
): Promise<ProcessResult> {
  if (envelope.poison) {
    return deadLetterUnrecoverableEnvelope(options, envelope, {
      code: 'ARCHIMANCY_STREAM_POISON_EVENT',
      message: envelope.poison.message,
    });
  }
  let bytes: number;
  let submittedInput: string;
  try {
    if (!envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)) {
      return deadLetterUnrecoverableEnvelope(options, envelope, {
        code: 'ARCHIMANCY_STREAM_POISON_EVENT',
        message: `Event ${envelope.id} payload must be a JSON object.`,
      });
    }
    const serialized = JSON.stringify(envelope.payload);
    if (serialized === undefined) {
      return deadLetterUnrecoverableEnvelope(options, envelope, {
        code: 'ARCHIMANCY_STREAM_POISON_EVENT',
        message: `Event ${envelope.id} payload could not be serialized as JSON.`,
      });
    }
    bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes > options.maxInputBytes) {
      return deadLetterUnrecoverableEnvelope(options, envelope, {
        code: 'ARCHIMANCY_STREAM_PAYLOAD_TOO_LARGE',
        message: `Payload is ${bytes} bytes and exceeds the ${options.maxInputBytes}-byte processor limit.`,
        payloadBytes: bytes,
        maxPayloadBytes: options.maxInputBytes,
      });
    }
    submittedInput = canonicalJsonV1String(envelope.payload);
  } catch (error) {
    return deadLetterUnrecoverableEnvelope(options, envelope, {
      code: 'ARCHIMANCY_STREAM_POISON_EVENT',
      message: `Event ${envelope.id} payload is malformed: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
  let lastError = 'unknown stream processor failure';
  let lastMeta: StreamProcessorErrorMetadata | undefined;
  for (let attempt = 1; attempt <= options.retry.maxAttempts; attempt += 1) {
    leaseSession?.assertActive();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
    const onLeaseAbort = () => controller.abort();
    leaseSession?.signal.addEventListener('abort', onLeaseAbort, { once: true });
    try {
      await runApplicationTelemetryBoundary({
        kind: 'processor',
        identity: options.processor,
        execution: `processor:${options.processor}:${envelope.id}`,
        definition: options.processor,
        instance: envelope.id,
        occurrence: envelope.id,
        attempt,
        invocation: attempt > 1 ? 'retry' : options.invocation ?? 'live',
        relationship: 'asynchronous',
        links: envelope.telemetry ? [envelope.telemetry] : [],
        attributes: {
          'archimancy.stream': options.streamName,
          'archimancy.delivery.lag': streamProcessorDeliveryLagSeconds([
            envelope.recordedAt,
          ]),
        },
      }, async () => {
        const admission = await options.admit({
          envelope,
          attempt,
          signal: controller.signal,
        });
        controller.signal.throwIfAborted();
        const context: ApplicationStreamProcessContext = {
          admission,
          event: {
            id: envelope.id,
            stream: envelope.stream,
            sequence: envelope.sequence,
            recordedAt: envelope.recordedAt,
            partitionKey: envelope.partitionKey,
            ...(envelope.contextDigest ? { contextDigest: envelope.contextDigest } : {}),
            ...(envelope.changeScopes ? { changeScopes: envelope.changeScopes } : {}),
          },
          ...(envelope.principal ? { principal: envelope.principal } : {}),
          trustedContext: envelope.trustedContext ?? {},
          schedules: Object.freeze({}),
          workflows: Object.freeze({}),
          tasks: Object.freeze({}),
          idempotencyKey: envelope.id,
          attempt,
          signal: controller.signal,
          async admitDestinationScope() {
            throw Object.assign(
              new Error('Destination scope admission requires compiler-managed service authority and workflow dispatch.'),
              { code: 'ARCHIMANCY_DESTINATION_ADMISSION_UNAVAILABLE' },
            );
          },
        };
        streamSubmittedInputs.set(context, submittedInput);
        const payload = await decodeStreamPayload(
          options.decodePayload,
          envelope.payload,
          streamPayloadDecodeContext(envelope, controller.signal, admission),
        );
        controller.signal.throwIfAborted();
        await options.handle(payload, context);
      });
      recordStreamProcessorDeliveryLag(options.processor, [envelope.recordedAt], 'ok');
      retryReporter?.clear(envelope.id);
      return { state: 'processed', eventId: envelope.id };
    } catch (error) {
      if (leaseSession?.signal.aborted) {
        retryReporter?.clear(envelope.id, false);
        throw createStreamProcessorLeaseLostError(options.processor, leaseSession.token.owner, leaseSession.token.fence);
      }
      recordStreamProcessorDeliveryLag(options.processor, [envelope.recordedAt], 'error');
      const failure = controller.signal.aborted
        ? {
            detail: `Timed out after ${options.timeoutMs}ms`,
            meta: { errorName: 'TimeoutError', errorCode: 'ARCHIMANCY_STREAM_PROCESSOR_TIMEOUT', cause: error },
          }
        : describeStreamProcessorError(error);
      lastError = failure.detail;
      lastMeta = failure.meta;
      logStreamProcessorAttemptFailure({
        processor: options.processor,
        stream: options.streamName,
        eventId: envelope.id,
        attempt,
        maxAttempts: options.retry.maxAttempts,
        detail: failure.detail,
        meta: failure.meta,
      });
      if (attempt < options.retry.maxAttempts) {
        retryReporter?.markRetrying({
          eventId: envelope.id,
          attempt,
          maxAttempts: options.retry.maxAttempts,
          detail: failure.detail,
        });
      }
    } finally {
      clearTimeout(timeout);
      leaseSession?.signal.removeEventListener('abort', onLeaseAbort);
    }
    if (attempt < options.retry.maxAttempts) await sleep(Math.min(options.retry.maxDelayMs, options.retry.initialDelayMs * options.retry.factor ** (attempt - 1)), leaseSession?.signal);
  }
  retryReporter?.clear(envelope.id, false);
  return terminalFailure(options, envelope, options.retry.maxAttempts, lastError, lastMeta);
}

const maxStreamProcessorDiagnosticMessageChars = 240;

/**
 * Preserves the public-safe durable rejection envelope in dead-letter evidence
 * and pause diagnostics while redacting credentials/tokens and capping message
 * length so operators can diagnose real failures without leaking secrets.
 */
function describeStreamProcessorError(error: unknown): {
  readonly detail: string;
  readonly meta?: StreamProcessorErrorMetadata;
} {
  if (!error || typeof error !== 'object') {
    return {
      detail: 'Processor attempt failed (UnknownError).',
      meta: { errorName: 'UnknownError', ...(error !== undefined ? { cause: error } : {}) },
    };
  }
  const errorName = streamProcessorErrorType(error);
  const rawCode = Reflect.get(error, 'code');
  const errorCode = boundedProcessorErrorCode(rawCode);
  const meta: StreamProcessorErrorMetadata = {
    errorName,
    ...(errorCode ? { errorCode } : {}),
    cause: error,
  };
  if (
    typeof rawCode === 'string'
    && (rawCode.startsWith('ADMISSION_') || rawCode.startsWith('ARCHIMANCY_PROCESSOR_'))
  ) {
    return {
      detail: `Admission rejected: ${applicationAdmissionRejectionCodeV1(error)}`,
      meta,
    };
  }
  const rejection = Reflect.get(error, 'rejection');
  if (rawCode === 'archimancy-command-rejected' && rejection && typeof rejection === 'object') {
    const name = Reflect.get(rejection, 'name');
    if (typeof name !== 'string') {
      return {
        detail: 'Processor attempt failed (DurableCommandRejectedError).',
        meta: { errorName: 'DurableCommandRejectedError', errorCode: rawCode, cause: error },
      };
    }
    const rejectionName = boundedProcessorErrorType(name);
    return {
      detail: `Model operation rejected (${rejectionName}).`,
      meta: { errorName: rejectionName, errorCode: rawCode, cause: error },
    };
  }
  const status = boundedProcessorHttpStatus(Reflect.get(error, 'status') ?? Reflect.get(error, 'statusCode'));
  const causeSummary = streamProcessorCauseSummary(Reflect.get(error, 'cause'));
  const headerParts = [
    errorName,
    ...(errorCode ? [`code=${errorCode}`] : []),
    ...(status !== undefined ? [`status=${status}`] : []),
    ...(causeSummary ? [`cause=${causeSummary}`] : []),
  ];
  const rawMessage = error instanceof Error
    ? error.message
    : typeof Reflect.get(error, 'message') === 'string'
      ? String(Reflect.get(error, 'message'))
      : '';
  const sanitizedMessage = sanitizeStreamProcessorErrorMessage(rawMessage);
  const detail = sanitizedMessage
    ? `Processor attempt failed (${headerParts.join('; ')}): ${sanitizedMessage}`
    : `Processor attempt failed (${headerParts.join('; ')}).`;
  return { detail, meta };
}

function logStreamProcessorAttemptFailure(options: {
  readonly processor: string;
  readonly stream: string;
  readonly eventId: string;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly detail: string;
  readonly meta?: StreamProcessorErrorMetadata | undefined;
}): void {
  console.error(JSON.stringify({
    event: 'archimancy-stream-processor-attempt-failed',
    processor: options.processor,
    stream: options.stream,
    eventId: options.eventId,
    attempt: options.attempt,
    maxAttempts: options.maxAttempts,
    ...(options.meta?.errorName ? { errorName: options.meta.errorName } : {}),
    ...(options.meta?.errorCode ? { errorCode: options.meta.errorCode } : {}),
    detail: options.detail,
  }));
}

function boundedProcessorErrorCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/u.test(value)
    ? value
    : undefined;
}

function boundedProcessorHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined;
}

function streamProcessorCauseSummary(cause: unknown): string | undefined {
  if (!cause || typeof cause !== 'object') return undefined;
  const causeName = streamProcessorErrorType(cause);
  const causeCode = boundedProcessorErrorCode(Reflect.get(cause, 'code'));
  return causeCode ? `${causeName}:${causeCode}` : causeName;
}

function sanitizeStreamProcessorErrorMessage(raw: string): string | undefined {
  const collapsed = Array.from(raw, (ch) => (ch.charCodeAt(0) < 0x20 ? ' ' : ch))
    .join('')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!collapsed) return undefined;
  let sanitized = collapsed
    // Redact HTTP Authorization scheme tokens (Bearer, Basic, etc.).
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/giu, '$1 [REDACTED]')
    // Redact URI userinfo credentials (`scheme://user:pass@host`).
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^:@/\s]+:[^@/\s]+@/giu, '$1[REDACTED]@')
    // Redact compact JWTs.
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu, '[REDACTED]')
    // Redact key=value / key: value pairs for secret/credential fields.
    .replace(
      /\b([A-Za-z0-9_.-]*(?:token|secret|password|passwd|credential|api[_-]?key|authorization|cookie|private[_-]?key)[A-Za-z0-9_.-]*)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/giu,
      '$1$2[REDACTED]',
    )
    // Redact standalone opaque tokens whose identifier names a credential/secret.
    .replace(
      /\b[A-Za-z0-9_.-]*(?:credential|password|passwd|secret|private[-_]?key|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token)[A-Za-z0-9_.-]*\b/giu,
      '[REDACTED]',
    )
    // Redact long high-entropy hex/alphanumeric secrets (40+ chars containing digits).
    .replace(/\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{40,}=*\b/gu, '[REDACTED]')
    .replace(/\b[0-9a-f]{40,}\b/giu, '[REDACTED]')
    .trim();
  // If nothing informative remains beyond redaction placeholders, omit the message entirely.
  const informative = sanitized.replace(/\[REDACTED\]/gu, '').replace(/[\s:;,._-]+/gu, '');
  if (!informative) return undefined;
  if (sanitized.length > maxStreamProcessorDiagnosticMessageChars) {
    sanitized = `${sanitized.slice(0, maxStreamProcessorDiagnosticMessageChars - 3)}...`;
  }
  return sanitized;
}

function streamProcessorErrorType(error: object): string {
  const name = error instanceof Error ? error.name : Reflect.get(error, 'name');
  return boundedProcessorErrorType(name);
}

function boundedProcessorErrorType(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value)
    ? value
    : 'UnknownError';
}

function streamProcessorDeliveryLagSeconds(recordedAt: readonly string[]): number {
  const issuedAt = recordedAt
    .map((value) => Date.parse(value))
    .filter((value) => Number.isFinite(value));
  if (issuedAt.length === 0) return 0;
  return Math.max(0, Date.now() - Math.min(...issuedAt)) / 1_000;
}

function recordStreamProcessorDeliveryLag(
  processor: string,
  recordedAt: readonly string[],
  result: 'error' | 'ok',
): void {
  try {
    recordApplicationTelemetry(
      'archimancy.delivery.lag',
      streamProcessorDeliveryLagSeconds(recordedAt),
      {
        'archimancy.boundary.kind': 'processor',
        'archimancy.operation': processor,
        'archimancy.result': result,
      },
    );
  } catch {
    // Telemetry cannot alter processor acknowledgement or retry behavior.
  }
}

function streamPayloadDecodeContext<TPayload extends object>(
  envelope: ApplicationStreamEnvelope<TPayload>,
  signal: AbortSignal,
  admission: ApplicationAdmissionInvocationContextV1,
): Parameters<ApplicationStreamPayloadDecoder<TPayload, object>>[1] {
  return {
    admission,
    event: {
      id: envelope.id,
      stream: envelope.stream,
      sequence: envelope.sequence,
      recordedAt: envelope.recordedAt,
      partitionKey: envelope.partitionKey,
      ...(envelope.contextDigest ? { contextDigest: envelope.contextDigest } : {}),
      ...(envelope.changeScopes ? { changeScopes: envelope.changeScopes } : {}),
    },
    ...(envelope.principal ? { principal: envelope.principal } : {}),
    trustedContext: envelope.trustedContext ?? {},
    signal,
  };
}

async function decodeStreamPayload<
  TPersisted extends object,
  TDecoded extends object,
>(
  decoder: ApplicationStreamPayloadDecoder<TPersisted, TDecoded> | undefined,
  payload: TPersisted,
  context: Parameters<
    ApplicationStreamPayloadDecoder<TPersisted, TDecoded>
  >[1],
): Promise<TDecoded> {
  if (decoder) return await decoder(payload, context);
  // typecast: when no decoder is supplied the public options default TDecoded
  // to TPersisted. Callers selecting a distinct decoded type must provide the
  // decoder that establishes that boundary.
  return payload as unknown as TDecoded;
}

function sanitizeDeadLetterEnvelope<TPersisted extends object>(
  envelope: ApplicationStreamEnvelope<TPersisted>,
  code: string,
): ApplicationStreamEnvelope<object> {
  try {
    const serialized = JSON.stringify(envelope.payload);
    if (serialized !== undefined && envelope.payload && typeof envelope.payload === 'object') {
      return envelope;
    }
  } catch {
    // Fall through to inert marker payload when raw value cannot be JSON-serialized.
  }
  return {
    ...envelope,
    payload: { _poison: true, code },
  };
}

function recordStreamProcessorDeadLetterTelemetry(
  diagnostic: ApplicationStreamDeadLetterDiagnostic,
): void {
  try {
    countApplicationTelemetry('archimancy.stream_processor.dead_letter', 1, {
      'archimancy.boundary.kind': 'processor',
      'archimancy.operation': diagnostic.processorName,
      'archimancy.stream': `${diagnostic.contractName}.${diagnostic.contractVersion}`,
      'error.type': diagnostic.code,
    });
    logApplicationTelemetry('warn', 'archimancy.stream-processor.dead-lettered', { ...diagnostic });
  } catch {
    // Telemetry cannot alter dead-letter persistence or checkpoint advancement.
  }
  console.warn(JSON.stringify({ event: 'archimancy-stream-processor-dead-lettered', ...diagnostic }));
}

function buildStreamDeadLetterDiagnostic(
  processorName: string,
  streamName: string,
  envelope: ApplicationStreamEnvelope,
  detail: {
    readonly code: ApplicationStreamDeadLetterDiagnostic['code'];
    readonly message: string;
    readonly payloadBytes?: number;
    readonly maxPayloadBytes?: number;
  },
): ApplicationStreamDeadLetterDiagnostic {
  const fallback = splitStreamContractNameAndVersion(streamName);
  const contractName = envelope.stream?.name || fallback.contractName;
  const contractVersion = envelope.stream?.version || fallback.contractVersion;
  return {
    code: detail.code,
    message: detail.message,
    processorName,
    contractName,
    contractVersion,
    eventId: envelope.id,
    sequence: envelope.sequence,
    ...(detail.payloadBytes !== undefined ? { payloadBytes: detail.payloadBytes } : {}),
    ...(detail.maxPayloadBytes !== undefined ? { maxPayloadBytes: detail.maxPayloadBytes } : {}),
  };
}

/**
 * Unrecoverable poison or oversized events are always dead-lettered (even when
 * `failure` is `'pause'`) so they never permanently stall downstream healthy
 * events; they remain inspectable and replayable via Operations.
 */
async function deadLetterUnrecoverableEnvelope<
  TPersisted extends object,
  TDecoded extends object,
>(
  options: RunApplicationStreamProcessorOptions<TPersisted, TDecoded>,
  envelope: ApplicationStreamEnvelope<TPersisted>,
  detail: {
    readonly code: 'ARCHIMANCY_STREAM_PAYLOAD_TOO_LARGE' | 'ARCHIMANCY_STREAM_POISON_EVENT';
    readonly message: string;
    readonly payloadBytes?: number;
    readonly maxPayloadBytes?: number;
  },
): Promise<ProcessResult> {
  const diagnostic = buildStreamDeadLetterDiagnostic(options.processor, options.streamName, envelope, detail);
  const safeEnvelope = sanitizeDeadLetterEnvelope(envelope, diagnostic.code);
  await options.store.deadLetter(
    options.processor,
    options.streamName,
    safeEnvelope,
    0,
    formatApplicationStreamDeadLetterError(diagnostic),
  );
  recordStreamProcessorDeadLetterTelemetry(diagnostic);
  return { state: 'deadLettered', eventId: envelope.id };
}

async function deadLetterUnrecoverableBatch<
  TPersisted extends object,
  TDecoded extends object,
>(
  options: RunApplicationStreamBatchProcessorOptions<TPersisted, TDecoded>,
  frozen: ApplicationFrozenStreamBatch<TPersisted>,
  detail: {
    readonly code: 'ARCHIMANCY_STREAM_PAYLOAD_TOO_LARGE' | 'ARCHIMANCY_STREAM_POISON_EVENT';
    readonly message: string;
    readonly payloadBytes?: number;
    readonly maxPayloadBytes?: number;
  },
): Promise<ProcessResult> {
  await Promise.all(frozen.events.map(async (event) => {
    const diagnostic = buildStreamDeadLetterDiagnostic(options.processor, options.streamName, event, {
      ...detail,
      message: `Batch ${frozen.id}: ${detail.message}`,
    });
    const safeEnvelope = sanitizeDeadLetterEnvelope(event, diagnostic.code);
    await options.store.deadLetter(
      options.processor,
      options.streamName,
      safeEnvelope,
      0,
      formatApplicationStreamDeadLetterError(diagnostic),
    );
    recordStreamProcessorDeadLetterTelemetry(diagnostic);
  }));
  return { state: 'deadLettered', eventId: frozen.id };
}

async function terminalFailure<
  TPersisted extends object,
  TDecoded extends object,
>(
  options: RunApplicationStreamProcessorOptions<TPersisted, TDecoded>,
  envelope: ApplicationStreamEnvelope<TPersisted>,
  attempts: number,
  error: string,
  meta?: StreamProcessorErrorMetadata,
): Promise<ProcessResult> {
  if (options.failure === 'pause') return { state: 'failed', eventId: envelope.id, error, ...(meta ? { meta } : {}) };
  const diagnostic = buildStreamDeadLetterDiagnostic(options.processor, options.streamName, envelope, {
    code: 'ARCHIMANCY_STREAM_PROCESSOR_FAILED',
    message: error,
  });
  await options.store.deadLetter(
    options.processor,
    options.streamName,
    envelope,
    attempts,
    formatApplicationStreamDeadLetterError(diagnostic),
  );
  recordStreamProcessorDeadLetterTelemetry(diagnostic);
  return { state: 'deadLettered', eventId: envelope.id };
}

async function concurrentMap<TInput, TOutput>(items: readonly TInput[], concurrency: number, map: (item: TInput) => Promise<TOutput>): Promise<readonly TOutput[]> {
  const results = new Array<TOutput>(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item !== undefined) results[index] = await map(item);
    }
  }));
  return results;
}

/**
 * Preserves the stream partition contract without giving up bounded
 * concurrency. Events from one partition are always handled in source order;
 * independent partitions may execute in parallel. A paused partition never
 * executes later events from the same page after its first failure.
 */
async function processPartitionedEnvelopes<TPayload extends object>(
  items: readonly ApplicationStreamEnvelope<TPayload>[],
  concurrency: number,
  process: (item: ApplicationStreamEnvelope<TPayload>) => Promise<ProcessResult>,
  abortSignal?: AbortSignal,
): Promise<readonly ProcessResult[]> {
  const partitions = new Map<
    string,
    Array<{
      readonly index: number;
      readonly envelope: ApplicationStreamEnvelope<TPayload>;
    }>
  >();
  for (const [index, envelope] of items.entries()) {
    const partition = partitions.get(envelope.partitionKey) ?? [];
    partition.push({ index, envelope });
    partitions.set(envelope.partitionKey, partition);
  }
  const results = new Array<ProcessResult>(items.length);
  await concurrentMap(
    [...partitions.values()],
    concurrency,
    async (partition) => {
      let blocked: Extract<ProcessResult, { readonly state: 'failed' }> | undefined;
      for (const item of partition) {
        if (abortSignal?.aborted) break;
        if (blocked) {
          results[item.index] = blocked;
          continue;
        }
        const result = await process(item.envelope);
        results[item.index] = result;
        if (result.state === 'failed') blocked = result;
      }
    },
  );
  return results;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timeout = setTimeout(done, ms);
    const onAbort = () => done();
    function done() {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class ApplicationStreamProcessorRetentionGapError extends Error {
  readonly code = 'ARCHIMANCY_STREAM_PROCESSOR_RETENTION_GAP';
  constructor(readonly processor: string, readonly stream: string, readonly checkpoint: number, readonly retentionFloor: number) {
    super(`Stream processor ${processor} checkpoint ${checkpoint} is behind retained stream ${stream} floor ${retentionFloor}. Rebuild from authority or increase retention.`);
    this.name = 'ApplicationStreamProcessorRetentionGapError';
  }
}

export class ApplicationStreamProcessorPausedError extends Error {
  readonly code = 'ARCHIMANCY_STREAM_PROCESSOR_PAUSED';
  readonly errorName?: string;
  readonly errorCode?: string;
  constructor(
    readonly processor: string,
    readonly eventId: string,
    readonly detail: string,
    options?: { readonly cause?: unknown; readonly errorName?: string; readonly errorCode?: string },
  ) {
    super(
      `Stream processor ${processor} paused at event ${eventId}: ${detail}`,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = 'ApplicationStreamProcessorPausedError';
    if (options?.errorName) this.errorName = options.errorName;
    if (options?.errorCode) this.errorCode = options.errorCode;
  }
}
