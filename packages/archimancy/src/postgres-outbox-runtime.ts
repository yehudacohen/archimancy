// typecast-file-boundary: PostgreSQL driver rows are structurally checked before being restored to durable outbox protocol records.
import { commandIntentKey } from './command-intent-admission.js';
import type { ApplicationMessageEnvelope } from './dsl.js';
import { refuseCommandOutboxRow, refuseEventOutboxRow } from './outbox-refusal.js';
import { type ApplicationEventLogRefusal, ApplicationEventLogRefusalError, applicationEventLogRefusal, isApplicationEventLogRefusal } from './event-log-refusal.js';
import type { ApplicationEventLogPublisher, ApplicationMessageChannel, EventLogPublishAcknowledgement } from './event-log-runtime.js';
import { canonicalApplicationMessageDigest } from './event-log-runtime.js';
import { applicationCommandBookkeepingPartitionsAhead, applicationCommandBookkeepingRetention, type ApplicationCommandBookkeepingRetention, applicationEventOutboxEnvelopeSql, applicationEventOutboxPayloadSql, applicationEventOutboxSourceSql } from '@archimancy/operations';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';

export interface EventOutboxRelayOptions {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  readonly eventLog: Pick<ApplicationEventLogPublisher, 'publish' | 'publishBatch'>;
  readonly limit?: number;
  /** Maximum distinct partition queues published concurrently (defaults to `8`; strict FIFO is preserved within each partition). */
  readonly maxConcurrentPartitions?: number;
  readonly onPublishAcknowledged?: (acknowledgement: EventLogPublishAcknowledgement) => void | Promise<void>;
  /** Invoked after each flushed acknowledgement chunk so long drains can record forward progress. */
  readonly onProgress?: (progress: { readonly flushed: number; readonly published: number }) => void | Promise<void>;
  /** Optional cancellation signal checked between rows so graceful shutdown finishes without waiting for a full batch. */
  readonly signal?: AbortSignal;
}

export interface EventOutboxRelayResult {
  readonly selected: number;
  readonly published: number;
  readonly duplicates: number;
  readonly messageIds: readonly string[];
  /**
   * Milliseconds until the earliest future-dated unpublished command outbox row
   * becomes due (when draining `archimancy_command_outbox` with fewer than
   * `limit` due rows), allowing relay loops to wake promptly instead of waiting
   * out idle backoff.
   */
  readonly nextDueInMs?: number;
  /**
   * Messages the event log refused permanently; each row now records its refusal and is not relayed again. A
   * refused command's caller reads the refusal; a refused event waits for an operator to replay or dismiss it.
   */
  readonly refused?: readonly { readonly messageId: string; readonly code: string }[];
}

interface EventOutboxRow {
  readonly id: string;
  readonly partition_key: string;
  readonly envelope: unknown;
  readonly missing_stream_row?: boolean;
}

export interface PostgresEventOutboxCausationRequest {
  readonly outboxId: string;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly contract: { readonly name: string; readonly version: string };
  readonly modelRevision: string;
}

/** PostgreSQL commit/outbox source evidence, not broker delivery authority. */
export interface PostgresEventOutboxCausation {
  readonly apiVersion: 'archimancy.postgresEventOutboxCausation/v1alpha1';
  readonly outboxId: string;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly contract: PostgresEventOutboxCausationRequest['contract'];
  readonly partitionKey: string;
  readonly modelRevision: string;
  readonly envelopeDigest: string;
  readonly payloadDigest: string;
  readonly published: true;
}

/**
 * Read one committed outbox row through its durable command inbox/result.
 * Row ID or broker message ID alone cannot establish command causation.
 */
export async function observePostgresEventOutboxCausation(
  databaseUrl: string,
  request: PostgresEventOutboxCausationRequest,
): Promise<PostgresEventOutboxCausation> {
  if (!request?.outboxId?.trim() || !request.commandId?.trim() || !request.idempotencyKey?.trim()
    || !request.contract?.name?.trim() || !request.contract.version?.trim() || !request.modelRevision?.trim()) {
    throw new Error('PostgreSQL outbox causation requires exact command, idempotency, outbox, contract and revision identities.');
  }
  const sql = await createApplicationPostgresSql(databaseUrl);
  try {
    const rows = await sql.unsafe(`SELECT outbox.id, ${applicationEventOutboxEnvelopeSql} AS envelope, ${applicationEventOutboxPayloadSql} AS payload,
  outbox.contract_name, outbox.contract_version, outbox.partition_key,
  outbox.published_at, inbox.message_id, inbox.idempotency_key, result.model_revision
FROM ${applicationEventOutboxSourceSql}
JOIN archimancy_command_inbox inbox ON inbox.scope = outbox.scope
JOIN archimancy_command_results result ON result.scope = inbox.scope
WHERE outbox.id = $1 AND inbox.message_id = $2 AND inbox.idempotency_key = $3`,
      [request.outboxId, request.commandId, request.idempotencyKey]);
    const row = rows[0];
    if (rows.length !== 1 || !row) throw new Error('PostgreSQL outbox has no unique committed command-causal row.');
    const envelope = jsonRecord(row.envelope);
    const payload = jsonRecord(row.payload);
    const contract = envelope && jsonRecord(envelope.contract);
    const revision = envelope && jsonRecord(envelope.stateRevision);
    if (row.id !== request.outboxId || row.message_id !== request.commandId
      || row.idempotency_key !== request.idempotencyKey || row.published_at == null
      || row.contract_name !== request.contract.name || row.contract_version !== request.contract.version
      || row.model_revision !== request.modelRevision || typeof row.partition_key !== 'string'
      || !row.partition_key.trim() || !envelope || !payload || !contract
      || envelope.id !== row.id || envelope.causationId !== request.commandId
      || contract.name !== row.contract_name || contract.version !== row.contract_version
      || envelope.partitionKey !== row.partition_key
      || !revision || revision.authority !== 'model' || revision.revision !== request.modelRevision
      || !revision.model || !revision.target
      || canonicalApplicationMessageDigest(envelope.payload) !== canonicalApplicationMessageDigest(payload)) {
      throw new Error('PostgreSQL outbox row does not prove exact committed command/event/payload causation.');
    }
    return Object.freeze({
      apiVersion: 'archimancy.postgresEventOutboxCausation/v1alpha1',
      outboxId: row.id as string, commandId: row.message_id as string,
      idempotencyKey: row.idempotency_key as string,
      contract: Object.freeze({ name: row.contract_name as string, version: row.contract_version as string }),
      partitionKey: row.partition_key, modelRevision: row.model_revision as string,
      envelopeDigest: canonicalApplicationMessageDigest(envelope),
      payloadDigest: canonicalApplicationMessageDigest(payload), published: true,
    });
  } finally { await sql.end({ timeout: 1 }); }
}

export interface CommandBookkeepingMaintenanceOptions {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  /** Bindings whose older admissions may still lack an intent key; each run backfills one bounded batch. */
  readonly bindingIds?: readonly string[];
  readonly retention?: Partial<ApplicationCommandBookkeepingRetention>;
  /** Prepare partitions without dropping any (a first run, or a read-only check). */
  readonly purge?: boolean;
  /** When true, archivable bookkeeping partitions must have a receipt in `archimancy_bookkeeping_archive_receipts` before being dropped. */
  readonly requireArchive?: boolean;
  readonly batchSize?: number;
  /** Daily partitions prepared ahead of today, 0 to 31; 7 by default. */
  readonly daysAhead?: number;
  readonly now?: string;
  readonly signal?: AbortSignal;
  readonly onProgress?: () => void | Promise<void>;
}

export interface CommandBookkeepingMaintenanceResult {
  readonly skipped?: true;
  /** Daily partitions prepared ahead of time. */
  readonly created: number;
  /** Partitions dropped after their retention window. */
  readonly dropped: readonly string[];
  /** Outbox partitions past their window that still hold unpublished rows. */
  readonly retainedUnpublished: readonly string[];
  /** Archivable partitions past their window waiting for a durable cold-archive receipt before drop. */
  readonly retainedUnarchived?: readonly string[];
  /** Rows purged from DEFAULT partitions in bounded batches. */
  readonly defaultPurged: number;
  readonly admissionsBackfilled?: number;
}

export interface ModelChangesCompactionOptions {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  /**
   * Exclusive upper bound of `commit_position` already acknowledged by every
   * active cursor (search projections, stream readers, live queries). Rows at
   * or above this position are never deleted.
   */
  readonly safeBeforeCommitPosition: number;
  /** Minimum age in seconds before an acknowledged change row is eligible for compaction. */
  readonly retentionSeconds: number;
  readonly batchSize?: number;
  readonly now?: string;
  /**
   * Compiled application's declared stream processor names. When provided,
   * stale expired-lease checkpoints in `archimancy_stream_processor_checkpoints`
   * for undeclared (retired) processors are pruned and never pin compaction.
   */
  readonly declaredProcessors?: readonly string[];
  /**
   * Grace period in seconds before an undeclared processor's expired checkpoint
   * row may be pruned (default 3600s = 1h).
   */
  readonly retiredCheckpointGraceSeconds?: number;
  /**
   * When true, clamps `safeBeforeCommitPosition` against active declared rows in
   * `archimancy_stream_processor_checkpoints` while ignoring undeclared retired
   * processors (even if pinned at `sequence = 0`).
   */
  readonly respectActiveCheckpoints?: boolean;
}

export interface ModelChangesCompactionResult {
  readonly deleted: number;
  readonly prunedCheckpoints?: number;
}

export interface PostgresOutboxLag {
  /** Events the relay still has to deliver. */
  readonly pendingEvents: number;
  readonly pendingCommands: number;
  readonly oldestPendingSeconds: number;
  /** Events the event log refused permanently, waiting for an operator to replay or dismiss them. */
  readonly refusedEvents: number;
  /** Events held behind a refused event of their partition until it is replayed and delivered, or dismissed. */
  readonly heldEvents: number;
}

async function resolveOutboxSql(options: {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
}): Promise<{ readonly sql: ApplicationPostgresSql; readonly ownsClient: boolean }> {
  if (options.sql) return { sql: options.sql, ownsClient: false };
  if (!options.databaseUrl) {
    throw new Error('archimancy-postgres-outbox-connection-missing: Either sql or databaseUrl is required.');
  }
  return { sql: await createApplicationPostgresSql(options.databaseUrl), ownsClient: true };
}

export interface PostgresModelHistoryOptions {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  readonly model: string;
  readonly targetKey: string;
  /** Entries after this one (an entry's `id`) in recorded order; from the oldest retained entry by default. */
  readonly after?: { readonly recordedAt: string; readonly id: string };
  /** 1 to 1,000; 100 by default. */
  readonly limit?: number;
}

/**
 * One audited model change. An insert carries the created object in `after`, a
 * delete the removed object in `before`, and an update only the changed spec
 * and status fields, with their previous values in `before` and their new ones
 * in `after` (null where a field was absent). A `snapshot` is an entry recorded
 * before history kept only changes: `before` and `after` are whole objects.
 */
export interface PostgresModelHistoryEntry {
  readonly id: string;
  readonly scope: string;
  readonly model: string;
  readonly targetKey: string;
  readonly change: 'insert' | 'update' | 'delete' | 'snapshot';
  readonly revision: string;
  readonly recordedAt: string;
  readonly before?: Readonly<Record<string, unknown>>;
  readonly after?: Readonly<Record<string, unknown>>;
}

/** Reads the retained audit history of one model object, oldest first. */
export async function readPostgresModelHistory(options: PostgresModelHistoryOptions): Promise<readonly PostgresModelHistoryEntry[]> {
  if (!options.model?.trim() || !options.targetKey?.trim()) throw new Error('archimancy-model-history-target-missing: model and targetKey are required.');
  const limit = Math.min(1_000, positiveInteger(options.limit ?? 100, 'limit'));
  const { sql, ownsClient } = await resolveOutboxSql(options);
  try {
    const rows = await sql.unsafe(`SELECT id, scope, model, target_key, change, before_state, after_state, model_revision, recorded_at
FROM archimancy_model_history
WHERE model = $1 AND target_key = $2 AND ($3::timestamptz IS NULL OR (recorded_at, id) > ($3::timestamptz, $4::text))
ORDER BY recorded_at, id LIMIT $5`, [options.model, options.targetKey, options.after?.recordedAt ?? null, options.after?.id ?? '', limit]);
    return rows.map((row) => {
      const change = row.change === 'insert' || row.change === 'update' || row.change === 'delete' ? row.change : 'snapshot';
      const before = jsonRecord(row.before_state);
      const after = jsonRecord(row.after_state);
      const recordedAt = row.recorded_at instanceof Date ? row.recorded_at.toISOString() : new Date(String(row.recorded_at)).toISOString();
      return Object.freeze({
        id: String(row.id), scope: String(row.scope), model: String(row.model), targetKey: String(row.target_key),
        change, revision: String(row.model_revision), recordedAt,
        ...(before ? { before } : {}),
        ...(after ? { after } : {}),
      });
    });
  } finally {
    if (ownsClient) await sql.end({ timeout: 1 });
  }
}

export async function relayPostgresEventOutbox(options: EventOutboxRelayOptions): Promise<EventOutboxRelayResult> {
  return relayPostgresOutbox(options, 'archimancy_event_outbox', 'events');
}

export async function relayPostgresCommandOutbox(options: EventOutboxRelayOptions): Promise<EventOutboxRelayResult> {
  return relayPostgresOutbox(options, 'archimancy_command_outbox', 'commands');
}

const OUTBOX_PUBLISH_FLUSH_BATCH_SIZE = 25;
const partialPublishAcknowledgementsSymbol = Symbol.for('archimancy.eventLog.partialAcknowledgements');
const DEFAULT_OUTBOX_MAX_CONCURRENT_PARTITIONS = 8;
const MAX_OUTBOX_CONCURRENT_PARTITIONS = 64;

function yieldOutboxEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

function parseNextDueInMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.round(raw));
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
  }
  return undefined;
}

async function relayPostgresOutbox(options: EventOutboxRelayOptions, table: 'archimancy_event_outbox' | 'archimancy_command_outbox', channel: ApplicationMessageChannel): Promise<EventOutboxRelayResult> {
  const { sql, ownsClient } = await resolveOutboxSql(options);
  try {
    const limit = Math.max(1, Math.min(options.limit ?? 100, 1_000));
    const requestedConcurrency = options.maxConcurrentPartitions;
    const maxConcurrentPartitions = typeof requestedConcurrency === 'number'
      && Number.isFinite(requestedConcurrency)
      && requestedConcurrency > 0
      ? Math.max(1, Math.min(Math.trunc(requestedConcurrency), MAX_OUTBOX_CONCURRENT_PARTITIONS))
      : DEFAULT_OUTBOX_MAX_CONCURRENT_PARTITIONS;
    // A command admitted by an operation call is dated slightly ahead: that call publishes it right after
    // its commit, and the relay takes it only if the call did not.
    const due = table === 'archimancy_command_outbox' ? ' AND outbox.created_at <= now()' : '';
    // A refused event stays unpublished until an operator acts on it, and so do the later events of its
    // partition, whose consumers rely on their order. First run a bounded probe on
    // `archimancy_event_outbox_deliverable (created_at, id)` so healthy queues finish in one O(limit) index scan.
    // If blocked or withheld rows fill the entire probe window (yielding zero eligible rows), fall back to a
    // recursive skip-scan over `archimancy_event_outbox_deliverable_by_partition (partition_key, created_at, id)`
    // so arbitrarily large backlogs behind refused heads are jumped over in O(distinct_partitions * log N) seeks
    // instead of scanning every blocked row. Returning any non-empty Stage 1 batch immediately avoids walking all
    // pending partitions when a refused partition only shares the window with healthy work. Join
    // `archimancy_public_stream_events` only after LIMIT selects the winning candidates; do not bound
    // `stream.recorded_at` around `outbox.created_at` because late processing can record the outbox row days
    // after the stream event was recorded, and each partition's primary key `(id, recorded_at)` leads with `id`.
    let rows: readonly Record<string, unknown>[];
    if (table === 'archimancy_event_outbox') {
      const probeSql = `WITH probe AS MATERIALIZED (
  SELECT outbox.id, outbox.partition_key, outbox.envelope, outbox.created_at
  FROM archimancy_event_outbox outbox
  WHERE outbox.published_at IS NULL
    AND outbox.refusal IS NULL
  ORDER BY outbox.created_at, outbox.id
  LIMIT $1
),
refused_floors AS MATERIALIZED (
  SELECT DISTINCT ON (r.partition_key) r.partition_key, r.created_at, r.id
  FROM archimancy_event_outbox r
  WHERE r.published_at IS NULL
    AND r.refusal IS NOT NULL
    AND r.partition_key IN (SELECT p.partition_key FROM probe p)
  ORDER BY r.partition_key, r.created_at, r.id
),
eligible AS (
  SELECT p.id, p.partition_key, p.envelope, p.created_at
  FROM probe p
  LEFT JOIN refused_floors rf ON rf.partition_key = p.partition_key
  WHERE (rf.partition_key IS NULL OR (p.created_at, p.id) < (rf.created_at, rf.id))
    AND (p.envelope->'recovery'->>'publicationDisposition') IS DISTINCT FROM 'withheld/v1'
)
SELECT
  p.id,
  (outbox.id IS NOT NULL) AS eligible,
  outbox.partition_key,
  (outbox.id IS NOT NULL AND outbox.envelope IS NULL AND stream.id IS NULL) AS missing_stream_row,
  CASE WHEN outbox.id IS NOT NULL THEN ${applicationEventOutboxEnvelopeSql} ELSE NULL END AS envelope
FROM probe p
LEFT JOIN eligible outbox ON outbox.id = p.id AND outbox.created_at = p.created_at
LEFT JOIN archimancy_public_stream_events stream ON outbox.id IS NOT NULL AND outbox.envelope IS NULL AND stream.id = outbox.id
ORDER BY p.created_at, p.id`;
      const probeRows = await sql.unsafe(probeSql, [limit]);
      const eligibleFromProbe = probeRows.filter((row) => row.eligible !== false);
      if (probeRows.length < limit || eligibleFromProbe.length > 0) {
        rows = eligibleFromProbe;
      } else {
        const skipScanSql = `WITH RECURSIVE
active_partitions AS (
  (
    SELECT o.partition_key, o.created_at, o.id
    FROM archimancy_event_outbox o
    WHERE o.published_at IS NULL AND o.refusal IS NULL
    ORDER BY o.partition_key ASC, o.created_at ASC, o.id ASC
    LIMIT 1
  )
  UNION ALL
  SELECT next_row.partition_key, next_row.created_at, next_row.id
  FROM active_partitions prev
  CROSS JOIN LATERAL (
    SELECT o.partition_key, o.created_at, o.id
    FROM archimancy_event_outbox o
    WHERE o.published_at IS NULL AND o.refusal IS NULL
      AND o.partition_key > prev.partition_key
    ORDER BY o.partition_key ASC, o.created_at ASC, o.id ASC
    LIMIT 1
  ) next_row
),
unblocked_partitions AS MATERIALIZED (
  SELECT ap.partition_key, ap.created_at AS head_created_at, ap.id AS head_id, rf.created_at AS floor_created_at, rf.id AS floor_id
  FROM active_partitions ap
  LEFT JOIN LATERAL (
    SELECT r.created_at, r.id
    FROM archimancy_event_outbox r
    WHERE r.published_at IS NULL
      AND r.refusal IS NOT NULL
      AND r.partition_key = ap.partition_key
    ORDER BY r.partition_key, r.created_at, r.id
    LIMIT 1
  ) rf ON true
  WHERE rf.id IS NULL OR (ap.created_at, ap.id) < (rf.created_at, rf.id)
),
candidates AS MATERIALIZED (
  SELECT picked.id, picked.partition_key, picked.envelope, picked.created_at
  FROM (
    SELECT p1.id, p1.partition_key, p1.envelope, p1.created_at
    FROM unblocked_partitions up
    CROSS JOIN LATERAL (
      SELECT outbox.id, outbox.partition_key, outbox.envelope, outbox.created_at
      FROM archimancy_event_outbox outbox
      WHERE outbox.published_at IS NULL
        AND outbox.refusal IS NULL
        AND outbox.partition_key = up.partition_key
        AND (outbox.partition_key, outbox.created_at, outbox.id) >= (up.partition_key, up.head_created_at, up.head_id)
        AND (outbox.envelope->'recovery'->>'publicationDisposition') IS DISTINCT FROM 'withheld/v1'
      ORDER BY outbox.partition_key, outbox.created_at, outbox.id
      LIMIT $1
    ) p1
    WHERE up.floor_id IS NULL
    UNION ALL
    SELECT p2.id, p2.partition_key, p2.envelope, p2.created_at
    FROM unblocked_partitions up
    CROSS JOIN LATERAL (
      SELECT outbox.id, outbox.partition_key, outbox.envelope, outbox.created_at
      FROM archimancy_event_outbox outbox
      WHERE outbox.published_at IS NULL
        AND outbox.refusal IS NULL
        AND outbox.partition_key = up.partition_key
        AND (outbox.partition_key, outbox.created_at, outbox.id) >= (up.partition_key, up.head_created_at, up.head_id)
        AND (outbox.partition_key, outbox.created_at, outbox.id) < (up.partition_key, up.floor_created_at, up.floor_id)
        AND (outbox.envelope->'recovery'->>'publicationDisposition') IS DISTINCT FROM 'withheld/v1'
      ORDER BY outbox.partition_key, outbox.created_at, outbox.id
      LIMIT $1
    ) p2
    WHERE up.floor_id IS NOT NULL
  ) picked
  ORDER BY picked.created_at, picked.id
  LIMIT $1
)
SELECT outbox.id, outbox.partition_key, (outbox.envelope IS NULL AND stream.id IS NULL) AS missing_stream_row, ${applicationEventOutboxEnvelopeSql} AS envelope
FROM candidates outbox
LEFT JOIN archimancy_public_stream_events stream ON outbox.envelope IS NULL AND stream.id = outbox.id
ORDER BY outbox.created_at, outbox.id`;
        rows = await sql.unsafe(skipScanSql, [limit]);
      }
    } else {
      const selectSql = `SELECT outbox.id, outbox.partition_key, outbox.envelope AS envelope FROM ${table} outbox WHERE outbox.published_at IS NULL${due} AND (outbox.envelope->'recovery'->>'publicationDisposition') IS DISTINCT FROM 'withheld/v1' ORDER BY outbox.created_at, outbox.id LIMIT $1`;
      rows = await sql.unsafe(selectSql, [limit]);
    }
    // typecast: this query selects the exact durable outbox row shape from an Archimancy-owned migration.
    const outbox = rows as unknown as readonly EventOutboxRow[];
    let published = 0;
    let duplicates = 0;
    const messageIds: string[] = [];
    const refused: { readonly messageId: string; readonly code: string }[] = [];
    // Partitions with an event refused in this batch: their later events in the batch are held too.
    const refusedPartitions = new Set<string>();
    const acknowledgedIds: string[] = [];
    let flushTail: Promise<void> = Promise.resolve();
    let failed = false;
    let firstError: unknown;
    let hasFirstError = false;
    const flushPublishedUnlocked = async (): Promise<number> => {
      if (acknowledgedIds.length === 0) return 0;
      const batch = acknowledgedIds.splice(0, acknowledgedIds.length);
      await sql.unsafe(`UPDATE ${table} SET published_at = now() WHERE id = ANY($1::text[]) AND published_at IS NULL`, [batch]);
      return batch.length;
    };
    const flushPublished = async (force: boolean): Promise<void> => {
      const next = flushTail.then(async () => {
        if (!force && acknowledgedIds.length < OUTBOX_PUBLISH_FLUSH_BATCH_SIZE) return;
        const flushed = await flushPublishedUnlocked();
        if (flushed > 0) {
          await options.onProgress?.({ flushed, published });
          await yieldOutboxEventLoop();
        }
      });
      flushTail = next.catch(() => undefined);
      await next;
    };
    const recordFailure = (error: unknown) => {
      if (!hasFirstError) {
        hasFirstError = true;
        firstError = error;
      }
      failed = true;
    };
    const partitionQueues = new Map<string, EventOutboxRow[]>();
    for (const row of outbox) {
      let queue = partitionQueues.get(row.partition_key);
      if (!queue) {
        queue = [];
        partitionQueues.set(row.partition_key, queue);
      }
      queue.push(row);
    }
    const queues = [...partitionQueues.values()];
    const workerCount = Math.min(maxConcurrentPartitions, queues.length);
    let nextQueueIndex = 0;
    const recordRefusal = async (
      row: EventOutboxRow,
      refusal: ApplicationEventLogRefusal,
      messageId: string,
    ): Promise<void> => {
      if (table === 'archimancy_command_outbox') {
        await refuseCommandOutboxRow(sql, row.id, refusal);
      } else {
        await refuseEventOutboxRow(sql, row.id, refusal);
        refusedPartitions.add(row.partition_key);
      }
      refused.push({ messageId, code: refusal.code });
    };
    const runPartitionQueue = async (queue: readonly EventOutboxRow[]): Promise<void> => {
      try {
        for (const row of queue) {
          if (failed || options.signal?.aborted) break;
          if (refusedPartitions.has(row.partition_key)) break;
          const resolved = eventOutboxEnvelopeOrRefusal(row);
          if (!resolved.ok) {
            await recordRefusal(row, resolved.refusal, row.id);
            if (table === 'archimancy_event_outbox') break;
            continue;
          }
          const envelope = resolved.envelope;
          let acknowledgement: EventLogPublishAcknowledgement;
          try {
            acknowledgement = await options.eventLog.publish(envelope, channel);
          } catch (error) {
            // A message the event log refuses permanently would block every row behind it; its row records the
            // refusal and the relay moves on, holding the later events of a refused event's partition. Any other
            // failure is retried later, in order.
            if (!isApplicationEventLogRefusal(error)) {
              recordFailure(error);
              break;
            }
            await recordRefusal(row, applicationEventLogRefusal(error), envelope.id);
            if (table === 'archimancy_event_outbox') break;
            continue;
          }
          await options.onPublishAcknowledged?.(acknowledgement);
          acknowledgedIds.push(row.id);
          published += 1;
          duplicates += acknowledgement.duplicate ? 1 : 0;
          messageIds.push(envelope.id);
          if (acknowledgedIds.length >= OUTBOX_PUBLISH_FLUSH_BATCH_SIZE) {
            await flushPublished(false);
          }
        }
      } catch (error) {
        recordFailure(error);
      }
    };
    const publishBatch = options.eventLog.publishBatch;
    if (publishBatch && outbox.length > 0) {
      for (let offset = 0; offset < outbox.length && !failed && !options.signal?.aborted; offset += OUTBOX_PUBLISH_FLUSH_BATCH_SIZE) {
        const chunk = outbox.slice(offset, offset + OUTBOX_PUBLISH_FLUSH_BATCH_SIZE);
        const eligible: { readonly row: EventOutboxRow; readonly envelope: ApplicationMessageEnvelope<object> }[] = [];
        try {
          for (const row of chunk) {
            if (refusedPartitions.has(row.partition_key)) continue;
            const resolved = eventOutboxEnvelopeOrRefusal(row);
            if (!resolved.ok) {
              await recordRefusal(row, resolved.refusal, row.id);
              continue;
            }
            eligible.push({ row, envelope: resolved.envelope });
          }
        } catch (error) {
          recordFailure(error);
          break;
        }
        if (eligible.length === 0) continue;
        try {
          const acknowledgements = await publishBatch.call(
            options.eventLog,
            eligible.map((item) => item.envelope),
            channel,
          );
          if (acknowledgements.length !== eligible.length) {
            throw new Error(`Event log publishBatch returned ${acknowledgements.length} acknowledgements for ${eligible.length} messages.`);
          }
          for (let i = 0; i < eligible.length; i += 1) {
            const item = eligible[i];
            const acknowledgement = acknowledgements[i];
            if (!item || !acknowledgement) continue;
            await options.onPublishAcknowledged?.(acknowledgement);
            acknowledgedIds.push(item.row.id);
            published += 1;
            duplicates += acknowledgement.duplicate ? 1 : 0;
            messageIds.push(item.envelope.id);
          }
          if (acknowledgedIds.length >= OUTBOX_PUBLISH_FLUSH_BATCH_SIZE) {
            await flushPublished(false);
          }
        } catch (error) {
          let unacknowledged = eligible;
          const partial = error && typeof error === 'object'
            ? Reflect.get(error, partialPublishAcknowledgementsSymbol)
            : undefined;
          if (Array.isArray(partial) && partial.length === eligible.length) {
            const remaining: { readonly row: EventOutboxRow; readonly envelope: ApplicationMessageEnvelope<object> }[] = [];
            for (let i = 0; i < eligible.length; i += 1) {
              const item = eligible[i];
              const acknowledgement = partial[i];
              if (!item) continue;
              if (!acknowledgement) {
                remaining.push(item);
                continue;
              }
              await options.onPublishAcknowledged?.(acknowledgement);
              acknowledgedIds.push(item.row.id);
              published += 1;
              duplicates += acknowledgement.duplicate ? 1 : 0;
              messageIds.push(item.envelope.id);
            }
            unacknowledged = remaining;
            if (acknowledgedIds.length > 0) {
              try {
                await flushPublished(false);
              } catch (flushError) {
                recordFailure(flushError);
                break;
              }
            }
          }
          // On a permanent refusal inside a batch, replay only unacknowledged rows sequentially
          // per partition so only the offending row is refused and healthy shards stay committed.
          if (!isApplicationEventLogRefusal(error)) {
            recordFailure(error);
            break;
          }
          const chunkQueues = new Map<string, EventOutboxRow[]>();
          for (const item of unacknowledged) {
            let queue = chunkQueues.get(item.row.partition_key);
            if (!queue) {
              queue = [];
              chunkQueues.set(item.row.partition_key, queue);
            }
            queue.push(item.row);
          }
          for (const queue of chunkQueues.values()) {
            if (failed || options.signal?.aborted) break;
            await runPartitionQueue(queue);
          }
        }
      }
    } else if (workerCount > 0) {
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (!failed && !options.signal?.aborted) {
            const index = nextQueueIndex;
            nextQueueIndex += 1;
            const queue = queues[index];
            if (!queue) break;
            await runPartitionQueue(queue);
          }
        }),
      );
    }
    try {
      await flushPublished(true);
    } catch (error) {
      if (!hasFirstError) {
        hasFirstError = true;
        firstError = error;
      }
    }
    if (hasFirstError) {
      if (acknowledgedIds.length > 0) await flushPublishedUnlocked().catch(() => undefined);
      throw firstError;
    }
    let nextDueInMs: number | undefined;
    if (table === 'archimancy_command_outbox' && outbox.length < limit && !options.signal?.aborted) {
      const nextDueRows = await sql.unsafe(
        `SELECT CEIL(EXTRACT(EPOCH FROM (MIN(created_at) - now())) * 1000)::int AS next_due_in_ms FROM archimancy_command_outbox WHERE published_at IS NULL AND created_at > now() AND (envelope->'recovery'->>'publicationDisposition') IS DISTINCT FROM 'withheld/v1'`,
      );
      nextDueInMs = parseNextDueInMs(nextDueRows[0]?.next_due_in_ms);
    }
    return {
      selected: outbox.length,
      published,
      duplicates,
      messageIds,
      ...(nextDueInMs !== undefined ? { nextDueInMs } : {}),
      ...(refused.length > 0 ? { refused } : {}),
    };
  } finally {
    if (ownsClient) await sql.end({ timeout: 1 });
  }
}

interface BookkeepingDetachCandidate {
  readonly schema: string;
  readonly table: string;
  readonly partition: string;
  readonly detachPending: boolean;
}

const bookkeepingSqlIdentifier = /^[a-z_][a-z0-9_]{0,62}$/u;

function parseBookkeepingDetachCandidates(value: unknown, defaultDetachPending: boolean): readonly BookkeepingDetachCandidate[] {
  if (!Array.isArray(value)) return [];
  const parsed: BookkeepingDetachCandidate[] = [];
  for (const entry of value) {
    const record = jsonRecord(entry);
    if (!record) continue;
    const schema = typeof record.schema === 'string' ? record.schema : undefined;
    const table = typeof record.table === 'string' ? record.table : undefined;
    const partition = typeof record.partition === 'string' ? record.partition : undefined;
    if (
      !schema || !table || !partition
      || !bookkeepingSqlIdentifier.test(schema)
      || !bookkeepingSqlIdentifier.test(table)
      || !bookkeepingSqlIdentifier.test(partition)
    ) {
      continue;
    }
    parsed.push({
      schema,
      table,
      partition,
      detachPending: typeof record.detachPending === 'boolean' ? record.detachPending : defaultDetachPending,
    });
  }
  return parsed;
}

function postgresSqlStateCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const direct = Reflect.get(error, 'code');
  if (typeof direct === 'string') return direct;
  const cause = Reflect.get(error, 'cause');
  if (typeof cause === 'object' && cause !== null) {
    const nested = Reflect.get(cause, 'code');
    if (typeof nested === 'string') return nested;
  }
  return undefined;
}

function postgresErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null) {
    const message = Reflect.get(error, 'message');
    if (typeof message === 'string') return message;
    const cause = Reflect.get(error, 'cause');
    if (cause instanceof Error) return cause.message;
  }
  return String(error ?? '');
}

function isDefaultPartitionConcurrentDetachRefusal(error: unknown): boolean {
  const code = postgresSqlStateCode(error);
  return (code === '55000' || code === '0A000') && /default partition/iu.test(postgresErrorMessage(error));
}

function isSkippablePartitionDetachError(error: unknown): boolean {
  const code = postgresSqlStateCode(error);
  // 55P03 lock_not_available, 40P01 deadlock_detected, 42501 insufficient_privilege (e.g. pre-grant role),
  // 42P01 undefined_table (already dropped concurrently), 42704 undefined_object (already detached concurrently).
  return code === '55P03' || code === '40P01' || code === '42501' || code === '42P01' || code === '42704';
}

async function finalizeDetachedBookkeepingPartition(
  sql: ApplicationPostgresSql,
  table: string,
  partition: string,
): Promise<boolean> {
  try {
    const rows = await sql.unsafe(
      'SELECT archimancy_finalize_detached_bookkeeping_partition($1, $2) AS dropped',
      [table, partition],
    );
    return rows[0]?.dropped === true;
  } catch (error) {
    if (isSkippablePartitionDetachError(error)) return false;
    throw error;
  }
}

/**
 * Prepares the coming days' bookkeeping partitions and drops the ones whose
 * retention window has passed: inbox, results and admissions after the replay
 * window, model history after the audit window, published outbox rows after
 * the published-outbox window, and public stream events after the stream
 * window. An outbox partition that still holds an unpublished row is kept, so
 * delivery stays at least once. Eligible attached partitions are detached
 * outside any transaction block via `ALTER TABLE ... DETACH PARTITION ...
 * CONCURRENTLY` (or `FINALIZE` if a prior detach was interrupted), then
 * finalized and dropped without ever acquiring `ACCESS EXCLUSIVE` on hot
 * parent tables.
 */
export async function maintainPostgresCommandBookkeeping(options: CommandBookkeepingMaintenanceOptions): Promise<CommandBookkeepingMaintenanceResult> {
  const retention = applicationCommandBookkeepingRetention(options.retention);
  const batchSize = Math.min(10_000, positiveInteger(options.batchSize ?? 1_000, 'batchSize'));
  const daysAhead = options.daysAhead ?? applicationCommandBookkeepingPartitionsAhead;
  if (!Number.isSafeInteger(daysAhead) || daysAhead < 0 || daysAhead > 31) {
    throw new Error('archimancy-command-bookkeeping-days-ahead-invalid: daysAhead must be a whole number from 0 to 31.');
  }
  const { sql, ownsClient } = await resolveOutboxSql(options);
  try {
    const admissionsBackfilled = options.bindingIds?.length
      ? await sql.begin(transaction => backfillLegacyAdmissionIntents(transaction, options.bindingIds ?? [], batchSize))
      : 0;
    const names = (value: unknown): readonly string[] => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
    const runPass = async () => {
      const rows = await sql.unsafe(
        'SELECT archimancy_maintain_command_bookkeeping($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()), $7, $8) AS result',
        [
          retention.replayWindowSeconds,
          retention.auditWindowSeconds,
          retention.publishedOutboxWindowSeconds,
          retention.publicStreamWindowSeconds,
          options.purge ?? true,
          options.now ?? null,
          daysAhead,
          options.requireArchive ?? false,
        ],
      );
      const result = jsonRecord(rows[0]?.result) ?? {};
      const passDropped = [...names(result.dropped)];
      if (result.skipped !== true && (options.purge ?? true)) {
        const detachedPendingDrop = parseBookkeepingDetachCandidates(result.detachedPendingDrop, false);
        for (const orphan of detachedPendingDrop) {
          if (options.signal?.aborted) break;
          if (await finalizeDetachedBookkeepingPartition(sql, orphan.table, orphan.partition)) {
            passDropped.push(orphan.partition);
            await options.onProgress?.();
          }
        }
        const eligibleForDetach = parseBookkeepingDetachCandidates(result.eligibleForDetach, false);
        for (const candidate of eligibleForDetach) {
          if (options.signal?.aborted) break;
          const mode = candidate.detachPending ? 'FINALIZE' : 'CONCURRENTLY';
          let detached = false;
          try {
            // Autocommit outside any transaction block: takes only ShareUpdateExclusiveLock on parent.
            await sql.unsafe(
              `ALTER TABLE "${candidate.schema}"."${candidate.table}" DETACH PARTITION "${candidate.schema}"."${candidate.partition}" ${mode}`,
            );
            detached = true;
          } catch (error) {
            if (isDefaultPartitionConcurrentDetachRefusal(error) && !candidate.detachPending) {
              // PostgreSQL forbids DETACH CONCURRENTLY while a DEFAULT partition is attached (SQLSTATE 55000).
              // Fall back to a dedicated, isolated, <1ms metadata-only DETACH PARTITION under a bounded
              // 2000ms lock_timeout (holding zero *_default or catalog locks), then run all heavy
              // post-detach cleanup and DROP TABLE off the hot parent table in step 3.
              try {
                await sql.begin(async (transaction) => {
                  await transaction.unsafe("SELECT pg_catalog.set_config('lock_timeout', '2000ms', true)");
                  await transaction.unsafe(
                    `ALTER TABLE "${candidate.schema}"."${candidate.table}" DETACH PARTITION "${candidate.schema}"."${candidate.partition}"`,
                  );
                });
                detached = true;
              } catch (fallbackError) {
                if (!isSkippablePartitionDetachError(fallbackError)) throw fallbackError;
              }
            } else if (!isSkippablePartitionDetachError(error)) {
              throw error;
            }
          }
          if (!detached) continue;
          if (await finalizeDetachedBookkeepingPartition(sql, candidate.table, candidate.partition)) {
            passDropped.push(candidate.partition);
            await options.onProgress?.();
          }
        }
      }
      return {
        skipped: result.skipped === true,
        created: Number(result.created ?? 0),
        dropped: passDropped,
        retainedUnpublished: names(result.retainedUnpublished),
        retainedUnarchived: names(result.retainedUnarchived),
        defaultPurged: Number(result.defaultPurged ?? 0),
      };
    };

    const first = await runPass();
    if (first.skipped) {
      return {
        skipped: true as const,
        created: first.created,
        dropped: first.dropped,
        retainedUnpublished: first.retainedUnpublished,
        ...(options.requireArchive || first.retainedUnarchived.length > 0 ? { retainedUnarchived: first.retainedUnarchived } : {}),
        defaultPurged: first.defaultPurged,
        ...(admissionsBackfilled > 0 ? { admissionsBackfilled } : {}),
      };
    }

    let created = first.created;
    const dropped = [...first.dropped];
    let retainedUnpublished = first.retainedUnpublished;
    let retainedUnarchived = first.retainedUnarchived;
    let defaultPurged = first.defaultPurged;

    // Dropping an event-outbox partition or legacy model-history partition can unlock dependent
    // stream partitions or retired `archimancy_model_transitions`; run one bounded follow-up pass.
    const unlockedDependents = (options.purge ?? true)
      && !options.signal?.aborted
      && (
        (first.dropped.some((name) => name.startsWith('archimancy_event_outbox_'))
          && first.retainedUnpublished.some((name) => name.startsWith('archimancy_public_stream_events_')))
        || first.dropped.includes('archimancy_model_history_legacy')
      );
    if (unlockedDependents) {
      const followUp = await runPass();
      if (!followUp.skipped) {
        created += followUp.created;
        dropped.push(...followUp.dropped);
        retainedUnpublished = followUp.retainedUnpublished;
        retainedUnarchived = followUp.retainedUnarchived;
        defaultPurged += followUp.defaultPurged;
      }
    }

    return {
      created,
      dropped,
      retainedUnpublished,
      ...(options.requireArchive || retainedUnarchived.length > 0 ? { retainedUnarchived } : {}),
      defaultPurged,
      ...(admissionsBackfilled > 0 ? { admissionsBackfilled } : {}),
    };
  } finally {
    if (ownsClient) await sql.end({ timeout: 1 });
  }
}

async function backfillLegacyAdmissionIntents(
  transaction: ApplicationPostgresTransactionSql,
  bindingIds: readonly string[],
  batchSize: number,
): Promise<number> {
  const legacyAdmissionRows = await transaction.unsafe(`SELECT admission.scope, admission.binding_id, admission.authorization_receipt,
  inbox.model, inbox.target_key, inbox.idempotency_key
FROM archimancy_command_admissions admission
JOIN archimancy_command_inbox inbox ON inbox.scope = admission.scope
WHERE admission.intent_key IS NULL
  AND admission.binding_id = ANY($1::text[])
ORDER BY admission.binding_id, admission.scope
LIMIT $2`, [bindingIds, batchSize]);
  let admissionsBackfilled = 0;
  for (const row of legacyAdmissionRows) {
    const receipt = jsonRecord(row.authorization_receipt);
    const principal = receipt ? jsonRecord(receipt.principal) : undefined;
    const application = receipt && typeof receipt.application === 'string' ? receipt.application : undefined;
    const principalId = principal && typeof principal.id === 'string' ? principal.id : undefined;
    const principalKind = principal && typeof principal.kind === 'string' ? principal.kind : undefined;
    const bindingId = typeof row.binding_id === 'string' ? row.binding_id : undefined;
    const scope = typeof row.scope === 'string' ? row.scope : undefined;
    const model = typeof row.model === 'string' ? row.model : undefined;
    const targetKey = typeof row.target_key === 'string' ? row.target_key : undefined;
    const idempotencyKey = typeof row.idempotency_key === 'string' ? row.idempotency_key : undefined;
    if (!application || !principalId || !principalKind || !bindingId || !scope || !model || !targetKey || !idempotencyKey || !principal || !('identity' in principal)) continue;
    const intentKey = commandIntentKey(
      bindingId,
      { application, principal: { id: principalId, kind: principalKind, identity: principal.identity } },
      { model, targetKey, idempotencyKey },
    );
    const updated = await transaction.unsafe(
      `UPDATE archimancy_command_admissions
       SET intent_key = $2, idempotency_key = COALESCE(idempotency_key, $3)
       WHERE scope = $1
         AND intent_key IS NULL
         AND NOT EXISTS (SELECT 1 FROM archimancy_command_admissions other WHERE other.intent_key = $2 AND other.scope <> $1)
       RETURNING scope`,
      [scope, intentKey, idempotencyKey],
    );
    admissionsBackfilled += updated.length;
  }
  return admissionsBackfilled;
}

function isPostgresPermissionDeniedError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if (Reflect.get(error, 'code') === '42501') return true;
  const cause = Reflect.get(error, 'cause');
  return typeof cause === 'object' && cause !== null && Reflect.get(cause, 'code') === '42501';
}

/**
 * Prunes stale checkpoint rows from `archimancy_stream_processor_checkpoints`
 * whose processor ID is no longer in the compiled application's declared stream
 * processors and whose lease/activity has expired past `graceSeconds`.
 * Satellite per-instance cursors (`stream@instance`) are never touched.
 */
export async function pruneRetiredPostgresStreamProcessorCheckpoints(options: {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  readonly declaredProcessors: readonly string[];
  readonly graceSeconds?: number;
  readonly now?: string;
}): Promise<number> {
  const graceSeconds = positiveInteger(options.graceSeconds ?? 3_600, 'retiredCheckpointGraceSeconds');
  const now = options.now ?? new Date().toISOString();
  const declared = [...new Set(options.declaredProcessors)];
  const { sql, ownsClient } = await resolveOutboxSql(options);
  try {
    const exists = await sql.unsafe("SELECT to_regclass('archimancy_stream_processor_checkpoints') IS NOT NULL AS exists");
    if (!exists[0]?.exists) return 0;
    const rows = await sql.unsafe(
      `DELETE FROM archimancy_stream_processor_checkpoints
       WHERE processor <> ALL($1::text[])
         AND position('@' in processor) = 0
         AND updated_at < $2::timestamptz - make_interval(secs => $3)
         AND (lease_expires_at IS NULL OR lease_expires_at < $2::timestamptz - make_interval(secs => $3))
       RETURNING processor`,
      [declared, now, graceSeconds],
    );
    return rows.length;
  } catch (error) {
    // Defense-in-depth: if a least-privilege role lacks permission on the checkpoint table,
    // never abort `archimancy_model_changes` compaction before its delete loop runs.
    if (isPostgresPermissionDeniedError(error)) return 0;
    throw error;
  } finally {
    if (ownsClient) await sql.end({ timeout: 1 });
  }
}

async function clampSafeCommitPositionForActiveCheckpoints(
  sql: ApplicationPostgresSql,
  safeBeforeCommitPosition: number,
  declaredProcessors?: readonly string[],
): Promise<number> {
  const exists = await sql.unsafe("SELECT to_regclass('archimancy_stream_processor_checkpoints') IS NOT NULL AS exists");
  if (!exists[0]?.exists) return safeBeforeCommitPosition;
  const declared = declaredProcessors ? [...new Set(declaredProcessors)] : undefined;
  const rows = declared
    ? await sql.unsafe(
      `SELECT min(sequence)::text AS min_sequence
       FROM archimancy_stream_processor_checkpoints
       WHERE processor = ANY($1::text[])`,
      [declared],
    )
    : await sql.unsafe(
      `SELECT min(sequence)::text AS min_sequence
       FROM archimancy_stream_processor_checkpoints`,
    );
  const rawMin = rows[0]?.min_sequence;
  if (rawMin === null || rawMin === undefined) return safeBeforeCommitPosition;
  const minSeq = Number(rawMin);
  if (!Number.isSafeInteger(minSeq) || minSeq < 0) return safeBeforeCommitPosition;
  return Math.min(safeBeforeCommitPosition, minSeq);
}

/**
 * Bounded, cursor-aware compaction for `archimancy_model_changes`.
 * Deletes only rows strictly older than `retentionSeconds` AND strictly below
 * `safeBeforeCommitPosition`, guaranteeing unread rows for any active cursor
 * are never removed.
 */
export async function compactPostgresModelChanges(options: ModelChangesCompactionOptions): Promise<ModelChangesCompactionResult> {
  if (!Number.isSafeInteger(options.safeBeforeCommitPosition) || options.safeBeforeCommitPosition < 0) {
    throw new Error('archimancy-model-changes-compaction-invalid: safeBeforeCommitPosition must be a non-negative safe integer.');
  }
  const retentionSeconds = positiveInteger(options.retentionSeconds, 'retentionSeconds');
  const batchSize = Math.min(10_000, positiveInteger(options.batchSize ?? 1_000, 'batchSize'));
  const now = options.now ?? new Date().toISOString();
  const { sql, ownsClient } = await resolveOutboxSql(options);
  try {
    let effectiveSafePosition = options.safeBeforeCommitPosition;
    if (options.respectActiveCheckpoints) {
      effectiveSafePosition = await clampSafeCommitPositionForActiveCheckpoints(
        sql,
        effectiveSafePosition,
        options.declaredProcessors,
      );
    }
    if (effectiveSafePosition === 0) return { deleted: 0 };
    const deleted = await sql.unsafe(`WITH candidates AS (
  SELECT sequence FROM archimancy_model_changes
  WHERE commit_position < $1
    AND recorded_at < $2::timestamptz - make_interval(secs => $3)
  ORDER BY recorded_at ASC, commit_position ASC
  LIMIT $4
) DELETE FROM archimancy_model_changes changes
USING candidates
WHERE changes.sequence = candidates.sequence
RETURNING changes.sequence`, [effectiveSafePosition, now, retentionSeconds, batchSize]);
    return { deleted: deleted.length };
  } finally {
    if (ownsClient) await sql.end({ timeout: 1 });
  }
}

export interface BoundedModelChangesCompactionOptions extends ModelChangesCompactionOptions {
  /** Maximum delete batches executed in one maintenance turn (default 10, max 100). */
  readonly maxBatches?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: () => void | Promise<void>;
}

/**
 * Runs up to `maxBatches` bounded deletes against `archimancy_model_changes`,
 * stopping as soon as a batch deletes fewer than `batchSize` rows so existing
 * backlogs drain smoothly without locking or WAL bursts.
 */
export async function compactPostgresModelChangesToFrontier(
  options: BoundedModelChangesCompactionOptions,
): Promise<ModelChangesCompactionResult> {
  const batchSize = Math.min(10_000, positiveInteger(options.batchSize ?? 10_000, 'batchSize'));
  const maxBatches = Math.min(100, positiveInteger(options.maxBatches ?? 10, 'maxBatches'));
  const { sql, ownsClient } = await resolveOutboxSql(options);
  try {
    const prunedCheckpoints = options.declaredProcessors !== undefined
      ? await pruneRetiredPostgresStreamProcessorCheckpoints({
        sql,
        declaredProcessors: options.declaredProcessors,
        ...(options.retiredCheckpointGraceSeconds !== undefined ? { graceSeconds: options.retiredCheckpointGraceSeconds } : {}),
        ...(options.now !== undefined ? { now: options.now } : {}),
      })
      : 0;
    let deleted = 0;
    for (let batch = 0; batch < maxBatches; batch += 1) {
      if (options.signal?.aborted) break;
      const outcome = await compactPostgresModelChanges({ ...options, sql, batchSize });
      deleted += outcome.deleted;
      if (outcome.deleted > 0) await options.onProgress?.();
      if (outcome.deleted < batchSize) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return { deleted, ...(prunedCheckpoints > 0 ? { prunedCheckpoints } : {}) };
  } finally {
    if (ownsClient) await sql.end({ timeout: 1 });
  }
}

function jsonRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Readonly<Record<string, unknown>>
        : undefined;
    } catch {
      return undefined;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}

export async function observePostgresOutboxLag(
  databaseUrlOrOptions: string | { readonly databaseUrl?: string; readonly sql?: ApplicationPostgresSql },
): Promise<PostgresOutboxLag> {
  const { sql, ownsClient } = await resolveOutboxSql(
    typeof databaseUrlOrOptions === 'string' ? { databaseUrl: databaseUrlOrOptions } : databaseUrlOrOptions,
  );
  try {
    // Compute refused_count once and guard refused_floors/held_stats on it so healthy queues
    // (refused = 0) never scan refused_floors. When refused rows exist, count held rows strictly
    // per refused partition via `archimancy_event_outbox_deliverable_by_partition` instead of
    // joining every deliverable row across all retained partitions.
    // Ordering deliverable scans by (created_at, id) steers PostgreSQL onto heap-correlated
    // `archimancy_event_outbox_deliverable` instead of `archimancy_event_outbox_deliverable_by_partition`.
    const rows = await sql.unsafe(`WITH refused_count AS MATERIALIZED (
  SELECT count(*) AS total
  FROM archimancy_event_outbox
  WHERE published_at IS NULL AND refusal IS NOT NULL
),
deliverable_totals AS MATERIALIZED (
  SELECT count(*) AS total, min(d.created_at) AS oldest_event_at
  FROM (
    SELECT outbox.created_at, outbox.id
    FROM archimancy_event_outbox outbox
    WHERE outbox.published_at IS NULL
      AND outbox.refusal IS NULL
    ORDER BY outbox.created_at, outbox.id
  ) d
),
refused_floors AS MATERIALIZED (
  SELECT DISTINCT ON (outbox.partition_key) outbox.partition_key, outbox.created_at, outbox.id
  FROM archimancy_event_outbox outbox
  WHERE (SELECT total FROM refused_count) > 0
    AND outbox.published_at IS NULL
    AND outbox.refusal IS NOT NULL
  ORDER BY outbox.partition_key, outbox.created_at, outbox.id
),
held_stats AS MATERIALIZED (
  SELECT COALESCE(sum(h.cnt), 0)::bigint AS total
  FROM refused_floors rf
  CROSS JOIN LATERAL (
    SELECT count(*) AS cnt
    FROM archimancy_event_outbox outbox
    WHERE outbox.published_at IS NULL
      AND outbox.refusal IS NULL
      AND outbox.partition_key = rf.partition_key
      AND (outbox.created_at, outbox.id) >= (rf.created_at, rf.id)
  ) h
  WHERE (SELECT total FROM refused_count) > 0
),
oldest_deliverable AS MATERIALIZED (
  SELECT outbox.partition_key, outbox.created_at, outbox.id
  FROM archimancy_event_outbox outbox
  WHERE (SELECT total FROM refused_count) > 0
    AND (SELECT total FROM deliverable_totals) > (SELECT total FROM held_stats)
    AND outbox.published_at IS NULL
    AND outbox.refusal IS NULL
  ORDER BY outbox.created_at, outbox.id
  LIMIT 1
),
oldest_pending AS (
  SELECT od.created_at AS oldest_event_at
  FROM oldest_deliverable od
  WHERE NOT EXISTS (
    SELECT 1
    FROM refused_floors rf
    WHERE rf.partition_key = od.partition_key
      AND (od.created_at, od.id) >= (rf.created_at, rf.id)
  )
  UNION ALL
  SELECT fallback.created_at AS oldest_event_at
  FROM (
    SELECT outbox.created_at
    FROM archimancy_event_outbox outbox
    WHERE (SELECT total FROM refused_count) > 0
      AND (SELECT total FROM deliverable_totals) > (SELECT total FROM held_stats)
      AND EXISTS (
        SELECT 1
        FROM oldest_deliverable od
        JOIN refused_floors rf ON rf.partition_key = od.partition_key
        WHERE (od.created_at, od.id) >= (rf.created_at, rf.id)
      )
      AND outbox.published_at IS NULL
      AND outbox.refusal IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM refused_floors rf
        WHERE rf.partition_key = outbox.partition_key
          AND (outbox.created_at, outbox.id) >= (rf.created_at, rf.id)
      )
    ORDER BY outbox.created_at, outbox.id
    LIMIT 1
  ) fallback
),
event_stats AS (
  SELECT
    dt.total AS pending_events,
    0::bigint AS held_events,
    dt.oldest_event_at
  FROM deliverable_totals dt
  WHERE (SELECT total FROM refused_count) = 0
  UNION ALL
  SELECT
    GREATEST(0, dt.total - hs.total)::bigint AS pending_events,
    hs.total AS held_events,
    CASE
      WHEN dt.total <= hs.total THEN NULL::timestamptz
      ELSE (SELECT oldest_event_at FROM oldest_pending LIMIT 1)
    END AS oldest_event_at
  FROM deliverable_totals dt
  CROSS JOIN held_stats hs
  WHERE (SELECT total FROM refused_count) > 0
)
SELECT
  event_stats.pending_events,
  (SELECT count(*) FROM archimancy_command_outbox WHERE published_at IS NULL) AS pending_commands,
  (SELECT total FROM refused_count) AS refused_events,
  event_stats.held_events,
  GREATEST(0, EXTRACT(EPOCH FROM (now() - LEAST(
    COALESCE(event_stats.oldest_event_at, now()),
    COALESCE((SELECT min(created_at) FROM archimancy_command_outbox WHERE published_at IS NULL), now())
  )))) AS oldest_pending_seconds
FROM event_stats`);
    // typecast: postgres returns untyped rows; constrain the five scalar aggregate columns read below.
    const row = rows[0] as
      | {
          readonly pending_events?: string | number;
          readonly pending_commands?: string | number;
          readonly refused_events?: string | number;
          readonly held_events?: string | number;
          readonly oldest_pending_seconds?: string | number;
        }
      | undefined;
    return {
      pendingEvents: Number(row?.pending_events ?? 0),
      pendingCommands: Number(row?.pending_commands ?? 0),
      oldestPendingSeconds: Number(row?.oldest_pending_seconds ?? 0),
      refusedEvents: Number(row?.refused_events ?? 0),
      heldEvents: Number(row?.held_events ?? 0),
    };
  } finally {
    if (ownsClient) await sql.end({ timeout: 1 });
  }
}

const eventOutboxMissingStreamRowRefusalCode = 'archimancy-eventlog-outbox-missing-stream-row';
const eventOutboxInvalidRefusalCode = 'archimancy-eventlog-outbox-invalid';

function eventOutboxEnvelopeOrRefusal(
  row: EventOutboxRow,
):
  | { readonly ok: true; readonly envelope: ApplicationMessageEnvelope<object> }
  | { readonly ok: false; readonly refusal: ApplicationEventLogRefusal } {
  if (row.missing_stream_row === true) {
    return {
      ok: false,
      refusal: applicationEventLogRefusal(
        new ApplicationEventLogRefusalError(
          eventOutboxMissingStreamRowRefusalCode,
          `Event outbox row ${row.id} references a missing stream event row (envelope is NULL and no matching archimancy_public_stream_events row exists).`,
        ),
      ),
    };
  }
  let value: unknown;
  try {
    value = typeof row.envelope === 'string' ? JSON.parse(row.envelope) : row.envelope;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      refusal: applicationEventLogRefusal(
        new ApplicationEventLogRefusalError(
          eventOutboxInvalidRefusalCode,
          `Event outbox row ${row.id} does not contain valid envelope JSON: ${detail}`,
        ),
      ),
    };
  }
  if (
    !value
    || typeof value !== 'object'
    || Array.isArray(value)
    || typeof Reflect.get(value, 'id') !== 'string'
    || typeof Reflect.get(value, 'contract') !== 'object'
    || Reflect.get(value, 'contract') === null
    || typeof Reflect.get(value, 'payload') !== 'object'
    || Reflect.get(value, 'payload') === null
  ) {
    return {
      ok: false,
      refusal: applicationEventLogRefusal(
        new ApplicationEventLogRefusalError(
          eventOutboxInvalidRefusalCode,
          `Event outbox row ${row.id} does not contain a valid message envelope.`,
        ),
      ),
    };
  }
  // typecast: required envelope fields are checked above; detailed payload validation belongs to its versioned event schema before outbox insertion.
  return { ok: true, envelope: value as ApplicationMessageEnvelope<object> };
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 1) throw new Error(`archimancy-command-cleanup-invalid: ${field} must be a positive integer.`);
  return value;
}
