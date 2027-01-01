// The PostgreSQL store of `application.feed`, over the framework-migrated feed tables.
//
// Every feed operation is one transaction that first takes `SELECT ... FOR
// UPDATE` on the feed's cursor row, so poll, webhook delivery and resync never
// interleave. The handler runs inside the same transaction as a function-native
// participant: its model writes, the handled identities and the cursor move
// commit together. The store only verifies its tables and never issues DDL, so
// a feed workload's own login role needs no CREATE.

import { AsyncLocalStorage } from 'node:async_hooks';
import { timingSafeEqual } from 'node:crypto';
import { installApplicationInvocationAdmissionResolver, requireApplicationInvocationAdmission } from '@archimancy/client';
import { type ApplicationAdmissionInvocationContextV1, validateApplicationAdmissionContextV1 } from '@archimancy/core';
import { applicationPostgresFeedTables, sha256Hex } from '@archimancy/deployment-contract';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';
import { postgresFrameworkTablesPresent } from '@archimancy/runtime/postgres-schema';
import {
  type ApplicationFeedAutomaticResyncRecord, type ApplicationFeedDefinition, type ApplicationFeedLockedCursorRecord, type ApplicationFeedDeliveryResult, type ApplicationFeedPhase,
  type ApplicationFeedPollResult, type ApplicationFeedPruneHandledInput, type ApplicationFeedResyncOptions, type ApplicationFeedRuntime, type ApplicationFeedState,
  ApplicationFeedPausedError, ApplicationFeedShapeError, type ApplicationFeedStore, type ApplicationFeedStoreTransaction, applicationFeedResyncOptions, applicationFeedShapeRefusal,
  createApplicationFeedRuntime, sanitizeFeedDiagnosticText,
} from './application-feed.js';
// The generated HTTP worker answers a feed shape refusal as a typed route refusal.
export { applicationFeedShapeRefusal } from './application-feed.js';
import type { ApplicationRuntimeModelContract } from './application-models.js';
import { applicationRequestContextValues } from './command-principal.js';
import { runCurrentFunctionNativePostgresParticipant, withFunctionNativePostgresParticipants } from './function-native-postgres-participants.js';
import { readBoundedGatewayJsonObject } from './gateway-json.js';
import {
  applicationPostgresModelReadClients,
  functionNativePostgresModelTransactionRuntime,
  type FunctionNativePostgresModelEditExecution,
  withDeferredModelBookkeeping,
} from './model-command-postgres-runtime.js';
import { withApplicationNativeModelReadClients, withApplicationNativeModelTransactionRuntime } from './native-model-execution.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';
import {
  applicationAdmittedContextDigest,
  applicationRelationalChangeScopes,
  assertRelationalQueryWithinBudget,
  currentRelationalQueryBudget,
  remainingRelationalQueryBudgetMs,
  runWithRelationalQueryAbortSignal,
} from './relational-runtime.js';

const defaultCursorLockTimeoutMs = 5_000;
const defaultPruneBatchSize = 5_000;
const defaultPruneMaxBatches = 4;
const defaultPruneLockTimeoutMs = 2_000;
const defaultPruneStatementTimeoutMs = 5_000;
const maxPostgresStatementTimeoutMs = 2_147_483_647;
const feedTransactionTimeoutsSql =
  "SELECT pg_catalog.set_config($1, $2, true), CASE WHEN pg_catalog.current_setting($3) = '0' OR pg_catalog.current_setting($3)::pg_catalog.interval OPERATOR(pg_catalog.>) ($4::pg_catalog.text OPERATOR(pg_catalog.||) 'ms')::pg_catalog.interval THEN pg_catalog.set_config($3, $4::pg_catalog.text OPERATOR(pg_catalog.||) 'ms', true) ELSE pg_catalog.current_setting($3) END";

async function setFeedTransactionTimeouts(
  transaction: Pick<ApplicationPostgresTransactionSql, 'unsafe'>,
  lockTimeoutMs: number,
  statementTimeoutMs: number,
): Promise<void> {
  const boundedStatementTimeoutMs = Math.min(maxPostgresStatementTimeoutMs, Math.max(1, Math.trunc(statementTimeoutMs)));
  // Set transaction-local statement_timeout alongside lock_timeout (without matching
  // transaction_timeout) so PgBouncer transaction-pooled backends abort cleanly with 57014,
  // and never widen a shorter session/role/database statement_timeout.
  await transaction.unsafe(
    feedTransactionTimeoutsSql,
    ['lock_timeout', `${lockTimeoutMs}ms`, 'statement_timeout', String(boundedStatementTimeoutMs)],
  );
}

export class ApplicationFeedLockContentionError extends Error {
  readonly code = 'FEED_CURSOR_LOCK_CONTENTION';
  readonly retryable = true;
  constructor(readonly feed: string, readonly timeoutMs: number, cause?: unknown) {
    super(
      `FEED_CURSOR_LOCK_CONTENTION: feed ${feed} cursor lock wait exceeded ${timeoutMs}ms; retry.`,
      cause !== undefined ? { cause } : undefined,
    );
    this.name = 'ApplicationFeedLockContentionError';
  }
}

function positiveSafeInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`PostgreSQL feed store ${name} must be a positive safe integer.`);
  }
  return value;
}

function isPostgresLockTimeoutError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === 'object' && !seen.has(current); depth += 1) {
    seen.add(current);
    const code = Reflect.get(current, 'code') ?? Reflect.get(current, 'sqlState');
    if (code === '55P03') return true;
    current = Reflect.get(current, 'cause');
  }
  return false;
}

export interface PostgresApplicationFeedStoreOptions {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
  /** Bounded `SET LOCAL lock_timeout` when acquiring the feed cursor row (default 5000ms). */
  readonly cursorLockTimeoutMs?: number;
  /** Maximum rows deleted per statement during out-of-lock retention pruning (default 5000). */
  readonly pruneBatchSize?: number;
  /** Maximum bounded delete batches executed per retention prune call (default 4). */
  readonly pruneMaxBatches?: number;
}

export function createPostgresApplicationFeedStore(options: PostgresApplicationFeedStoreOptions): ApplicationFeedStore & {
  recordFailure(feed: string, reason: string, startedAt: string): Promise<void>;
} {
  if (!options.sql && !options.databaseUrl) throw new Error('PostgreSQL feed store requires sql or databaseUrl.');
  const cursorLockTimeoutMs = positiveSafeInteger(options.cursorLockTimeoutMs, defaultCursorLockTimeoutMs, 'cursorLockTimeoutMs');
  const pruneBatchSize = positiveSafeInteger(options.pruneBatchSize, defaultPruneBatchSize, 'pruneBatchSize');
  const pruneMaxBatches = positiveSafeInteger(options.pruneMaxBatches, defaultPruneMaxBatches, 'pruneMaxBatches');
  const ownsClient = !options.sql;
  // typecast: the guard above refuses a store with neither sql nor databaseUrl.
  const sql = options.sql ? Promise.resolve(options.sql) : createApplicationPostgresSql(options.databaseUrl as string);
  let preparation: Promise<void> | undefined;
  async function prepareStore() {
    if (!await postgresFrameworkTablesPresent(await sql, applicationPostgresFeedTables)) {
      throw new Error(`FEED_SCHEMA_MISSING: ${applicationPostgresFeedTables.join(', ')} are not migrated.`);
    }
  }
  return {
    prepare() {
      preparation ??= prepareStore().catch((cause: unknown) => {
        preparation = undefined;
        throw cause;
      });
      return preparation;
    },
    async transaction(feed, work) {
      return (await sql).begin(transaction =>
        withFunctionNativePostgresParticipants(transaction, () =>
          withDeferredModelBookkeeping(transaction, () => work(feedTransaction(transaction, feed, cursorLockTimeoutMs)))));
    },
    async pruneHandled(feed, input) {
      await pruneFeedRetentionBatched(await sql, feed, input, pruneBatchSize, pruneMaxBatches);
    },
    async read(feed) {
      const rows = await (await sql).unsafe(`SELECT COALESCE(c.generation, 1) generation, c.cursor,
        COALESCE(c.phase, 'polling') phase, c.resync_cursor, c.resync_since, c.resync_deltas_dropped, c.reset_reason, c.retire_generation, c.retire_cursor, c.automatic_resync, c.updated_at,
        control.paused, ${servingGenerationColumn('selected.feed')}
        FROM (VALUES ($1::text)) AS selected(feed)
        LEFT JOIN archimancy_feed_cursors c USING (feed)
        LEFT JOIN archimancy_feed_controls control USING (feed)
        WHERE c.feed IS NOT NULL OR control.feed IS NOT NULL`, [feed]);
      return rows[0] ? cursorRecord(rows[0]) : undefined;
    },
    async recordFailure(feed, reason, startedAt) {
      await (await sql).unsafe(`INSERT INTO archimancy_feed_controls (feed, last_failure, last_failure_at)
        VALUES ($1, $2, $3::timestamptz)
        ON CONFLICT (feed) DO UPDATE SET last_failure = EXCLUDED.last_failure, last_failure_at = EXCLUDED.last_failure_at
        WHERE archimancy_feed_controls.last_failure_at IS NULL OR archimancy_feed_controls.last_failure_at < EXCLUDED.last_failure_at`,
      [feed, reason, startedAt]);
    },
    async close() {
      if (ownsClient) await (await sql).end({ timeout: 5 });
    },
  };
}

async function pruneFeedRetentionBatched(
  client: ApplicationPostgresSql,
  feed: string,
  input: ApplicationFeedPruneHandledInput,
  batchSize: number,
  maxBatches: number,
): Promise<void> {
  const handledBeforeIso = input.handledBefore.toISOString();
  const hasUpperBound = input.aboveGeneration !== undefined;
  // Split OR predicates into single-range deletes so PostgreSQL can use the
  // (feed, generation, handled_at) index directly without bitmap OR scans.
  const handledQueries: ReadonlyArray<readonly [string, readonly unknown[]]> = [
    [
      `WITH doomed AS (
         SELECT ctid FROM archimancy_feed_handled
         WHERE feed = $1 AND generation < $2
         LIMIT $3
       )
       DELETE FROM archimancy_feed_handled h USING doomed WHERE h.ctid = doomed.ctid RETURNING 1`,
      [feed, input.belowGeneration, batchSize],
    ],
    ...(hasUpperBound
      ? [[
          `WITH doomed AS (
             SELECT ctid FROM archimancy_feed_handled
             WHERE feed = $1 AND generation > $2
             LIMIT $3
           )
           DELETE FROM archimancy_feed_handled h USING doomed WHERE h.ctid = doomed.ctid RETURNING 1`,
          [feed, input.aboveGeneration, batchSize],
        ] as const]
      : []),
    [
      `WITH doomed AS (
         SELECT ctid FROM archimancy_feed_handled
         WHERE feed = $1 AND generation = $2 AND handled_at < $3::timestamptz
         LIMIT $4
       )
       DELETE FROM archimancy_feed_handled h USING doomed WHERE h.ctid = doomed.ctid RETURNING 1`,
      [feed, input.generation, handledBeforeIso, batchSize],
    ],
  ];
  const versionsQueries: ReadonlyArray<readonly [string, readonly unknown[]]> = [
    [
      `WITH doomed AS (
         SELECT ctid FROM archimancy_feed_versions
         WHERE feed = $1 AND generation < $2
         LIMIT $3
       )
       DELETE FROM archimancy_feed_versions v USING doomed WHERE v.ctid = doomed.ctid RETURNING 1`,
      [feed, input.belowGeneration, batchSize],
    ],
    ...(hasUpperBound
      ? [[
          `WITH doomed AS (
             SELECT ctid FROM archimancy_feed_versions
             WHERE feed = $1 AND generation > $2
             LIMIT $3
           )
           DELETE FROM archimancy_feed_versions v USING doomed WHERE v.ctid = doomed.ctid RETURNING 1`,
          [feed, input.aboveGeneration, batchSize],
        ] as const]
      : []),
  ];

  // Each table gets its own independent maxBatches budget so a backlog in one
  // table cannot starve pruning of the other. Empty ranges advance without
  // consuming a batch slot (each range is probed at most once when empty).
  for (const tableQueries of [handledQueries, versionsQueries]) {
    let remaining = maxBatches;
    for (const [query, params] of tableQueries) {
      while (remaining > 0) {
        const deleted = await client.begin(async (tx) => {
          await setFeedTransactionTimeouts(tx, defaultPruneLockTimeoutMs, defaultPruneStatementTimeoutMs);
          const rows = await tx.unsafe(query, params);
          return rows.length;
        });
        if (deleted > 0) remaining -= 1;
        if (deleted < batchSize) break;
      }
      if (remaining <= 0) break;
    }
  }
}

function feedTransaction(
  transaction: ApplicationPostgresTransactionSql,
  feed: string,
  cursorLockTimeoutMs: number,
): ApplicationFeedStoreTransaction {
  return {
    async lock(startFrom) {
      const budget = currentRelationalQueryBudget();
      assertRelationalQueryWithinBudget(budget?.deadlineMs, budget?.signal);
      const remainingMs = remainingRelationalQueryBudgetMs(budget?.deadlineMs);
      if (remainingMs !== undefined) {
        await setFeedTransactionTimeouts(transaction, cursorLockTimeoutMs, remainingMs);
      } else {
        await transaction.unsafe('SELECT pg_catalog.set_config($1, $2, true)', ['lock_timeout', `${cursorLockTimeoutMs}ms`]);
      }
      try {
        // The first use creates generation 1, or takes `startFrom`'s committed poll cursor and current generation; a
        // concurrent first use waits on the insert and then locks the row.
        const inserted = await transaction.unsafe(`INSERT INTO archimancy_feed_cursors (feed, generation, phase, cursor)
SELECT $1, COALESCE(source.generation, 1), 'polling', source.cursor
FROM (VALUES (1)) AS one LEFT JOIN archimancy_feed_cursors source ON source.feed = $2
ON CONFLICT (feed) DO NOTHING RETURNING generation`, [feed, startFrom ?? null]);
        if (inserted[0]) {
          await transaction.unsafe(`INSERT INTO archimancy_feed_generations (feed, generation, reason, completed_at) VALUES ($1, $2, 'initial', now())
ON CONFLICT (feed, generation) DO NOTHING`, [feed, inserted[0].generation]);
        }
        const rows = await transaction.unsafe(`SELECT c.generation, c.cursor, c.phase, c.resync_cursor, c.resync_since, c.resync_deltas_dropped, c.reset_reason, c.retire_generation, c.retire_cursor,
          c.automatic_resync, c.updated_at, control.paused,
          ${servingGenerationColumn('c.feed')}
          FROM archimancy_feed_cursors c LEFT JOIN archimancy_feed_controls control USING (feed)
          WHERE c.feed = $1 FOR UPDATE OF c`, [feed]);
        if (!rows[0]) throw new Error(`Feed ${feed} cursor row is missing after creation.`);
        return cursorRecord(rows[0]);
      } catch (error) {
        if (isPostgresLockTimeoutError(error)) {
          throw new ApplicationFeedLockContentionError(feed, cursorLockTimeoutMs, error);
        }
        throw error;
      }
    },
    async handledDigests(generation, keys) {
      const rows = await transaction.unsafe(`SELECT key, digest FROM archimancy_feed_handled
        WHERE feed = $1 AND generation = $2 AND key = ANY($3::text[])`, [feed, generation, [...keys]]);
      return new Map(rows.flatMap(row => typeof row.key === 'string' && typeof row.digest === 'string' ? [[row.key, row.digest] as const] : []));
    },
    async recordHandled(generation, entries) {
      await transaction.unsafe(`INSERT INTO archimancy_feed_handled (feed, generation, key, digest)
        SELECT $1, $2, entry.key, entry.digest FROM unnest($3::text[], $4::text[]) AS entry(key, digest)`,
      [feed, generation, entries.map(({ key }) => key), entries.map(({ digest }) => digest)]);
    },
    async entityVersions(generation, entities) {
      const rows = await transaction.unsafe(`SELECT entity, version FROM archimancy_feed_versions
        WHERE feed = $1 AND generation = $2 AND entity = ANY($3::text[])`, [feed, generation, [...entities]]);
      return new Map(rows.flatMap(row => typeof row.entity === 'string' && Number.isSafeInteger(Number(row.version))
        ? [[row.entity, Number(row.version)] as const] : []));
    },
    async recordEntityVersions(generation, entries) {
      await transaction.unsafe(`INSERT INTO archimancy_feed_versions (feed, generation, entity, version)
        SELECT $1, $2, entry.entity, entry.version FROM unnest($3::text[], $4::bigint[]) AS entry(entity, version)
        ON CONFLICT (feed, generation, entity) DO UPDATE SET version = GREATEST(archimancy_feed_versions.version, EXCLUDED.version)`,
      [feed, generation, entries.map(({ entity }) => entity), entries.map(({ version }) => String(version))]);
    },
    async saveCursor(record) {
      await transaction.unsafe(`UPDATE archimancy_feed_cursors SET generation = $2, cursor = $3, phase = $4, resync_cursor = $5, reset_reason = $6,
        retire_generation = $7, retire_cursor = $8, automatic_resync = $9::text::jsonb, resync_since = $10, resync_deltas_dropped = $11, updated_at = now() WHERE feed = $1`,
        // The recovery is sent as text and parsed by PostgreSQL, so the column holds a JSON object, not a JSON string.
        [feed, record.generation, record.cursor ?? null, record.phase, record.resyncCursor ?? null, record.resetReason ?? null,
          record.retireGeneration ?? null, record.retireCursor ?? null,
          record.automaticResync === undefined ? null : JSON.stringify(record.automaticResync), record.resyncSince ?? null,
          record.resyncDeltasDropped === true]);
    },
    async startGeneration(generation, reason) {
      await transaction.unsafe(
        `INSERT INTO archimancy_feed_generations (feed, generation, reason) VALUES ($1, $2, $3)
         ON CONFLICT (feed, generation) DO UPDATE SET reason = EXCLUDED.reason, completed_at = NULL`,
        [feed, generation, reason],
      );
      await transaction.unsafe('DELETE FROM archimancy_feed_handled WHERE feed = $1 AND generation = $2', [feed, generation]);
      await transaction.unsafe('DELETE FROM archimancy_feed_versions WHERE feed = $1 AND generation = $2', [feed, generation]);
    },
    async completeGeneration(generation) {
      await transaction.unsafe('UPDATE archimancy_feed_generations SET completed_at = now() WHERE feed = $1 AND generation = $2', [feed, generation]);
    },
    async pruneHandled({ belowGeneration, aboveGeneration, generation, handledBefore }) {
      if (aboveGeneration !== undefined) {
        await transaction.unsafe(
          `DELETE FROM archimancy_feed_handled WHERE feed = $1 AND (generation < $2 OR generation > $5 OR (generation = $3 AND handled_at < $4::timestamptz))`,
          [feed, belowGeneration, generation, handledBefore.toISOString(), aboveGeneration],
        );
        await transaction.unsafe(
          'DELETE FROM archimancy_feed_versions WHERE feed = $1 AND (generation < $2 OR generation > $3)',
          [feed, belowGeneration, aboveGeneration],
        );
        return;
      }
      await transaction.unsafe(`DELETE FROM archimancy_feed_handled WHERE feed = $1 AND (generation < $2 OR (generation = $3 AND handled_at < $4::timestamptz))`,
        [feed, belowGeneration, generation, handledBefore.toISOString()]);
      await transaction.unsafe('DELETE FROM archimancy_feed_versions WHERE feed = $1 AND generation < $2', [feed, belowGeneration]);
    },
  };
}

/** The newest completed generation of a feed (generation 1 is recorded completed on first use). */
function servingGenerationColumn(feed: string): string {
  return `COALESCE((SELECT max(g.generation) FROM archimancy_feed_generations g WHERE g.feed = ${feed} AND g.completed_at IS NOT NULL), 1) serving_generation`;
}

function cursorRecord(row: Readonly<Record<string, unknown>>): ApplicationFeedLockedCursorRecord {
  const generation = Number(row.generation);
  const servingGeneration = Number(row.serving_generation);
  const phase = row.phase;
  if (!Number.isSafeInteger(generation) || generation < 1 || (phase !== 'polling' && phase !== 'resyncing')
    || !Number.isSafeInteger(servingGeneration) || servingGeneration < 1 || servingGeneration > generation) {
    throw new Error('Feed cursor row is invalid.');
  }
  const retireGeneration = row.retire_generation === null || row.retire_generation === undefined ? undefined : Number(row.retire_generation);
  if (retireGeneration !== undefined && (!Number.isSafeInteger(retireGeneration) || retireGeneration < 1 || retireGeneration > generation)) {
    throw new Error('Feed cursor row is invalid.');
  }
  const automaticResync = automaticResyncRecord(row.automatic_resync, generation);
  const updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : typeof row.updated_at === 'string' ? row.updated_at : undefined;
  return {
    generation, servingGeneration, phase: phase satisfies ApplicationFeedPhase,
    ...(row.paused === true ? { paused: true as const } : {}),
    ...(typeof row.cursor === 'string' ? { cursor: row.cursor } : {}),
    ...(typeof row.resync_cursor === 'string' ? { resyncCursor: row.resync_cursor } : {}),
    ...(typeof row.resync_since === 'string' ? { resyncSince: row.resync_since } : {}),
    ...(row.resync_deltas_dropped === true ? { resyncDeltasDropped: true as const } : {}),
    ...(typeof row.reset_reason === 'string' ? { resetReason: row.reset_reason } : {}),
    ...(retireGeneration === undefined ? {} : { retireGeneration }),
    ...(typeof row.retire_cursor === 'string' ? { retireCursor: row.retire_cursor } : {}),
    ...(automaticResync === undefined ? {} : { automaticResync }),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

/** The persisted automatic recovery, checked field by field; a malformed value refuses the row as any invalid field does. */
function automaticResyncRecord(value: unknown, rowGeneration: number): ApplicationFeedAutomaticResyncRecord | undefined {
  if (value === null || value === undefined) return undefined;
  const field = (name: string) => value && typeof value === 'object' ? Reflect.get(value, name) : undefined;
  const generation = field('generation'), reason = field('reason'), attempt = field('attempt'), windowStartedAt = field('windowStartedAt');
  const nextAttemptAt = field('nextAttemptAt'), error = field('error');
  const instant = (candidate: unknown) => typeof candidate === 'string' && Number.isFinite(Date.parse(candidate));
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1 || generation > rowGeneration
    || typeof reason !== 'string' || typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1
    || typeof windowStartedAt !== 'string' || !instant(windowStartedAt)
    || (nextAttemptAt !== undefined && (typeof nextAttemptAt !== 'string' || !instant(nextAttemptAt)))
    || (error !== undefined && typeof error !== 'string')) {
    throw new Error('Feed cursor row is invalid.');
  }
  return { generation, reason, attempt, windowStartedAt,
    ...(typeof nextAttemptAt === 'string' ? { nextAttemptAt } : {}), ...(typeof error === 'string' ? { error } : {}) };
}

/** One model a feed handler reaches, with the native lifecycle events its edits record. */
export interface ApplicationFeedWorkerModel {
  readonly runtime: ApplicationRuntimeModelContract;
  readonly lifecycleEvents?: FunctionNativePostgresModelEditExecution['lifecycleEvents'];
  readonly changeLogGranularity?: 'row' | 'invalidation' | 'none';
  readonly recordSnapshot?: boolean;
  readonly insertRecordSnapshot?: boolean;
}

export interface ApplicationFeedWorkerOptions<TItem extends object> {
  /** The feed's definition with its generated (hydrated) callbacks. */
  readonly definition: ApplicationFeedDefinition<TItem>;
  readonly databaseUrl: string;
  /** The models `handle`, `page.complete` and the resync callbacks reach; each page's edits join the page's transaction. */
  readonly models?: readonly ApplicationFeedWorkerModel[];
  /** The delete command of each model `handle` deletes (`Model.delete`, `Model.deleteMany`), nested in the page. */
  readonly deleteOperations?: FunctionNativePostgresModelEditExecution['deleteOperations'];
  /** The framework's internal operation secret: the bearer of every feed request and the key of its signed admission. */
  readonly internalSecret: string;
  /**
   * The framework's context secret, required when `models` is not empty: a page's model changes carry the
   * admitted context's digest and its relational change scopes, as every other admitted write does.
   */
  readonly contextSecret?: string;
  readonly maximumRequestBytes?: number;
  /** Maximum duration for one feed request before server-side abort and `statement_timeout` (default 300000ms). */
  readonly requestTimeoutMs?: number;
}

export interface ApplicationFeedWorker {
  readonly runtime: ApplicationFeedRuntime;
  /** The private HTTP boundary: `GET /healthz`, `GET /readyz` and `POST /v1/feed`. */
  handle(request: Request): Promise<Response>;
  close(): Promise<void>;
}

const feedRequestProtocol = 'archimancy.feedRequest/v1alpha1';
type FeedAction = 'poll' | 'resync' | 'cancelResync' | 'deliver' | 'state';
type FeedExecutionPhase = 'prepare' | 'lock' | 'fetch' | 'resync-page' | 'validate' | 'handle' | 'page-complete' | 'resync-complete' | 'resync-retire' | 'commit' | 'prune' | 'state';

const maxFeedLastFailureLength = 500;

function readErrorCode(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = Reflect.get(value, 'code');
  if (typeof raw === 'string' && raw.trim().length > 0) return sanitizeFeedDiagnosticText(raw, 80);
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return undefined;
}

function readUpstreamStatus(value: unknown): number | undefined {
  if (!value || typeof value !== 'object') return undefined;
  for (const key of ['upstreamStatus', 'status', 'statusCode'] as const) {
    const raw = Reflect.get(value, key);
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 100 && raw <= 599) return raw;
  }
  const response = Reflect.get(value, 'response');
  if (response && typeof response === 'object') {
    const raw = Reflect.get(response, 'status') ?? Reflect.get(response, 'statusCode');
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 100 && raw <= 599) return raw;
  }
  return undefined;
}

function feedFailureDiagnostics(
  error: unknown,
  reason: 'invalid-delivery' | 'conflicting-delivery' | 'feed-failed',
  phase: FeedExecutionPhase,
  refusal: ReturnType<typeof applicationFeedShapeRefusal>,
): {
  readonly code: string;
  readonly logFields: Readonly<Record<string, unknown>>;
  readonly lastFailure: string;
} {
  const errorName = error instanceof Error ? sanitizeFeedDiagnosticText(error.name || 'Error', 80) : typeof error;
  const rawCode = readErrorCode(error);
  const cause = error && typeof error === 'object' ? Reflect.get(error, 'cause') : undefined;
  const causeName = cause instanceof Error ? sanitizeFeedDiagnosticText(cause.name || 'Error', 80) : undefined;
  const causeCode = readErrorCode(cause);
  const causeMessage = cause instanceof Error && cause.message
    ? sanitizeFeedDiagnosticText(cause.message)
    : typeof cause === 'string' && cause.trim().length > 0
      ? sanitizeFeedDiagnosticText(cause)
      : undefined;
  const errorCode = rawCode ?? causeCode ?? 'feed_failed';
  const upstreamStatus = readUpstreamStatus(error) ?? readUpstreamStatus(cause);
  const errorMessage = refusal
    ? sanitizeFeedDiagnosticText(refusal.rule)
    : error instanceof Error && error.message
      ? sanitizeFeedDiagnosticText(error.message)
      : typeof error === 'string' && error.trim().length > 0
        ? sanitizeFeedDiagnosticText(error)
        : undefined;
  const metaParts = [
    `phase=${phase}`,
    ...(upstreamStatus !== undefined ? [`status=${upstreamStatus}`] : []),
    `code=${errorCode}`,
  ];
  const detailParts = [
    ...(errorMessage ? [`${errorName}: ${errorMessage}`] : [errorName]),
    ...(causeMessage ? [`cause=${causeName ?? 'Error'}: ${causeMessage}`] : []),
  ];
  const lastFailure = sanitizeFeedDiagnosticText(
    `${reason} [${metaParts.join(', ')}]: ${detailParts.join('; ')}`,
    maxFeedLastFailureLength,
  );
  return {
    code: rawCode ?? 'feed_failed',
    logFields: {
      reason,
      phase,
      errorName,
      errorCode,
      ...(errorMessage ? { errorMessage } : {}),
      ...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
      ...(causeName ? { causeName } : {}),
      ...(causeCode ? { causeCode } : {}),
      ...(causeMessage ? { causeMessage } : {}),
      ...(refusal ? { rule: refusal.rule } : {}),
    },
    lastFailure,
  };
}

/**
 * The generated feed worker's runtime: the PostgreSQL store over the feed tables, the feed semantics, and the
 * handler's model bindings joined to each page's transaction. A Model.edit in `handle` is a nested command of
 * the page, keyed by the feed, generation and item key, so it commits with the handled identity and the cursor;
 * one in `page.complete` is keyed by the page. The page records each delivery itself, so a write keyed by it
 * records no command of its own.
 */
/** How long a caller waits for one feed request. */
const feedRequestTimeoutMs = 300_000;

export function createApplicationFeedWorker<TItem extends object>(options: ApplicationFeedWorkerOptions<TItem>): ApplicationFeedWorker {
  if (!options.internalSecret) throw new Error('Feed worker requires the internal operation secret.');
  const internalAdmission = applicationFeedInternalAdmission(options.internalSecret);
  const { definition, databaseUrl } = options;
  const bindingId = `feed.${definition.id}`;
  const models = options.models ?? [];
  const runtimes = models.map(model => model.runtime);
  const contextSecret = options.contextSecret;
  if (models.length > 0 && !contextSecret) throw new Error('Feed worker with models requires the context secret.');
  // The page's changes run under the call's admission (a schedule, a route or a webhook), like any admitted write.
  const deliveryContextsByAdmission = new WeakMap<
    ApplicationAdmissionInvocationContextV1,
    NonNullable<FunctionNativePostgresModelEditExecution['delivery']['context']>
  >();
  const deliveryContext = (): FunctionNativePostgresModelEditExecution['delivery']['context'] => {
    const admission = requireApplicationInvocationAdmission();
    const cached = deliveryContextsByAdmission.get(admission);
    if (cached) return cached;
    const values = applicationRequestContextValues(admission.principal, admission.authorityRevision, admission.trustedContext.values);
    const digestSecret = contextSecret ?? '';
    const computed = {
      values,
      digest: applicationAdmittedContextDigest({ values, digestSecret }),
      changeScopes: applicationRelationalChangeScopes({ values, digestSecret }),
    };
    deliveryContextsByAdmission.set(admission, computed);
    return computed;
  };
  const writeModels = Object.fromEntries(models.map(model => [model.runtime.name, {
    ...(model.lifecycleEvents ? { lifecycleEvents: model.lifecycleEvents } : {}),
    ...(model.changeLogGranularity ? { changeLogGranularity: model.changeLogGranularity } : {}),
    ...(model.recordSnapshot !== undefined ? { recordSnapshot: model.recordSnapshot } : {}),
    ...(model.insertRecordSnapshot !== undefined ? { insertRecordSnapshot: model.insertRecordSnapshot } : {}),
  }]));
  // The callback's own result is returned (`resync.retire` answers its next step); `handle` and the `complete`s return nothing.
  const settle = <TResult>(run: () => TResult | PromiseLike<TResult>) => new Promise<TResult>((resolve, reject) => {
    try { resolve(run()); } catch (error) { reject(error); }
  });
  const readClientsByTransaction = new WeakMap<
    ApplicationPostgresTransactionSql,
    {
      readonly context: FunctionNativePostgresModelEditExecution['delivery']['context'];
      readonly clients: Awaited<ReturnType<typeof applicationPostgresModelReadClients>>;
    }
  >();
  const transactional = <TArguments extends unknown[], TResult>(callback: (...args: TArguments) => TResult | PromiseLike<TResult>,
    identity: (...args: TArguments) => string) =>
    (...args: TArguments): Promise<TResult> => models.length === 0 ? settle(() => callback(...args))
      : runCurrentFunctionNativePostgresParticipant(async (transaction) => {
        const id = identity(...args);
        const context = deliveryContext();
        const delivery = { id, idempotencyKey: id, input: null, ...(context ? { context } : {}) };
        const primary = models[0];
        if (!primary) throw new Error(`Feed ${definition.id} has no inferred model.`);
        const execution = (): FunctionNativePostgresModelEditExecution => ({ bindingId, model: primary.runtime, models: runtimes,
          outbox: [], databaseUrl, transaction, deliveryRecordedByOwner: true, delivery, writeModels,
          ...(options.deleteOperations ? { deleteOperations: options.deleteOperations } : {}),
          ...(primary.lifecycleEvents ? { lifecycleEvents: primary.lifecycleEvents } : {}),
          ...(primary.changeLogGranularity ? { changeLogGranularity: primary.changeLogGranularity } : {}),
          ...(primary.recordSnapshot !== undefined ? { recordSnapshot: primary.recordSnapshot } : {}),
          ...(primary.insertRecordSnapshot !== undefined ? { insertRecordSnapshot: primary.insertRecordSnapshot } : {}) });
        // Reads (get, find, findPage) run in the page's transaction and see its earlier writes. A Model.insert
        // is a nested create command of the page, a Model.edit a nested edit and a Model.delete a nested delete,
        // so they commit or roll back with it. Reuse the read clients across items sharing the same
        // (transaction, context) instead of rebuilding them per item.
        const cachedReadClients = readClientsByTransaction.get(transaction);
        const clients = cachedReadClients && cachedReadClients.context === context
          ? cachedReadClients.clients
          : await applicationPostgresModelReadClients(transaction, runtimes, context);
        if (!cachedReadClients || cachedReadClients.context !== context) {
          readClientsByTransaction.set(transaction, { context, clients });
        }
        return settle(() => withApplicationNativeModelReadClients(clients, () => withApplicationNativeModelTransactionRuntime(
          functionNativePostgresModelTransactionRuntime(execution), () => callback(...args))));
      });
  const executionPhase = new AsyncLocalStorage<{ phase: FeedExecutionPhase }>();
  const setPhase = (phase: FeedExecutionPhase): void => {
    const storeState = executionPhase.getStore();
    if (storeState) storeState.phase = phase;
  };
  const itemIdentity = (item: TItem, context: { readonly feed: { readonly generation: number } }) =>
    `feed-item:${sha256Hex(`${definition.id}\n${context.feed.generation}\n${definition.key(item)}`)}`;
  const resyncComplete = definition.resyncComplete;
  const resyncRetire = definition.resyncRetire;
  const transactionalResyncRetire = resyncRetire
    ? transactional(resyncRetire, (request: { readonly generation: number; readonly cursor: string | undefined }) =>
      `feed-retire:${sha256Hex(`${definition.id}\n${request.generation}\n${request.cursor ?? ''}`)}`)
    : undefined;
  const transactionalHandle = transactional(definition.handle, itemIdentity);
  // A page's completion is one nested delivery of the page, keyed by the page's own identity.
  const pageComplete = definition.pageComplete;
  const transactionalPageComplete = pageComplete
    ? transactional(pageComplete, (context: { readonly feed: { readonly generation: number }; readonly page: { readonly id: string } }) =>
      `feed-page:${sha256Hex(`${definition.id}\n${context.feed.generation}\n${context.page.id}`)}`)
    : undefined;
  const transactionalResyncComplete = resyncComplete
    ? transactional(resyncComplete, (request: { readonly generation: number }) => `feed-resync:${sha256Hex(`${definition.id}\n${request.generation}`)}`)
    : undefined;
  const hydratedDefinition: ApplicationFeedDefinition<TItem> = {
    ...definition,
    async fetch(input) {
      setPhase('fetch');
      const result = await definition.fetch(input);
      setPhase('validate');
      return result;
    },
    async resyncPage(input) {
      setPhase('resync-page');
      const result = await definition.resyncPage(input);
      setPhase('validate');
      return result;
    },
    async handle(item, context) {
      setPhase('handle');
      return transactionalHandle(item, context);
    },
    ...(transactionalPageComplete ? {
      async pageComplete(context) {
        setPhase('page-complete');
        return transactionalPageComplete(context);
      },
    } : {}),
    ...(transactionalResyncComplete ? {
      async resyncComplete(request, context) {
        setPhase('resync-complete');
        return transactionalResyncComplete(request, context);
      },
    } : {}),
    ...(transactionalResyncRetire ? {
      async resyncRetire(request, context) {
        setPhase('resync-retire');
        return transactionalResyncRetire(request, context);
      },
    } : {}),
  };
  const hydrated: ApplicationFeedDefinition<TItem> = Object.freeze(hydratedDefinition);
  const baseStore = createPostgresApplicationFeedStore({ databaseUrl });
  const store: typeof baseStore = {
    async prepare() {
      setPhase('prepare');
      return baseStore.prepare();
    },
    async read(feed) {
      return baseStore.read(feed);
    },
    async recordFailure(feed, reason, startedAt) {
      return baseStore.recordFailure(feed, reason, startedAt);
    },
    async close() {
      return baseStore.close();
    },
    async pruneHandled(feed, input) {
      setPhase('prune');
      return baseStore.pruneHandled?.(feed, input);
    },
    async transaction(feed, work) {
      setPhase('lock');
      return baseStore.transaction(feed, (transaction) => work({
        async lock(startFrom) {
          setPhase('lock');
          const record = await transaction.lock(startFrom);
          setPhase('validate');
          return record;
        },
        handledDigests: (generation, keys) => transaction.handledDigests(generation, keys),
        recordHandled: (generation, entries) => transaction.recordHandled(generation, entries),
        entityVersions: (generation, entities) => transaction.entityVersions(generation, entities),
        recordEntityVersions: (generation, entries) => transaction.recordEntityVersions(generation, entries),
        async saveCursor(record) {
          setPhase('commit');
          return transaction.saveCursor(record);
        },
        startGeneration: (generation, reason) => transaction.startGeneration(generation, reason),
        async completeGeneration(generation) {
          setPhase('commit');
          return transaction.completeGeneration(generation);
        },
        async pruneHandled(input) {
          setPhase('commit');
          return transaction.pruneHandled(input);
        },
      }));
    },
  };
  // One log line per committed page (the feed, the request's page count so far, rows and milliseconds), per source
  // reset, and per resync start, completion and failed automatic attempt.
  const runtime = createApplicationFeedRuntime({ definition: hydrated, store, log: event => console.log(JSON.stringify(event)) });
  const admissions = new AsyncLocalStorage<ApplicationAdmissionInvocationContextV1>();
  const disposeAdmission = installApplicationInvocationAdmissionResolver(() => admissions.getStore());
  const maximumRequestBytes = options.maximumRequestBytes ?? 4_194_304;
  const requestTimeoutMs = positiveSafeInteger(options.requestTimeoutMs, feedRequestTimeoutMs, 'requestTimeoutMs');
  const respond = (status: number, value: unknown) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
  let pollInFlight = false;
  return {
    runtime,
    async handle(request) {
      const path = new URL(request.url).pathname;
      if (request.method === 'GET' && (path === '/healthz' || path === '/live')) return respond(200, { ok: true, feed: definition.id });
      if (request.method === 'GET' && (path === '/readyz' || path === '/ready')) {
        try { await store.prepare(); return respond(200, { ok: true, feed: definition.id }); }
        catch (error) { return respond(503, { ok: false, error: error instanceof Error ? error.message.split(':')[0] : 'unavailable' }); }
      }
      if (request.method !== 'POST' || path !== '/v1/feed') return respond(404, { error: 'not_found' });
      if (!bearerMatches(request.headers.get('authorization'), options.internalSecret)) return respond(401, { error: 'unauthorized' });
      const body = await readBoundedGatewayJsonObject(request, maximumRequestBytes);
      if (!body.ok) return respond(body.error === 'request_too_large' ? 413 : 400, { error: body.error });
      const { apiVersion, feed, action, items, admission, restart } = body.value;
      if (apiVersion !== feedRequestProtocol || feed !== definition.id) return respond(400, { error: 'invalid_request' });
      if (action !== 'poll' && action !== 'resync' && action !== 'cancelResync' && action !== 'deliver' && action !== 'state') return respond(400, { error: 'invalid_action' });
      if (action === 'deliver' && !Array.isArray(items)) return respond(400, { error: 'invalid_items' });
      if (restart !== undefined && (action !== 'resync' || typeof restart !== 'boolean')) return respond(400, { error: 'invalid_restart' });
      if (typeof admission !== 'string') return respond(401, { error: 'admission_required' });
      let admitted: ApplicationAdmissionInvocationContextV1;
      try { admitted = await internalAdmission.verify(admission); }
      catch { return respond(401, { error: 'admission_invalid' }); }
      const startedAt = new Date().toISOString();
      const timeoutController = new AbortController();
      const timeoutTimer = setTimeout(() => {
        timeoutController.abort(new DOMException(`Feed ${definition.id} request exceeded ${requestTimeoutMs}ms.`, 'TimeoutError'));
      }, requestTimeoutMs);
      timeoutTimer.unref?.();
      const requestTimeoutSignal = timeoutController.signal;
      const requestSignal = AbortSignal.any([request.signal, requestTimeoutSignal]);
      const deadlineMs = Date.now() + requestTimeoutMs;
      const phaseState: { phase: FeedExecutionPhase } = { phase: action === 'state' ? 'state' : 'prepare' };
      try {
        // Skip overlapping scheduled poll ticks while a poll is already draining on this worker,
        // preventing duplicate upstream fetches and FOR UPDATE lock queues without dropping webhooks or resyncs.
        if (action === 'poll' && pollInFlight) {
          try {
            const current = await executionPhase.run({ phase: 'state' }, () =>
              admissions.run(admitted, () => runWithRelationalQueryAbortSignal(
                requestSignal,
                () => runtime.state(),
                deadlineMs,
                { budgetSignal: requestTimeoutSignal, callerSignal: request.signal },
              )));
            return respond(200, {
              ok: true,
              result: Object.freeze({
                generation: current.generation,
                phase: current.phase,
                ...(current.cursor === undefined ? {} : { cursor: current.cursor }),
                pages: 0,
                handled: 0,
                duplicates: 0,
                ...(current.phase === 'resyncing' && current.resyncCursor !== undefined ? { resyncCursor: current.resyncCursor } : {}),
                ...(current.paused ? { paused: true as const } : {}),
                ...(current.resetRequired ? { resetRequired: current.resetRequired } : {}),
                ...(current.retiring ? { retiring: current.retiring } : {}),
                ...(current.automaticResync ? { automaticResync: current.automaticResync } : {}),
              }),
            });
          } catch (error) {
            const diagnostics = feedFailureDiagnostics(error, 'feed-failed', 'state', undefined);
            console.error(JSON.stringify({ event: 'archimancy.feed.requestFailed', feed: definition.id, action, ...diagnostics.logFields }));
            if (requestTimeoutSignal.aborted) return respond(504, { ok: false, error: diagnostics.code });
            if (request.signal.aborted) return respond(499, { ok: false, error: diagnostics.code });
            return respond(500, { ok: false, error: diagnostics.code });
          }
        }
        if (action === 'poll') pollInFlight = true;
        try {
          const result = await executionPhase.run(phaseState, () =>
            admissions.run(admitted, () =>
              runWithRelationalQueryAbortSignal(
                requestSignal,
                // typecast: the deliver branch above refused a non-array items value.
                () => action === 'deliver' ? runtime.deliver(items as readonly unknown[])
                  : action === 'poll' ? runtime.poll()
                    : action === 'resync' ? runtime.resync(restart === true ? { restart: true } : {})
                      : action === 'cancelResync' ? runtime.cancelResync()
                        : runtime.state(),
                deadlineMs,
                { budgetSignal: requestTimeoutSignal, callerSignal: request.signal },
              )));
          return respond(200, { ok: true, result });
        } catch (error) {
          if (error instanceof ApplicationFeedPausedError) return respond(503, { ok: false, error: error.code });
          // A shape refusal names the feed, action and rule, never the source's data; the caller re-raises it typed.
          const refusal = applicationFeedShapeRefusal(error);
          const rawCode = readErrorCode(error);
          const reason = refusal ? 'invalid-delivery' : rawCode === 'FEED_ITEM_CONFLICT' ? 'conflicting-delivery' : 'feed-failed';
          const diagnostics = feedFailureDiagnostics(error, reason, phaseState.phase, refusal);
          console.error(JSON.stringify({ event: 'archimancy.feed.requestFailed', feed: definition.id, action, ...diagnostics.logFields }));
          if (action !== 'state') {
            await store.recordFailure(definition.id, diagnostics.lastFailure, startedAt).catch(() => {});
          }
          if (refusal) return respond(502, { ok: false, error: diagnostics.code, refusal });
          if (diagnostics.code === 'FEED_CURSOR_LOCK_CONTENTION') {
            return Response.json(
              { ok: false, error: diagnostics.code, retryable: true },
              { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '1' } },
            );
          }
          if (requestTimeoutSignal.aborted) return respond(504, { ok: false, error: diagnostics.code });
          if (request.signal.aborted) return respond(499, { ok: false, error: diagnostics.code });
          return respond(diagnostics.code === 'FEED_ITEM_CONFLICT' ? 409 : 500, { ok: false, error: diagnostics.code });
        } finally {
          if (action === 'poll') pollInFlight = false;
        }
      } finally {
        clearTimeout(timeoutTimer);
      }
    },
    async close() { disposeAdmission(); await store.close(); },
  };
}

/**
 * One occurrence of a feed's poll schedule. A poll that ends with a resync still running (its request spent the resync
 * budget) is followed at once by the next, while each makes progress and the occurrence's admission leaves time for a
 * whole request; the schedule skips its ticks meanwhile. Without this a resync waited for the next tick after every
 * request.
 */
export async function pollApplicationFeedOccurrence(
  feed: Pick<ApplicationFeedRuntime, 'poll'>,
  admission: ApplicationAdmissionInvocationContextV1,
  options: { readonly now?: () => number; readonly requestMs?: number } = {},
): Promise<ApplicationFeedPollResult> {
  const now = options.now ?? Date.now;
  const requestMs = options.requestMs ?? feedRequestTimeoutMs;
  // An admission without an expiry gives no bound to continue within: the next tick continues instead.
  const expiresAt = admission.principal.expiresAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(admission.principal.expiresAt);
  for (;;) {
    const result = await feed.poll();
    const continuing = result.phase === 'resyncing' && !result.paused && result.resetRequired === undefined && result.pages > 0;
    if (!continuing || !(now() + requestMs < expiresAt)) return result;
  }
}

/** Calls a feed worker over its private boundary; the caller supplies the admission it runs under. */
export function createApplicationFeedRuntimeClient(options: {
  readonly feed: string;
  readonly endpoint: () => string;
  readonly internalSecret: () => string;
  /** The admission the call runs under: the caller's current one by default. */
  readonly admission?: () => ApplicationAdmissionInvocationContextV1;
  readonly timeoutMs?: number;
}): ApplicationFeedRuntime {
  const call = async <T>(action: FeedAction, items?: readonly unknown[], restart?: boolean): Promise<T> => {
    const secret = options.internalSecret();
    const admission = (options.admission ?? requireApplicationInvocationAdmission)();
    const response = await fetch(new URL('/v1/feed', options.endpoint()), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ apiVersion: feedRequestProtocol, feed: options.feed, action,
        ...(items ? { items } : {}), ...(restart ? { restart } : {}), admission: await applicationFeedInternalAdmission(secret).sign(admission) }),
      signal: AbortSignal.timeout(options.timeoutMs ?? feedRequestTimeoutMs),
    });
    const value: unknown = await response.json().catch(() => undefined);
    const result = value && typeof value === 'object' ? Reflect.get(value, 'result') : undefined;
    // typecast: the feed worker returns the ApplicationFeedRuntime result of the requested action.
    if (response.ok && result && typeof result === 'object') return result as T;
    const code = value && typeof value === 'object' ? Reflect.get(value, 'error') : undefined;
    const refusal = code === 'APPLICATION_FEED_SHAPE_REFUSED' && value && typeof value === 'object'
      ? applicationFeedShapeRefusal(Reflect.get(value, 'refusal')) : undefined;
    if (refusal) throw new ApplicationFeedShapeError(refusal);
    throw Object.assign(new Error(`Feed ${options.feed} ${action} failed with HTTP ${response.status}: ${typeof code === 'string' ? code : 'request-failed'}`),
      { code: typeof code === 'string' ? code : 'feed_failed', status: response.status });
  };
  return Object.freeze({
    poll: () => call<ApplicationFeedPollResult>('poll'),
    resync: (resyncOptions?: ApplicationFeedResyncOptions) =>
      call<ApplicationFeedPollResult>('resync', undefined, applicationFeedResyncOptions(options.feed, resyncOptions).restart),
    cancelResync: () => call<{ readonly cancelled: boolean; readonly generation: number; readonly phase: ApplicationFeedPhase }>('cancelResync'),
    deliver: (items: readonly unknown[]) => call<ApplicationFeedDeliveryResult>('deliver', items),
    state: () => call<ApplicationFeedState>('state'),
  });
}

/** The signed admission envelope a feed call carries, keyed by the internal operation secret. */
export function applicationFeedInternalAdmission(secret: string): {
  sign(admission: ApplicationAdmissionInvocationContextV1): Promise<string>;
  verify(envelope: string): Promise<ApplicationAdmissionInvocationContextV1>;
} {
  const codec = createSignedEnvelopeCodec({
    purpose: 'archimancy.feed-admission/v1',
    keys: staticSignedEnvelopeKeyProvider({ current: { id: 'application-internal-operation', key: signedEnvelopeUtf8Key(secret) } }),
    validatePayload: value => validateApplicationAdmissionContextV1(value),
    maximumEncodedBytes: 32_768,
    maximumLifetimeMs: 60_000,
  });
  return {
    sign: admission => codec.sign(admission, { expiresInMs: 60_000 }),
    verify: async envelope => (await codec.verify(envelope)).payload,
  };
}

function bearerMatches(header: string | null, expected: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const actual = Buffer.from(header.slice('Bearer '.length));
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}
