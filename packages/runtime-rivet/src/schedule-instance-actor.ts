import type { ApplicationScheduleMisfirePolicy } from '@archimancy/archimancy/schedule-provider-runtime';
import { actor, UserError } from 'rivetkit';
import { db } from 'rivetkit/db';
import { nextCronTimestampMs, type ParsedCronExpression, parseCronExpression } from './workflow-cron.js';

/**
 * One hibernating Rivet actor per schedule instance
 * (`[applicationId, environmentId, definitionId, instanceId]`).
 *
 * Single-actor turn serialization makes monotonic `fencingRevision` checks and
 * tombstoning strictly atomic, while supporting unbounded dynamic
 * high-cardinality instances, second-precision one-shot `at` and `every`
 * cadences, IANA timezone five-field `cron`, and `skip | latest | all-bounded`
 * misfire policies at zero idle memory cost.
 */
export const rivetApplicationScheduleProtocol = 'archimancy.rivetApplicationSchedule/v1alpha1';

export type RivetScheduleCadence =
  | { readonly kind: 'at'; readonly value: string }
  | { readonly kind: 'every'; readonly value: string }
  | { readonly kind: 'cron'; readonly value: string };

export interface RivetScheduleInstanceReconcileRequest {
  readonly applicationId: string;
  readonly environmentId: string;
  readonly definitionId: string;
  readonly instanceId: string;
  readonly cadence: RivetScheduleCadence;
  readonly timezone: string;
  readonly misfires: ApplicationScheduleMisfirePolicy;
  readonly maximumLatenessSeconds: number;
  readonly maxCatchupCount?: number;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly enabled: boolean;
  readonly input: object;
  /** Optional clock override for deterministic tests; defaults to `Date.now()`. */
  readonly nowMs?: number;
}

export interface RivetScheduleInstanceReconcileResult {
  readonly definitionId: string;
  readonly instanceId: string;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly state: 'created' | 'updated' | 'unchanged' | 'stale';
  readonly nextFireAt?: number;
}

export interface RivetScheduleInstanceRemoveRequest {
  readonly applicationId: string;
  readonly environmentId: string;
  readonly definitionId: string;
  readonly instanceId: string;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly nowMs?: number;
}

export interface RivetScheduleInstanceRemoveResult {
  readonly definitionId: string;
  readonly instanceId: string;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly state: 'removed' | 'unchanged' | 'stale';
  readonly removed: boolean;
}

export interface RivetScheduleInstanceSnapshot {
  readonly applicationId: string;
  readonly environmentId: string;
  readonly definitionId: string;
  readonly instanceId: string;
  readonly cadence: RivetScheduleCadence;
  readonly timezone: string;
  readonly misfires: ApplicationScheduleMisfirePolicy;
  readonly maximumLatenessSeconds: number;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly enabled: boolean;
  readonly removed: boolean;
  readonly nextFireAt?: number;
  readonly lastFiredAt?: number;
  readonly completedAt?: number;
}

export interface RivetScheduleInstanceFireDelivery {
  readonly applicationId: string;
  readonly environmentId: string;
  readonly definitionId: string;
  readonly instanceId: string;
  readonly scheduledAt: string;
  readonly input: object;
  readonly schedulerExecutionId: string;
}

export type RivetScheduleInstanceFireDispatch = (
  delivery: RivetScheduleInstanceFireDelivery,
) => Promise<void>;

const defaultMaxCatchupCount = 16;
const maxBoundedDueOccurrences = 256;
const maxCronSearchYears = 5;
const formatterCache = new Map<string, Intl.DateTimeFormat>();
const weekdayByShortName: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function parseRivetScheduleDurationMs(value: string): number {
  const match = /^(\d+)(s|m|h|d)$/u.exec(value.trim());
  if (!match) {
    throw new UserError(`Rivet schedule duration must use a positive duration such as 5s, 5m, 2h, or 1d; received ${JSON.stringify(value)}.`);
  }
  const amount = Number(match[1]);
  const multiplier = match[2] === 's' ? 1 : match[2] === 'm' ? 60 : match[2] === 'h' ? 3_600 : 86_400;
  const seconds = amount * multiplier;
  if (!Number.isSafeInteger(seconds) || seconds < 1) {
    throw new UserError(`Rivet schedule duration must be a positive safe integer of seconds; received ${JSON.stringify(value)}.`);
  }
  return seconds * 1_000;
}

export function validateRivetScheduleTimezone(timezone: string): string {
  const trimmed = timezone.trim();
  if (!trimmed) {
    throw new UserError('Rivet schedule timezone must be a non-empty IANA timezone.');
  }
  timezoneFormatter(trimmed);
  return trimmed;
}

export function nextCronTimestampMsInTimezone(
  expression: string,
  timezone: string,
  afterMs: number,
): number {
  const normalizedTimezone = validateRivetScheduleTimezone(timezone);
  if (normalizedTimezone === 'UTC' || normalizedTimezone === 'Etc/UTC') {
    return nextCronTimestampMs(expression, afterMs);
  }
  const parsed = parseCronExpression(expression);
  const formatter = timezoneFormatter(normalizedTimezone);
  const startMs = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const endMs = startMs + maxCronSearchYears * 366 * 24 * 60 * 60 * 1_000;
  let ts = startMs;

  while (ts <= endMs) {
    const local = localCronParts(formatter, ts);
    const monthMatches = parsed.month.values.has(local.month);
    const dayMatches = matchesCronDay(parsed, local.day, local.weekday);
    if (!monthMatches || !dayMatches) {
      const minutesToEndOfDay = (23 - local.hour) * 60 + (60 - local.minute);
      const jumpMinutes = Math.max(1, minutesToEndOfDay - 60);
      ts += jumpMinutes * 60_000;
      continue;
    }
    if (!parsed.hour.values.has(local.hour)) {
      const jumpMinutes = Math.max(1, Math.min(30, 60 - local.minute));
      ts += jumpMinutes * 60_000;
      continue;
    }
    if (!parsed.minute.values.has(local.minute)) {
      ts += 60_000;
      continue;
    }
    return ts;
  }
  throw new Error(
    `Rivet schedule cron expression ${JSON.stringify(expression)} in ${normalizedTimezone} has no next occurrence within ${maxCronSearchYears} years.`,
  );
}

export function computeNextScheduleFireAtMs(options: {
  readonly cadence: RivetScheduleCadence;
  readonly timezone: string;
  readonly anchorAtMs: number;
  readonly afterMs: number;
  readonly includeExactAt?: boolean;
}): number | undefined {
  switch (options.cadence.kind) {
    case 'at': {
      const atMs = Date.parse(options.cadence.value);
      if (!Number.isFinite(atMs)) {
        throw new UserError(`Rivet schedule one-shot timestamp is invalid: ${JSON.stringify(options.cadence.value)}.`);
      }
      if (options.includeExactAt) return atMs;
      return atMs > options.afterMs ? atMs : undefined;
    }
    case 'every': {
      const intervalMs = parseRivetScheduleDurationMs(options.cadence.value);
      if (options.afterMs < options.anchorAtMs) {
        return options.anchorAtMs + intervalMs;
      }
      const elapsed = options.afterMs - options.anchorAtMs;
      const nextStep = Math.floor(elapsed / intervalMs) + 1;
      return options.anchorAtMs + nextStep * intervalMs;
    }
    case 'cron':
      return nextCronTimestampMsInTimezone(options.cadence.value, options.timezone, options.afterMs);
  }
}

export interface RivetScheduleAlarmSurface {
  list(): Promise<readonly { readonly id: string; readonly action: string; readonly runAt: number }[]>;
  at(timestamp: number, action: string, ...args: unknown[]): Promise<unknown>;
  cancel?(id: string): Promise<unknown>;
}

/** Cancels all pending `'fire'` alarms on a schedule actor. */
export async function cancelAllFireAlarms(schedule: RivetScheduleAlarmSurface): Promise<number> {
  if (typeof schedule.cancel !== 'function') return 0;
  const armed = await schedule.list();
  let cancelled = 0;
  for (const event of armed) {
    if (event.action === 'fire') {
      await schedule.cancel(event.id);
      cancelled += 1;
    }
  }
  return cancelled;
}

/**
 * Ensures strictly one `'fire'` alarm exists for `targetMs`, cancelling any
 * duplicate or stale `'fire'` alarms left from prior reconciles or crashes.
 */
export async function ensureSingleFireAlarm(
  schedule: RivetScheduleAlarmSurface,
  targetMs: number,
): Promise<void> {
  const armed = await schedule.list();
  let keptExact = false;
  for (const event of armed) {
    if (event.action !== 'fire') continue;
    if (!keptExact && event.runAt === targetMs) {
      keptExact = true;
      continue;
    }
    if (typeof schedule.cancel === 'function') {
      await schedule.cancel(event.id);
    }
  }
  if (!keptExact) {
    await schedule.at(targetMs, 'fire');
  }
}

export const defaultRivetScheduleActionTimeoutMs = 60_000;
const stalePastAlarmThresholdMs = 60_000;

export function applicationScheduleInstanceActor(
  dispatchFire: RivetScheduleInstanceFireDispatch,
  options: { readonly sleepTimeoutMs?: number; readonly actionTimeoutMs?: number } = {},
) {
  return actor({
    options: {
      ...(options.sleepTimeoutMs ? { sleepTimeout: options.sleepTimeoutMs } : {}),
      actionTimeout: options.actionTimeoutMs ?? defaultRivetScheduleActionTimeoutMs,
    },
    createVars: (): { fireInFlight: boolean; lastFiredUntilMs: number | undefined } => ({
      fireInFlight: false,
      lastFiredUntilMs: undefined,
    }),
    db: db({
      async onMigrate(database) {
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_sched_instance (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          application_id TEXT NOT NULL,
          environment_id TEXT NOT NULL,
          definition_id TEXT NOT NULL,
          instance_id TEXT NOT NULL,
          cadence_kind TEXT NOT NULL,
          cadence_value TEXT NOT NULL,
          timezone TEXT NOT NULL,
          misfires TEXT NOT NULL,
          maximum_lateness_seconds INTEGER NOT NULL,
          max_catchup_count INTEGER NOT NULL,
          revision TEXT NOT NULL,
          fencing_revision INTEGER,
          enabled INTEGER NOT NULL,
          removed INTEGER NOT NULL,
          input_json TEXT NOT NULL,
          anchor_at INTEGER NOT NULL,
          next_fire_at INTEGER,
          armed_fire_at INTEGER,
          last_fired_at INTEGER,
          completed_at INTEGER,
          updated_at TEXT NOT NULL
        )`);
        const columns = await database.execute('PRAGMA table_info(archimancy_sched_instance)');
        if (!columns.some((col) => text(col.name) === 'armed_fire_at')) {
          await database.execute('ALTER TABLE archimancy_sched_instance ADD COLUMN armed_fire_at INTEGER');
        }
      },
    }),
    onWake: async (c) => {
      c.vars.fireInFlight = false;
      c.vars.lastFiredUntilMs = undefined;
      const rows = await c.db.execute(
        'SELECT enabled, removed, next_fire_at, armed_fire_at FROM archimancy_sched_instance WHERE id = 1',
      );
      const row = rows[0];
      if (
        !row
        || integer(row.enabled) === 0
        || integer(row.removed) !== 0
        || row.next_fire_at === null
        || row.next_fire_at === undefined
      ) {
        await cancelAllFireAlarms(c.schedule);
        return;
      }
      const now = Date.now();
      const at = Math.max(integer(row.next_fire_at), now);
      const fireAlarms = (await c.schedule.list()).filter((event) => event.action === 'fire');
      if (
        fireAlarms.length === 1
        && fireAlarms[0] !== undefined
        && fireAlarms[0].runAt >= now - stalePastAlarmThresholdMs
        && fireAlarms[0].runAt <= at
      ) {
        if (row.armed_fire_at === null || row.armed_fire_at === undefined) {
          await c.db.execute(
            'UPDATE archimancy_sched_instance SET armed_fire_at = ? WHERE id = 1',
            fireAlarms[0].runAt,
          );
        }
        return;
      }
      await ensureSingleFireAlarm(c.schedule, at);
      await c.db.execute(
        'UPDATE archimancy_sched_instance SET armed_fire_at = ? WHERE id = 1',
        at,
      );
    },
    actions: {
      describe: async () => ({ protocol: rivetApplicationScheduleProtocol }),

      reconcile: async (
        c,
        request: RivetScheduleInstanceReconcileRequest,
      ): Promise<RivetScheduleInstanceReconcileResult> => {
        if (!request.applicationId || !request.environmentId || !request.definitionId || !request.instanceId || !request.revision) {
          throw new UserError('Rivet schedule reconcile requires applicationId, environmentId, definitionId, instanceId, and revision.');
        }
        if (request.fencingRevision !== undefined) {
          if (!Number.isSafeInteger(request.fencingRevision) || request.fencingRevision < 0) {
            throw new UserError('Rivet schedule fencingRevision must be a non-negative safe integer.');
          }
        }
        const timezone = validateRivetScheduleTimezone(request.timezone || 'UTC');
        const cadence = normalizeCadence(request.cadence);
        const maxCatchupCount = Math.max(
          1,
          Math.min(maxBoundedDueOccurrences, Math.floor(request.maxCatchupCount ?? defaultMaxCatchupCount)),
        );
        const now = request.nowMs ?? Date.now();
        const canonicalInput = JSON.stringify(request.input ?? {});

        const outcome = await c.db.transaction<{
          readonly result: RivetScheduleInstanceReconcileResult;
          readonly armAt?: number;
          readonly verifyAlarmAt?: number;
          readonly clearAlarms?: boolean;
        }>(async (database) => {
          const rows = await database.execute(
            `SELECT cadence_kind, cadence_value, timezone, misfires, maximum_lateness_seconds,
                    max_catchup_count, revision, fencing_revision, enabled, removed,
                    input_json, anchor_at, next_fire_at, armed_fire_at, completed_at
               FROM archimancy_sched_instance WHERE id = 1`,
          );
          const current = rows[0];
          const currentFencing = current && current.fencing_revision !== null && current.fencing_revision !== undefined
            ? integer(current.fencing_revision)
            : undefined;
          const currentArmedFireAt = current && current.armed_fire_at !== null && current.armed_fire_at !== undefined
            ? integer(current.armed_fire_at)
            : undefined;

          if (
            current
            && currentFencing !== undefined
            && request.fencingRevision !== undefined
            && request.fencingRevision < currentFencing
          ) {
            return {
              result: {
                definitionId: request.definitionId,
                instanceId: request.instanceId,
                revision: text(current.revision),
                fencingRevision: currentFencing,
                state: 'stale',
                ...(current.next_fire_at !== null && current.next_fire_at !== undefined
                  ? { nextFireAt: integer(current.next_fire_at) }
                  : {}),
              },
            };
          }

          const effectiveFencing = request.fencingRevision !== undefined
            ? (currentFencing !== undefined ? Math.max(currentFencing, request.fencingRevision) : request.fencingRevision)
            : currentFencing;

          const wasActive = current !== undefined && integer(current.removed) === 0;
          const sameSpec = wasActive
            && text(current.cadence_kind) === cadence.kind
            && text(current.cadence_value) === cadence.value
            && text(current.timezone) === timezone
            && text(current.misfires) === request.misfires
            && integer(current.maximum_lateness_seconds) === request.maximumLatenessSeconds
            && integer(current.max_catchup_count) === maxCatchupCount
            && text(current.revision) === request.revision
            && (integer(current.enabled) !== 0) === request.enabled
            && text(current.input_json) === canonicalInput;

          if (sameSpec) {
            const existingNextFireAt = current.next_fire_at !== null && current.next_fire_at !== undefined
              ? integer(current.next_fire_at)
              : undefined;
            const desiredArmAt = request.enabled && existingNextFireAt !== undefined
              ? Math.max(existingNextFireAt, now)
              : undefined;
            const needsArm = desiredArmAt !== undefined
              && (currentArmedFireAt === undefined || currentArmedFireAt > desiredArmAt);
            const needsClear = desiredArmAt === undefined && currentArmedFireAt !== undefined;
            if (effectiveFencing !== currentFencing || needsArm || needsClear) {
              const nextArmed = needsArm
                ? desiredArmAt
                : needsClear
                  ? null
                  : (currentArmedFireAt ?? null);
              await database.execute(
                'UPDATE archimancy_sched_instance SET fencing_revision = ?, armed_fire_at = ?, updated_at = ? WHERE id = 1',
                effectiveFencing ?? null,
                nextArmed,
                new Date(now).toISOString(),
              );
            }
            return {
              result: {
                definitionId: request.definitionId,
                instanceId: request.instanceId,
                revision: request.revision,
                ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
                state: 'unchanged',
                ...(existingNextFireAt !== undefined ? { nextFireAt: existingNextFireAt } : {}),
              },
              ...(needsArm && desiredArmAt !== undefined
                ? { armAt: desiredArmAt }
                : desiredArmAt !== undefined
                  ? { verifyAlarmAt: desiredArmAt }
                  : {}),
              ...(needsClear ? { clearAlarms: true } : {}),
            };
          }

          const cadenceChanged = !wasActive
            || text(current.cadence_kind) !== cadence.kind
            || text(current.cadence_value) !== cadence.value
            || text(current.timezone) !== timezone;
          const anchorAt = !cadenceChanged && current
            ? integer(current.anchor_at)
            : now;
          const nextFireAt = request.enabled
            ? computeNextScheduleFireAtMs({
                cadence,
                timezone,
                anchorAtMs: anchorAt,
                afterMs: now,
                includeExactAt: cadence.kind === 'at',
              })
            : undefined;
          const desiredArmAt = request.enabled && nextFireAt !== undefined
            ? Math.max(nextFireAt, now)
            : undefined;

          await database.execute(
            `INSERT INTO archimancy_sched_instance (
              id, application_id, environment_id, definition_id, instance_id,
              cadence_kind, cadence_value, timezone, misfires, maximum_lateness_seconds,
              max_catchup_count, revision, fencing_revision, enabled, removed,
              input_json, anchor_at, next_fire_at, armed_fire_at, completed_at, updated_at
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, ?)
            ON CONFLICT (id) DO UPDATE SET
              application_id = excluded.application_id,
              environment_id = excluded.environment_id,
              definition_id = excluded.definition_id,
              instance_id = excluded.instance_id,
              cadence_kind = excluded.cadence_kind,
              cadence_value = excluded.cadence_value,
              timezone = excluded.timezone,
              misfires = excluded.misfires,
              maximum_lateness_seconds = excluded.maximum_lateness_seconds,
              max_catchup_count = excluded.max_catchup_count,
              revision = excluded.revision,
              fencing_revision = excluded.fencing_revision,
              enabled = excluded.enabled,
              removed = 0,
              input_json = excluded.input_json,
              anchor_at = excluded.anchor_at,
              next_fire_at = excluded.next_fire_at,
              armed_fire_at = excluded.armed_fire_at,
              completed_at = NULL,
              updated_at = excluded.updated_at`,
            request.applicationId,
            request.environmentId,
            request.definitionId,
            request.instanceId,
            cadence.kind,
            cadence.value,
            timezone,
            request.misfires,
            request.maximumLatenessSeconds,
            maxCatchupCount,
            request.revision,
            effectiveFencing ?? null,
            request.enabled ? 1 : 0,
            canonicalInput,
            anchorAt,
            nextFireAt ?? null,
            desiredArmAt ?? null,
            new Date(now).toISOString(),
          );

          return {
            result: {
              definitionId: request.definitionId,
              instanceId: request.instanceId,
              revision: request.revision,
              ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
              state: wasActive ? 'updated' : 'created',
              ...(nextFireAt !== undefined ? { nextFireAt } : {}),
            },
            ...(desiredArmAt !== undefined ? { armAt: desiredArmAt } : { clearAlarms: true }),
          };
        }, { name: 'archimancy.schedule-instance.reconcile' });

        if (outcome.result.state !== 'stale') {
          c.vars.lastFiredUntilMs = undefined;
        }
        if (outcome.armAt !== undefined) {
          await ensureSingleFireAlarm(c.schedule, outcome.armAt);
        } else if (outcome.verifyAlarmAt !== undefined) {
          // Self-heal missing, duplicated, or stuck-in-the-past Rivet alarms without
          // re-appending when a single live alarm is already armed on schedule.
          const fireAlarms = (await c.schedule.list()).filter((event) => event.action === 'fire');
          const hasLiveSingleAlarm = fireAlarms.length === 1
            && fireAlarms[0] !== undefined
            && fireAlarms[0].runAt >= now - stalePastAlarmThresholdMs
            && fireAlarms[0].runAt <= outcome.verifyAlarmAt;
          if (!hasLiveSingleAlarm) {
            await ensureSingleFireAlarm(c.schedule, outcome.verifyAlarmAt);
            await c.db.execute(
              'UPDATE archimancy_sched_instance SET armed_fire_at = ?, updated_at = ? WHERE id = 1',
              outcome.verifyAlarmAt,
              new Date(now).toISOString(),
            );
          }
        } else if (outcome.clearAlarms) {
          await cancelAllFireAlarms(c.schedule);
        }
        return outcome.result;
      },

      remove: async (
        c,
        request: RivetScheduleInstanceRemoveRequest,
      ): Promise<RivetScheduleInstanceRemoveResult> => {
        if (request.fencingRevision !== undefined) {
          if (!Number.isSafeInteger(request.fencingRevision) || request.fencingRevision < 0) {
            throw new UserError('Rivet schedule fencingRevision must be a non-negative safe integer.');
          }
        }
        const now = request.nowMs ?? Date.now();

        const result = await c.db.transaction(async (database) => {
          const rows = await database.execute(
            'SELECT revision, fencing_revision, enabled, removed FROM archimancy_sched_instance WHERE id = 1',
          );
          const current = rows[0];
          const currentFencing = current && current.fencing_revision !== null && current.fencing_revision !== undefined
            ? integer(current.fencing_revision)
            : undefined;

          if (
            current
            && currentFencing !== undefined
            && request.fencingRevision !== undefined
            && request.fencingRevision < currentFencing
          ) {
            return {
              definitionId: request.definitionId,
              instanceId: request.instanceId,
              revision: text(current.revision),
              fencingRevision: currentFencing,
              state: 'stale' as const,
              removed: false,
            };
          }

          const effectiveFencing = request.fencingRevision !== undefined
            ? (currentFencing !== undefined ? Math.max(currentFencing, request.fencingRevision) : request.fencingRevision)
            : currentFencing;

          const wasActive = current !== undefined && integer(current.removed) === 0;
          if (!current && effectiveFencing === undefined) {
            return {
              definitionId: request.definitionId,
              instanceId: request.instanceId,
              revision: request.revision,
              state: 'unchanged' as const,
              removed: false,
            };
          }

          await database.execute(
            `INSERT INTO archimancy_sched_instance (
              id, application_id, environment_id, definition_id, instance_id,
              cadence_kind, cadence_value, timezone, misfires, maximum_lateness_seconds,
              max_catchup_count, revision, fencing_revision, enabled, removed,
              input_json, anchor_at, next_fire_at, armed_fire_at, completed_at, updated_at
            ) VALUES (1, ?, ?, ?, ?, 'at', ?, 'UTC', 'skip', 60, ?, ?, ?, 0, 1, '{}', ?, NULL, NULL, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
              revision = excluded.revision,
              fencing_revision = excluded.fencing_revision,
              enabled = 0,
              removed = 1,
              next_fire_at = NULL,
              armed_fire_at = NULL,
              updated_at = excluded.updated_at`,
            request.applicationId,
            request.environmentId,
            request.definitionId,
            request.instanceId,
            new Date(now).toISOString(),
            defaultMaxCatchupCount,
            request.revision,
            effectiveFencing ?? null,
            now,
            now,
            new Date(now).toISOString(),
          );

          return {
            definitionId: request.definitionId,
            instanceId: request.instanceId,
            revision: request.revision,
            ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
            state: wasActive ? 'removed' as const : 'unchanged' as const,
            removed: wasActive,
          };
        }, { name: 'archimancy.schedule-instance.remove' });

        if (result.state !== 'stale') {
          c.vars.lastFiredUntilMs = Number.POSITIVE_INFINITY;
          await cancelAllFireAlarms(c.schedule);
        }
        return result;
      },

      snapshot: async (c): Promise<RivetScheduleInstanceSnapshot | undefined> => {
        const rows = await c.db.execute(
          `SELECT application_id, environment_id, definition_id, instance_id,
                  cadence_kind, cadence_value, timezone, misfires, maximum_lateness_seconds,
                  revision, fencing_revision, enabled, removed, next_fire_at, last_fired_at, completed_at
             FROM archimancy_sched_instance WHERE id = 1`,
        );
        const row = rows[0];
        if (!row) return undefined;
        return {
          applicationId: text(row.application_id),
          environmentId: text(row.environment_id),
          definitionId: text(row.definition_id),
          instanceId: text(row.instance_id),
          cadence: {
            kind: cadenceKind(text(row.cadence_kind)),
            value: text(row.cadence_value),
          },
          timezone: text(row.timezone),
          misfires: misfirePolicy(text(row.misfires)),
          maximumLatenessSeconds: integer(row.maximum_lateness_seconds),
          revision: text(row.revision),
          ...(row.fencing_revision !== null && row.fencing_revision !== undefined
            ? { fencingRevision: integer(row.fencing_revision) }
            : {}),
          enabled: integer(row.enabled) !== 0,
          removed: integer(row.removed) !== 0,
          ...(row.next_fire_at !== null && row.next_fire_at !== undefined
            ? { nextFireAt: integer(row.next_fire_at) }
            : {}),
          ...(row.last_fired_at !== null && row.last_fired_at !== undefined
            ? { lastFiredAt: integer(row.last_fired_at) }
            : {}),
          ...(row.completed_at !== null && row.completed_at !== undefined
            ? { completedAt: integer(row.completed_at) }
            : {}),
        };
      },

      fire: async (c, nowOverride?: unknown): Promise<{ readonly fired: readonly string[]; readonly nextFireAt?: number }> => {
        const hasNowOverride = typeof nowOverride === 'number' && Number.isFinite(nowOverride);
        const now = hasNowOverride ? nowOverride : Date.now();
        // O(1) in-memory gate BEFORE SQLite: drains storms of already-queued
        // duplicate alarms with zero SQLite transactions.
        if (c.vars.fireInFlight) {
          return {
            fired: [],
            ...(c.vars.lastFiredUntilMs !== undefined && Number.isFinite(c.vars.lastFiredUntilMs)
              ? { nextFireAt: c.vars.lastFiredUntilMs }
              : {}),
          };
        }
        if (c.vars.lastFiredUntilMs !== undefined && now < c.vars.lastFiredUntilMs) {
          return {
            fired: [],
            ...(Number.isFinite(c.vars.lastFiredUntilMs)
              ? { nextFireAt: c.vars.lastFiredUntilMs }
              : {}),
          };
        }

        c.vars.fireInFlight = true;
        let readyToDispatch:
          | {
              readonly applicationId: string;
              readonly environmentId: string;
              readonly definitionId: string;
              readonly instanceId: string;
              readonly input: object;
              readonly selectedDueTimes: readonly number[];
              readonly nextFireAt: number | undefined;
            }
          | undefined;
        try {
          const due = await c.db.transaction(async (database) => {
            const rows = await database.execute(
              `SELECT application_id, environment_id, definition_id, instance_id,
                      cadence_kind, cadence_value, timezone, misfires, maximum_lateness_seconds,
                      max_catchup_count, enabled, removed, input_json, anchor_at, next_fire_at
                 FROM archimancy_sched_instance WHERE id = 1`,
            );
            const row = rows[0];
            if (
              !row
              || integer(row.enabled) === 0
              || integer(row.removed) !== 0
              || row.next_fire_at === null
              || row.next_fire_at === undefined
            ) {
              return undefined;
            }
            const scheduledFor = integer(row.next_fire_at);
            if (scheduledFor > now) {
              return { rescheduleOnly: scheduledFor } as const;
            }
            const cadence: RivetScheduleCadence = {
              kind: cadenceKind(text(row.cadence_kind)),
              value: text(row.cadence_value),
            };
            const timezone = text(row.timezone);
            const misfires = misfirePolicy(text(row.misfires));
            const maximumLatenessSeconds = integer(row.maximum_lateness_seconds);
            const maxCatchupCount = integer(row.max_catchup_count);
            const anchorAtMs = integer(row.anchor_at);

            const rawDueTimes = collectDueTimestampsMs({
              firstDueMs: scheduledFor,
              nowMs: now,
              cadence,
              timezone,
              anchorAtMs,
            });
            const selectedDueTimes = applyMisfirePolicy(
              rawDueTimes,
              now,
              misfires,
              maximumLatenessSeconds,
              maxCatchupCount,
            );
            const latestConsumedMs = rawDueTimes[rawDueTimes.length - 1] ?? scheduledFor;
            const nextFireAt = cadence.kind === 'at'
              ? undefined
              : computeNextScheduleFireAtMs({
                  cadence,
                  timezone,
                  anchorAtMs,
                  afterMs: Math.max(now, latestConsumedMs),
                });
            const armAt = nextFireAt !== undefined ? Math.max(nextFireAt, now) : undefined;
            const latestFiredMs = selectedDueTimes[selectedDueTimes.length - 1];

            await database.execute(
              `UPDATE archimancy_sched_instance
                  SET next_fire_at = ?,
                      armed_fire_at = ?,
                      last_fired_at = COALESCE(?, last_fired_at),
                      completed_at = ?,
                      updated_at = ?
                WHERE id = 1`,
              nextFireAt ?? null,
              armAt ?? null,
              latestFiredMs ?? null,
              nextFireAt === undefined ? now : null,
              new Date(now).toISOString(),
            );

            const parsedInput: unknown = JSON.parse(text(row.input_json));
            const input: object = parsedInput && typeof parsedInput === 'object' && !Array.isArray(parsedInput)
              ? parsedInput
              : {};

            return {
              applicationId: text(row.application_id),
              environmentId: text(row.environment_id),
              definitionId: text(row.definition_id),
              instanceId: text(row.instance_id),
              input,
              selectedDueTimes,
              nextFireAt,
              armAt,
            } as const;
          }, { name: 'archimancy.schedule-instance.fire' });

          if (!due) {
            c.vars.lastFiredUntilMs = Number.POSITIVE_INFINITY;
            await cancelAllFireAlarms(c.schedule);
            return { fired: [] };
          }
          if ('rescheduleOnly' in due) {
            // An alarm is already armed for `due.rescheduleOnly` — never re-append.
            c.vars.lastFiredUntilMs = due.rescheduleOnly;
            return { fired: [], nextFireAt: due.rescheduleOnly };
          }
          c.vars.lastFiredUntilMs = due.nextFireAt ?? Number.POSITIVE_INFINITY;
          // Re-arm strictly ONE next recurring tick BEFORE handler dispatch so a
          // transient handler failure never drops subsequent occurrences and stale
          // duplicate alarms are cancelled.
          if (due.armAt !== undefined) {
            await ensureSingleFireAlarm(
              c.schedule,
              hasNowOverride ? due.armAt : Math.max(due.armAt, Date.now()),
            );
          } else {
            await cancelAllFireAlarms(c.schedule);
          }
          readyToDispatch = due;
        } finally {
          c.vars.fireInFlight = false;
        }
        if (!readyToDispatch) return { fired: [] };

        const deliveries: RivetScheduleInstanceFireDelivery[] = readyToDispatch.selectedDueTimes.map((scheduledForMs) => {
          const scheduledAt = new Date(scheduledForMs).toISOString();
          return {
            applicationId: readyToDispatch.applicationId,
            environmentId: readyToDispatch.environmentId,
            definitionId: readyToDispatch.definitionId,
            instanceId: readyToDispatch.instanceId,
            scheduledAt,
            input: readyToDispatch.input,
            schedulerExecutionId: `rivet:${readyToDispatch.definitionId}:${readyToDispatch.instanceId}:${scheduledAt}`,
          };
        });
        // Decouple downstream occurrence execution from the Rivet `fire` action so slow
        // handlers (e.g. 25-125s HTTP polls) never exceed `actionTimeout` or block
        // `reason=sleep` `serializeState` (which would drop the freshly re-armed alarm).
        if (deliveries.length > 0) {
          void dispatchRivetScheduleDeliveriesDetached(dispatchFire, deliveries);
        }
        return {
          fired: deliveries.map((delivery) => delivery.scheduledAt),
          ...(readyToDispatch.nextFireAt !== undefined ? { nextFireAt: readyToDispatch.nextFireAt } : {}),
        };
      },
    },
  });
}

async function dispatchRivetScheduleDeliveriesDetached(
  dispatchFire: RivetScheduleInstanceFireDispatch,
  deliveries: readonly RivetScheduleInstanceFireDelivery[],
): Promise<void> {
  for (const delivery of deliveries) {
    try {
      await dispatchFire(delivery);
    } catch (cause) {
      const errorName = cause instanceof Error ? cause.name : typeof cause;
      const rawMessage = cause instanceof Error ? cause.message : String(cause);
      const errorMessage = rawMessage.length > 512 ? `${rawMessage.slice(0, 509)}...` : rawMessage;
      console.error(JSON.stringify({
        event: 'archimancy-rivet-schedule-fire-failed',
        applicationId: delivery.applicationId,
        environmentId: delivery.environmentId,
        definitionId: delivery.definitionId,
        instanceId: delivery.instanceId,
        scheduledAt: delivery.scheduledAt,
        schedulerExecutionId: delivery.schedulerExecutionId,
        errorName,
        errorMessage,
      }));
    }
  }
}

function collectDueTimestampsMs(options: {
  readonly firstDueMs: number;
  readonly nowMs: number;
  readonly cadence: RivetScheduleCadence;
  readonly timezone: string;
  readonly anchorAtMs: number;
}): readonly number[] {
  if (options.cadence.kind === 'at') {
    return options.firstDueMs <= options.nowMs ? [options.firstDueMs] : [];
  }
  const times: number[] = [];
  let cursor = options.firstDueMs;
  while (cursor <= options.nowMs && times.length < maxBoundedDueOccurrences) {
    times.push(cursor);
    const next = computeNextScheduleFireAtMs({
      cadence: options.cadence,
      timezone: options.timezone,
      anchorAtMs: options.anchorAtMs,
      afterMs: cursor,
    });
    if (next === undefined || next <= cursor) break;
    cursor = next;
  }
  return times;
}

function applyMisfirePolicy(
  dueTimes: readonly number[],
  nowMs: number,
  misfires: ApplicationScheduleMisfirePolicy,
  maximumLatenessSeconds: number,
  maxCatchupCount: number,
): readonly number[] {
  if (dueTimes.length === 0) return [];
  const maxLatenessMs = Math.max(0, maximumLatenessSeconds) * 1_000;
  switch (misfires) {
    case 'skip':
      return dueTimes.filter((ts) => nowMs - ts <= maxLatenessMs);
    case 'latest': {
      const latest = dueTimes[dueTimes.length - 1];
      return latest !== undefined ? [latest] : [];
    }
    case 'all-bounded':
      return dueTimes.length <= maxCatchupCount
        ? dueTimes
        : dueTimes.slice(dueTimes.length - maxCatchupCount);
  }
}

function normalizeCadence(cadence: RivetScheduleCadence): RivetScheduleCadence {
  const value = cadence.value.trim();
  switch (cadence.kind) {
    case 'at': {
      const parsed = Date.parse(value);
      if (!Number.isFinite(parsed)) {
        throw new UserError(`Rivet schedule one-shot timestamp is invalid: ${JSON.stringify(cadence.value)}.`);
      }
      return { kind: 'at', value: new Date(parsed).toISOString() };
    }
    case 'every':
      parseRivetScheduleDurationMs(value);
      return { kind: 'every', value };
    case 'cron':
      parseCronExpression(value);
      return { kind: 'cron', value };
  }
}

function timezoneFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        minute: '2-digit',
        hour: '2-digit',
        day: '2-digit',
        month: '2-digit',
        weekday: 'short',
        hourCycle: 'h23',
      });
    } catch (cause) {
      throw new UserError(`Rivet schedule timezone ${JSON.stringify(timezone)} is invalid.`, { cause });
    }
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}

function localCronParts(formatter: Intl.DateTimeFormat, timestampMs: number): {
  readonly month: number;
  readonly day: number;
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
} {
  const parts = formatter.formatToParts(new Date(timestampMs));
  let month = 1;
  let day = 1;
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  for (const part of parts) {
    if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'weekday') {
      const index = weekdayByShortName[part.value];
      if (index !== undefined) weekday = index;
    }
  }
  return { month, day, weekday, hour, minute };
}

function matchesCronDay(parsed: ParsedCronExpression, dom: number, dow: number): boolean {
  const domMatch = parsed.dayOfMonth.values.has(dom);
  const dowMatch = parsed.dayOfWeek.values.has(dow);
  if (!parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

function cadenceKind(value: string): RivetScheduleCadence['kind'] {
  if (value === 'at' || value === 'every' || value === 'cron') return value;
  throw new Error(`Invalid persisted schedule cadence kind: ${value}.`);
}

function misfirePolicy(value: string): ApplicationScheduleMisfirePolicy {
  if (value === 'skip' || value === 'latest' || value === 'all-bounded') return value;
  throw new Error(`Invalid persisted schedule misfire policy: ${value}.`);
}

function integer(value: unknown): number {
  const parsed = typeof value === 'bigint' ? Number(value) : Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Expected integer column in archimancy_sched_instance; received ${String(value)}.`);
  }
  return parsed;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '');
}
