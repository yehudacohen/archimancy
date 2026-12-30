import { createHash } from 'node:crypto';
import { actor, UserError } from 'rivetkit';
import { db, type RawAccess } from 'rivetkit/db';

/** Fixed shard count for sharded workflow idempotency and admission index actors. */
export const defaultRivetWorkflowIdempotencyShardCount = 32;
/** Default batch limit per periodic SQLite TTL sweep inside a shard actor. */
export const defaultRivetWorkflowIdempotencySweepBatchLimit = 1_000;
/** Default interval between idle SQLite TTL sweeps while a shard retains entries. */
export const defaultRivetWorkflowIdempotencySweepIntervalMs = 5 * 60 * 1_000;
/** Short idle hibernation timeout (10s) matching other lightweight workflow actors. */
export const defaultRivetWorkflowIdempotencyShardSleepTimeoutMs = 10_000;

const backlogSweepRescheduleDelayMs = 1_000;

export interface RivetWorkflowIdempotencyShardEntry {
  readonly runId: string;
  readonly admittedAt: string;
  readonly expiresAt: number;
}

export interface RivetWorkflowIdempotencyShardResolveRequest {
  readonly lookupKey: string;
  readonly candidateRunId: string;
  readonly replayWindowSeconds: number;
  /** Optional preserved admission timestamp when mirroring a live legacy record. */
  readonly admittedAt?: string;
  /** Optional preserved expiry timestamp when mirroring a live legacy record. */
  readonly expiresAt?: number;
}

export interface RivetWorkflowIdempotencyShardResolveResult {
  readonly runId: string;
  readonly admittedAt: string;
  readonly replayed: boolean;
  readonly expiresAt: number;
}

export interface RivetWorkflowIdempotencyShardSweepResult {
  readonly deleted: number;
  readonly hasMore: boolean;
}

/** Deterministic SHA-256 shard index in `[0, shardCount - 1]`. */
export function rivetWorkflowIdempotencyShardIndex(
  contract: string,
  key: string,
  shardCount = defaultRivetWorkflowIdempotencyShardCount,
): number {
  if (!Number.isSafeInteger(shardCount) || shardCount < 1) {
    throw new Error('Rivet workflow idempotency shardCount must be a positive safe integer.');
  }
  return createHash('sha256').update(contract).update('\0').update(key).digest().readUInt32BE(0) % shardCount;
}

/** Collision-free composite lookup key inside a shard SQLite table. */
export function rivetWorkflowIdempotencyLookupKey(contract: string, key: string): string {
  return JSON.stringify([contract, key]);
}

/** Deterministic Rivet actor key for one fixed idempotency shard. */
export function rivetWorkflowIdempotencyShardKey(shard: number): [string, string] {
  if (!Number.isSafeInteger(shard) || shard < 0) {
    throw new Error(`Rivet workflow idempotency shard index must be a non-negative integer; got ${String(shard)}.`);
  }
  return ['__shard__', String(shard)];
}

interface ActorScheduleLike {
  list(): Promise<readonly { readonly action: string; readonly runAt?: number }[]>;
  at(timestamp: number, action: string, ...args: unknown[]): Promise<string>;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '');
}

function asInteger(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  return Number(value);
}

/**
 * Deletes up to `limit` strictly expired rows (`expires_at <= nowMs`) using the
 * `expires_at` index without relying on SQLite `DELETE ... LIMIT` compile flags.
 */
export async function sweepExpiredWorkflowIdempotencyEntries(
  database: Pick<RawAccess, 'execute'>,
  options: {
    readonly nowMs?: number;
    readonly limit?: number;
  } = {},
): Promise<RivetWorkflowIdempotencyShardSweepResult> {
  const nowMs = options.nowMs ?? Date.now();
  const limit = options.limit ?? defaultRivetWorkflowIdempotencySweepBatchLimit;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error(`Rivet idempotency sweep limit must be a positive safe integer; got ${String(limit)}.`);
  }
  const expiredRows = await database.execute(
    `SELECT lookup_key
     FROM archimancy_wf_idempotency_entries
     WHERE expires_at <= ?
     ORDER BY expires_at ASC
     LIMIT ?`,
    nowMs,
    limit,
  );
  if (expiredRows.length === 0) {
    return { deleted: 0, hasMore: false };
  }
  const keys = expiredRows.map((row) => asText(row.lookup_key));
  const placeholders = keys.map(() => '?').join(', ');
  await database.execute(
    `DELETE FROM archimancy_wf_idempotency_entries WHERE lookup_key IN (${placeholders})`,
    ...keys,
  );
  return { deleted: keys.length, hasMore: keys.length >= limit };
}

async function scheduleNextSweep(
  schedule: ActorScheduleLike | undefined,
  runAtMs: number,
  nowMs: number,
  options: { readonly rescheduling?: boolean } = {},
): Promise<boolean> {
  if (!schedule || !Number.isFinite(runAtMs)) return false;
  const targetAtMs = Math.max(nowMs, runAtMs);
  const existing = await schedule.list();
  if (
    existing.some((entry) => {
      if (entry.action !== 'sweepExpired' || typeof entry.runAt !== 'number') return false;
      if (options.rescheduling) return entry.runAt > nowMs + 500;
      return entry.runAt <= targetAtMs + 1_000;
    })
  ) {
    return false;
  }
  await schedule.at(targetAtMs, 'sweepExpired');
  return true;
}

/**
 * Fixed sharded Rivet index actor storing workflow idempotency keys, admission
 * pointers, and signal waiter mappings inside a single SQLite table per shard.
 *
 * Replaces per-key disposable 1-row `applicationWorkflowIdempotency` actors so
 * all workflow starts share at most `32` long-lived shard actors with bounded
 * periodic TTL sweeps. Never calls `c.destroy()`.
 */
export function createApplicationWorkflowIdempotencyShardActor(
  options: {
    readonly sleepTimeoutMs?: number;
    readonly sweepBatchLimit?: number;
    readonly sweepIntervalMs?: number;
  } = {},
) {
  const sweepBatchLimit = options.sweepBatchLimit ?? defaultRivetWorkflowIdempotencySweepBatchLimit;
  const sweepIntervalMs = options.sweepIntervalMs ?? defaultRivetWorkflowIdempotencySweepIntervalMs;
  if (!Number.isSafeInteger(sweepBatchLimit) || sweepBatchLimit < 1) {
    throw new Error(`Rivet idempotency sweepBatchLimit must be a positive safe integer; got ${String(sweepBatchLimit)}.`);
  }
  if (!Number.isSafeInteger(sweepIntervalMs) || sweepIntervalMs < 1) {
    throw new Error(`Rivet idempotency sweepIntervalMs must be a positive safe integer; got ${String(sweepIntervalMs)}.`);
  }

  return actor({
    options: { sleepTimeout: options.sleepTimeoutMs ?? defaultRivetWorkflowIdempotencyShardSleepTimeoutMs },
    onWake: async (c) => {
      const schedule = c.schedule;
      if (!schedule) return;
      c.keepAwake((async () => {
        const rows = await c.db.execute(
          'SELECT MIN(expires_at) AS next_expires_at FROM archimancy_wf_idempotency_entries',
        );
        const rawNext = rows[0]?.next_expires_at;
        if (rawNext === null || rawNext === undefined) return;
        const now = Date.now();
        await scheduleNextSweep(schedule, Math.min(asInteger(rawNext), now + sweepIntervalMs), now);
      })().catch(() => undefined));
    },
    db: db({
      async onMigrate(database) {
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_idempotency_entries (
          lookup_key TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          admitted_at TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        )`);
        await database.execute(`CREATE INDEX IF NOT EXISTS archimancy_wf_idempotency_entries_expires_at
          ON archimancy_wf_idempotency_entries (expires_at)`);
      },
    }),
    actions: {
      lookup: async (
        c,
        lookupKey: string,
      ): Promise<RivetWorkflowIdempotencyShardEntry | undefined> => {
        if (!lookupKey) return undefined;
        const now = Date.now();
        const rows = await c.db.execute(
          `SELECT run_id, admitted_at, expires_at
           FROM archimancy_wf_idempotency_entries
           WHERE lookup_key = ?`,
          lookupKey,
        );
        const current = rows[0];
        if (!current) return undefined;
        const expiresAt = asInteger(current.expires_at);
        if (expiresAt <= now) return undefined;
        return {
          runId: asText(current.run_id),
          admittedAt: asText(current.admitted_at),
          expiresAt,
        };
      },

      resolveOrAdmit: async (
        c,
        request: RivetWorkflowIdempotencyShardResolveRequest,
      ): Promise<RivetWorkflowIdempotencyShardResolveResult> => {
        if (!request.lookupKey) throw new UserError('lookupKey is required.');
        if (!request.candidateRunId) throw new UserError('candidateRunId is required.');
        if (!Number.isFinite(request.replayWindowSeconds)) {
          throw new UserError('replayWindowSeconds must be a finite number.');
        }
        const windowMs = Math.round(Math.max(1, request.replayWindowSeconds) * 1_000);
        const now = Date.now();
        const candidateExpiresAt = request.expiresAt !== undefined && Number.isSafeInteger(request.expiresAt) && request.expiresAt > now
          ? request.expiresAt
          : now + windowMs;
        if (!Number.isSafeInteger(candidateExpiresAt)) {
          throw new UserError('replayWindowSeconds exceeds the supported timestamp range.');
        }
        const candidateAdmittedAt = request.admittedAt && request.admittedAt.length > 0
          ? request.admittedAt
          : new Date(now).toISOString();

        const outcome = await c.db.transaction(async (database) => {
          const rows = await database.execute(
            `SELECT run_id, admitted_at, expires_at
             FROM archimancy_wf_idempotency_entries
             WHERE lookup_key = ?`,
            request.lookupKey,
          );
          const current = rows[0];
          if (current && asInteger(current.expires_at) > now) {
            return {
              runId: asText(current.run_id),
              admittedAt: asText(current.admitted_at),
              replayed: true,
              expiresAt: asInteger(current.expires_at),
            };
          }
          await database.execute(
            `INSERT INTO archimancy_wf_idempotency_entries (lookup_key, run_id, admitted_at, expires_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (lookup_key) DO UPDATE SET
               run_id = excluded.run_id,
               admitted_at = excluded.admitted_at,
               expires_at = excluded.expires_at`,
            request.lookupKey,
            request.candidateRunId,
            candidateAdmittedAt,
            candidateExpiresAt,
          );
          return {
            runId: request.candidateRunId,
            admittedAt: candidateAdmittedAt,
            replayed: false,
            expiresAt: candidateExpiresAt,
          };
        }, { name: 'archimancy.workflow.idempotency-shard' });

        await scheduleNextSweep(
          c.schedule,
          Math.min(outcome.expiresAt, now + sweepIntervalMs),
          now,
        ).catch(() => undefined);
        return outcome;
      },

      sweepExpired: async (c): Promise<RivetWorkflowIdempotencyShardSweepResult> => {
        const now = Date.now();
        const result = await c.db.transaction(
          async (database) => sweepExpiredWorkflowIdempotencyEntries(database, {
            nowMs: now,
            limit: sweepBatchLimit,
          }),
          { name: 'archimancy.workflow.idempotency-shard-sweep' },
        );
        if (result.hasMore) {
          await scheduleNextSweep(c.schedule, now + backlogSweepRescheduleDelayMs, now, { rescheduling: true }).catch(() => undefined);
          return result;
        }
        const remaining = await c.db.execute(
          'SELECT MIN(expires_at) AS next_expires_at FROM archimancy_wf_idempotency_entries',
        );
        const rawNext = remaining[0]?.next_expires_at;
        if (rawNext !== null && rawNext !== undefined) {
          const nextRunAt = Math.max(now + backlogSweepRescheduleDelayMs, Math.min(asInteger(rawNext), now + sweepIntervalMs));
          await scheduleNextSweep(c.schedule, nextRunAt, now, { rescheduling: true }).catch(() => undefined);
        }
        return result;
      },
    },
  });
}

/** Default `applicationWorkflowIdempotencyShard` actor instance. */
export const applicationWorkflowIdempotencyShard = createApplicationWorkflowIdempotencyShardActor();
