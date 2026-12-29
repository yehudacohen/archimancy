import {
  type ApplicationEventLogRefusal,
  eventLogTransientRefusalSqlPattern,
} from './event-log-refusal.js';
import type { ApplicationPostgresSql } from './postgres-runtime-contract.js';

export const DEFAULT_OUTBOX_RETRY_REFUSED_LIMIT = 100;
export const MAX_OUTBOX_RETRY_REFUSED_LIMIT = 10_000;

export interface EventOutboxRefusalFilter {
  readonly transientOnly?: boolean;
  readonly reasonContains?: string;
  readonly partitionKey?: string;
}

export interface EventOutboxRefusalSample {
  readonly code: string;
  readonly message: string;
  readonly count: number;
}

export interface EventOutboxRefusalBlockedPartition {
  readonly partitionKey: string;
  readonly earlierRefusalId: string;
  readonly earlierRefusalCreatedAt: string;
}

export interface RetryRefusedEventOutboxOptions {
  readonly sql: Pick<ApplicationPostgresSql, 'unsafe' | 'begin'>;
  readonly filter: EventOutboxRefusalFilter;
  readonly limit?: number;
  readonly apply?: boolean;
}

export interface RetryRefusedEventOutboxResult {
  readonly mode: 'dry-run' | 'apply';
  readonly matched: number;
  readonly requeued: number;
  readonly remaining: number;
  /**
   * Matching refused rows skipped because `envelope` is NULL and no matching
   * row exists in `archimancy_public_stream_events`; requeuing them would
   * recreate an unrecoverable poison pill.
   */
  readonly unrecoverableMissingStreamRow: number;
  readonly distinctPartitions: number;
  readonly blockedDownstream: number;
  readonly oldestCreatedAt: string | null;
  readonly newestCreatedAt: string | null;
  readonly sampleRefusals: readonly EventOutboxRefusalSample[];
  readonly partitionsWithEarlierUnmatchedRefusal: readonly EventOutboxRefusalBlockedPartition[];
  readonly requeuedIds: readonly string[];
}

function normalizeRetryLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_OUTBOX_RETRY_REFUSED_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_OUTBOX_RETRY_REFUSED_LIMIT) {
    throw new RangeError(
      `Outbox retry limit must be an integer between 1 and ${MAX_OUTBOX_RETRY_REFUSED_LIMIT}; received ${String(value)}.`,
    );
  }
  return limit;
}

function normalizeRetryFilter(filter: EventOutboxRefusalFilter): {
  readonly partitionKey: string | null;
  readonly transientPattern: string | null;
  readonly reasonContains: string | null;
} {
  const transientOnly = filter.transientOnly === true;
  if (filter.reasonContains !== undefined && filter.reasonContains.trim().length === 0) {
    throw new Error('Outbox retry filter --reason-contains must be a non-empty substring.');
  }
  if (filter.partitionKey !== undefined && filter.partitionKey.trim().length === 0) {
    throw new Error('Outbox retry filter --partition-key must be non-empty.');
  }
  const reasonContains = filter.reasonContains ?? null;
  if (!transientOnly && reasonContains === null) {
    throw new Error(
      'Outbox retry requires an explicit filter: pass --transient-only, --reason-contains <substring>, or both.',
    );
  }
  return {
    partitionKey: filter.partitionKey ?? null,
    transientPattern: transientOnly ? eventLogTransientRefusalSqlPattern() : null,
    reasonContains,
  };
}

function readInteger(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && /^-?\d+$/u.test(value.trim())) return Number(value.trim());
  return 0;
}

function readNullableString(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  return null;
}

const filterWhereSql = `WHERE outbox.published_at IS NULL
  AND outbox.refusal IS NOT NULL
  AND ($1::text IS NULL OR outbox.partition_key = $1)
  AND ($2::text IS NULL OR (outbox.refusal->>'message') ~* $2)
  AND ($3::text IS NULL OR strpos(lower(outbox.refusal->>'message'), lower($3)) > 0)`;

/**
 * Inspects or requeues permanently refused rows in `archimancy_event_outbox`.
 * Defaults to `dry-run` (zero mutations). Rows whose `envelope` is NULL and
 * have no matching row in `archimancy_public_stream_events` are never requeued
 * and are counted in `unrecoverableMissingStreamRow`. When `apply: true`, clears
 * `refusal = NULL` on up to `limit` oldest matching recoverable rows using
 * `ORDER BY created_at ASC, id ASC LIMIT $4 FOR UPDATE SKIP LOCKED`, updates
 * strictly by the partitioned primary key `(id, created_at)`, and notifies
 * listening relays on `archimancy_outbox_ready` after commit.
 */
export async function retryRefusedEventOutbox(
  options: RetryRefusedEventOutboxOptions,
): Promise<RetryRefusedEventOutboxResult> {
  const { partitionKey, transientPattern, reasonContains } = normalizeRetryFilter(options.filter);
  const limit = normalizeRetryLimit(options.limit);
  const apply = options.apply === true;
  const filterParams = [partitionKey, transientPattern, reasonContains] as const;

  const result = await options.sql.begin(async (tx) => {
    const streamTableRows = await tx.unsafe(
      "SELECT to_regclass('archimancy_public_stream_events') IS NOT NULL AS exists",
    );
    const hasStreamEventsTable = streamTableRows[0]?.exists === true;
    const recoverablePredicateSql = hasStreamEventsTable
      ? '(outbox.envelope IS NOT NULL OR EXISTS (SELECT 1 FROM archimancy_public_stream_events stream WHERE stream.id = outbox.id))'
      : '(outbox.envelope IS NOT NULL)';
    const unrecoverablePredicateSql = hasStreamEventsTable
      ? '(outbox.envelope IS NULL AND NOT EXISTS (SELECT 1 FROM archimancy_public_stream_events stream WHERE stream.id = outbox.id))'
      : '(outbox.envelope IS NULL)';
    const recoverableFilterWhereSql = `${filterWhereSql}\n  AND ${recoverablePredicateSql}`;
    const unrecoverableFilterWhereSql = `${filterWhereSql}\n  AND ${unrecoverablePredicateSql}`;

    const summaryRows = await tx.unsafe(
      `SELECT
        count(*)::int AS matched,
        count(DISTINCT outbox.partition_key)::int AS distinct_partitions,
        min(outbox.created_at)::text AS oldest_created_at,
        max(outbox.created_at)::text AS newest_created_at
      FROM archimancy_event_outbox outbox
      ${recoverableFilterWhereSql}`,
      filterParams,
    );
    const summary = summaryRows[0] ?? {};
    const matched = readInteger(summary.matched);
    const distinctPartitions = readInteger(summary.distinct_partitions);
    const oldestCreatedAt = readNullableString(summary.oldest_created_at);
    const newestCreatedAt = readNullableString(summary.newest_created_at);

    const unrecoverableRows = await tx.unsafe(
      `SELECT count(*)::int AS unrecoverable
      FROM archimancy_event_outbox outbox
      ${unrecoverableFilterWhereSql}`,
      filterParams,
    );
    const unrecoverableMissingStreamRow = readInteger(unrecoverableRows[0]?.unrecoverable);

    const sampleRows = await tx.unsafe(
      `SELECT
        COALESCE(outbox.refusal->>'code', '') AS code,
        COALESCE(outbox.refusal->>'message', '') AS message,
        count(*)::int AS count
      FROM archimancy_event_outbox outbox
      ${recoverableFilterWhereSql}
      GROUP BY outbox.refusal->>'code', outbox.refusal->>'message'
      ORDER BY count(*) DESC, code ASC, message ASC
      LIMIT 10`,
      filterParams,
    );
    const sampleRefusals: EventOutboxRefusalSample[] = sampleRows.map((row) => ({
      code: typeof row.code === 'string' ? row.code : '',
      message: typeof row.message === 'string' ? row.message : '',
      count: readInteger(row.count),
    }));

    const blockedPartitionRows = await tx.unsafe(
      `WITH matched_heads AS MATERIALIZED (
        SELECT DISTINCT ON (outbox.partition_key) outbox.partition_key, outbox.created_at, outbox.id
        FROM archimancy_event_outbox outbox
        ${recoverableFilterWhereSql}
        ORDER BY outbox.partition_key, outbox.created_at ASC, outbox.id ASC
      ),
      overall_heads AS MATERIALIZED (
        SELECT DISTINCT ON (outbox.partition_key)
          outbox.partition_key,
          outbox.created_at,
          outbox.id
        FROM archimancy_event_outbox outbox
        JOIN matched_heads mh ON mh.partition_key = outbox.partition_key
        WHERE outbox.published_at IS NULL AND outbox.refusal IS NOT NULL
        ORDER BY outbox.partition_key, outbox.created_at ASC, outbox.id ASC
      )
      SELECT
        oh.partition_key,
        oh.id AS earlier_refusal_id,
        oh.created_at::text AS earlier_refusal_created_at
      FROM overall_heads oh
      JOIN matched_heads mh ON mh.partition_key = oh.partition_key
      WHERE (oh.created_at, oh.id) < (mh.created_at, mh.id)
      ORDER BY oh.partition_key ASC`,
      filterParams,
    );
    const partitionsWithEarlierUnmatchedRefusal: EventOutboxRefusalBlockedPartition[] =
      blockedPartitionRows.map((row) => ({
        partitionKey: typeof row.partition_key === 'string' ? row.partition_key : '',
        earlierRefusalId: typeof row.earlier_refusal_id === 'string' ? row.earlier_refusal_id : '',
        earlierRefusalCreatedAt: readNullableString(row.earlier_refusal_created_at) ?? '',
      }));

    const downstreamRows = await tx.unsafe(
      `WITH matched_heads AS MATERIALIZED (
        SELECT DISTINCT ON (outbox.partition_key) outbox.partition_key, outbox.created_at, outbox.id
        FROM archimancy_event_outbox outbox
        ${recoverableFilterWhereSql}
        ORDER BY outbox.partition_key, outbox.created_at ASC, outbox.id ASC
      ),
      overall_heads AS MATERIALIZED (
        SELECT DISTINCT ON (outbox.partition_key)
          outbox.partition_key,
          outbox.created_at,
          outbox.id
        FROM archimancy_event_outbox outbox
        JOIN matched_heads mh ON mh.partition_key = outbox.partition_key
        WHERE outbox.published_at IS NULL AND outbox.refusal IS NOT NULL
        ORDER BY outbox.partition_key, outbox.created_at ASC, outbox.id ASC
      ),
      unblockable_heads AS (
        SELECT mh.partition_key, mh.created_at, mh.id
        FROM matched_heads mh
        JOIN overall_heads oh ON oh.partition_key = mh.partition_key
        WHERE (oh.created_at, oh.id) = (mh.created_at, mh.id)
      )
      SELECT count(*)::int AS blocked_downstream
      FROM archimancy_event_outbox outbox
      JOIN unblockable_heads uh ON uh.partition_key = outbox.partition_key
      WHERE outbox.published_at IS NULL
        AND outbox.refusal IS NULL
        AND (outbox.created_at, outbox.id) > (uh.created_at, uh.id)`,
      filterParams,
    );
    const blockedDownstream = readInteger(downstreamRows[0]?.blocked_downstream);

    if (!apply) {
      return {
        mode: 'dry-run' as const,
        matched,
        requeued: 0,
        remaining: matched,
        unrecoverableMissingStreamRow,
        distinctPartitions,
        blockedDownstream,
        oldestCreatedAt,
        newestCreatedAt,
        sampleRefusals,
        partitionsWithEarlierUnmatchedRefusal,
        requeuedIds: [],
      };
    }

    const updatedRows = await tx.unsafe(
      `WITH target AS (
        SELECT outbox.id, outbox.created_at, outbox.partition_key
        FROM archimancy_event_outbox outbox
        ${recoverableFilterWhereSql}
        ORDER BY outbox.created_at ASC, outbox.id ASC
        LIMIT $4
        FOR UPDATE SKIP LOCKED
      ),
      updated AS (
        UPDATE archimancy_event_outbox outbox
        SET refusal = NULL
        FROM target
        WHERE outbox.id = target.id
          AND outbox.created_at = target.created_at
        RETURNING outbox.id, outbox.partition_key, outbox.created_at
      )
      SELECT id, partition_key, created_at::text AS created_at
      FROM updated
      ORDER BY created_at ASC, id ASC`,
      [...filterParams, limit],
    );
    const requeuedIds = updatedRows
      .map((row) => (typeof row.id === 'string' ? row.id : ''))
      .filter((id) => id.length > 0);

    const remainingRows = await tx.unsafe(
      `SELECT count(*)::int AS remaining
      FROM archimancy_event_outbox outbox
      ${recoverableFilterWhereSql}`,
      filterParams,
    );
    const remaining = readInteger(remainingRows[0]?.remaining);

    if (requeuedIds.length > 0) {
      // PostgreSQL delivers NOTIFY strictly after COMMIT and discards it on ROLLBACK.
      await tx.unsafe("SELECT pg_notify('archimancy_outbox_ready', 'events')");
    }

    return {
      mode: 'apply' as const,
      matched,
      requeued: requeuedIds.length,
      remaining,
      unrecoverableMissingStreamRow,
      distinctPartitions,
      blockedDownstream,
      oldestCreatedAt,
      newestCreatedAt,
      sampleRefusals,
      partitionsWithEarlierUnmatchedRefusal,
      requeuedIds,
    };
  });

  return result;
}

/**
 * Settles an admitted command's outbox row with the event log's permanent
 * refusal. The relay takes it no more, and a call waiting for the command's
 * result reads the refusal instead of waiting for a delivery that cannot
 * happen. A row already settled is left as it is.
 */
export async function refuseCommandOutboxRow(
  sql: Pick<ApplicationPostgresSql, 'unsafe'>,
  id: string,
  refusal: ApplicationEventLogRefusal,
): Promise<void> {
  await sql.unsafe(
    'UPDATE archimancy_command_outbox SET published_at = now(), refusal = $2::text::jsonb WHERE id = $1 AND published_at IS NULL',
    [id, JSON.stringify(refusal)],
  );
}

/**
 * Records the event log's permanent refusal on an event's outbox row. No call
 * waits for an event, so the row stays unpublished: the relay passes over it
 * to the events behind it, retention keeps it, and operators see it until they
 * replay or dismiss it. A row already delivered is left as it is.
 */
export async function refuseEventOutboxRow(
  sql: Pick<ApplicationPostgresSql, 'unsafe'>,
  id: string,
  refusal: ApplicationEventLogRefusal,
): Promise<void> {
  await sql.unsafe(
    'UPDATE archimancy_event_outbox SET refusal = $2::text::jsonb WHERE id = $1 AND published_at IS NULL',
    [id, JSON.stringify(refusal)],
  );
}
