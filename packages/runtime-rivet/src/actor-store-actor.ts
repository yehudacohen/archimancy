import { randomUUID } from 'node:crypto';
import type {
  ApplicationActorAdmissionReceipt,
  ApplicationActorCommittedTurn,
  ApplicationActorDueAlarm,
  ApplicationActorOutboxEffect,
  ApplicationActorStagedAlarm,
  ApplicationActorTurnAdmission,
  ApplicationActorTurnCommit,
} from '@archimancy/archimancy/actor-runtime';
import { actor, UserError } from 'rivetkit';
import { db, type RawAccess } from 'rivetkit/db';

/**
 * One Rivet actor per Archimancy actor key (`[actor, key]`). Its SQLite database
 * is the durable per-key store behind the shared Archimancy turn executor:
 * state, receipts, the event outbox, alarms and the fenced turn lease. The
 * application callback runs in the workload between `begin` and `commit`;
 * alarms are Rivet schedules that hand due alarms back to the workload hosting
 * this actor.
 */
export const rivetActorStoreProtocol = 'archimancy.rivetActorStore/v1alpha1';
export const rivetActorLeaseLost = 'actor_lease_lost';
export const rivetActorDefaultMaxRetainedReceipts = 1_000;
export const rivetActorDefaultReceiptRetentionMs = 7 * 24 * 60 * 60 * 1_000;
const actorReceiptPruneBatchSize = 250;
const stalePastAlarmThresholdMs = 5_000;
const dispatchFailureRearmBaseDelayMs = 100;
const dispatchFailureRearmMaxDelayMs = 30_000;

function dispatchFailureRearmDelayMs(failures: number): number {
  if (failures <= 0) return dispatchFailureRearmBaseDelayMs;
  return Math.min(dispatchFailureRearmMaxDelayMs, dispatchFailureRearmBaseDelayMs * 2 ** Math.min(failures - 1, 20));
}

function alarmOccurrenceKey(alarmId: string, scheduledAt: string): string {
  return `${alarmId}\0${scheduledAt}`;
}

export interface RivetActorBegin {
  readonly member: string;
  readonly operationId: string;
  readonly fingerprint: string;
  readonly leaseMs: number;
}

export interface RivetActorAlarmRecord {
  readonly alarmId: string;
  readonly member: string;
  readonly input: object;
  readonly scheduledAt: string;
  readonly idempotencyKey?: string;
  readonly authority?: object;
  readonly telemetry?: object;
}

export interface RivetActorAlarmOccurrence {
  readonly alarmId: string;
  readonly scheduledAt: string;
}

/** Hands a due alarm to the workload process that currently hosts the actor. */
export type RivetActorAlarmDispatch = (identity: { readonly actor: string; readonly key: string }, alarm: ApplicationActorDueAlarm) => Promise<void>;

export interface RivetActorStoreOptions {
  readonly sleepTimeoutMs?: number;
  /** Maximum number of committed receipts retained per actor key (default `1000`). Receipts with unacked outbox rows are always kept. */
  readonly maxRetainedReceipts?: number;
  /** Maximum age in milliseconds of committed receipts retained per actor key (default 7 days). Receipts with unacked outbox rows are always kept. */
  readonly receiptRetentionMs?: number;
}

export async function migrateActorStoreDatabase(database: Pick<RawAccess, 'execute'>): Promise<void> {
  await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_actor_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL,
    state_version INTEGER NOT NULL,
    state TEXT NOT NULL
  )`);
  await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_actor_lease (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    lease TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
  await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_actor_receipts (
    member TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    result TEXT,
    receipt TEXT NOT NULL,
    recorded_at INTEGER,
    PRIMARY KEY (member, operation_id)
  )`);
  // Additive migration for pre-existing actor stores; SQLite lacks ADD COLUMN IF NOT EXISTS
  // and onMigrate runs on every actor wake.
  const receiptCols = await database.execute('PRAGMA table_info(archimancy_actor_receipts)');
  if (!receiptCols.some((col) => col.name === 'recorded_at')) {
    await database.execute('ALTER TABLE archimancy_actor_receipts ADD COLUMN recorded_at INTEGER');
  }
  await database.execute('CREATE INDEX IF NOT EXISTS archimancy_actor_receipts_recorded_at_idx ON archimancy_actor_receipts (recorded_at)');
  await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_actor_outbox (
    effect_id TEXT PRIMARY KEY,
    operation_id TEXT NOT NULL,
    record TEXT NOT NULL
  )`);
  await database.execute('CREATE INDEX IF NOT EXISTS archimancy_actor_outbox_operation ON archimancy_actor_outbox (operation_id, effect_id)');
  await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_actor_alarms (
    alarm_id TEXT PRIMARY KEY,
    member TEXT NOT NULL,
    input TEXT NOT NULL,
    scheduled_at TEXT NOT NULL,
    idempotency_key TEXT,
    authority TEXT,
    telemetry TEXT,
    attempts INTEGER NOT NULL,
    available_at INTEGER NOT NULL
  )`);
}

export async function pruneActorReceipts(
  database: Pick<RawAccess, 'execute'>,
  options: {
    readonly now?: number;
    readonly maxRetainedReceipts?: number;
    readonly receiptRetentionMs?: number;
  } = {},
): Promise<void> {
  const now = options.now ?? Date.now();
  const maxRetainedReceipts = options.maxRetainedReceipts ?? rivetActorDefaultMaxRetainedReceipts;
  const receiptRetentionMs = options.receiptRetentionMs ?? rivetActorDefaultReceiptRetentionMs;
  const cutoff = now - receiptRetentionMs;

  // Prune expired receipts in bounded batches, never deleting a receipt that still has unacked outbox rows.
  await database.execute(
    `DELETE FROM archimancy_actor_receipts
     WHERE rowid IN (
       SELECT rowid FROM archimancy_actor_receipts
       WHERE recorded_at IS NOT NULL
         AND recorded_at < ?
         AND NOT EXISTS (
           SELECT 1 FROM archimancy_actor_outbox o
           WHERE o.operation_id = archimancy_actor_receipts.operation_id
         )
       ORDER BY recorded_at ASC, rowid ASC
       LIMIT ?
     )`,
    cutoff,
    actorReceiptPruneBatchSize,
  );

  // Enforce row cap (including legacy rows where recorded_at IS NULL), always keeping the newest
  // maxRetainedReceipts rows for in-window idempotency replay and any row pinned by unacked outbox rows.
  const countRows = await database.execute('SELECT count(*) AS total FROM archimancy_actor_receipts');
  const total = countRows[0] ? integer(countRows[0].total) : 0;
  if (total <= maxRetainedReceipts) return;

  await database.execute(
    `DELETE FROM archimancy_actor_receipts
     WHERE rowid IN (
       SELECT rowid FROM (
         SELECT rowid, operation_id, recorded_at
         FROM archimancy_actor_receipts
         ORDER BY recorded_at DESC, rowid DESC
         LIMIT -1 OFFSET ?
       ) AS overflow
       WHERE NOT EXISTS (
         SELECT 1 FROM archimancy_actor_outbox o
         WHERE o.operation_id = overflow.operation_id
       )
       ORDER BY overflow.recorded_at ASC, overflow.rowid ASC
       LIMIT ?
     )`,
    maxRetainedReceipts,
    actorReceiptPruneBatchSize,
  );
}

export function applicationActorStoreActor(dispatch: RivetActorAlarmDispatch, options: RivetActorStoreOptions = {}) {
  const maxRetainedReceipts = options.maxRetainedReceipts ?? rivetActorDefaultMaxRetainedReceipts;
  const receiptRetentionMs = options.receiptRetentionMs ?? rivetActorDefaultReceiptRetentionMs;
  if (!Number.isSafeInteger(maxRetainedReceipts) || maxRetainedReceipts < 1) {
    throw new UserError('Actor store maxRetainedReceipts must be a positive integer.');
  }
  if (!Number.isSafeInteger(receiptRetentionMs) || receiptRetentionMs < 1) {
    throw new UserError('Actor store receiptRetentionMs must be a positive integer.');
  }
  return actor({
    options: options.sleepTimeoutMs ? { sleepTimeout: options.sleepTimeoutMs } : {},
    createVars: () => ({
      inflight: new Set<string>(),
      dispatchFailures: new Map<string, { readonly failures: number; readonly retryAt: number }>(),
      firingCount: 0,
      armChain: Promise.resolve(),
    }),
    db: db({
      async onMigrate(database) {
        await migrateActorStoreDatabase(database);
      },
    }),
    onWake: async (c) => {
      await armAlarms(c);
    },
    actions: {
      describe: async () => ({ protocol: rivetActorStoreProtocol }),

      begin: async (c, request: RivetActorBegin): Promise<ApplicationActorTurnAdmission> => {
        if (!Number.isSafeInteger(request.leaseMs) || request.leaseMs < 1) throw new UserError('Lease duration must be a positive integer.');
        return c.db.transaction(async (database) => {
          const prior = await database.execute('SELECT fingerprint, result, receipt FROM archimancy_actor_receipts WHERE member = ? AND operation_id = ?', request.member, request.operationId);
          if (prior[0]) {
            const effects = await pendingEffects(database, request.operationId);
            return {
              status: 'prior',
              fingerprint: text(prior[0].fingerprint),
              ...(prior[0].result === null ? {} : { result: json<object>(prior[0].result) }),
              receipt: json<ApplicationActorAdmissionReceipt>(prior[0].receipt),
              ...(effects.length > 0 ? { effects } : {}),
            };
          }
          const now = Date.now();
          const held = await database.execute('SELECT expires_at FROM archimancy_actor_lease WHERE id = 1');
          if (held[0] && integer(held[0].expires_at) > now) return { status: 'busy' };
          const lease = randomUUID();
          await database.execute(
            'INSERT INTO archimancy_actor_lease (id, lease, operation_id, expires_at) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET lease = excluded.lease, operation_id = excluded.operation_id, expires_at = excluded.expires_at',
            lease, request.operationId, now + request.leaseMs,
          );
          const state = await database.execute('SELECT revision, state_version, state FROM archimancy_actor_state WHERE id = 1');
          const alarms = await database.execute('SELECT alarm_id, scheduled_at FROM archimancy_actor_alarms');
          return {
            status: 'acquired',
            lease,
            ...(state[0] ? { current: { revision: integer(state[0].revision), stateVersion: integer(state[0].state_version), state: json<object>(state[0].state) } } : {}),
            alarms: Object.fromEntries(alarms.map((row) => [text(row.alarm_id), text(row.scheduled_at)])),
          };
        }, { name: 'archimancy.actor-store.begin' });
      },

      renew: async (c, request: { readonly lease: string; readonly leaseMs: number }): Promise<void> => {
        const renewed = await c.db.execute('UPDATE archimancy_actor_lease SET expires_at = ? WHERE id = 1 AND lease = ? RETURNING id', Date.now() + request.leaseMs, request.lease);
        if (!renewed[0]) throw new UserError('The turn lease is no longer current.', { code: rivetActorLeaseLost });
      },

      abort: async (c, request: { readonly lease: string }): Promise<void> => {
        await c.db.execute('DELETE FROM archimancy_actor_lease WHERE id = 1 AND lease = ?', request.lease);
      },

      commit: async (c, turn: ApplicationActorTurnCommit): Promise<ApplicationActorCommittedTurn> => {
        const committed = await c.db.transaction(async (database) => {
          const held = await database.execute('SELECT lease FROM archimancy_actor_lease WHERE id = 1');
          if (held[0]?.lease !== turn.lease) throw new UserError('The turn lease is no longer current.', { code: rivetActorLeaseLost });
          const state = await database.execute('SELECT revision FROM archimancy_actor_state WHERE id = 1');
          const revision = state[0] ? integer(state[0].revision) : undefined;
          if (revision !== turn.expectedRevision) throw new UserError(`Actor state moved from revision ${String(turn.expectedRevision)} to ${String(revision)} under a held lease.`, { code: rivetActorLeaseLost });
          await database.execute(
            'INSERT INTO archimancy_actor_state (id, revision, state_version, state) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET revision = excluded.revision, state_version = excluded.state_version, state = excluded.state',
            turn.next.revision, turn.next.stateVersion, JSON.stringify(turn.next.state),
          );
          for (const alarm of turn.alarms) await applyAlarm(database, alarm);
          for (const effect of turn.effects) {
            await database.execute('INSERT INTO archimancy_actor_outbox (effect_id, operation_id, record) VALUES (?, ?, ?)', effect.effectId, effect.operationId, JSON.stringify(effect));
          }
          const recordedAt = Date.now();
          await database.execute(
            'INSERT INTO archimancy_actor_receipts (member, operation_id, fingerprint, result, receipt, recorded_at) VALUES (?, ?, ?, ?, ?, ?)',
            turn.member, turn.operationId, turn.fingerprint, turn.result === undefined ? null : JSON.stringify(turn.result), JSON.stringify(turn.receipt), recordedAt,
          );
          await pruneActorReceipts(database, { now: recordedAt, maxRetainedReceipts, receiptRetentionMs });
          await database.execute('DELETE FROM archimancy_actor_lease WHERE id = 1');
          return { ...(turn.result ? { result: turn.result } : {}), receipt: turn.receipt, ...(turn.effects.length > 0 ? { effects: turn.effects } : {}) };
        }, { name: 'archimancy.actor-store.commit' });
        for (const item of turn.broadcasts) c.broadcast(item.member, item.value, item.receipt);
        if (turn.alarms.length > 0) await armAlarms(c);
        return committed;
      },

      acknowledgeEffects: async (c, request: { readonly effectIds: readonly string[] }): Promise<void> => {
        for (const effectId of request.effectIds) await c.db.execute('DELETE FROM archimancy_actor_outbox WHERE effect_id = ?', effectId);
      },

      scheduleAlarm: async (c, alarm: RivetActorAlarmRecord): Promise<void> => {
        // typecast: a stored alarm record plus the schedule discriminant is exactly a staged schedule alarm; the action input crossed Rivet's untyped RPC boundary.
        await applyAlarm(c.db, { kind: 'schedule', ...alarm } as ApplicationActorStagedAlarm);
        await armAlarms(c);
      },

      cancelAlarm: async (c, request: { readonly alarmId: string }): Promise<string | undefined> => {
        const removed = await c.db.execute('DELETE FROM archimancy_actor_alarms WHERE alarm_id = ? RETURNING scheduled_at', request.alarmId);
        const prefix = `${request.alarmId}\0`;
        for (const key of c.vars.dispatchFailures.keys()) {
          if (key.startsWith(prefix)) c.vars.dispatchFailures.delete(key);
        }
        return removed[0] ? text(removed[0].scheduled_at) : undefined;
      },

      /** Retires one alarm occurrence after its turn committed or replayed. A rescheduled occurrence stays. */
      completeAlarm: async (c, occurrence: RivetActorAlarmOccurrence): Promise<void> => {
        await c.db.execute('DELETE FROM archimancy_actor_alarms WHERE alarm_id = ? AND scheduled_at = ?', occurrence.alarmId, occurrence.scheduledAt);
        const occurrenceKey = alarmOccurrenceKey(occurrence.alarmId, occurrence.scheduledAt);
        c.vars.inflight.delete(occurrenceKey);
        c.vars.dispatchFailures.delete(occurrenceKey);
        await armAlarms(c);
      },

      retryAlarm: async (c, request: RivetActorAlarmOccurrence & { readonly retryAt: number }): Promise<void> => {
        await c.db.execute(
          'UPDATE archimancy_actor_alarms SET attempts = attempts + 1, available_at = ? WHERE alarm_id = ? AND scheduled_at = ?',
          request.retryAt, request.alarmId, request.scheduledAt,
        );
        const occurrenceKey = alarmOccurrenceKey(request.alarmId, request.scheduledAt);
        c.vars.inflight.delete(occurrenceKey);
        c.vars.dispatchFailures.delete(occurrenceKey);
        await armAlarms(c);
      },

      fireAlarms: async (c): Promise<void> => {
        const [actorId, key] = c.key;
        if (actorId === undefined || key === undefined) throw new UserError('Actor store keys are [actor, key].');
        c.vars.firingCount += 1;
        try {
          const now = Date.now();
          const due = await c.db.execute('SELECT * FROM archimancy_actor_alarms WHERE available_at <= ? ORDER BY scheduled_at, alarm_id', now);
          for (const row of due) {
            const alarmId = text(row.alarm_id);
            const scheduledAt = text(row.scheduled_at);
            const occurrenceKey = alarmOccurrenceKey(alarmId, scheduledAt);
            if (c.vars.inflight.has(occurrenceKey)) continue;
            const backoff = c.vars.dispatchFailures.get(occurrenceKey);
            if (backoff && backoff.retryAt > now) continue;
            c.vars.inflight.add(occurrenceKey);
            const alarm: ApplicationActorDueAlarm = {
              alarmId,
              actor: actorId,
              member: text(row.member),
              key,
              input: json<object>(row.input),
              scheduledAt,
              ...(row.idempotency_key === null ? {} : { idempotencyKey: text(row.idempotency_key) }),
              ...(row.authority === null ? {} : { authority: json(row.authority) }),
              ...(row.telemetry === null ? {} : { telemetry: json(row.telemetry) }),
              attempt: integer(row.attempts) + 1,
            };
            // The dispatch calls back into this actor (begin, commit, then
            // completeAlarm or retryAlarm), so the action does not wait for it.
            // Track failure only to avoid tight-spinning if dispatch exits without
            // retiring or rescheduling the occurrence.
            let dispatchFailed = false;
            c.waitUntil(
              dispatch({ actor: actorId, key }, alarm)
                .catch((error: unknown) => {
                  dispatchFailed = true;
                  throw error;
                })
                .finally(() => {
                  if (dispatchFailed) {
                    const failures = (c.vars.dispatchFailures.get(occurrenceKey)?.failures ?? 0) + 1;
                    const retryAt = Date.now() + dispatchFailureRearmDelayMs(failures);
                    c.vars.dispatchFailures.set(occurrenceKey, { failures, retryAt });
                  } else {
                    c.vars.dispatchFailures.delete(occurrenceKey);
                  }
                  c.vars.inflight.delete(occurrenceKey);
                  return armAlarms(c).catch(() => undefined);
                }),
            );
          }
        } finally {
          try {
            await armAlarms(c);
          } finally {
            c.vars.firingCount -= 1;
          }
        }
      },
    },
  });
}

async function applyAlarm(database: Pick<RawAccess, 'execute'>, alarm: ApplicationActorStagedAlarm): Promise<void> {
  if (alarm.kind === 'cancel') {
    await database.execute('DELETE FROM archimancy_actor_alarms WHERE alarm_id = ?', alarm.alarmId);
    return;
  }
  const at = Date.parse(alarm.scheduledAt);
  if (!Number.isFinite(at)) throw new UserError('Alarm time must be an ISO timestamp.');
  await database.execute(
    `INSERT INTO archimancy_actor_alarms (alarm_id, member, input, scheduled_at, idempotency_key, authority, telemetry, attempts, available_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT (alarm_id) DO UPDATE SET member = excluded.member, input = excluded.input, scheduled_at = excluded.scheduled_at,
       idempotency_key = excluded.idempotency_key, authority = excluded.authority, telemetry = excluded.telemetry, attempts = 0, available_at = excluded.available_at`,
    alarm.alarmId, alarm.member, JSON.stringify(alarm.input), alarm.scheduledAt,
    alarm.idempotencyKey ?? null,
    alarm.authority === undefined ? null : JSON.stringify(alarm.authority),
    alarm.telemetry === undefined ? null : JSON.stringify(alarm.telemetry),
    at,
  );
}

interface AlarmContext {
  readonly db: Pick<RawAccess, 'execute'>;
  readonly vars: {
    readonly inflight: Set<string>;
    readonly dispatchFailures: Map<string, { readonly failures: number; readonly retryAt: number }>;
    firingCount: number;
    armChain: Promise<void>;
  };
  readonly schedule: { at(timestamp: number, action: string): Promise<string>; list(): Promise<readonly { readonly action: string; readonly runAt: number }[]> };
}

/**
 * Keeps one Rivet schedule armed for the earliest pending alarm occurrence not
 * currently being delivered. Serialized per actor so concurrent `armAlarms`
 * calls cannot interleave `list()` and `at()`. Never treats an actively firing
 * or stale past-due `fireAlarms` entry as covering a new future alarm.
 */
function armAlarms(c: AlarmContext): Promise<void> {
  const run = c.vars.armChain.then(async () => {
    const rows = await c.db.execute('SELECT alarm_id, scheduled_at, available_at FROM archimancy_actor_alarms ORDER BY available_at, scheduled_at, alarm_id');
    if (c.vars.dispatchFailures.size > 0) {
      const active = new Set(rows.map((row) => alarmOccurrenceKey(text(row.alarm_id), text(row.scheduled_at))));
      for (const key of c.vars.dispatchFailures.keys()) {
        if (!active.has(key)) c.vars.dispatchFailures.delete(key);
      }
    }
    const now = Date.now();
    let at: number | undefined;
    for (const row of rows) {
      const occurrenceKey = alarmOccurrenceKey(text(row.alarm_id), text(row.scheduled_at));
      if (c.vars.inflight.has(occurrenceKey)) continue;
      const retryAt = c.vars.dispatchFailures.get(occurrenceKey)?.retryAt ?? 0;
      const candidate = Math.max(integer(row.available_at), retryAt, now);
      if (at === undefined || candidate < at) at = candidate;
    }
    if (at === undefined) return;
    const armed = await c.schedule.list();
    const covered = armed.some((event) => {
      if (event.action !== 'fireAlarms' || typeof event.runAt !== 'number') return false;
      if (event.runAt > at) return false;
      // Ignore actively-executing or past-due entries when scheduling a future alarm.
      if (at > now || c.vars.firingCount > 0) {
        return event.runAt > now;
      }
      // For a due-now alarm outside fireAlarms, avoid duplicating a freshly due entry.
      return event.runAt > now - stalePastAlarmThresholdMs;
    });
    if (covered) return;
    await c.schedule.at(at, 'fireAlarms');
  });
  c.vars.armChain = run.catch(() => undefined);
  return run;
}

async function pendingEffects(database: Pick<RawAccess, 'execute'>, operationId: string): Promise<ApplicationActorOutboxEffect[]> {
  const rows = await database.execute('SELECT record FROM archimancy_actor_outbox WHERE operation_id = ? ORDER BY effect_id', operationId);
  return rows.map((row) => json<ApplicationActorOutboxEffect>(row.record));
}

function json<T>(value: unknown): T {
  // typecast: rows hold JSON this actor wrote itself; callers name the shape they stored.
  return JSON.parse(text(value)) as T;
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected a text column.');
  return value;
}

function integer(value: unknown): number {
  const number = typeof value === 'bigint' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isSafeInteger(number)) throw new Error('Expected an integer column.');
  return number;
}
