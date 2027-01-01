import type {
  ApplicationWorkflowPhase,
  ApplicationWorkflowScheduleOverlapPolicy,
  ApplicationWorkflowScheduleResult,
  ApplicationWorkflowScheduleSpec,
} from '@archimancy/archimancy/workflow-runtime';
import { actor, UserError } from 'rivetkit';
import { db } from 'rivetkit/db';
import { compactRivetRunId } from './actor-key.js';
import { isRivetActorNotFoundError } from './rivet-errors.js';
import { nextCronTimestampMs, parseCronExpression } from './workflow-cron.js';
import {
  deterministicCatchupJitterMs,
  readSqliteUserVersion,
  resolveRivetCatchupSpreadMs,
  type RivetWorkflowStartRequest,
  type RivetWorkflowStoredMetadata,
} from './workflow-run-actor.js';

/**
 * One Rivet actor per recurring workflow schedule (`[contract, scheduleId]`).
 *
 * Single-actor turn serialization makes monotonic `fencingRevision` checks
 * strictly atomic: out-of-order reconciles with a lower `fencingRevision` are
 * rejected as `'stale'` without clobbering newer schedules or resurrecting
 * tombstoned deletions. Next-fire alarms sleep at zero worker memory cost.
 */
export const rivetWorkflowScheduleProtocol = 'archimancy.rivetWorkflowSchedule/v1alpha1';

export interface RivetWorkflowScheduleReconcileRequest {
  readonly contract: string;
  readonly schedule: ApplicationWorkflowScheduleSpec<object>;
  readonly metadata?: RivetWorkflowStoredMetadata;
}

export interface RivetWorkflowScheduleSnapshot {
  readonly contract: string;
  readonly scheduleId: string;
  readonly expression: string;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly enabled: boolean;
  readonly overlap: ApplicationWorkflowScheduleOverlapPolicy;
  readonly maxRunAgeMs?: number;
  readonly lastRunId?: string;
  readonly nextFireAt?: number;
  readonly lastFiredAt?: number;
}

export type RivetWorkflowScheduleFireDispatch = (request: RivetWorkflowStartRequest) => Promise<void>;

export type RivetWorkflowScheduleObserveRun = (
  contract: string,
  runId: string,
) => Promise<{ readonly phase: ApplicationWorkflowPhase } | undefined>;

export type RivetWorkflowScheduleCancelRun = (
  contract: string,
  runId: string,
) => Promise<void>;

export const defaultRivetWorkflowScheduleActionTimeoutMs = 60_000;
export const defaultRivetWorkflowScheduleOverlapPolicy: ApplicationWorkflowScheduleOverlapPolicy = 'skip';
/** Schema version recorded in SQLite `PRAGMA user_version` to short-circuit warm `onMigrate`. */
export const rivetWorkflowScheduleSchemaVersion = 1;

export interface RivetWorkflowScheduleActorOptions {
  readonly sleepTimeoutMs?: number;
  readonly actionTimeoutMs?: number;
  readonly observeRun?: RivetWorkflowScheduleObserveRun;
  readonly cancelRun?: RivetWorkflowScheduleCancelRun;
  /** Maximum deterministic jitter spread in ms for overdue `onWake` catch-up alarms. */
  readonly catchupSpreadMs?: number;
  /** Clock seam for deterministic testing; defaults to `Date.now`. */
  readonly now?: () => number;
}

export function applicationWorkflowScheduleActor(
  dispatchFire: RivetWorkflowScheduleFireDispatch,
  options: RivetWorkflowScheduleActorOptions = {},
) {
  const clock = options.now ?? (() => Date.now());
  const catchupSpreadMs = resolveRivetCatchupSpreadMs(options.catchupSpreadMs);
  return actor({
    options: {
      ...(options.sleepTimeoutMs ? { sleepTimeout: options.sleepTimeoutMs } : {}),
      actionTimeout: options.actionTimeoutMs ?? defaultRivetWorkflowScheduleActionTimeoutMs,
    },
    db: db({
      async onMigrate(database) {
        if ((await readSqliteUserVersion(database)) === rivetWorkflowScheduleSchemaVersion) {
          return;
        }
        await database.execute(`CREATE TABLE IF NOT EXISTS archimancy_wf_schedule (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          contract TEXT NOT NULL,
          schedule_id TEXT NOT NULL,
          expression TEXT NOT NULL,
          revision TEXT NOT NULL,
          fencing_revision INTEGER,
          enabled INTEGER NOT NULL,
          input_json TEXT NOT NULL,
          metadata_json TEXT NOT NULL,
          overlap_policy TEXT NOT NULL DEFAULT 'skip',
          max_run_age_ms INTEGER,
          last_run_id TEXT,
          next_fire_at INTEGER,
          last_fired_at INTEGER,
          updated_at TEXT NOT NULL
        )`);
        const cols = await database.execute('PRAGMA table_info(archimancy_wf_schedule)');
        const names = new Set(cols.map((col) => String(col.name)));
        if (!names.has('overlap_policy')) {
          await database.execute(`ALTER TABLE archimancy_wf_schedule ADD COLUMN overlap_policy TEXT NOT NULL DEFAULT 'skip'`);
        }
        if (!names.has('max_run_age_ms')) {
          await database.execute('ALTER TABLE archimancy_wf_schedule ADD COLUMN max_run_age_ms INTEGER');
        }
        if (!names.has('last_run_id')) {
          await database.execute('ALTER TABLE archimancy_wf_schedule ADD COLUMN last_run_id TEXT');
        }
        await database.execute(`PRAGMA user_version = ${rivetWorkflowScheduleSchemaVersion}`);
      },
    }),
    onWake: async (c) => {
      const rows = await c.db.execute('SELECT enabled, next_fire_at FROM archimancy_wf_schedule WHERE id = 1');
      const row = rows[0];
      if (!row || integer(row.enabled) === 0 || row.next_fire_at === null || row.next_fire_at === undefined) return;
      const now = clock();
      const nextFireAt = integer(row.next_fire_at);
      const targetAtMs = nextFireAt <= now
        ? now + deterministicCatchupJitterMs(typeof c.actorId === 'string' ? c.actorId : '', catchupSpreadMs)
        : nextFireAt;
      await ensureFireAlarm(c.schedule, targetAtMs, now);
    },
    actions: {
      describe: async () => ({ protocol: rivetWorkflowScheduleProtocol }),

      reconcile: async (c, request: RivetWorkflowScheduleReconcileRequest): Promise<ApplicationWorkflowScheduleResult> => {
        const { contract, schedule } = request;
        if (!contract || !schedule.id || !schedule.revision) {
          throw new UserError('Workflow schedule reconciliation requires contract, schedule.id, and schedule.revision.');
        }
        if (schedule.fencingRevision !== undefined) {
          if (!Number.isSafeInteger(schedule.fencingRevision) || schedule.fencingRevision < 0) {
            throw new UserError('Workflow schedule fencingRevision must be a non-negative safe integer.');
          }
        }
        const overlapPolicy = normalizeWorkflowScheduleOverlapPolicy(schedule.overlap);
        const maxRunAgeMs = normalizeWorkflowScheduleMaxRunAgeMs(schedule.maxRunAgeMs);
        if (schedule.enabled) {
          parseCronExpression(schedule.expression);
        }

        const now = clock();
        const providerId = `${contract}:${schedule.id}`;
        const canonicalInput = JSON.stringify(schedule.input);
        const canonicalMetadata = JSON.stringify(request.metadata ?? {});

        const outcome = await c.db.transaction<{
          readonly result: ApplicationWorkflowScheduleResult;
          readonly armAt?: number;
          readonly ensureAt?: number;
        }>(async (database) => {
          const rows = await database.execute(
            `SELECT expression, revision, fencing_revision, enabled, input_json, metadata_json,
                    overlap_policy, max_run_age_ms, next_fire_at
               FROM archimancy_wf_schedule WHERE id = 1`,
          );
          const current = rows[0];
          const currentFencing = current && current.fencing_revision !== null && current.fencing_revision !== undefined
            ? integer(current.fencing_revision)
            : undefined;

          // Atomic monotonic fencing guard: strictly lower fencingRevision never mutates state.
          if (
            current
            && currentFencing !== undefined
            && schedule.fencingRevision !== undefined
            && schedule.fencingRevision < currentFencing
          ) {
            return {
              result: {
                id: schedule.id,
                revision: text(current.revision),
                fencingRevision: currentFencing,
                state: 'stale',
                providerId,
              },
            };
          }

          const effectiveFencing = schedule.fencingRevision !== undefined
            ? (currentFencing !== undefined ? Math.max(currentFencing, schedule.fencingRevision) : schedule.fencingRevision)
            : currentFencing;

          if (!schedule.enabled) {
            const wasEnabled = current !== undefined && integer(current.enabled) !== 0;
            const fencingAdvanced = effectiveFencing !== currentFencing;
            if (!current && effectiveFencing === undefined) {
              return {
                result: {
                  id: schedule.id,
                  revision: schedule.revision,
                  state: 'removed',
                  providerId,
                },
              };
            }
            if (wasEnabled || fencingAdvanced || !current || text(current.revision) !== schedule.revision) {
              await database.execute(
                `INSERT INTO archimancy_wf_schedule (
                  id, contract, schedule_id, expression, revision, fencing_revision,
                  enabled, input_json, metadata_json, overlap_policy, max_run_age_ms, next_fire_at, updated_at
                ) VALUES (1, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, NULL, ?)
                ON CONFLICT (id) DO UPDATE SET
                  expression = excluded.expression,
                  revision = excluded.revision,
                  fencing_revision = excluded.fencing_revision,
                  enabled = 0,
                  input_json = excluded.input_json,
                  metadata_json = excluded.metadata_json,
                  overlap_policy = excluded.overlap_policy,
                  max_run_age_ms = excluded.max_run_age_ms,
                  next_fire_at = NULL,
                  updated_at = excluded.updated_at`,
                contract,
                schedule.id,
                schedule.expression,
                schedule.revision,
                effectiveFencing ?? null,
                canonicalInput,
                canonicalMetadata,
                overlapPolicy,
                maxRunAgeMs ?? null,
                new Date(now).toISOString(),
              );
            }
            return {
              result: {
                id: schedule.id,
                revision: schedule.revision,
                ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
                state: 'removed',
                providerId,
              },
            };
          }

          const storedOverlap = parseStoredOverlapPolicy(current?.overlap_policy);
          const storedMaxRunAgeMs = current && current.max_run_age_ms !== null && current.max_run_age_ms !== undefined
            ? integer(current.max_run_age_ms)
            : undefined;
          const sameSpec = current !== undefined
            && integer(current.enabled) !== 0
            && text(current.expression) === schedule.expression.trim()
            && text(current.revision) === schedule.revision
            && storedOverlap === overlapPolicy
            && storedMaxRunAgeMs === maxRunAgeMs
            && sameScheduleInput(text(current.input_json), schedule.input)
            && sameScheduleAuthorityMetadata(text(current.metadata_json), request.metadata);

          if (sameSpec) {
            const storedNextFireAt = current.next_fire_at !== null && current.next_fire_at !== undefined
              ? integer(current.next_fire_at)
              : undefined;
            const effectiveNextFireAt = storedNextFireAt ?? nextCronTimestampMs(schedule.expression, now);
            const refreshMetadata = shouldRefreshScheduleMetadata(text(current.metadata_json), request.metadata);
            if (effectiveFencing !== currentFencing || refreshMetadata || storedNextFireAt === undefined) {
              await database.execute(
                `UPDATE archimancy_wf_schedule
                    SET fencing_revision = ?,
                        metadata_json = ?,
                        next_fire_at = ?,
                        updated_at = ?
                  WHERE id = 1`,
                effectiveFencing ?? null,
                refreshMetadata ? canonicalMetadata : text(current.metadata_json),
                effectiveNextFireAt,
                new Date(now).toISOString(),
              );
            }
            return {
              result: {
                id: schedule.id,
                revision: schedule.revision,
                ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
                state: 'unchanged',
                providerId,
              },
              ensureAt: Math.max(effectiveNextFireAt, now),
            };
          }

          const nextFireAt = nextCronTimestampMs(schedule.expression, now);
          await database.execute(
            `INSERT INTO archimancy_wf_schedule (
              id, contract, schedule_id, expression, revision, fencing_revision,
              enabled, input_json, metadata_json, overlap_policy, max_run_age_ms, next_fire_at, updated_at
            ) VALUES (1, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
              expression = excluded.expression,
              revision = excluded.revision,
              fencing_revision = excluded.fencing_revision,
              enabled = 1,
              input_json = excluded.input_json,
              metadata_json = excluded.metadata_json,
              overlap_policy = excluded.overlap_policy,
              max_run_age_ms = excluded.max_run_age_ms,
              next_fire_at = excluded.next_fire_at,
              updated_at = excluded.updated_at`,
            contract,
            schedule.id,
            schedule.expression.trim(),
            schedule.revision,
            effectiveFencing ?? null,
            canonicalInput,
            canonicalMetadata,
            overlapPolicy,
            maxRunAgeMs ?? null,
            nextFireAt,
            new Date(now).toISOString(),
          );
          return {
            result: {
              id: schedule.id,
              revision: schedule.revision,
              ...(effectiveFencing !== undefined ? { fencingRevision: effectiveFencing } : {}),
              state: 'created',
              providerId,
            },
            armAt: nextFireAt,
          };
        }, { name: 'archimancy.workflow-schedule.reconcile' });

        if (outcome.armAt !== undefined) {
          await ensureFireAlarm(c.schedule, outcome.armAt, now);
        } else if (outcome.ensureAt !== undefined) {
          await ensureFireAlarm(c.schedule, outcome.ensureAt, now);
        }
        return outcome.result;
      },

      snapshot: async (c): Promise<RivetWorkflowScheduleSnapshot | undefined> => {
        const rows = await c.db.execute(
          `SELECT contract, schedule_id, expression, revision, fencing_revision, enabled,
                  overlap_policy, max_run_age_ms, last_run_id, next_fire_at, last_fired_at
             FROM archimancy_wf_schedule WHERE id = 1`,
        );
        const row = rows[0];
        if (!row) return undefined;
        return {
          contract: text(row.contract),
          scheduleId: text(row.schedule_id),
          expression: text(row.expression),
          revision: text(row.revision),
          ...(row.fencing_revision !== null && row.fencing_revision !== undefined ? { fencingRevision: integer(row.fencing_revision) } : {}),
          enabled: integer(row.enabled) !== 0,
          overlap: parseStoredOverlapPolicy(row.overlap_policy),
          ...(row.max_run_age_ms !== null && row.max_run_age_ms !== undefined ? { maxRunAgeMs: integer(row.max_run_age_ms) } : {}),
          ...(typeof row.last_run_id === 'string' && row.last_run_id.length > 0 ? { lastRunId: row.last_run_id } : {}),
          ...(row.next_fire_at !== null && row.next_fire_at !== undefined ? { nextFireAt: integer(row.next_fire_at) } : {}),
          ...(row.last_fired_at !== null && row.last_fired_at !== undefined ? { lastFiredAt: integer(row.last_fired_at) } : {}),
        };
      },

      fire: async (c): Promise<void> => {
        const now = clock();
        const due = await c.db.transaction(async (database) => {
          const rows = await database.execute(
            `SELECT contract, schedule_id, expression, revision, enabled, input_json, metadata_json,
                    overlap_policy, max_run_age_ms, last_run_id, next_fire_at
               FROM archimancy_wf_schedule WHERE id = 1`,
          );
          const row = rows[0];
          if (!row || integer(row.enabled) === 0 || row.next_fire_at === null || row.next_fire_at === undefined) {
            return undefined;
          }
          const scheduledFor = integer(row.next_fire_at);
          if (scheduledFor > now + 1_000) {
            return { rescheduleOnly: scheduledFor };
          }
          const nextFireAt = nextCronTimestampMs(text(row.expression), Math.max(now, scheduledFor));
          await database.execute(
            'UPDATE archimancy_wf_schedule SET next_fire_at = ?, last_fired_at = ?, updated_at = ? WHERE id = 1',
            nextFireAt,
            scheduledFor,
            new Date(now).toISOString(),
          );
          const parsedInput: unknown = JSON.parse(text(row.input_json));
          const parsedMetadata: unknown = JSON.parse(text(row.metadata_json));
          const maxRunAgeMs = row.max_run_age_ms !== null && row.max_run_age_ms !== undefined
            ? integer(row.max_run_age_ms)
            : undefined;
          const lastRunId = typeof row.last_run_id === 'string' && row.last_run_id.length > 0
            ? row.last_run_id
            : undefined;
          return {
            contract: text(row.contract),
            scheduleId: text(row.schedule_id),
            revision: text(row.revision),
            overlap: parseStoredOverlapPolicy(row.overlap_policy),
            ...(maxRunAgeMs !== undefined ? { maxRunAgeMs } : {}),
            ...(lastRunId !== undefined ? { lastRunId } : {}),
            scheduledFor,
            nextFireAt,
            input: parsedInput && typeof parsedInput === 'object' ? parsedInput : {},
            metadata: parsedMetadata && typeof parsedMetadata === 'object' ? parsedMetadata : {},
          };
        }, { name: 'archimancy.workflow-schedule.fire' });

        if (!due) return;
        if ('rescheduleOnly' in due) {
          await ensureFireAlarm(c.schedule, due.rescheduleOnly, now);
          return;
        }
        await ensureFireAlarm(c.schedule, due.nextFireAt, now);

        // Enforce maxRunAgeMs before spawning any run so overdue occurrences never create zombie actors.
        if (due.maxRunAgeMs !== undefined && now > due.scheduledFor + due.maxRunAgeMs) {
          logRivetSchedulePolicyEvent({
            event: 'archimancy-workflow-schedule-occurrence-expired',
            state: 'expired',
            contract: due.contract,
            scheduleId: due.scheduleId,
            scheduledFor: new Date(due.scheduledFor).toISOString(),
            observedAt: new Date(now).toISOString(),
            maxRunAgeMs: due.maxRunAgeMs,
          });
          return;
        }

        const runId = compactRivetRunId('sched', `${due.contract}:${due.scheduleId}:${due.scheduledFor}`);
        // Enforce overlap policy ('skip' | 'cancel-previous') against the previously spawned run.
        if (due.overlap !== 'allow' && due.lastRunId && due.lastRunId !== runId && options.observeRun) {
          let previousActive = false;
          try {
            const observed = await options.observeRun(due.contract, due.lastRunId);
            previousActive = observed !== undefined && (observed.phase === 'Admitted' || observed.phase === 'Running');
          } catch (cause) {
            if (isRivetActorNotFoundError(cause)) {
              // Destroyed or expired previous run actor cannot still be active.
              previousActive = false;
            } else {
              logRivetSchedulePolicyEvent({
                event: 'archimancy-workflow-schedule-overlap-observe-failed',
                state: 'skipped-overlap-observe-error',
                contract: due.contract,
                scheduleId: due.scheduleId,
                previousRunId: due.lastRunId,
                scheduledFor: new Date(due.scheduledFor).toISOString(),
                error: cause instanceof Error ? cause.message : String(cause),
              });
              return;
            }
          }
          if (previousActive) {
            if (due.overlap === 'skip') {
              logRivetSchedulePolicyEvent({
                event: 'archimancy-workflow-schedule-overlap-skipped',
                state: 'skipped-overlap',
                contract: due.contract,
                scheduleId: due.scheduleId,
                activeRunId: due.lastRunId,
                scheduledFor: new Date(due.scheduledFor).toISOString(),
              });
              return;
            }
            if (due.overlap === 'cancel-previous' && options.cancelRun) {
              try {
                await options.cancelRun(due.contract, due.lastRunId);
                logRivetSchedulePolicyEvent({
                  event: 'archimancy-workflow-schedule-overlap-cancelled-previous',
                  contract: due.contract,
                  scheduleId: due.scheduleId,
                  supersededRunId: due.lastRunId,
                  nextRunId: runId,
                  scheduledFor: new Date(due.scheduledFor).toISOString(),
                });
              } catch (cause) {
                logRivetSchedulePolicyEvent({
                  event: 'archimancy-workflow-schedule-overlap-cancel-failed',
                  contract: due.contract,
                  scheduleId: due.scheduleId,
                  supersededRunId: due.lastRunId,
                  nextRunId: runId,
                  error: cause instanceof Error ? cause.message : String(cause),
                });
              }
            }
          }
        }

        await c.db.execute(
          'UPDATE archimancy_wf_schedule SET last_run_id = ? WHERE id = 1',
          runId,
        );
        try {
          await dispatchFire({
            contract: due.contract,
            runId,
            input: due.input,
            metadata: due.metadata,
            workflowRevision: due.revision,
            ...(due.maxRunAgeMs !== undefined ? { expiresAt: due.scheduledFor + due.maxRunAgeMs } : {}),
          });
        } catch (cause) {
          logRivetScheduleFireFailure({
            contract: due.contract,
            scheduleId: due.scheduleId,
            runId,
            cause,
          });
          throw cause;
        }
      },
    },
  });
}

function normalizeWorkflowScheduleOverlapPolicy(
  value: ApplicationWorkflowScheduleOverlapPolicy | undefined,
): ApplicationWorkflowScheduleOverlapPolicy {
  if (value === undefined) return defaultRivetWorkflowScheduleOverlapPolicy;
  if (value === 'allow' || value === 'skip' || value === 'cancel-previous') return value;
  throw new UserError(`Workflow schedule overlap must be 'allow', 'skip', or 'cancel-previous'; received ${JSON.stringify(value)}.`);
}

function normalizeWorkflowScheduleMaxRunAgeMs(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new UserError('Workflow schedule maxRunAgeMs must be a positive safe integer of milliseconds.');
  }
  return value;
}

function parseStoredOverlapPolicy(value: unknown): ApplicationWorkflowScheduleOverlapPolicy {
  if (value === 'allow' || value === 'skip' || value === 'cancel-previous') return value;
  return defaultRivetWorkflowScheduleOverlapPolicy;
}

function logRivetSchedulePolicyEvent(payload: Readonly<Record<string, unknown>>): void {
  try {
    process.stderr.write(`${JSON.stringify(payload)}\n`);
  } catch {
    // Best-effort diagnostics.
  }
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error(`Expected SQLite TEXT, received ${typeof value}.`);
  return value;
}

function integer(value: unknown): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  throw new Error(`Expected SQLite INTEGER, received ${typeof value}.`);
}

function sameScheduleInput(storedInputJson: string, nextInput: object): boolean {
  let stored: unknown;
  try {
    stored = JSON.parse(storedInputJson);
  } catch {
    return false;
  }
  return canonicalScheduleJson(stored) === canonicalScheduleJson(nextInput);
}

function sameScheduleAuthorityMetadata(
  storedMetadataJson: string,
  nextMetadata: RivetWorkflowStoredMetadata | undefined,
): boolean {
  let stored: unknown;
  try {
    stored = JSON.parse(storedMetadataJson);
  } catch {
    return false;
  }
  return scheduleAuthorityMetadataKey(stored) === scheduleAuthorityMetadataKey(nextMetadata);
}

function scheduleAuthorityMetadataKey(value: unknown): string {
  const authority: Record<string, unknown> = {};
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const trustedContext = Reflect.get(value, 'trustedContext');
    const causalPrincipal = Reflect.get(value, 'causalPrincipal');
    const deliveryProof = Reflect.get(value, 'deliveryProof');
    if (trustedContext !== undefined) authority.trustedContext = trustedContext;
    if (causalPrincipal !== undefined) authority.causalPrincipal = causalPrincipal;
    if (typeof deliveryProof === 'string' && deliveryProof.length > 0) {
      authority.authenticated = true;
    }
  }
  return canonicalScheduleJson(authority);
}

function canonicalScheduleJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalScheduleJson(item)).join(',')}]`;
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalScheduleJson(entry)}`).join(',')}}`;
}

async function ensureFireAlarm(
  schedule: {
    list(): Promise<readonly { readonly id?: string; readonly action: string; readonly runAt: number }[]>;
    at(runAt: number, action: 'fire'): Promise<unknown>;
    cancel?(id: string): Promise<unknown>;
  },
  at: number,
  now: number,
): Promise<void> {
  const armed = (await schedule.list()).filter((event) => event.action === 'fire');
  let keptLive = false;
  for (const event of armed) {
    const isLive = event.runAt >= now - 1_000 && event.runAt <= at;
    if (isLive && !keptLive) {
      keptLive = true;
      continue;
    }
    if (typeof schedule.cancel === 'function' && typeof event.id === 'string' && event.id.length > 0) {
      await schedule.cancel(event.id);
    }
  }
  if (!keptLive) {
    await schedule.at(at, 'fire');
  }
}

function shouldRefreshScheduleMetadata(
  storedMetadataJson: string,
  nextMetadata: RivetWorkflowStoredMetadata | undefined,
): boolean {
  if (!nextMetadata) return false;
  let stored: unknown;
  try {
    stored = JSON.parse(storedMetadataJson);
  } catch {
    return true;
  }
  const storedProof = stored && typeof stored === 'object' && !Array.isArray(stored)
    ? Reflect.get(stored, 'deliveryProof')
    : undefined;
  const storedIdem = stored && typeof stored === 'object' && !Array.isArray(stored)
    ? Reflect.get(stored, 'idempotencyKey')
    : undefined;
  if (typeof nextMetadata.deliveryProof === 'string' && nextMetadata.deliveryProof.length > 0 && nextMetadata.deliveryProof !== storedProof) {
    return true;
  }
  if (typeof nextMetadata.idempotencyKey === 'string' && nextMetadata.idempotencyKey.length > 0 && nextMetadata.idempotencyKey !== storedIdem) {
    return true;
  }
  return false;
}

function logRivetScheduleFireFailure(options: {
  readonly contract: string;
  readonly scheduleId: string;
  readonly runId: string;
  readonly cause: unknown;
}): void {
  const errorName = options.cause instanceof Error ? options.cause.name : typeof options.cause;
  const rawMessage = options.cause instanceof Error ? options.cause.message : String(options.cause);
  const errorMessage = rawMessage.length > 512 ? `${rawMessage.slice(0, 509)}...` : rawMessage;
  console.error(JSON.stringify({
    event: 'archimancy-rivet-workflow-schedule-fire-failed',
    contract: options.contract,
    scheduleId: options.scheduleId,
    runId: options.runId,
    errorName,
    errorMessage,
  }));
}
