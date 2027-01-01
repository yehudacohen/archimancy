// typecast-file-boundary: SQLite JSON columns and workflow step/child outcomes are written by this shard actor and returned through typed workflow contracts.
import {
  ApplicationDurableError,
  type ApplicationWorkflowExecutionFailure,
  type ApplicationWorkflowPhase,
  isApplicationDurableError,
} from '@archimancy/archimancy/workflow-runtime';
import { actor, UserError } from 'rivetkit';
import { db, type RawAccess } from 'rivetkit/db';
import { compactRivetRunId } from './actor-key.js';
import { tryIncrementalVacuum } from './event-stream-actor.js';
import { createRivetWorkflowTaskSlots, type RivetWorkflowTaskSlots } from './task-slots.js';
import { isTransientRivetCapacityError, rivetRetryAfterHintMs } from './transient-capacity.js';
import {
  defaultRivetWorkflowStepTimeoutMs,
  deterministicCatchupJitterMs,
  type RivetWorkflowActorCallbacks,
  type RivetWorkflowChildOptions,
  type RivetWorkflowContinueAsNewOptions,
  type RivetWorkflowExecutionContext,
  RivetWorkflowNonRetryableError,
  type RivetWorkflowObservationRecord,
  type RivetWorkflowParentRef,
  type RivetWorkflowStartRequest,
  type RivetWorkflowStartResult,
  type RivetWorkflowStepOptions,
  type RivetWorkflowStoredMetadata,
  type RivetWorkflowWaitForOptions,
  readSqliteUserVersion,
  resolveRivetCatchupSpreadMs,
  rivetWorkflowSqliteBlobSpillThresholdBytes,
  rivetWorkflowStepRetries,
  rivetWorkflowStepRetryDelayMs,
  rivetWorkflowStepTransientRetries,
  rivetWorkflowTransientRetryDelayMs,
} from './workflow-run-actor.js';

/** Schema version stored in SQLite `PRAGMA user_version` for workflow shard actors. */
export const rivetWorkflowShardSchemaVersion = 1;

const defaultIdempotencyRetentionMs = 24 * 60 * 60 * 1_000;
const defaultCompletedRunRetentionMs = 6 * 60 * 60 * 1_000;
const defaultRetentionPurgeBatchLimit = 500;
const defaultCancelDrainBatchSize = 8;
const defaultMaxCancelDrainAttempts = 8;
const defaultSettledChildDestroyGraceMs = 1_000;
const defaultOrphanedChildMaxRetentionMs = 7 * 24 * 60 * 60 * 1_000;
const defaultChildPollIntervalMs = 5_000;
const defaultIncrementalVacuumPages = 64;
const defaultTickDispatchBatchLimit = 64;
const stalePastAlarmThresholdMs = 5_000;
const shardRunFailureRetryBaseMs = 1_000;
const shardRunFailureRetryMaxMs = 60_000;

export interface RivetWorkflowShardStartRequest extends RivetWorkflowStartRequest {
  readonly idempotencyKey?: string;
  readonly idempotencyRetentionMs?: number;
}

export interface RivetWorkflowShardStartResult extends RivetWorkflowStartResult {
  readonly deduplicated: boolean;
}

export interface RivetWorkflowShardCancelResult {
  readonly cancelled: boolean;
}

export interface RivetWorkflowShardSignalWaiter {
  readonly signalId: string;
  readonly contract: string;
  readonly runId: string;
  readonly expiresAtMs: number;
}

export interface RivetWorkflowShardStats {
  readonly runsByPhase: Readonly<Record<string, number>>;
  readonly steps: number;
  readonly stepBlobs: number;
  readonly signals: number;
  readonly children: number;
  readonly timers: number;
  readonly idempotencyKeys: number;
  readonly signalWaiters: number;
  readonly activeInProcessRuns: number;
  readonly armedAlarms: number;
}

export interface RivetWorkflowShardActorOptions {
  readonly sleepTimeoutMs?: number;
  readonly durableSlots?: number;
  readonly taskSlots?: number;
  readonly catchupSpreadMs?: number;
  readonly retentionPurgeBatchLimit?: number;
  readonly completedRunRetentionMs?: number;
  readonly idempotencyRetentionMs?: number;
  readonly cancelDrainBatchSize?: number;
  /** Retained for backward compatibility; cancel drain retries with capped exponential backoff until every child is cancelled. */
  readonly maxCancelDrainAttempts?: number;
  /** Base delay in milliseconds for cancel drain exponential backoff (default `1_000`). */
  readonly cancelRetryBaseMs?: number;
  /** Maximum delay in milliseconds for cancel drain exponential backoff (default `60_000`). */
  readonly maxCancelDrainBackoffMs?: number;
  /** Grace window in milliseconds after `ackSettled` before a settled child summary row is purged (default `1_000`). */
  readonly settledChildDestroyGraceMs?: number;
  /** Safety ceiling in milliseconds before an orphaned un-acked child summary row is purged (default 7 days). */
  readonly orphanedChildMaxRetentionMs?: number;
  readonly childPollIntervalMs?: number;
  readonly incrementalVacuumPages?: number;
  readonly tickDispatchBatchLimit?: number;
  readonly blobSpillThresholdBytes?: number;
  /** Optional override for test clocks. */
  readonly nowMs?: () => number;
  /** Optional observer invoked whenever a Rivet `tick` alarm is scheduled. */
  readonly onAlarmScheduled?: (runAtMs: number) => void;
  /**
   * Optional runId generator used for child, detached, and continuation runs.
   * When workflow sharding is enabled, the host supplies a generator that emits
   * `ws<NN>_...` IDs routed deterministically to the target contract's shard.
   */
  readonly mintRunId?: (kind: 'child' | 'detach' | 'cont', contract: string, seed: string) => string;
}

interface InProcessStepEntry {
  readonly controller: AbortController;
  readonly parentRunController: AbortController;
  observedInFlight: boolean;
}

interface ShardAlarmSchedule {
  at(timestamp: number, action: string): Promise<string>;
  list(): Promise<readonly { readonly action: string; readonly runAt: number }[]>;
}

interface ShardVars {
  readonly activeRuns: Set<string>;
  readonly cancelControllers: Map<string, AbortController>;
  readonly inProcessRunningSteps: Map<string, InProcessStepEntry>;
  readonly activeRunStepControllers: Map<string, Set<AbortController>>;
  readonly pendingWakeRuns: Set<string>;
  firingCount: number;
  lastTickCompletedMs: number;
  armChain: Promise<void>;
  tickRunning: boolean;
}

interface ShardDbContext {
  readonly actorId: string;
  readonly db: Pick<RawAccess, 'execute' | 'transaction'>;
  readonly vars: ShardVars;
  readonly schedule: ShardAlarmSchedule;
  readonly abortSignal?: AbortSignal;
  readonly keepAwake?: (promise: Promise<unknown>) => void;
}

interface RunRow {
  readonly runId: string;
  readonly contract: string;
  readonly workflowRevision: string;
  readonly phase: ApplicationWorkflowPhase;
  readonly inputJson: string;
  readonly metadataJson: string;
  readonly progressJson: string | undefined;
  readonly resultJson: string | undefined;
  readonly errorJson: string | undefined;
  readonly durableErrorJson: string | undefined;
  readonly cancelled: boolean;
  readonly scheduledAt: number | undefined;
  readonly expiresAt: number | undefined;
  readonly admittedAt: string;
  readonly startedAt: string | undefined;
  readonly finishedAt: string | undefined;
  readonly continuedToRunId: string | undefined;
  readonly isChild: boolean;
  readonly parentContract: string | undefined;
  readonly parentRunId: string | undefined;
  readonly parentChildKey: string | undefined;
  readonly parentSettledAt: number | undefined;
  readonly retainUntil: number | undefined;
  readonly wakeAtMs: number | undefined;
  readonly lastError: string | undefined;
  readonly backoffAttempts: number;
}

interface StepRow {
  readonly status: string;
  readonly resultJson: string | undefined;
  readonly blobKey: string | undefined;
  readonly errorJson: string | undefined;
  readonly attempts: number;
  readonly countedFailures: number;
  readonly transientRetries: number;
}

interface ChildRow {
  readonly childKey: string;
  readonly contract: string;
  readonly childRunId: string;
  readonly startDispatched: boolean;
  readonly settled: boolean;
  readonly cancelDispatched: boolean;
  readonly cancelAttempts: number;
  readonly outcomeJson: string | undefined;
  readonly outcomeBlobKey: string | undefined;
}

interface StoredErrorEnvelope {
  readonly kind: 'durable' | 'nonRetryable' | 'generic';
  readonly name: string;
  readonly message: string;
  readonly payload?: object;
  readonly code?: string;
}

interface StoredChildOutcomeEnvelope {
  readonly phase: ApplicationWorkflowPhase;
  readonly result?: object;
  readonly error?: ApplicationWorkflowExecutionFailure;
  readonly durableError?: { readonly name: string; readonly payload: object; readonly message: string };
}

/** Internal sentinel thrown to release JS stack/slots while a run waits on a durable timer or signal. */
class WorkflowParkedSentinel {
  readonly wakeAtMs: number | undefined;
  constructor(wakeAtMs?: number) {
    this.wakeAtMs = wakeAtMs;
  }
}

/** Internal sentinel thrown after `continueAsNew` commits the terminal transition and next run. */
class WorkflowContinueAsNewSentinel {
  readonly nextRunId: string;
  constructor(nextRunId: string) {
    this.nextRunId = nextRunId;
  }
}

/** Internal sentinel thrown when a cancelled run stops executing. */
class WorkflowCancelledSentinel extends Error {
  constructor(message = 'Workflow run was cancelled.') {
    super(message);
    this.name = 'WorkflowCancelledSentinel';
  }
}

/** Migrates the sharded workflow actor SQLite schema with a single-statement `PRAGMA user_version` fast path. */
export async function migrateWorkflowShardDatabase(database: Pick<RawAccess, 'execute'>): Promise<void> {
  const version = await readSqliteUserVersion(database);
  if (version >= rivetWorkflowShardSchemaVersion) return;

  try {
    await database.execute('PRAGMA auto_vacuum = INCREMENTAL');
  } catch {
    // Best-effort header pragma; onWake promotes empty DBs when onMigrate ran in a savepoint.
  }

  await database.execute(`CREATE TABLE IF NOT EXISTS wf_runs (
    run_id TEXT PRIMARY KEY,
    contract TEXT NOT NULL,
    workflow_revision TEXT NOT NULL,
    phase TEXT NOT NULL,
    input_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    progress_json TEXT,
    result_json TEXT,
    error_json TEXT,
    durable_error_json TEXT,
    cancelled INTEGER NOT NULL DEFAULT 0,
    scheduled_at INTEGER,
    expires_at INTEGER,
    admitted_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    continued_to_run_id TEXT,
    is_child INTEGER NOT NULL DEFAULT 0,
    parent_contract TEXT,
    parent_run_id TEXT,
    parent_child_key TEXT,
    parent_settled_at INTEGER,
    retain_until INTEGER,
    wake_at_ms INTEGER,
    last_error TEXT,
    backoff_attempts INTEGER NOT NULL DEFAULT 0
  )`);
  await database.execute('CREATE INDEX IF NOT EXISTS wf_runs_retain_until_idx ON wf_runs (retain_until) WHERE retain_until IS NOT NULL');

  await database.execute(`CREATE TABLE IF NOT EXISTS wf_steps (
    run_id TEXT NOT NULL,
    step_key TEXT NOT NULL,
    status TEXT NOT NULL,
    result_json TEXT,
    blob_key TEXT,
    error_json TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    counted_failures INTEGER NOT NULL DEFAULT 0,
    transient_retries INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (run_id, step_key)
  )`);

  await database.execute(`CREATE TABLE IF NOT EXISTS wf_step_blobs (
    run_id TEXT NOT NULL,
    blob_key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    PRIMARY KEY (run_id, blob_key)
  )`);

  await database.execute(`CREATE TABLE IF NOT EXISTS wf_signals (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    signal_name TEXT NOT NULL,
    payload_json TEXT,
    metadata_json TEXT,
    consumed INTEGER NOT NULL DEFAULT 0,
    received_at_ms INTEGER NOT NULL
  )`);
  await database.execute('CREATE INDEX IF NOT EXISTS wf_signals_lookup_idx ON wf_signals (run_id, signal_name, consumed, seq)');

  await database.execute(`CREATE TABLE IF NOT EXISTS wf_children (
    run_id TEXT NOT NULL,
    child_key TEXT NOT NULL,
    contract TEXT NOT NULL,
    child_run_id TEXT NOT NULL,
    start_dispatched INTEGER NOT NULL DEFAULT 0,
    settled INTEGER NOT NULL DEFAULT 0,
    cancel_dispatched INTEGER NOT NULL DEFAULT 0,
    cancel_attempts INTEGER NOT NULL DEFAULT 0,
    outcome_json TEXT,
    outcome_blob_key TEXT,
    created_at_ms INTEGER NOT NULL,
    PRIMARY KEY (run_id, child_key)
  )`);

  await database.execute(`CREATE TABLE IF NOT EXISTS wf_timers (
    run_id TEXT NOT NULL,
    timer_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    wake_at_ms INTEGER NOT NULL,
    PRIMARY KEY (run_id, timer_key)
  )`);
  await database.execute('CREATE INDEX IF NOT EXISTS wf_timers_wake_at_idx ON wf_timers (wake_at_ms)');

  await database.execute(`CREATE TABLE IF NOT EXISTS wf_idempotency (
    contract TEXT NOT NULL,
    idem_key TEXT NOT NULL,
    run_id TEXT NOT NULL,
    admitted_at TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    PRIMARY KEY (contract, idem_key)
  )`);
  await database.execute('CREATE INDEX IF NOT EXISTS wf_idempotency_expires_at_idx ON wf_idempotency (expires_at_ms)');

  await database.execute(`CREATE TABLE IF NOT EXISTS wf_signal_waiters (
    signal_id TEXT PRIMARY KEY,
    contract TEXT NOT NULL,
    run_id TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL
  )`);
  await database.execute('CREATE INDEX IF NOT EXISTS wf_signal_waiters_expires_at_idx ON wf_signal_waiters (expires_at_ms)');

  await database.execute(`PRAGMA user_version = ${String(rivetWorkflowShardSchemaVersion)}`);
}

/** Promotes newly created empty shard databases to `auto_vacuum = INCREMENTAL` when `onMigrate` ran in a savepoint. */
export async function ensureEmptyWorkflowShardIncrementalAutoVacuum(
  database: Pick<RawAccess, 'execute'>,
): Promise<boolean> {
  try {
    const modeRows = await database.execute('PRAGMA auto_vacuum');
    const mode = modeRows[0]?.auto_vacuum;
    if (mode === 2 || mode === 2n) return false;
    const runRows = await database.execute('SELECT 1 AS present FROM wf_runs LIMIT 1');
    if (runRows.length > 0) return false;
    await database.execute('PRAGMA auto_vacuum = INCREMENTAL');
    await database.execute('VACUUM');
    return true;
  } catch {
    return false;
  }
}

/**
 * Fixed-`K` sharded workflow execution actor (`applicationWorkflowShard`).
 *
 * Hosts many workflow runs inside one permanently-lived SQLite-backed actor
 * shard, using a single multiplexed `tick` alarm across timers, terminal
 * retention, idempotency expiry, and signal waiter expiry. Active runs park
 * via `WorkflowParkedSentinel` (zero retained JS stack while waiting) and
 * drain concurrently behind `durableSlots` and `taskSlots` semaphores.
 */
export function createApplicationWorkflowShardActor(
  callbacks: RivetWorkflowActorCallbacks,
  options: RivetWorkflowShardActorOptions = {},
) {
  const catchupSpreadMs = resolveRivetCatchupSpreadMs(options.catchupSpreadMs);
  const retentionPurgeBatchLimit = positiveInt(
    options.retentionPurgeBatchLimit ?? defaultRetentionPurgeBatchLimit,
    'retentionPurgeBatchLimit',
  );
  const completedRunRetentionMs = nonNegativeInt(
    options.completedRunRetentionMs ?? defaultCompletedRunRetentionMs,
    'completedRunRetentionMs',
  );
  const idempotencyRetentionMs = positiveInt(
    options.idempotencyRetentionMs ?? defaultIdempotencyRetentionMs,
    'idempotencyRetentionMs',
  );
  const cancelDrainBatchSize = positiveInt(
    options.cancelDrainBatchSize ?? defaultCancelDrainBatchSize,
    'cancelDrainBatchSize',
  );
  const maxCancelDrainAttempts = positiveInt(
    options.maxCancelDrainAttempts ?? defaultMaxCancelDrainAttempts,
    'maxCancelDrainAttempts',
  );
  const cancelRetryBaseMs = positiveInt(
    options.cancelRetryBaseMs ?? shardRunFailureRetryBaseMs,
    'cancelRetryBaseMs',
  );
  const maxCancelDrainBackoffMs = positiveInt(
    options.maxCancelDrainBackoffMs ?? shardRunFailureRetryMaxMs,
    'maxCancelDrainBackoffMs',
  );
  const settledChildDestroyGraceMs = nonNegativeInt(
    options.settledChildDestroyGraceMs ?? defaultSettledChildDestroyGraceMs,
    'settledChildDestroyGraceMs',
  );
  const orphanedChildMaxRetentionMs = positiveInt(
    options.orphanedChildMaxRetentionMs ?? defaultOrphanedChildMaxRetentionMs,
    'orphanedChildMaxRetentionMs',
  );
  const childPollIntervalMs = positiveInt(
    options.childPollIntervalMs ?? defaultChildPollIntervalMs,
    'childPollIntervalMs',
  );
  const incrementalVacuumPages = positiveInt(
    options.incrementalVacuumPages ?? defaultIncrementalVacuumPages,
    'incrementalVacuumPages',
  );
  const tickDispatchBatchLimit = positiveInt(
    options.tickDispatchBatchLimit ?? defaultTickDispatchBatchLimit,
    'tickDispatchBatchLimit',
  );
  const blobSpillThresholdBytes = positiveInt(
    options.blobSpillThresholdBytes ?? rivetWorkflowSqliteBlobSpillThresholdBytes,
    'blobSpillThresholdBytes',
  );
  const nowMs = options.nowMs ?? (() => Date.now());
  const durableSlots: RivetWorkflowTaskSlots | undefined =
    options.durableSlots === undefined ? undefined : createRivetWorkflowTaskSlots(options.durableSlots);
  const taskSlots: RivetWorkflowTaskSlots | undefined =
    options.taskSlots === undefined ? undefined : createRivetWorkflowTaskSlots(options.taskSlots);

  const shardConfig = {
    catchupSpreadMs,
    retentionPurgeBatchLimit,
    completedRunRetentionMs,
    idempotencyRetentionMs,
    cancelDrainBatchSize,
    maxCancelDrainAttempts,
    cancelRetryBaseMs,
    maxCancelDrainBackoffMs,
    settledChildDestroyGraceMs,
    orphanedChildMaxRetentionMs,
    childPollIntervalMs,
    incrementalVacuumPages,
    tickDispatchBatchLimit,
    blobSpillThresholdBytes,
    nowMs,
    onAlarmScheduled: options.onAlarmScheduled,
    durableSlots,
    taskSlots,
    mintRunId: options.mintRunId,
  };

  return actor({
    options: options.sleepTimeoutMs ? { sleepTimeout: options.sleepTimeoutMs } : {},
    createVars: () => ({
      activeRuns: new Set<string>(),
      cancelControllers: new Map<string, AbortController>(),
      inProcessRunningSteps: new Map<string, { readonly controller: AbortController; readonly parentRunController: AbortController; observedInFlight: boolean }>(),
      activeRunStepControllers: new Map<string, Set<AbortController>>(),
      pendingWakeRuns: new Set<string>(),
      firingCount: 0,
      lastTickCompletedMs: 0,
      armChain: Promise.resolve(),
      tickRunning: false,
    }),
    db: db({
      async onMigrate(database) {
        await migrateWorkflowShardDatabase(database);
      },
    }),
    onWake: async (c) => {
      const recovered = await recoverStaleRunningSteps(c.db, c.vars, nowMs());
      const bg = (async () => {
        await ensureEmptyWorkflowShardIncrementalAutoVacuum(c.db);
        if (recovered.length > 0) {
          scheduleRunsDrain(c, callbacks, shardConfig, recovered);
        }
        await armShardAlarm(c, shardConfig);
      })().catch(() => undefined);
      c.keepAwake(bg);
    },
    onSleep: (c) => {
      const reason = new Error('Shard actor is going to sleep.');
      for (const controller of c.vars.cancelControllers.values()) {
        controller.abort(reason);
      }
      for (const entry of c.vars.inProcessRunningSteps.values()) {
        entry.controller.abort(reason);
      }
      c.vars.cancelControllers.clear();
      c.vars.activeRunStepControllers.clear();
      c.vars.pendingWakeRuns.clear();
    },
    actions: {
      async startRun(c, request: RivetWorkflowShardStartRequest): Promise<RivetWorkflowShardStartResult> {
        const currentMs = nowMs();
        const admittedAt = new Date(currentMs).toISOString();
        const scheduledAt = request.scheduledAt;
        const wakeAtMs = scheduledAt !== undefined && Number.isFinite(scheduledAt) ? Math.trunc(scheduledAt) : currentMs;
        const idemKey = request.idempotencyKey ?? request.metadata?.idempotencyKey;
        const idemTtlMs = request.idempotencyRetentionMs ?? idempotencyRetentionMs;
        const idemExpiresAtMs = idemKey ? currentMs + idemTtlMs : undefined;
        const explicitRetainUntilMs = typeof request.retainUntilMs === 'number'
          && Number.isFinite(request.retainUntilMs)
          && request.retainUntilMs > 0
          ? Math.trunc(request.retainUntilMs)
          : undefined;
        const initialRetainUntilMs = idemExpiresAtMs !== undefined || explicitRetainUntilMs !== undefined
          ? Math.max(idemExpiresAtMs ?? 0, explicitRetainUntilMs ?? 0)
          : undefined;
        const expiresAtMs = request.expiresAt !== undefined && Number.isFinite(request.expiresAt)
          ? Math.trunc(request.expiresAt)
          : undefined;
        const result = await c.db.transaction(async (database) => {
          if (idemKey) {
            const existingIdem = await database.execute(
              'SELECT run_id, admitted_at FROM wf_idempotency WHERE contract = ? AND idem_key = ? AND expires_at_ms > ?',
              request.contract,
              idemKey,
              currentMs,
            );
            const hit = existingIdem[0];
            if (hit) {
              return {
                runId: asText(hit.run_id),
                admittedAt: asText(hit.admitted_at),
                alreadyExisted: true,
                deduplicated: true,
                shouldWakeNow: false,
              };
            }
          }
          const existingRun = await database.execute(
            'SELECT run_id, admitted_at FROM wf_runs WHERE run_id = ?',
            request.runId,
          );
          if (existingRun[0]) {
            return {
              runId: asText(existingRun[0].run_id),
              admittedAt: asText(existingRun[0].admitted_at),
              alreadyExisted: true,
              deduplicated: false,
              shouldWakeNow: false,
            };
          }
          if (idemKey && idemExpiresAtMs !== undefined) {
            await database.execute(
              `INSERT INTO wf_idempotency (contract, idem_key, run_id, admitted_at, expires_at_ms)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (contract, idem_key) DO UPDATE SET run_id = excluded.run_id, admitted_at = excluded.admitted_at, expires_at_ms = excluded.expires_at_ms`,
              request.contract,
              idemKey,
              request.runId,
              admittedAt,
              idemExpiresAtMs,
            );
          }
          const parent = request.parentRef;
          await database.execute(
            `INSERT INTO wf_runs (
              run_id, contract, workflow_revision, phase, input_json, metadata_json,
              cancelled, scheduled_at, expires_at, admitted_at,
              is_child, parent_contract, parent_run_id, parent_child_key,
              retain_until, wake_at_ms, backoff_attempts
            ) VALUES (?, ?, ?, 'Admitted', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
            request.runId,
            request.contract,
            request.workflowRevision ?? 'v1',
            JSON.stringify(request.input),
            JSON.stringify(request.metadata ?? {}),
            scheduledAt ?? null,
            expiresAtMs ?? null,
            admittedAt,
            parent ? 1 : 0,
            parent?.contract ?? null,
            parent?.runId ?? null,
            parent?.childKey ?? null,
            initialRetainUntilMs ?? null,
            wakeAtMs,
          );
          await database.execute(
            `INSERT INTO wf_timers (run_id, timer_key, kind, wake_at_ms)
             VALUES (?, 'start', 'start', ?)
             ON CONFLICT (run_id, timer_key) DO UPDATE SET wake_at_ms = excluded.wake_at_ms`,
            request.runId,
            wakeAtMs,
          );
          if (expiresAtMs !== undefined) {
            await database.execute(
              `INSERT INTO wf_timers (run_id, timer_key, kind, wake_at_ms)
               VALUES (?, 'expire', 'expire', ?)
               ON CONFLICT (run_id, timer_key) DO UPDATE SET wake_at_ms = excluded.wake_at_ms`,
              request.runId,
              expiresAtMs,
            );
          }
          return {
            runId: request.runId,
            admittedAt,
            alreadyExisted: false,
            deduplicated: false,
            shouldWakeNow: wakeAtMs <= currentMs,
          };
        });

        if (result.shouldWakeNow) {
          scheduleRunsDrain(c, callbacks, shardConfig, [result.runId]);
        }
        await armShardAlarm(c, shardConfig);
        return {
          runId: result.runId,
          admittedAt: result.admittedAt,
          alreadyExisted: result.alreadyExisted,
          deduplicated: result.deduplicated,
        };
      },

      async observe(c, runId: string): Promise<RivetWorkflowObservationRecord | undefined> {
        const row = await readRunRow(c.db, runId);
        if (!row) return undefined;
        return runRowToObservation(row);
      },

      async signal(
        c,
        request: {
          readonly runId: string;
          readonly signalName: string;
          readonly payload?: object;
          readonly metadata?: object;
        },
      ): Promise<{ readonly accepted: boolean; readonly seq?: number }> {
        const currentMs = nowMs();
        const result = await c.db.transaction(async (database) => {
          const row = await readRunRow(database, request.runId);
          if (!row || isTerminalPhase(row.phase)) {
            return { accepted: false as const };
          }
          const inserted = await database.execute(
            `INSERT INTO wf_signals (run_id, signal_name, payload_json, metadata_json, consumed, received_at_ms)
             VALUES (?, ?, ?, ?, 0, ?)
             RETURNING seq`,
            request.runId,
            request.signalName,
            request.payload === undefined ? null : JSON.stringify(request.payload),
            request.metadata === undefined ? null : JSON.stringify(request.metadata),
            currentMs,
          );
          const seq = inserted[0] ? asInt(inserted[0].seq) : undefined;
          await database.execute(
            `INSERT INTO wf_timers (run_id, timer_key, kind, wake_at_ms)
             VALUES (?, 'signal', 'signal', ?)
             ON CONFLICT (run_id, timer_key) DO UPDATE SET wake_at_ms = excluded.wake_at_ms`,
            request.runId,
            currentMs,
          );
          await database.execute(
            'UPDATE wf_runs SET wake_at_ms = ? WHERE run_id = ?',
            currentMs,
            request.runId,
          );
          return { accepted: true as const, ...(seq !== undefined ? { seq } : {}) };
        });

        if (result.accepted) {
          scheduleRunsDrain(c, callbacks, shardConfig, [request.runId]);
          await armShardAlarm(c, shardConfig);
        }
        return result;
      },

      async notifyChildDone(
        c,
        request: { readonly parentRunId: string; readonly childKey: string },
      ): Promise<void> {
        const currentMs = nowMs();
        const updated = await c.db.transaction(async (database) => {
          const row = await readRunRow(database, request.parentRunId);
          if (!row || isTerminalPhase(row.phase)) return false;
          await database.execute(
            `DELETE FROM wf_timers WHERE run_id = ? AND timer_key = ?`,
            request.parentRunId,
            `child-poll:${request.childKey}`,
          );
          await database.execute(
            `INSERT INTO wf_timers (run_id, timer_key, kind, wake_at_ms)
             VALUES (?, 'child-done', 'child-done', ?)
             ON CONFLICT (run_id, timer_key) DO UPDATE SET wake_at_ms = excluded.wake_at_ms`,
            request.parentRunId,
            currentMs,
          );
          return true;
        });
        if (updated) {
          scheduleRunsDrain(c, callbacks, shardConfig, [request.parentRunId]);
          await armShardAlarm(c, shardConfig);
        }
      },

      async cancel(c, runId: string): Promise<RivetWorkflowShardCancelResult> {
        const currentMs = nowMs();
        const finishedAt = new Date(currentMs).toISOString();
        const retainUntil = currentMs + completedRunRetentionMs;
        const cancelOutcome = await c.db.transaction(async (database) => {
          const row = await readRunRow(database, runId);
          if (!row || isTerminalPhase(row.phase)) {
            return { cancelled: false as const, needsChildDrain: false as const, row: undefined };
          }
          const updated = await database.execute(
            `UPDATE wf_runs
             SET cancelled = 1,
                 phase = 'Cancelled',
                 finished_at = ?,
                 retain_until = CASE
                   WHEN retain_until IS NULL OR retain_until < ? THEN ?
                   ELSE retain_until
                 END,
                 wake_at_ms = NULL,
                 backoff_attempts = 0
             WHERE run_id = ?
               AND phase NOT IN ('Succeeded', 'Failed', 'Cancelled', 'TimedOut')
             RETURNING run_id`,
            finishedAt,
            retainUntil,
            retainUntil,
            runId,
          );
          if (updated.length === 0) {
            return { cancelled: false as const, needsChildDrain: false as const, row: undefined };
          }
          await database.execute(
            `DELETE FROM wf_timers WHERE run_id = ? AND kind != 'cancel-drain'`,
            runId,
          );
          const pendingChildren = await database.execute(
            'SELECT 1 AS present FROM wf_children WHERE run_id = ? AND settled = 0 AND cancel_dispatched = 0 LIMIT 1',
            runId,
          );
          if (pendingChildren.length > 0) {
            await database.execute(
              `INSERT INTO wf_timers (run_id, timer_key, kind, wake_at_ms)
               VALUES (?, 'cancel-drain', 'cancel-drain', ?)
               ON CONFLICT (run_id, timer_key) DO UPDATE SET wake_at_ms = excluded.wake_at_ms`,
              runId,
              currentMs,
            );
            return { cancelled: true as const, needsChildDrain: true as const, row };
          }
          return { cancelled: true as const, needsChildDrain: false as const, row };
        });

        if (!cancelOutcome.cancelled) {
          return { cancelled: false };
        }
        abortRunControllers(c.vars, runId, new WorkflowCancelledSentinel());
        if (cancelOutcome.row) {
          scheduleParentChildDoneNotification(c, callbacks, cancelOutcome.row);
        }
        if (cancelOutcome.needsChildDrain) {
          scheduleCancelDrain(c, callbacks, shardConfig, runId);
        }
        await armShardAlarm(c, shardConfig);
        return { cancelled: true };
      },

      async ackSettled(c, runId: string): Promise<boolean> {
        const currentMs = nowMs();
        const graceRetainUntil = currentMs + settledChildDestroyGraceMs;
        const compacted = await c.db.transaction(async (database) => {
          const row = await readRunRow(database, runId);
          if (!row || !isTerminalPhase(row.phase)) return false;
          if (row.isChild) {
            await database.execute(
              `UPDATE wf_runs
               SET parent_settled_at = COALESCE(parent_settled_at, ?),
                   retain_until = CASE
                     WHEN retain_until IS NULL OR retain_until > ? THEN
                       MAX(?, COALESCE((SELECT MAX(expires_at_ms) FROM wf_idempotency WHERE run_id = wf_runs.run_id AND expires_at_ms > ?), 0))
                     ELSE retain_until
                   END
               WHERE run_id = ?`,
              currentMs,
              graceRetainUntil,
              graceRetainUntil,
              currentMs,
              runId,
            );
          } else {
            await database.execute(
              'UPDATE wf_runs SET parent_settled_at = COALESCE(parent_settled_at, ?) WHERE run_id = ?',
              currentMs,
              runId,
            );
          }
          await database.execute('DELETE FROM wf_steps WHERE run_id = ?', runId);
          await database.execute('DELETE FROM wf_step_blobs WHERE run_id = ?', runId);
          await database.execute('DELETE FROM wf_signals WHERE run_id = ?', runId);
          await database.execute(
            `DELETE FROM wf_children
             WHERE run_id = ?
               AND (
                 cancel_dispatched = 1
                 OR settled = 1
                 OR NOT EXISTS (
                   SELECT 1 FROM wf_runs r WHERE r.run_id = wf_children.run_id AND r.phase = 'Cancelled'
                 )
               )`,
            runId,
          );
          return true;
        });
        if (compacted) {
          await tryIncrementalVacuum(c.db, incrementalVacuumPages);
          await armShardAlarm(c, shardConfig);
        }
        return compacted;
      },

      async registerSignalWaiter(c, waiter: RivetWorkflowShardSignalWaiter): Promise<void> {
        await c.db.execute(
          `INSERT INTO wf_signal_waiters (signal_id, contract, run_id, expires_at_ms)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (signal_id) DO UPDATE SET contract = excluded.contract, run_id = excluded.run_id, expires_at_ms = excluded.expires_at_ms`,
          waiter.signalId,
          waiter.contract,
          waiter.runId,
          waiter.expiresAtMs,
        );
        await armShardAlarm(c, shardConfig);
      },

      async resolveSignalWaiter(c, signalId: string): Promise<boolean> {
        const rows = await c.db.execute(
          'DELETE FROM wf_signal_waiters WHERE signal_id = ? RETURNING signal_id',
          signalId,
        );
        return rows.length > 0;
      },

      async lookupSignalWaiter(
        c,
        signalId: string,
      ): Promise<{ readonly contract: string; readonly runId: string } | undefined> {
        const rows = await c.db.execute(
          'SELECT contract, run_id FROM wf_signal_waiters WHERE signal_id = ? AND expires_at_ms > ?',
          signalId,
          nowMs(),
        );
        const row = rows[0];
        if (!row) return undefined;
        return { contract: asText(row.contract), runId: asText(row.run_id) };
      },

      async recordIdempotencyMapping(
        c,
        request: {
          readonly contract: string;
          readonly key: string;
          readonly runId: string;
          readonly ttlMs?: number;
        },
      ): Promise<{ readonly runId: string; readonly admittedAt: string }> {
        const currentMs = nowMs();
        const admittedAt = new Date(currentMs).toISOString();
        const ttlMs = request.ttlMs ?? idempotencyRetentionMs;
        if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) {
          throw new UserError('ttlMs must be a positive safe integer.', { code: 'invalid_argument' });
        }
        const expiresAtMs = currentMs + ttlMs;
        const result = await c.db.transaction(async (database) => {
          const existing = await database.execute(
            'SELECT run_id, admitted_at FROM wf_idempotency WHERE contract = ? AND idem_key = ? AND expires_at_ms > ?',
            request.contract,
            request.key,
            currentMs,
          );
          const hit = existing[0];
          if (hit) {
            return { runId: asText(hit.run_id), admittedAt: asText(hit.admitted_at) };
          }
          await database.execute(
            `INSERT INTO wf_idempotency (contract, idem_key, run_id, admitted_at, expires_at_ms)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (contract, idem_key) DO UPDATE SET run_id = excluded.run_id, admitted_at = excluded.admitted_at, expires_at_ms = excluded.expires_at_ms`,
            request.contract,
            request.key,
            request.runId,
            admittedAt,
            expiresAtMs,
          );
          // Floor wf_runs.retain_until when the referenced run resides on this shard
          // so admission aliases never outlive their run summary row.
          await database.execute(
            `UPDATE wf_runs
             SET retain_until = CASE
               WHEN retain_until IS NULL OR retain_until < ? THEN ?
               ELSE retain_until
             END
             WHERE run_id = ?`,
            expiresAtMs,
            expiresAtMs,
            request.runId,
          );
          return { runId: request.runId, admittedAt };
        });
        await armShardAlarm(c, shardConfig);
        return result;
      },

      async lookupIdempotencyMapping(
        c,
        request: { readonly contract: string; readonly key: string },
      ): Promise<{ readonly runId: string; readonly admittedAt: string } | undefined> {
        const rows = await c.db.execute(
          'SELECT run_id, admitted_at FROM wf_idempotency WHERE contract = ? AND idem_key = ? AND expires_at_ms > ?',
          request.contract,
          request.key,
          nowMs(),
        );
        const row = rows[0];
        if (!row) return undefined;
        return { runId: asText(row.run_id), admittedAt: asText(row.admitted_at) };
      },

      async tick(c): Promise<void> {
        c.vars.firingCount += 1;
        c.vars.tickRunning = true;
        try {
          const currentMs = nowMs();
          const expiredActiveRows = await c.db.execute(
            `SELECT run_id
             FROM wf_runs
             WHERE finished_at IS NULL
               AND phase NOT IN ('Succeeded', 'Failed', 'Cancelled', 'TimedOut')
               AND expires_at IS NOT NULL
               AND expires_at <= ?
             ORDER BY expires_at ASC
             LIMIT ?`,
            currentMs,
            tickDispatchBatchLimit,
          );
          for (const raw of expiredActiveRows) {
            const expiredRunId = asText(raw.run_id);
            const expiredRow = await readRunRow(c.db, expiredRunId);
            if (!expiredRow || isTerminalPhase(expiredRow.phase)) continue;
            const transitioned = await markRunTerminal(c, callbacks, shardConfig, expiredRow, 'TimedOut', {
              finishedAt: new Date(currentMs).toISOString(),
            });
            if (transitioned) {
              abortRunControllers(c.vars, expiredRunId, new WorkflowCancelledSentinel('Workflow run timed out.'));
            }
          }

          const exclusion = buildBusyTimerExclusion(c.vars);
          const dueClauses = ['wake_at_ms <= ?', ...exclusion.clauses];
          const dueRows = await c.db.execute(
            `SELECT run_id, kind
             FROM wf_timers
             WHERE ${dueClauses.join(' AND ')}
             GROUP BY run_id, kind
             ORDER BY MIN(wake_at_ms) ASC
             LIMIT ?`,
            currentMs,
            ...exclusion.params,
            tickDispatchBatchLimit,
          );
          const runnableIds = new Set<string>();
          const cancelDrainIds = new Set<string>();
          for (const row of dueRows) {
            const runId = asText(row.run_id);
            const kind = asText(row.kind);
            if (kind === 'cancel-drain') cancelDrainIds.add(runId);
            else if (kind !== 'expire') runnableIds.add(runId);
          }

          if (runnableIds.size > 0) {
            scheduleRunsDrain(c, callbacks, shardConfig, [...runnableIds]);
          }
          for (const runId of cancelDrainIds) {
            scheduleCancelDrain(c, callbacks, shardConfig, runId);
          }

          const deletedAny = await purgeExpiredRetentionBatch(c.db, currentMs, retentionPurgeBatchLimit, shardConfig);
          if (deletedAny) {
            await tryIncrementalVacuum(c.db, incrementalVacuumPages);
          }
        } finally {
          c.vars.tickRunning = false;
          c.vars.lastTickCompletedMs = nowMs();
          try {
            await armShardAlarm(c, shardConfig);
          } finally {
            c.vars.firingCount -= 1;
          }
        }
      },

      async getShardStats(c): Promise<RivetWorkflowShardStats> {
        const phaseRows = await c.db.execute('SELECT phase, COUNT(*) AS cnt FROM wf_runs GROUP BY phase');
        const runsByPhase: Record<string, number> = {};
        for (const row of phaseRows) {
          runsByPhase[asText(row.phase)] = asInt(row.cnt);
        }
        const count = async (sql: string): Promise<number> => {
          const rows = await c.db.execute(sql);
          return rows[0] ? asInt(rows[0].cnt) : 0;
        };
        const armed = await c.schedule.list();
        return {
          runsByPhase,
          steps: await count('SELECT COUNT(*) AS cnt FROM wf_steps'),
          stepBlobs: await count('SELECT COUNT(*) AS cnt FROM wf_step_blobs'),
          signals: await count('SELECT COUNT(*) AS cnt FROM wf_signals'),
          children: await count('SELECT COUNT(*) AS cnt FROM wf_children'),
          timers: await count('SELECT COUNT(*) AS cnt FROM wf_timers'),
          idempotencyKeys: await count('SELECT COUNT(*) AS cnt FROM wf_idempotency'),
          signalWaiters: await count('SELECT COUNT(*) AS cnt FROM wf_signal_waiters'),
          activeInProcessRuns: c.vars.activeRuns.size,
          armedAlarms: armed.filter((event) => event.action === 'tick').length,
        };
      },
    },
  });
}

interface ShardRuntimeConfig {
  readonly catchupSpreadMs: number;
  readonly retentionPurgeBatchLimit: number;
  readonly completedRunRetentionMs: number;
  readonly idempotencyRetentionMs: number;
  readonly cancelDrainBatchSize: number;
  readonly maxCancelDrainAttempts: number;
  readonly cancelRetryBaseMs: number;
  readonly maxCancelDrainBackoffMs: number;
  readonly settledChildDestroyGraceMs: number;
  readonly orphanedChildMaxRetentionMs: number;
  readonly childPollIntervalMs: number;
  readonly incrementalVacuumPages: number;
  readonly tickDispatchBatchLimit: number;
  readonly blobSpillThresholdBytes: number;
  readonly nowMs: () => number;
  readonly onAlarmScheduled: ((runAtMs: number) => void) | undefined;
  readonly durableSlots: RivetWorkflowTaskSlots | undefined;
  readonly taskSlots: RivetWorkflowTaskSlots | undefined;
  readonly mintRunId: ((kind: 'child' | 'detach' | 'cont', contract: string, seed: string) => string) | undefined;
}

/**
 * Keeps at most one Rivet `tick` alarm armed for the earliest pending event
 * across `wf_timers`, `wf_runs.expires_at`, `wf_runs.retain_until`,
 * `wf_idempotency.expires_at_ms`, and `wf_signal_waiters.expires_at_ms`.
 * Serialized per shard so concurrent callers cannot interleave `list()` and `at()`.
 */
function buildBusyTimerExclusion(vars: ShardVars): {
  readonly clauses: readonly string[];
  readonly params: readonly string[];
} {
  const busyRunIds = new Set<string>(vars.pendingWakeRuns);
  const busyCancelDrainIds: string[] = [];
  for (const key of vars.activeRuns) {
    if (key.startsWith('run:')) busyRunIds.add(key.slice(4));
    else if (key.startsWith('cancel-drain:')) busyCancelDrainIds.push(key.slice(13));
  }
  const excludedRuns = [...busyRunIds];
  const clauses: string[] = [];
  const params: string[] = [];
  if (excludedRuns.length > 0) {
    clauses.push(
      `(kind IN ('expire', 'cancel-drain') OR run_id NOT IN (SELECT value FROM json_each(?)))`,
    );
    params.push(JSON.stringify(excludedRuns));
  }
  if (busyCancelDrainIds.length > 0) {
    clauses.push(
      `(kind != 'cancel-drain' OR run_id NOT IN (SELECT value FROM json_each(?)))`,
    );
    params.push(JSON.stringify(busyCancelDrainIds));
  }
  return { clauses, params };
}

function armShardAlarm(c: ShardDbContext, config: ShardRuntimeConfig): Promise<void> {
  const run = c.vars.armChain.then(async () => {
    const exclusion = buildBusyTimerExclusion(c.vars);
    const timerWhere = exclusion.clauses.length > 0 ? `WHERE ${exclusion.clauses.join(' AND ')}` : '';
    const rows = await c.db.execute(
      `SELECT MIN(ts) AS next_at FROM (
         SELECT MIN(wake_at_ms) AS ts FROM wf_timers ${timerWhere}
         UNION ALL
         SELECT MIN(expires_at) AS ts FROM wf_runs WHERE finished_at IS NULL AND expires_at IS NOT NULL
         UNION ALL
         SELECT MIN(retain_until) AS ts FROM wf_runs
          WHERE retain_until IS NOT NULL
            AND phase IN ('Succeeded', 'Failed', 'Cancelled', 'TimedOut')
            AND NOT (
              phase = 'Cancelled'
              AND EXISTS (
                SELECT 1 FROM wf_children ch
                WHERE ch.run_id = wf_runs.run_id AND ch.settled = 0 AND ch.cancel_dispatched = 0
              )
            )
         UNION ALL
         SELECT MIN(expires_at_ms) AS ts FROM wf_idempotency
         UNION ALL
         SELECT MIN(expires_at_ms) AS ts FROM wf_signal_waiters
       )`,
      ...exclusion.params,
    );
    const raw = rows[0]?.next_at;
    if (raw === null || raw === undefined) return;
    const rawAt = asInt(raw);
    const currentMs = config.nowMs();
    const targetAt = rawAt <= currentMs
      ? currentMs + deterministicCatchupJitterMs(c.actorId, config.catchupSpreadMs)
      : rawAt;

    const armed = await c.schedule.list();
    const covered = armed.some((event) => {
      if (event.action !== 'tick' || typeof event.runAt !== 'number') return false;
      if (event.runAt > targetAt) return false;
      if (event.runAt <= c.vars.lastTickCompletedMs) return false;
      if (targetAt > currentMs || c.vars.firingCount > 0) {
        return event.runAt > currentMs;
      }
      return event.runAt > currentMs - stalePastAlarmThresholdMs;
    });
    if (covered) return;
    await c.schedule.at(targetAt, 'tick');
    config.onAlarmScheduled?.(targetAt);
  });
  c.vars.armChain = run.catch(() => undefined);
  return run;
}

function scheduleRunsDrain(
  c: ShardDbContext,
  callbacks: RivetWorkflowActorCallbacks,
  config: ShardRuntimeConfig,
  runIds: readonly string[],
): void {
  for (const runId of runIds) {
    const activeKey = `run:${runId}`;
    if (c.vars.activeRuns.has(activeKey)) {
      c.vars.pendingWakeRuns.add(runId);
      continue;
    }
    c.vars.activeRuns.add(activeKey);
    const promise = drainSingleRun(c, callbacks, config, runId)
      .catch(() => undefined)
      .finally(() => {
        c.vars.activeRuns.delete(activeKey);
        const rewake = c.vars.pendingWakeRuns.delete(runId);
        if (rewake && !c.abortSignal?.aborted) {
          scheduleRunsDrain(c, callbacks, config, [runId]);
        }
        return armShardAlarm(c, config).catch(() => undefined);
      });
    if (typeof c.keepAwake === 'function') {
      c.keepAwake(promise);
    }
  }
}

function scheduleCancelDrain(
  c: ShardDbContext,
  callbacks: RivetWorkflowActorCallbacks,
  config: ShardRuntimeConfig,
  runId: string,
): void {
  const key = `cancel-drain:${runId}`;
  if (c.vars.activeRuns.has(key)) return;
  c.vars.activeRuns.add(key);
  const promise = drainCancelledChildren(c, callbacks, config, runId)
    .catch(() => undefined)
    .finally(() => {
      c.vars.activeRuns.delete(key);
      return armShardAlarm(c, config).catch(() => undefined);
    });
  if (typeof c.keepAwake === 'function') {
    c.keepAwake(promise);
  }
}

async function drainSingleRun(
  c: ShardDbContext,
  callbacks: RivetWorkflowActorCallbacks,
  config: ShardRuntimeConfig,
  runId: string,
): Promise<void> {
  const controller = new AbortController();
  const actorAbort = c.abortSignal;
  const onActorAbort = () => controller.abort(actorAbort?.reason ?? new Error('Shard actor stopping.'));
  if (actorAbort?.aborted) return;
  actorAbort?.addEventListener('abort', onActorAbort, { once: true });
  c.vars.cancelControllers.set(runId, controller);

  let releaseDurable: (() => void) | undefined;
  try {
    if (config.durableSlots) {
      releaseDurable = await config.durableSlots.acquire(controller.signal);
    }
    const row = await readRunRow(c.db, runId);
    if (!row || isTerminalPhase(row.phase) || row.cancelled) {
      await c.db.execute(`DELETE FROM wf_timers WHERE run_id = ? AND kind != 'cancel-drain'`, runId);
      return;
    }

    const currentMs = config.nowMs();
    if (row.expiresAt !== undefined && currentMs >= row.expiresAt) {
      await markRunTerminal(c, callbacks, config, row, 'TimedOut', { finishedAt: new Date(currentMs).toISOString() });
      return;
    }
    if (row.scheduledAt !== undefined && row.scheduledAt > currentMs && row.phase === 'Admitted') {
      await upsertTimer(c.db, runId, 'start', 'start', row.scheduledAt);
      return;
    }

    await c.db.transaction(async (database) => {
      await database.execute(
        `UPDATE wf_runs
         SET phase = 'Running',
             started_at = COALESCE(started_at, ?),
             wake_at_ms = NULL
         WHERE run_id = ? AND phase IN ('Admitted', 'Running') AND cancelled = 0`,
        new Date(currentMs).toISOString(),
        runId,
      );
      await database.execute(
        `DELETE FROM wf_timers WHERE run_id = ? AND kind IN ('start', 'signal', 'child-done', 'recover')`,
        runId,
      );
    });

    const input = parseJsonObject(row.inputJson);
    const metadata = parseJsonObject(row.metadataJson) as RivetWorkflowStoredMetadata;
    let stepSequence = 0;
    let nowSequence = 0;
    let childSequence = 0;

    const assertNotCancelled = () => {
      if (controller.signal.aborted) {
        if (controller.signal.reason instanceof WorkflowCancelledSentinel) {
          throw controller.signal.reason;
        }
        throw new WorkflowParkedSentinel(config.nowMs() + 500);
      }
    };

    const nextStepKey = (prefix: string, name: string) => {
      stepSequence += 1;
      return `archimancy:${prefix}:${name}#${String(stepSequence)}`;
    };

    const execContext: RivetWorkflowExecutionContext = {
      contract: row.contract,
      runId: row.runId,
      input,
      metadata,
      signal: controller.signal,
      attempt: row.backoffAttempts + 1,
      get cancelled() {
        return controller.signal.reason instanceof WorkflowCancelledSentinel;
      },
      async now(): Promise<Date> {
        assertNotCancelled();
        nowSequence += 1;
        const stepKey = `archimancy:now#${String(nowSequence)}`;
        const existing = await readStepRow(c.db, runId, stepKey);
        if (existing?.status === 'completed' && existing.resultJson !== undefined) {
          const parsed = JSON.parse(existing.resultJson) as unknown;
          if (typeof parsed === 'string') return new Date(parsed);
        }
        const timestamp = new Date(config.nowMs()).toISOString();
        await c.db.execute(
          `INSERT INTO wf_steps (run_id, step_key, status, result_json, attempts, counted_failures, transient_retries, updated_at_ms)
           VALUES (?, ?, 'completed', ?, 1, 0, 0, ?)
           ON CONFLICT (run_id, step_key) DO UPDATE SET status = 'completed', result_json = excluded.result_json, updated_at_ms = excluded.updated_at_ms`,
          runId,
          stepKey,
          JSON.stringify(timestamp),
          config.nowMs(),
        );
        return new Date(timestamp);
      },
      rethrowIfCancelled(error: unknown): void {
        if (error instanceof WorkflowCancelledSentinel || error instanceof WorkflowParkedSentinel || error instanceof WorkflowContinueAsNewSentinel) {
          throw error;
        }
        if (controller.signal.reason instanceof WorkflowCancelledSentinel) {
          throw controller.signal.reason;
        }
      },
      async step<T>(name: string, fn: () => Promise<T> | T, stepOptions?: RivetWorkflowStepOptions): Promise<T> {
        assertNotCancelled();
        const stepKey = nextStepKey('step', name);
        const stepMapKey = `${runId}\0${stepKey}`;
        const timerKey = `step-retry:${stepKey}`;
        const existing = await readStepRow(c.db, runId, stepKey);
        if (existing?.status === 'completed') {
          const value = await readStepValue(c.db, runId, existing);
          // typecast: deserialized step output was persisted by this exact step key.
          return value as T;
        }
        if (existing?.status === 'failed' && existing.errorJson !== undefined) {
          throw deserializeStoredError(existing.errorJson);
        }
        if (existing?.status === 'retry_wait') {
          const wakeAt = await readTimerWakeAt(c.db, runId, timerKey);
          if (wakeAt !== undefined && wakeAt > config.nowMs()) {
            throw new WorkflowParkedSentinel(wakeAt);
          }
        }
        // Check and register synchronously with zero await gap so two concurrent
        // replays of the same stepKey can never both start fn().
        const existingInFlight = c.vars.inProcessRunningSteps.get(stepMapKey);
        if (existingInFlight) {
          existingInFlight.observedInFlight = true;
          throw new WorkflowParkedSentinel();
        }

        const stepController = new AbortController();
        const onStepActorAbort = () => stepController.abort(actorAbort?.reason ?? new Error('Shard actor stopping.'));
        if (actorAbort?.aborted) {
          stepController.abort(actorAbort.reason ?? new Error('Shard actor stopping.'));
        } else {
          actorAbort?.addEventListener('abort', onStepActorAbort, { once: true });
        }

        const stepEntry: InProcessStepEntry = {
          controller: stepController,
          parentRunController: controller,
          observedInFlight: false,
        };
        registerInProcessStep(c.vars, runId, stepMapKey, stepEntry);

        let stepResult!: T;
        let stepError: unknown;
        let hasStepError = false;
        const stepExecution = (async () => {
          let releaseTask: (() => void) | undefined;
          try {
            const attemptNow = config.nowMs();
            await c.db.execute(
              `INSERT INTO wf_steps (run_id, step_key, status, attempts, counted_failures, transient_retries, updated_at_ms)
               VALUES (?, ?, 'running', 1, 0, 0, ?)
               ON CONFLICT (run_id, step_key) DO UPDATE SET status = 'running', attempts = wf_steps.attempts + 1, updated_at_ms = excluded.updated_at_ms`,
              runId,
              stepKey,
              attemptNow,
            );
            if (config.taskSlots) {
              releaseTask = await config.taskSlots.acquire(stepController.signal);
            }
            if (stepController.signal.aborted) {
              if (stepController.signal.reason instanceof WorkflowCancelledSentinel) {
                throw stepController.signal.reason;
              }
              throw new WorkflowParkedSentinel(config.nowMs() + 500);
            }
            const timeoutMs = stepOptions?.timeoutMs ?? defaultRivetWorkflowStepTimeoutMs;
            const result = await runWithOptionalTimeout(fn, timeoutMs, stepController.signal);
            if (stepController.signal.reason instanceof WorkflowCancelledSentinel) {
              throw stepController.signal.reason;
            }
            const serialized = JSON.stringify(result === undefined ? null : result);
            const blobBytes = Buffer.byteLength(serialized, 'utf8');
            const spill = blobBytes > config.blobSpillThresholdBytes;
            const blobKey = `${stepKey}:result`;

            await c.db.transaction(async (database) => {
              if (spill) {
                await database.execute(
                  `INSERT INTO wf_step_blobs (run_id, blob_key, value_json, created_at_ms)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT (run_id, blob_key) DO UPDATE SET value_json = excluded.value_json, created_at_ms = excluded.created_at_ms`,
                  runId,
                  blobKey,
                  serialized,
                  config.nowMs(),
                );
                await database.execute(
                  `UPDATE wf_steps
                   SET status = 'completed', result_json = NULL, blob_key = ?, error_json = NULL, updated_at_ms = ?
                   WHERE run_id = ? AND step_key = ?`,
                  blobKey,
                  config.nowMs(),
                  runId,
                  stepKey,
                );
              } else {
                await database.execute(
                  `UPDATE wf_steps
                   SET status = 'completed', result_json = ?, blob_key = NULL, error_json = NULL, updated_at_ms = ?
                   WHERE run_id = ? AND step_key = ?`,
                  serialized,
                  config.nowMs(),
                  runId,
                  stepKey,
                );
              }
              await database.execute('DELETE FROM wf_timers WHERE run_id = ? AND timer_key = ?', runId, timerKey);
            });
            stepResult = result;
          } catch (error: unknown) {
            hasStepError = true;
            stepError = error;
            if (
              error instanceof WorkflowCancelledSentinel
              || error instanceof WorkflowParkedSentinel
              || error instanceof WorkflowContinueAsNewSentinel
            ) {
              await c.db.execute(
                `UPDATE wf_steps SET status = 'pending', updated_at_ms = ? WHERE run_id = ? AND step_key = ? AND status = 'running'`,
                config.nowMs(),
                runId,
                stepKey,
              );
              return;
            }
            if (stepController.signal.aborted) {
              if (!(stepController.signal.reason instanceof WorkflowCancelledSentinel)) {
                const recoverNow = config.nowMs();
                await c.db.transaction(async (database) => {
                  await database.execute(
                    `UPDATE wf_steps SET status = 'pending', updated_at_ms = ? WHERE run_id = ? AND step_key = ? AND status = 'running'`,
                    recoverNow,
                    runId,
                    stepKey,
                  );
                  await upsertTimer(database, runId, 'recover', 'recover', recoverNow);
                });
                stepError = new WorkflowParkedSentinel(recoverNow + 500);
              } else {
                await c.db.execute(
                  `UPDATE wf_steps SET status = 'pending', updated_at_ms = ? WHERE run_id = ? AND step_key = ? AND status = 'running'`,
                  config.nowMs(),
                  runId,
                  stepKey,
                );
                stepError = stepController.signal.reason;
              }
              return;
            }

            if (isNonRetryableStepError(error)) {
              const errorJson = serializeStoredError(error);
              await c.db.transaction(async (database) => {
                await database.execute(
                  `UPDATE wf_steps SET status = 'failed', error_json = ?, updated_at_ms = ? WHERE run_id = ? AND step_key = ?`,
                  errorJson,
                  config.nowMs(),
                  runId,
                  stepKey,
                );
                await database.execute('DELETE FROM wf_timers WHERE run_id = ? AND timer_key = ?', runId, timerKey);
              });
              return;
            }

            const currentStep = await readStepRow(c.db, runId, stepKey);
            const countedFailures = currentStep?.countedFailures ?? 0;
            const transientRetries = currentStep?.transientRetries ?? 0;
            const errNow = config.nowMs();

            if (isTransientRivetCapacityError(error) && transientRetries < rivetWorkflowStepTransientRetries) {
              const nextTransient = transientRetries + 1;
              const retryAfterMs = rivetRetryAfterHintMs(error);
              const delayMs = rivetWorkflowTransientRetryDelayMs(nextTransient, {
                seed: `${runId}\0${stepKey}\0${String(nextTransient)}`,
                ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
              });
              const wakeAt = errNow + delayMs;
              await c.db.transaction(async (database) => {
                await database.execute(
                  `UPDATE wf_steps
                   SET status = 'retry_wait', transient_retries = ?, error_json = ?, updated_at_ms = ?
                   WHERE run_id = ? AND step_key = ?`,
                  nextTransient,
                  serializeStoredError(error),
                  errNow,
                  runId,
                  stepKey,
                );
                await upsertTimer(database, runId, timerKey, 'step-retry', wakeAt);
              });
              stepError = new WorkflowParkedSentinel(wakeAt);
              return;
            }

            const maxRetries = rivetWorkflowStepRetries(stepOptions);
            if (countedFailures < maxRetries) {
              const nextFailure = countedFailures + 1;
              const delayMs = rivetWorkflowStepRetryDelayMs(nextFailure, stepOptions);
              const wakeAt = errNow + delayMs;
              await c.db.transaction(async (database) => {
                await database.execute(
                  `UPDATE wf_steps
                   SET status = 'retry_wait', counted_failures = ?, error_json = ?, updated_at_ms = ?
                   WHERE run_id = ? AND step_key = ?`,
                  nextFailure,
                  serializeStoredError(error),
                  errNow,
                  runId,
                  stepKey,
                );
                await upsertTimer(database, runId, timerKey, 'step-retry', wakeAt);
              });
              stepError = new WorkflowParkedSentinel(wakeAt);
              return;
            }

            const errorJson = serializeStoredError(error);
            await c.db.transaction(async (database) => {
              await database.execute(
                `UPDATE wf_steps SET status = 'failed', error_json = ?, updated_at_ms = ? WHERE run_id = ? AND step_key = ?`,
                errorJson,
                errNow,
                runId,
                stepKey,
              );
              await database.execute('DELETE FROM wf_timers WHERE run_id = ? AND timer_key = ?', runId, timerKey);
            });
          } finally {
            actorAbort?.removeEventListener('abort', onStepActorAbort);
            unregisterInProcessStep(c.vars, runId, stepMapKey, stepController);
            releaseTask?.();
            // If drainSingleRun already exited (e.g. a Promise.all sibling parked early)
            // OR a newer replay drain observed this step in-flight and is still unwinding,
            // enqueue a replay so the checkpointed outcome is never lost.
            if (
              !c.abortSignal?.aborted
              && !(stepController.signal.reason instanceof WorkflowCancelledSentinel)
            ) {
              const latest = await readRunRow(c.db, runId).catch(() => undefined);
              if (latest && !isTerminalPhase(latest.phase) && !latest.cancelled) {
                if (c.vars.activeRuns.has(`run:${runId}`)) {
                  if (stepEntry.observedInFlight) {
                    c.vars.pendingWakeRuns.add(runId);
                  }
                } else {
                  scheduleRunsDrain(c, callbacks, config, [runId]);
                }
              }
              await armShardAlarm(c, config).catch(() => undefined);
            } else if (!c.vars.activeRuns.has(`run:${runId}`) && !c.vars.activeRunStepControllers.has(runId)) {
              c.vars.cancelControllers.delete(runId);
            }
          }
        })();

        if (typeof c.keepAwake === 'function') {
          c.keepAwake(stepExecution.catch(() => undefined));
        }
        await stepExecution;
        if (hasStepError) throw stepError;
        return stepResult;
      },
      async sleep(name: string, durationMs: number): Promise<void> {
        assertNotCancelled();
        const stepKey = nextStepKey('sleep', name);
        const targetAt = config.nowMs() + Math.max(0, Math.trunc(durationMs));
        await runSleepUntilStep(c.db, config.nowMs, runId, stepKey, targetAt);
      },
      async sleepUntil(name: string, at: Date): Promise<void> {
        assertNotCancelled();
        const stepKey = nextStepKey('sleepUntil', name);
        await runSleepUntilStep(c.db, config.nowMs, runId, stepKey, at.getTime());
      },
      async waitFor<TPayload extends object = object>(
        signalName: string,
        waitOptions?: RivetWorkflowWaitForOptions,
      ): Promise<TPayload | undefined> {
        assertNotCancelled();
        const stepKey = nextStepKey('wait', signalName);
        const timerKey = `wait-timeout:${stepKey}`;
        const existing = await readStepRow(c.db, runId, stepKey);
        if (existing?.status === 'completed') {
          if (existing.resultJson === 'null' && !existing.blobKey) return undefined;
          const value = await readStepValue(c.db, runId, existing);
          // typecast: signal payload was written by this exact waitFor step.
          return (value === null ? undefined : value) as TPayload | undefined;
        }

        const consumed = await c.db.transaction(async (database) => {
          const signalRows = await database.execute(
            `SELECT seq, payload_json
             FROM wf_signals
             WHERE run_id = ? AND signal_name = ? AND consumed = 0
             ORDER BY seq ASC
             LIMIT 1`,
            runId,
            signalName,
          );
          const signalRow = signalRows[0];
          if (signalRow) {
            const seq = asInt(signalRow.seq);
            const rawPayload = signalRow.payload_json === null || signalRow.payload_json === undefined
              ? 'null'
              : asText(signalRow.payload_json);
            await database.execute('UPDATE wf_signals SET consumed = 1 WHERE seq = ?', seq);
            const spill = Buffer.byteLength(rawPayload, 'utf8') > config.blobSpillThresholdBytes;
            const blobKey = `${stepKey}:signal`;
            if (spill) {
              await database.execute(
                `INSERT INTO wf_step_blobs (run_id, blob_key, value_json, created_at_ms)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT (run_id, blob_key) DO UPDATE SET value_json = excluded.value_json, created_at_ms = excluded.created_at_ms`,
                runId,
                blobKey,
                rawPayload,
                config.nowMs(),
              );
              await database.execute(
                `INSERT INTO wf_steps (run_id, step_key, status, result_json, blob_key, attempts, counted_failures, transient_retries, updated_at_ms)
                 VALUES (?, ?, 'completed', NULL, ?, 1, 0, 0, ?)
                 ON CONFLICT (run_id, step_key) DO UPDATE SET status = 'completed', result_json = NULL, blob_key = excluded.blob_key, updated_at_ms = excluded.updated_at_ms`,
                runId,
                stepKey,
                blobKey,
                config.nowMs(),
              );
            } else {
              await database.execute(
                `INSERT INTO wf_steps (run_id, step_key, status, result_json, blob_key, attempts, counted_failures, transient_retries, updated_at_ms)
                 VALUES (?, ?, 'completed', ?, NULL, 1, 0, 0, ?)
                 ON CONFLICT (run_id, step_key) DO UPDATE SET status = 'completed', result_json = excluded.result_json, blob_key = NULL, updated_at_ms = excluded.updated_at_ms`,
                runId,
                stepKey,
                rawPayload,
                config.nowMs(),
              );
            }
            await database.execute('DELETE FROM wf_timers WHERE run_id = ? AND timer_key = ?', runId, timerKey);
            return { matched: true as const, rawPayload };
          }

          if (waitOptions?.timeoutMs !== undefined && Number.isFinite(waitOptions.timeoutMs)) {
            const current = config.nowMs();
            const existingWake = await readTimerWakeAt(database, runId, timerKey);
            const wakeAt = existingWake ?? current + Math.max(0, Math.trunc(waitOptions.timeoutMs));
            if (wakeAt <= current) {
              await database.execute(
                `INSERT INTO wf_steps (run_id, step_key, status, result_json, blob_key, attempts, counted_failures, transient_retries, updated_at_ms)
                 VALUES (?, ?, 'completed', 'null', NULL, 1, 0, 0, ?)
                 ON CONFLICT (run_id, step_key) DO UPDATE SET status = 'completed', result_json = 'null', blob_key = NULL, updated_at_ms = excluded.updated_at_ms`,
                runId,
                stepKey,
                current,
              );
              await database.execute('DELETE FROM wf_timers WHERE run_id = ? AND timer_key = ?', runId, timerKey);
              return { matched: false as const, timedOut: true as const };
            }
            if (existingWake === undefined) {
              await upsertTimer(database, runId, timerKey, 'wait-timeout', wakeAt);
            }
            return { matched: false as const, timedOut: false as const, wakeAt };
          }
          return { matched: false as const, timedOut: false as const };
        });

        if (consumed.matched) {
          if (consumed.rawPayload === 'null') return undefined;
          // typecast: signal payload JSON was persisted by signal() action.
          return JSON.parse(consumed.rawPayload) as TPayload;
        }
        if (consumed.timedOut) return undefined;
        throw new WorkflowParkedSentinel(consumed.wakeAt);
      },
      async child<TChildInput extends object, TChildOutput extends object>(
        contract: string,
        childInput: TChildInput,
        childOptions?: RivetWorkflowChildOptions,
      ): Promise<TChildOutput> {
        assertNotCancelled();
        childSequence += 1;
        const childKey = childOptions?.key ?? `child#${String(childSequence)}`;
        const childRunId = childOptions?.runId
          ?? (config.mintRunId
            ? config.mintRunId('child', contract, `${runId}\0${contract}\0${childKey}`)
            : compactRivetRunId('child', `${runId}\0${contract}\0${childKey}`));
        const pollTimerKey = `child-poll:${childKey}`;
        const startTimerKey = `child-start:${childKey}`;
        let childRow = await readChildRow(c.db, runId, childKey);
        if (childRow?.settled) {
          return resolveSettledChildOutcome<TChildOutput>(c.db, runId, childRow);
        }
        if (!childRow || !childRow.startDispatched) {
          if (!childRow) {
            await c.db.execute(
              `INSERT INTO wf_children (run_id, child_key, contract, child_run_id, start_dispatched, settled, cancel_dispatched, cancel_attempts, created_at_ms)
               VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?)
               ON CONFLICT (run_id, child_key) DO NOTHING`,
              runId,
              childKey,
              contract,
              childRunId,
              config.nowMs(),
            );
          }
          const targetChildRunId = childRow?.childRunId ?? childRunId;
          const parentRef: RivetWorkflowParentRef = { contract: row.contract, runId, childKey };
          try {
            await callbacks.startChild({
              contract,
              runId: targetChildRunId,
              input: childInput,
              metadata: childOptions?.metadata ?? metadata,
              ...(childOptions?.startAfterMs !== undefined ? { scheduledAt: config.nowMs() + childOptions.startAfterMs } : {}),
              parentRef,
            });
            await c.db.transaction(async (database) => {
              await database.execute(
                'UPDATE wf_children SET start_dispatched = 1 WHERE run_id = ? AND child_key = ?',
                runId,
                childKey,
              );
              await database.execute('DELETE FROM wf_timers WHERE run_id = ? AND timer_key = ?', runId, startTimerKey);
            });
            childRow = await readChildRow(c.db, runId, childKey);
          } catch {
            assertNotCancelled();
            // Leave start_dispatched = 0 so replay retries idempotent startChild cleanly.
            const retryAt = config.nowMs() + config.childPollIntervalMs;
            await upsertTimer(c.db, runId, startTimerKey, 'child-start', retryAt);
            throw new WorkflowParkedSentinel(retryAt);
          }
        }

        const observed = await callbacks.observeChild(contract, childRow?.childRunId ?? childRunId);
        if (observed && isTerminalPhase(observed.phase)) {
          const outcome: StoredChildOutcomeEnvelope = {
            phase: observed.phase,
            ...(observed.result !== undefined ? { result: observed.result } : {}),
            ...(observed.error !== undefined ? { error: observed.error } : {}),
            ...(observed.durableError !== undefined ? { durableError: observed.durableError } : {}),
          };
          const serialized = JSON.stringify(outcome);
          const spill = Buffer.byteLength(serialized, 'utf8') > config.blobSpillThresholdBytes;
          const blobKey = `child:${childKey}:outcome`;
          await c.db.transaction(async (database) => {
            if (spill) {
              await database.execute(
                `INSERT INTO wf_step_blobs (run_id, blob_key, value_json, created_at_ms)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT (run_id, blob_key) DO UPDATE SET value_json = excluded.value_json, created_at_ms = excluded.created_at_ms`,
                runId,
                blobKey,
                serialized,
                config.nowMs(),
              );
              await database.execute(
                `UPDATE wf_children SET settled = 1, outcome_json = NULL, outcome_blob_key = ? WHERE run_id = ? AND child_key = ?`,
                blobKey,
                runId,
                childKey,
              );
            } else {
              await database.execute(
                `UPDATE wf_children SET settled = 1, outcome_json = ?, outcome_blob_key = NULL WHERE run_id = ? AND child_key = ?`,
                serialized,
                runId,
                childKey,
              );
            }
            await database.execute('DELETE FROM wf_timers WHERE run_id = ? AND timer_key = ?', runId, pollTimerKey);
          });
          void callbacks.ackChildSettled?.(contract, childRow?.childRunId ?? childRunId).catch(() => undefined);
          return resolveChildOutcomeEnvelope<TChildOutput>(outcome);
        }

        const wakeAt = config.nowMs() + config.childPollIntervalMs;
        await upsertTimer(c.db, runId, pollTimerKey, 'child-poll', wakeAt);
        throw new WorkflowParkedSentinel(wakeAt);
      },
      async spawnDetachedChild<TChildInput extends object>(
        contract: string,
        childInput: TChildInput,
        childOptions?: RivetWorkflowChildOptions,
      ): Promise<{ readonly runId: string }> {
        assertNotCancelled();
        childSequence += 1;
        const key = childOptions?.key ?? `detach#${String(childSequence)}`;
        const stepKey = `archimancy:detach:${contract}:${key}`;
        const existing = await readStepRow(c.db, runId, stepKey);
        if (existing?.status === 'completed' && existing.resultJson !== undefined) {
          // typecast: persisted detached child descriptor contains { runId }.
          return JSON.parse(existing.resultJson) as { readonly runId: string };
        }
        const childRunId = childOptions?.runId
          ?? (config.mintRunId
            ? config.mintRunId('detach', contract, `${runId}\0${contract}\0${key}`)
            : compactRivetRunId('detach', `${runId}\0${contract}\0${key}`));
        await callbacks.startChild({
          contract,
          runId: childRunId,
          input: childInput,
          metadata: childOptions?.metadata ?? metadata,
          ...(childOptions?.startAfterMs !== undefined ? { scheduledAt: config.nowMs() + childOptions.startAfterMs } : {}),
        });
        const descriptor = { runId: childRunId };
        await c.db.execute(
          `INSERT INTO wf_steps (run_id, step_key, status, result_json, attempts, counted_failures, transient_retries, updated_at_ms)
           VALUES (?, ?, 'completed', ?, 1, 0, 0, ?)
           ON CONFLICT (run_id, step_key) DO UPDATE SET status = 'completed', result_json = excluded.result_json, updated_at_ms = excluded.updated_at_ms`,
          runId,
          stepKey,
          JSON.stringify(descriptor),
          config.nowMs(),
        );
        return descriptor;
      },
      async continueAsNew(nextInput: object, continueOptions?: RivetWorkflowContinueAsNewOptions): Promise<never> {
        assertNotCancelled();
        const nextRunId = continueOptions?.runId
          ?? (config.mintRunId
            ? config.mintRunId('cont', row.contract, `${runId}\0${row.contract}`)
            : compactRivetRunId('cont', `${runId}\0${row.contract}`));
        await callbacks.startChild({
          contract: row.contract,
          runId: nextRunId,
          input: nextInput,
          metadata: continueOptions?.metadata ?? metadata,
        });
        await markRunTerminal(c, callbacks, config, row, 'Succeeded', {
          finishedAt: new Date(config.nowMs()).toISOString(),
          continuedToRunId: nextRunId,
        });
        throw new WorkflowContinueAsNewSentinel(nextRunId);
      },
      async reportProgress(progress: unknown): Promise<void> {
        assertNotCancelled();
        await c.db.execute(
          'UPDATE wf_runs SET progress_json = ? WHERE run_id = ? AND cancelled = 0',
          progress === undefined ? null : JSON.stringify(progress),
          runId,
        );
      },
    };

    const output = await callbacks.execute(row.contract, execContext);
    await markRunTerminal(c, callbacks, config, row, 'Succeeded', {
      finishedAt: new Date(config.nowMs()).toISOString(),
      resultJson: JSON.stringify(output ?? {}),
    });
  } catch (error: unknown) {
    if (error instanceof WorkflowParkedSentinel || error instanceof WorkflowContinueAsNewSentinel) {
      return;
    }
    const latest = await readRunRow(c.db, runId);
    if (!latest || isTerminalPhase(latest.phase)) return;
    if (error instanceof WorkflowCancelledSentinel || latest.cancelled) {
      await markRunTerminal(c, callbacks, config, latest, 'Cancelled', {
        finishedAt: new Date(config.nowMs()).toISOString(),
      });
      return;
    }
    if (controller.signal.aborted) {
      // Actor shutting down — leave run active so next wake resumes cleanly.
      await upsertTimer(c.db, runId, 'recover', 'recover', config.nowMs());
      return;
    }

    const failure = toExecutionFailure(error);
    const durable = isApplicationDurableError(error)
      ? { name: error.durable.name, payload: error.durable.payload, message: error.message }
      : undefined;
    await markRunTerminal(c, callbacks, config, latest, 'Failed', {
      finishedAt: new Date(config.nowMs()).toISOString(),
      errorJson: JSON.stringify(failure),
      ...(durable ? { durableErrorJson: JSON.stringify(durable) } : {}),
      lastError: failure.message,
    });
  } finally {
    actorAbort?.removeEventListener('abort', onActorAbort);
    // Keep cancelControllers entry alive while detached Promise.all sibling steps
    // are still executing so cancel(runId) aborts ctx.signal and every sibling step.
    if (!c.vars.activeRunStepControllers.has(runId) && c.vars.cancelControllers.get(runId) === controller) {
      c.vars.cancelControllers.delete(runId);
    }
    releaseDurable?.();
  }
}

async function runSleepUntilStep(
  database: Pick<RawAccess, 'execute'>,
  nowMs: () => number,
  runId: string,
  stepKey: string,
  targetAtMs: number,
): Promise<void> {
  const existing = await readStepRow(database, runId, stepKey);
  if (existing?.status === 'completed') return;
  const timerKey = `sleep:${stepKey}`;
  const storedWakeAt = await readTimerWakeAt(database, runId, timerKey);
  const wakeAt = storedWakeAt ?? targetAtMs;
  if (wakeAt > nowMs()) {
    if (storedWakeAt === undefined) {
      await upsertTimer(database, runId, timerKey, 'sleep', wakeAt);
    }
    throw new WorkflowParkedSentinel(wakeAt);
  }
  await database.execute(
    `INSERT INTO wf_steps (run_id, step_key, status, result_json, attempts, counted_failures, transient_retries, updated_at_ms)
     VALUES (?, ?, 'completed', 'null', 1, 0, 0, ?)
     ON CONFLICT (run_id, step_key) DO UPDATE SET status = 'completed', updated_at_ms = excluded.updated_at_ms`,
    runId,
    stepKey,
    nowMs(),
  );
  await database.execute('DELETE FROM wf_timers WHERE run_id = ? AND timer_key = ?', runId, timerKey);
}

async function drainCancelledChildren(
  c: ShardDbContext,
  callbacks: RivetWorkflowActorCallbacks,
  config: ShardRuntimeConfig,
  runId: string,
): Promise<void> {
  const row = await readRunRow(c.db, runId);
  if (!row) {
    await c.db.execute(`DELETE FROM wf_timers WHERE run_id = ? AND timer_key = 'cancel-drain'`, runId);
    return;
  }
  const batch = await c.db.execute(
    `SELECT child_key, contract, child_run_id, start_dispatched, settled, cancel_dispatched, cancel_attempts, outcome_json, outcome_blob_key
     FROM wf_children
     WHERE run_id = ? AND settled = 0 AND cancel_dispatched = 0
     ORDER BY created_at_ms ASC, child_key ASC
     LIMIT ?`,
    runId,
    config.cancelDrainBatchSize,
  );
  if (batch.length === 0) {
    await c.db.execute(`DELETE FROM wf_timers WHERE run_id = ? AND timer_key = 'cancel-drain'`, runId);
    return;
  }

  let dispatchedCount = 0;
  let failedCount = 0;
  for (const raw of batch) {
    const child = mapChildRow(raw);
    try {
      await callbacks.cancelChild(child.contract, child.childRunId);
      await c.db.execute(
        'UPDATE wf_children SET cancel_dispatched = 1 WHERE run_id = ? AND child_key = ?',
        runId,
        child.childKey,
      );
      dispatchedCount += 1;
    } catch {
      failedCount += 1;
      await c.db.execute(
        'UPDATE wf_children SET cancel_attempts = cancel_attempts + 1 WHERE run_id = ? AND child_key = ?',
        runId,
        child.childKey,
      );
    }
  }

  const remainingRows = await c.db.execute(
    'SELECT 1 AS present FROM wf_children WHERE run_id = ? AND settled = 0 AND cancel_dispatched = 0 LIMIT 1',
    runId,
  );
  if (remainingRows.length === 0) {
    await c.db.transaction(async (database) => {
      await database.execute(`DELETE FROM wf_timers WHERE run_id = ? AND timer_key = 'cancel-drain'`, runId);
      await database.execute('UPDATE wf_runs SET backoff_attempts = 0 WHERE run_id = ?', runId);
    });
    return;
  }

  const currentMs = config.nowMs();
  // Progress-based retry reset: any batch that cancelled >= 1 child resets the
  // failure streak so large fan-outs are never abandoned after maxCancelDrainAttempts.
  if (dispatchedCount > 0) {
    await c.db.transaction(async (database) => {
      await database.execute('UPDATE wf_runs SET backoff_attempts = 0 WHERE run_id = ?', runId);
      await upsertTimer(database, runId, 'cancel-drain', 'cancel-drain', currentMs);
    });
    return;
  }

  if (failedCount > 0) {
    const nextAttempts = row.backoffAttempts + 1;
    // Never abandon cancel drains after a fixed attempt cap; retry indefinitely
    // with capped exponential backoff until every child has cancel_dispatched = 1.
    const expDelay = config.cancelRetryBaseMs * 2 ** Math.min(nextAttempts - 1, 10);
    const delay = Math.min(expDelay, config.maxCancelDrainBackoffMs);
    await c.db.transaction(async (database) => {
      await database.execute('UPDATE wf_runs SET backoff_attempts = ? WHERE run_id = ?', nextAttempts, runId);
      await upsertTimer(database, runId, 'cancel-drain', 'cancel-drain', currentMs + delay);
    });
  }
}

async function recoverStaleRunningSteps(
  database: Pick<RawAccess, 'execute' | 'transaction'>,
  vars: ShardVars,
  currentMs: number,
): Promise<string[]> {
  return database.transaction(async (tx) => {
    const runningRows = await tx.execute(
      `SELECT s.run_id, s.step_key, s.status, r.phase
       FROM wf_steps s
       JOIN wf_runs r ON r.run_id = s.run_id
       WHERE s.status IN ('running', 'pending')`,
    );
    const recoveredRunIds = new Set<string>();
    for (const row of runningRows) {
      const runId = asText(row.run_id);
      const stepKey = asText(row.step_key);
      const status = asText(row.status);
      const phase = asText(row.phase) as ApplicationWorkflowPhase;
      if (vars.inProcessRunningSteps.has(`${runId}\0${stepKey}`)) continue;
      if (status === 'running') {
        await tx.execute(
          `UPDATE wf_steps SET status = 'pending', updated_at_ms = ? WHERE run_id = ? AND step_key = ? AND status = 'running'`,
          currentMs,
          runId,
          stepKey,
        );
      }
      if (!isTerminalPhase(phase)) {
        await upsertTimer(tx, runId, 'recover', 'recover', currentMs);
        recoveredRunIds.add(runId);
      }
    }
    return [...recoveredRunIds];
  });
}

async function purgeExpiredRetentionBatch(
  database: Pick<RawAccess, 'execute' | 'transaction'>,
  currentMs: number,
  limit: number,
  config: Pick<ShardRuntimeConfig, 'completedRunRetentionMs' | 'orphanedChildMaxRetentionMs'>,
): Promise<boolean> {
  return database.transaction(async (tx) => {
    let deletedAny = false;

    const expiredRuns = await tx.execute(
      `SELECT run_id, is_child, parent_settled_at, finished_at
       FROM wf_runs
       WHERE retain_until IS NOT NULL
         AND retain_until <= ?
         AND phase IN ('Succeeded', 'Failed', 'Cancelled', 'TimedOut')
         AND NOT (
           phase = 'Cancelled'
           AND EXISTS (
             SELECT 1 FROM wf_children ch
             WHERE ch.run_id = wf_runs.run_id AND ch.settled = 0 AND ch.cancel_dispatched = 0
           )
         )
       ORDER BY retain_until ASC
       LIMIT ?`,
      currentMs,
      limit,
    );
    for (const row of expiredRuns) {
      const runId = asText(row.run_id);
      const isChild = asInt(row.is_child) !== 0;
      const parentSettledAt = row.parent_settled_at === null || row.parent_settled_at === undefined
        ? undefined
        : asInt(row.parent_settled_at);
      const finishedAtText = typeof row.finished_at === 'string' ? row.finished_at : undefined;
      const finishedAtMs = finishedAtText ? Date.parse(finishedAtText) : currentMs;
      const orphanDeadlineMs = (Number.isFinite(finishedAtMs) ? finishedAtMs : currentMs)
        + config.orphanedChildMaxRetentionMs;

      await tx.execute('DELETE FROM wf_steps WHERE run_id = ?', runId);
      await tx.execute('DELETE FROM wf_step_blobs WHERE run_id = ?', runId);
      await tx.execute('DELETE FROM wf_signals WHERE run_id = ?', runId);
      await tx.execute('DELETE FROM wf_children WHERE run_id = ?', runId);
      await tx.execute('DELETE FROM wf_timers WHERE run_id = ?', runId);
      if (isChild && parentSettledAt === undefined && currentMs < orphanDeadlineMs) {
        // Keep the compact wf_runs summary alive until the parent calls ackSettled
        // (or the orphanedChildMaxRetentionMs safety ceiling expires), advancing
        // retain_until so armShardAlarm does not spin on this retained summary row.
        await tx.execute(
          'UPDATE wf_runs SET retain_until = ? WHERE run_id = ?',
          orphanDeadlineMs,
          runId,
        );
      } else {
        await tx.execute('DELETE FROM wf_runs WHERE run_id = ?', runId);
      }
      deletedAny = true;
    }

    // Reclaim heavy step/blob/signal rows for terminal runs past completedRunRetentionMs
    // whose compact wf_runs summary is still pinned by a longer idempotency TTL.
    // Filter by finished_at and order oldest-first in SQL before LIMIT so recent runs
    // can never starve older pinned runs out of compaction.
    const compactCutoffIso = new Date(currentMs - config.completedRunRetentionMs).toISOString();
    const compactCandidates = await tx.execute(
      `SELECT run_id
       FROM wf_runs
       WHERE phase IN ('Succeeded', 'Failed', 'Cancelled', 'TimedOut')
         AND finished_at IS NOT NULL
         AND finished_at <= ?
         AND (
           EXISTS (SELECT 1 FROM wf_steps s WHERE s.run_id = wf_runs.run_id)
           OR EXISTS (SELECT 1 FROM wf_step_blobs b WHERE b.run_id = wf_runs.run_id)
           OR EXISTS (SELECT 1 FROM wf_signals sg WHERE sg.run_id = wf_runs.run_id)
         )
         AND NOT (
           phase = 'Cancelled'
           AND EXISTS (
             SELECT 1 FROM wf_children ch
             WHERE ch.run_id = wf_runs.run_id AND ch.settled = 0 AND ch.cancel_dispatched = 0
           )
         )
       ORDER BY finished_at ASC
       LIMIT ?`,
      compactCutoffIso,
      limit,
    );
    for (const row of compactCandidates) {
      const runId = asText(row.run_id);
      await tx.execute('DELETE FROM wf_steps WHERE run_id = ?', runId);
      await tx.execute('DELETE FROM wf_step_blobs WHERE run_id = ?', runId);
      await tx.execute('DELETE FROM wf_signals WHERE run_id = ?', runId);
      deletedAny = true;
    }

    const deletedIdem = await tx.execute(
      `DELETE FROM wf_idempotency
       WHERE (contract, idem_key) IN (
         SELECT contract, idem_key FROM wf_idempotency WHERE expires_at_ms <= ? ORDER BY expires_at_ms ASC LIMIT ?
       )
       RETURNING idem_key`,
      currentMs,
      limit,
    );
    if (deletedIdem.length > 0) deletedAny = true;

    const deletedWaiters = await tx.execute(
      `DELETE FROM wf_signal_waiters
       WHERE signal_id IN (
         SELECT signal_id FROM wf_signal_waiters WHERE expires_at_ms <= ? ORDER BY expires_at_ms ASC LIMIT ?
       )
       RETURNING signal_id`,
      currentMs,
      limit,
    );
    if (deletedWaiters.length > 0) deletedAny = true;

    return deletedAny;
  });
}

function scheduleParentChildDoneNotification(
  c: ShardDbContext,
  callbacks: RivetWorkflowActorCallbacks,
  row: RunRow,
): void {
  if (
    !callbacks.notifyChildDone
    || !row.isChild
    || !row.parentContract
    || !row.parentRunId
    || !row.parentChildKey
  ) {
    return;
  }
  const notifyPromise = callbacks
    .notifyChildDone(row.parentContract, row.parentRunId, {
      childKey: row.parentChildKey,
      childContract: row.contract,
      childRunId: row.runId,
    })
    .catch(() => undefined);
  if (typeof c.keepAwake === 'function') {
    c.keepAwake(notifyPromise);
  }
}

async function markRunTerminal(
  c: ShardDbContext,
  callbacks: RivetWorkflowActorCallbacks,
  config: ShardRuntimeConfig,
  row: RunRow,
  phase: ApplicationWorkflowPhase,
  details: {
    readonly finishedAt: string;
    readonly resultJson?: string;
    readonly errorJson?: string;
    readonly durableErrorJson?: string;
    readonly continuedToRunId?: string;
    readonly lastError?: string;
  },
): Promise<boolean> {
  const retainUntil = config.nowMs() + config.completedRunRetentionMs;
  const transitioned = await c.db.transaction(async (database) => {
    const updated = await database.execute(
      `UPDATE wf_runs
       SET phase = ?,
           finished_at = ?,
           result_json = COALESCE(?, result_json),
           error_json = COALESCE(?, error_json),
           durable_error_json = COALESCE(?, durable_error_json),
           continued_to_run_id = COALESCE(?, continued_to_run_id),
           last_error = COALESCE(?, last_error),
           retain_until = CASE
             WHEN retain_until IS NULL OR retain_until < ? THEN ?
             ELSE retain_until
           END,
           wake_at_ms = NULL
       WHERE run_id = ?
         AND phase NOT IN ('Succeeded', 'Failed', 'Cancelled', 'TimedOut')
       RETURNING run_id`,
      phase,
      details.finishedAt,
      details.resultJson ?? null,
      details.errorJson ?? null,
      details.durableErrorJson ?? null,
      details.continuedToRunId ?? null,
      details.lastError ?? null,
      retainUntil,
      retainUntil,
      row.runId,
    );
    if (updated.length === 0) return false;
    await database.execute(
      `DELETE FROM wf_timers WHERE run_id = ? AND kind != 'cancel-drain'`,
      row.runId,
    );
    return true;
  });
  if (transitioned) {
    scheduleParentChildDoneNotification(c, callbacks, row);
  }
  return transitioned;
}

function abortRunControllers(vars: ShardVars, runId: string, reason: unknown): void {
  const controller = vars.cancelControllers.get(runId);
  if (controller) {
    controller.abort(reason);
  }
  const stepControllers = vars.activeRunStepControllers.get(runId);
  if (stepControllers) {
    for (const stepController of stepControllers) {
      stepController.abort(reason);
    }
  }
  const prefix = `${runId}\0`;
  for (const [key, entry] of vars.inProcessRunningSteps) {
    if (key.startsWith(prefix)) {
      entry.parentRunController.abort(reason);
      entry.controller.abort(reason);
    }
  }
}

function registerInProcessStep(
  vars: ShardVars,
  runId: string,
  stepMapKey: string,
  entry: InProcessStepEntry,
): void {
  vars.inProcessRunningSteps.set(stepMapKey, entry);
  let set = vars.activeRunStepControllers.get(runId);
  if (!set) {
    set = new Set<AbortController>();
    vars.activeRunStepControllers.set(runId, set);
  }
  set.add(entry.controller);
}

function unregisterInProcessStep(
  vars: ShardVars,
  runId: string,
  stepMapKey: string,
  controller: AbortController,
): void {
  const current = vars.inProcessRunningSteps.get(stepMapKey);
  if (current?.controller === controller) {
    vars.inProcessRunningSteps.delete(stepMapKey);
  }
  const set = vars.activeRunStepControllers.get(runId);
  if (!set) return;
  set.delete(controller);
  if (set.size === 0) vars.activeRunStepControllers.delete(runId);
}

async function runWithOptionalTimeout<T>(
  fn: () => Promise<T> | T,
  timeoutMs: number,
  parentSignal: AbortSignal,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return await fn();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      const done = (action: () => void) => {
        if (settled) return;
        settled = true;
        action();
      };
      timer = setTimeout(() => {
        done(() => reject(new Error(`Workflow step timed out after ${String(timeoutMs)}ms.`)));
      }, timeoutMs);
      timer.unref?.();
      onAbort = () => {
        done(() => reject(parentSignal.reason ?? new Error('Workflow step aborted.')));
      };
      if (parentSignal.aborted) {
        onAbort();
        return;
      }
      parentSignal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve().then(fn).then(
        (value) => done(() => resolve(value)),
        (err: unknown) => done(() => reject(err)),
      );
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) parentSignal.removeEventListener('abort', onAbort);
  }
}

async function readStepValue(
  database: Pick<RawAccess, 'execute'>,
  runId: string,
  step: StepRow,
): Promise<unknown> {
  if (step.blobKey !== undefined) {
    const rows = await database.execute(
      'SELECT value_json FROM wf_step_blobs WHERE run_id = ? AND blob_key = ?',
      runId,
      step.blobKey,
    );
    const raw = rows[0]?.value_json;
    if (typeof raw !== 'string') {
      throw new Error(`Missing workflow step blob ${step.blobKey} for run ${runId}.`);
    }
    return JSON.parse(raw) as unknown;
  }
  if (step.resultJson === undefined) return undefined;
  return JSON.parse(step.resultJson) as unknown;
}

async function resolveSettledChildOutcome<TChildOutput extends object>(
  database: Pick<RawAccess, 'execute'>,
  runId: string,
  child: ChildRow,
): Promise<TChildOutput> {
  let raw: string | undefined;
  if (child.outcomeBlobKey !== undefined) {
    const rows = await database.execute(
      'SELECT value_json FROM wf_step_blobs WHERE run_id = ? AND blob_key = ?',
      runId,
      child.outcomeBlobKey,
    );
    raw = typeof rows[0]?.value_json === 'string' ? rows[0].value_json : undefined;
  } else {
    raw = child.outcomeJson;
  }
  if (!raw) {
    throw new Error(`Missing settled child outcome for ${child.childKey} in run ${runId}.`);
  }
  // typecast: outcome envelope JSON was written by this shard actor.
  const outcome = JSON.parse(raw) as StoredChildOutcomeEnvelope;
  return resolveChildOutcomeEnvelope<TChildOutput>(outcome);
}

function resolveChildOutcomeEnvelope<TChildOutput extends object>(outcome: StoredChildOutcomeEnvelope): TChildOutput {
  if (outcome.phase === 'Succeeded') {
    // typecast: child output matches the caller-declared contract.
    return (outcome.result ?? {}) as TChildOutput;
  }
  if (outcome.durableError) {
    throw new ApplicationDurableError(
      outcome.durableError.name,
      outcome.durableError.payload,
      outcome.durableError.message,
    );
  }
  throw new Error(outcome.error?.message ?? `Child workflow finished with phase ${outcome.phase}.`);
}

function isNonRetryableStepError(error: unknown): boolean {
  if (isApplicationDurableError(error)) return true;
  if (error instanceof RivetWorkflowNonRetryableError) return true;
  return error !== null && typeof error === 'object' && Reflect.get(error, 'nonRetryable') === true;
}

function serializeStoredError(error: unknown): string {
  if (isApplicationDurableError(error)) {
    const env: StoredErrorEnvelope = {
      kind: 'durable',
      name: error.durable.name,
      message: error.message,
      payload: error.durable.payload,
    };
    return JSON.stringify(env);
  }
  if (error instanceof RivetWorkflowNonRetryableError) {
    const env: StoredErrorEnvelope = {
      kind: 'nonRetryable',
      name: error.name,
      message: error.message,
    };
    return JSON.stringify(env);
  }
  const err = error instanceof Error ? error : new Error(String(error));
  const code = error !== null && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
  const env: StoredErrorEnvelope = {
    kind: 'generic',
    name: err.name,
    message: err.message,
    ...(typeof code === 'string' ? { code } : {}),
  };
  return JSON.stringify(env);
}

function deserializeStoredError(raw: string): Error {
  // typecast: error envelope JSON was written by serializeStoredError.
  const env = JSON.parse(raw) as StoredErrorEnvelope;
  if (env.kind === 'durable') {
    return new ApplicationDurableError(env.name, env.payload ?? {}, env.message);
  }
  if (env.kind === 'nonRetryable') {
    return new RivetWorkflowNonRetryableError(env.message);
  }
  const error = new Error(env.message);
  error.name = env.name;
  if (env.code) Object.assign(error, { code: env.code });
  return error;
}

function toExecutionFailure(error: unknown): ApplicationWorkflowExecutionFailure {
  const message = error instanceof Error ? error.message : String(error);
  const code = error !== null && typeof error === 'object' && typeof Reflect.get(error, 'code') === 'string'
    ? (Reflect.get(error, 'code') as string)
    : 'workflow_failed';
  const durable = isApplicationDurableError(error) ? error.durable : undefined;
  return {
    code,
    message,
    retryable: !isNonRetryableStepError(error),
    ...(durable ? { durable } : {}),
  };
}

function isTerminalPhase(phase: ApplicationWorkflowPhase): boolean {
  return (
    phase === 'Succeeded'
    || phase === 'Failed'
    || phase === 'Cancelled'
    || phase === 'TimedOut'
  );
}

async function upsertTimer(
  database: Pick<RawAccess, 'execute'>,
  runId: string,
  timerKey: string,
  kind: string,
  wakeAtMs: number,
): Promise<void> {
  await database.execute(
    `INSERT INTO wf_timers (run_id, timer_key, kind, wake_at_ms)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (run_id, timer_key) DO UPDATE SET kind = excluded.kind, wake_at_ms = excluded.wake_at_ms`,
    runId,
    timerKey,
    kind,
    Math.trunc(wakeAtMs),
  );
}

async function readTimerWakeAt(
  database: Pick<RawAccess, 'execute'>,
  runId: string,
  timerKey: string,
): Promise<number | undefined> {
  const rows = await database.execute(
    'SELECT wake_at_ms FROM wf_timers WHERE run_id = ? AND timer_key = ?',
    runId,
    timerKey,
  );
  const raw = rows[0]?.wake_at_ms;
  return raw === undefined || raw === null ? undefined : asInt(raw);
}

async function readRunRow(
  database: Pick<RawAccess, 'execute'>,
  runId: string,
): Promise<RunRow | undefined> {
  const rows = await database.execute(
    `SELECT run_id, contract, workflow_revision, phase, input_json, metadata_json,
            progress_json, result_json, error_json, durable_error_json,
            cancelled, scheduled_at, expires_at, admitted_at, started_at, finished_at,
            continued_to_run_id, is_child, parent_contract, parent_run_id, parent_child_key,
            parent_settled_at, retain_until, wake_at_ms, last_error, backoff_attempts
     FROM wf_runs WHERE run_id = ?`,
    runId,
  );
  const row = rows[0];
  if (!row) return undefined;
  return {
    runId: asText(row.run_id),
    contract: asText(row.contract),
    workflowRevision: asText(row.workflow_revision),
    phase: asText(row.phase) as ApplicationWorkflowPhase,
    inputJson: asText(row.input_json),
    metadataJson: asText(row.metadata_json),
    progressJson: asOptionalText(row.progress_json),
    resultJson: asOptionalText(row.result_json),
    errorJson: asOptionalText(row.error_json),
    durableErrorJson: asOptionalText(row.durable_error_json),
    cancelled: asInt(row.cancelled) !== 0,
    scheduledAt: asOptionalInt(row.scheduled_at),
    expiresAt: asOptionalInt(row.expires_at),
    admittedAt: asText(row.admitted_at),
    startedAt: asOptionalText(row.started_at),
    finishedAt: asOptionalText(row.finished_at),
    continuedToRunId: asOptionalText(row.continued_to_run_id),
    isChild: asInt(row.is_child) !== 0,
    parentContract: asOptionalText(row.parent_contract),
    parentRunId: asOptionalText(row.parent_run_id),
    parentChildKey: asOptionalText(row.parent_child_key),
    parentSettledAt: asOptionalInt(row.parent_settled_at),
    retainUntil: asOptionalInt(row.retain_until),
    wakeAtMs: asOptionalInt(row.wake_at_ms),
    lastError: asOptionalText(row.last_error),
    backoffAttempts: asInt(row.backoff_attempts),
  };
}

async function readStepRow(
  database: Pick<RawAccess, 'execute'>,
  runId: string,
  stepKey: string,
): Promise<StepRow | undefined> {
  const rows = await database.execute(
    `SELECT status, result_json, blob_key, error_json, attempts, counted_failures, transient_retries
     FROM wf_steps WHERE run_id = ? AND step_key = ?`,
    runId,
    stepKey,
  );
  const row = rows[0];
  if (!row) return undefined;
  return {
    status: asText(row.status),
    resultJson: asOptionalText(row.result_json),
    blobKey: asOptionalText(row.blob_key),
    errorJson: asOptionalText(row.error_json),
    attempts: asInt(row.attempts),
    countedFailures: asInt(row.counted_failures),
    transientRetries: asInt(row.transient_retries),
  };
}

async function readChildRow(
  database: Pick<RawAccess, 'execute'>,
  runId: string,
  childKey: string,
): Promise<ChildRow | undefined> {
  const rows = await database.execute(
    `SELECT child_key, contract, child_run_id, start_dispatched, settled, cancel_dispatched, cancel_attempts, outcome_json, outcome_blob_key
     FROM wf_children WHERE run_id = ? AND child_key = ?`,
    runId,
    childKey,
  );
  const row = rows[0];
  if (!row) return undefined;
  return mapChildRow(row);
}

function mapChildRow(row: Record<string, unknown>): ChildRow {
  return {
    childKey: asText(row.child_key),
    contract: asText(row.contract),
    childRunId: asText(row.child_run_id),
    startDispatched: asInt(row.start_dispatched) !== 0,
    settled: asInt(row.settled) !== 0,
    cancelDispatched: asInt(row.cancel_dispatched) !== 0,
    cancelAttempts: asInt(row.cancel_attempts),
    outcomeJson: asOptionalText(row.outcome_json),
    outcomeBlobKey: asOptionalText(row.outcome_blob_key),
  };
}

function runRowToObservation(row: RunRow): RivetWorkflowObservationRecord {
  // typecast: persisted JSON columns contain typed workflow record objects written by this actor.
  const progress = row.progressJson !== undefined ? (JSON.parse(row.progressJson) as unknown) : undefined;
  const result = row.resultJson !== undefined ? (JSON.parse(row.resultJson) as object) : undefined;
  const error = row.errorJson !== undefined ? (JSON.parse(row.errorJson) as ApplicationWorkflowExecutionFailure) : undefined;
  const durableError = row.durableErrorJson !== undefined
    ? (JSON.parse(row.durableErrorJson) as { readonly name: string; readonly payload: object; readonly message: string })
    : undefined;
  return {
    contract: row.contract,
    runId: row.runId,
    workflowRevision: row.workflowRevision,
    phase: row.phase,
    ...(progress !== undefined ? { progress } : {}),
    ...(result !== undefined ? { result } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(durableError !== undefined ? { durableError } : {}),
    admittedAt: row.admittedAt,
    ...(row.startedAt !== undefined ? { startedAt: row.startedAt } : {}),
    ...(row.finishedAt !== undefined ? { finishedAt: row.finishedAt } : {}),
    ...(row.continuedToRunId !== undefined ? { continuedToRunId: row.continuedToRunId } : {}),
  };
}

function parseJsonObject(raw: string): object {
  const value = JSON.parse(raw) as unknown;
  return value !== null && typeof value === 'object' ? value : {};
}

function asText(value: unknown): string {
  if (typeof value !== 'string') throw new UserError('Expected a text column in workflow shard database.');
  return value;
}

function asOptionalText(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return asText(value);
}

function asInt(value: unknown): number {
  const n = typeof value === 'bigint' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) {
    throw new UserError('Expected an integer column in workflow shard database.');
  }
  return n;
}

function asOptionalInt(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  return asInt(value);
}

function positiveInt(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Rivet workflow shard ${name} must be a positive integer; got ${String(value)}.`);
  }
  return value;
}

function nonNegativeInt(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Rivet workflow shard ${name} must be a non-negative integer; got ${String(value)}.`);
  }
  return value;
}
