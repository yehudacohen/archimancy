// typecast-file-boundary: PostgreSQL JSON receipts are validated by the schedule contract before they are returned.
import { postgresFrameworkTablesPresent } from '@archimancy/runtime/postgres-schema';
import { randomUUID } from 'node:crypto';
import { type ApplicationScheduleExecutableHandle, executeApplicationScheduleAdmission } from '@archimancy/archimancy/schedule-execution-runtime';
import {
  type ApplicationScheduleAdmission,
  type ApplicationScheduleAdmissionRunner,
  type ApplicationScheduleAuthorityPause,
  type ApplicationScheduleManagementReceipt,
  type ApplicationScheduleOccurrenceAuthoritySource,
  type ApplicationScheduleOccurrenceReceipt,
  applicationScheduleOccurrenceId,
} from '@archimancy/archimancy/schedule-provider-runtime';
import postgres from 'postgres';
import { leaseApplicationPostgresPool } from './shared-pool.js';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { createApplicationPostgresSqlFromNative } from './native-sql.js';
import { postgresJson, postgresQuery } from './statement.js';

export interface PostgresScheduleAdmissionAuthorityOptions<TInput extends object, TResult> {
  /** Opens a client for this admission and ends it after. Give this or `sql`. */
  readonly databaseUrl?: string;
  /** A connected client the caller owns, such as an embedded database. Admission never ends it. */
  readonly sql?: ApplicationPostgresSql;
  /** The schedule, or any definition paired with its runtime handler (`applicationScheduleExecutableHandle`). */
  readonly handle: ApplicationScheduleExecutableHandle<TInput, TResult>;
  readonly admission: ApplicationScheduleAdmission;
  readonly signal?: AbortSignal;
  readonly afterCompletion?: () => Promise<void>;
  readonly admissionRunner?: ApplicationScheduleAdmissionRunner;
}

/**
 * Admits one provider-delivered occurrence under the canonical PostgreSQL
 * lease. Provider adapters supply transport evidence; this authority owns
 * deduplication, overlap fencing, prior receipts, and callback admission.
 */
export async function executePostgresApplicationScheduleAdmission<
  TInput extends object,
  TResult,
>(
  options: PostgresScheduleAdmissionAuthorityOptions<TInput, TResult>,
): Promise<ApplicationScheduleOccurrenceReceipt<TResult>> {
  if (options.sql && options.databaseUrl !== undefined) throw new Error('Schedule PostgreSQL occurrence authority takes sql or databaseUrl, not both.');
  const ownsSql = !options.sql;
  const sql: ApplicationPostgresSql = options.sql
    ?? createApplicationPostgresSqlFromNative(leaseApplicationPostgresPool(postgres, required(options.databaseUrl ?? '', 'Schedule PostgreSQL occurrence authority')));
  try {
    await verifyAuthority(sql);
    const occurrenceId = applicationScheduleOccurrenceId({
      applicationId: options.admission.applicationId,
      environmentId: options.admission.environmentId,
      definitionId: options.admission.definitionId,
      instanceId: options.admission.instanceId,
      scheduledAt: options.admission.scheduledAt,
      ...(options.admission.schedulerExecutionId
        ? { schedulerExecutionId: options.admission.schedulerExecutionId }
        : {}),
    });
    const overlapKey = options.handle.definition.overlapBy
      ? options.handle.definition.overlapBy((options.admission.input ?? {}) as TInput)
      : options.admission.instanceId;
    const claim = await claimOccurrence(sql, {
      occurrenceId,
      definitionId: options.admission.definitionId,
      instanceId: options.admission.instanceId,
      scheduledAt: options.admission.scheduledAt,
      overlapKey,
      overlap: options.handle.definition.overlap,
    });
    if (claim.state === 'complete') {
      return claim.receipt as ApplicationScheduleOccurrenceReceipt<TResult>;
    }
    if (claim.state === 'busy') {
      throw new ApplicationScheduleOccurrenceBusyError(occurrenceId);
    }
    if (claim.state === 'skipped') {
      return claim.receipt as ApplicationScheduleOccurrenceReceipt<TResult>;
    }
    const authority = options.handle.definition.authority
      ? await readOccurrenceAuthority(sql, options.admission)
      : undefined;
    let receipt: ApplicationScheduleOccurrenceReceipt<TResult>;
    try {
      receipt = await executeApplicationScheduleAdmission(
        options.handle,
        options.admission,
        options.signal,
        options.admissionRunner,
        authority,
      );
    } catch (error) {
      const failedReceipt: ApplicationScheduleOccurrenceReceipt = {
        occurrenceId,
        definitionId: options.admission.definitionId,
        instanceId: options.admission.instanceId,
        scheduledAt: options.admission.scheduledAt,
        state: 'failed',
        attempts: options.admission.attempt,
        error: {
          name: error instanceof Error ? error.name : 'Error',
          message: error instanceof Error ? error.message : String(error),
        },
      };
      await releaseOccurrence(sql, occurrenceId, claim.owner, failedReceipt).catch(() => undefined);
      throw error;
    }
    if (receipt.state === 'succeeded' || receipt.state === 'skipped') {
      if (!await completeOccurrence(sql, occurrenceId, claim.owner, receipt)) {
        throw new Error(`Schedule occurrence ${occurrenceId} lost its durable execution lease.`);
      }
      await options.afterCompletion?.();
      return receipt;
    }
    const terminalFailure = admissionFailureIsTerminal(options, receipt);
    if (terminalFailure) {
      if (!await completeOccurrence(sql, occurrenceId, claim.owner, receipt)) {
        throw new Error(`Schedule occurrence ${occurrenceId} lost its durable execution lease.`);
      }
      return receipt;
    }
    await releaseOccurrence(sql, occurrenceId, claim.owner, receipt);
    return receipt;
  } finally {
    if (ownsSql) await sql.end({ timeout: 5 });
  }
}

export class ApplicationScheduleOccurrenceBusyError extends Error {
  readonly code = 'SCHEDULE_OCCURRENCE_BUSY';

  constructor(readonly occurrenceId: string) {
    super(`Schedule occurrence ${occurrenceId} is already executing under another lease.`);
    this.name = 'ApplicationScheduleOccurrenceBusyError';
  }
}

function guardedScheduleOccurrenceRelationSql(relationName: string, ddl: string): string {
  const trimmed = ddl.trim().replace(/;+$/u, '');
  return `DO $archimancy_sched_occ_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = '${relationName}'
  ) THEN
    ${trimmed};
  END IF;
END
$archimancy_sched_occ_ddl$`;
}

function guardedScheduleOccurrenceAddColumnSql(columnDefinition: string): string {
  const columnName = columnDefinition.trim().split(/\s+/u)[0] ?? '';
  return `DO $archimancy_sched_occ_col$
DECLARE
  rel oid;
BEGIN
  SELECT c.oid INTO rel FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relname = 'archimancy_schedule_occurrences';
  IF rel IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = rel AND attname = '${columnName}' AND NOT attisdropped
  ) THEN
    ALTER TABLE archimancy_schedule_occurrences ADD COLUMN IF NOT EXISTS ${columnDefinition};
  END IF;
END
$archimancy_sched_occ_col$`;
}

function guardedScheduleOccurrenceSetNotNullSql(columnName: string): string {
  return `DO $archimancy_sched_occ_nn$
DECLARE
  rel oid;
BEGIN
  SELECT c.oid INTO rel FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relname = 'archimancy_schedule_occurrences';
  IF rel IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = rel AND attname = '${columnName}' AND NOT attnotnull AND NOT attisdropped
  ) THEN
    ALTER TABLE archimancy_schedule_occurrences ALTER COLUMN ${columnName} SET NOT NULL;
  END IF;
END
$archimancy_sched_occ_nn$`;
}

/**
 * The schedule occurrence table, as the application's framework migration
 * creates it. Admission only checks that the table exists.
 */
export const applicationScheduleOccurrencePostgresSchemaStatements = [
  guardedScheduleOccurrenceRelationSql('archimancy_schedule_occurrences', `CREATE TABLE IF NOT EXISTS archimancy_schedule_occurrences (
  occurrence_id text PRIMARY KEY,
  definition_id text NOT NULL,
  overlap_key text NOT NULL,
  state text NOT NULL CHECK (state IN ('running', 'succeeded', 'skipped')),
  lease_owner text,
  lease_until timestamptz,
  receipt jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
)`),
  // Tables from before definition and overlap keys existed.
  guardedScheduleOccurrenceAddColumnSql('definition_id text'),
  guardedScheduleOccurrenceAddColumnSql('overlap_key text'),
  `DO $archimancy_sched_occ_backfill$
BEGIN
  IF EXISTS (SELECT 1 FROM archimancy_schedule_occurrences WHERE definition_id IS NULL) THEN
    UPDATE archimancy_schedule_occurrences SET definition_id = '__legacy__' WHERE definition_id IS NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM archimancy_schedule_occurrences WHERE overlap_key IS NULL) THEN
    UPDATE archimancy_schedule_occurrences SET overlap_key = occurrence_id WHERE overlap_key IS NULL;
  END IF;
END
$archimancy_sched_occ_backfill$`,
  guardedScheduleOccurrenceSetNotNullSql('definition_id'),
  guardedScheduleOccurrenceSetNotNullSql('overlap_key'),
  guardedScheduleOccurrenceRelationSql(
    'archimancy_schedule_occurrences_overlap',
    'CREATE INDEX IF NOT EXISTS archimancy_schedule_occurrences_overlap ON archimancy_schedule_occurrences (definition_id, overlap_key, state, lease_until)',
  ),
] as const;

/**
 * Reads the canonical management receipt and pause of a per-principal
 * instance. Authority always comes from the schedule state row, never from
 * the provider delivery that names the instance.
 */
async function readOccurrenceAuthority(
  sql: ApplicationPostgresSql,
  admission: ApplicationScheduleAdmission,
): Promise<ApplicationScheduleOccurrenceAuthoritySource> {
  if (!await postgresFrameworkTablesPresent(sql, ['archimancy_schedule_instances'])) {
    throw new Error('SCHEDULE_STATE_SCHEMA_MISSING: archimancy_schedule_instances is not migrated.');
  }
  const rows = await postgresQuery<{
    readonly management: ApplicationScheduleManagementReceipt | null;
    readonly authority_pause: ApplicationScheduleAuthorityPause | null;
  }>(sql)`
    SELECT management, authority_pause
    FROM archimancy_schedule_instances
    WHERE application_id = ${admission.applicationId}
      AND environment_id = ${admission.environmentId}
      AND definition_id = ${admission.definitionId}
      AND instance_id = ${admission.instanceId}
      AND state = 'active'
  `;
  const row = rows[0];
  return {
    ...(row?.management ? { management: row.management } : {}),
    ...(row?.authority_pause ? { paused: row.authority_pause } : {}),
    async pause(paused) {
      await postgresQuery(sql)`
        UPDATE archimancy_schedule_instances
        SET authority_pause = ${postgresJson(sql, JSON.parse(JSON.stringify(paused)))}::jsonb,
            updated_at = now()
        WHERE application_id = ${admission.applicationId}
          AND environment_id = ${admission.environmentId}
          AND definition_id = ${admission.definitionId}
          AND instance_id = ${admission.instanceId}
          AND state = 'active'
          AND management IS NOT DISTINCT FROM ${row?.management ? postgresJson(sql, JSON.parse(JSON.stringify(row.management))) : null}::jsonb
      `;
    },
  };
}

async function verifyAuthority(sql: ApplicationPostgresSql): Promise<void> {
  if (!await postgresFrameworkTablesPresent(sql, ['archimancy_schedule_occurrences'])) {
    throw new Error('SCHEDULE_OCCURRENCE_SCHEMA_MISSING: archimancy_schedule_occurrences is not migrated.');
  }
}

type Claim =
  | { readonly state: 'claimed'; readonly owner: string }
  | { readonly state: 'complete'; readonly receipt: unknown }
  | { readonly state: 'skipped'; readonly receipt: unknown }
  | { readonly state: 'busy' };

async function claimOccurrence(sql: ApplicationPostgresSql, options: {
  readonly occurrenceId: string;
  readonly definitionId: string;
  readonly instanceId: string;
  readonly scheduledAt: string;
  readonly overlapKey: string;
  readonly overlap: 'allow' | 'skip' | 'cancel-previous';
}): Promise<Claim> {
  return sql.begin(async (transaction) => {
    await transaction.unsafe("SELECT pg_catalog.set_config('lock_timeout', '5000ms', true), pg_catalog.set_config('statement_timeout', '15000ms', true)");
    await transaction.unsafe(
      'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
      [options.definitionId, options.overlapKey],
    );
    const prior = await postgresQuery<{ state: string; receipt: unknown }>(transaction)`
      SELECT state, receipt
      FROM archimancy_schedule_occurrences
      WHERE occurrence_id = ${options.occurrenceId}
    `;
    if (prior[0]?.state === 'succeeded' || prior[0]?.state === 'skipped') {
      return { state: 'complete', receipt: prior[0].receipt };
    }
    if (prior[0]?.state === 'running') {
      const reclaimed = await postgresQuery<{ occurrence_id: string }>(transaction)`
        UPDATE archimancy_schedule_occurrences
        SET lease_owner = ${randomUUID()},
            lease_until = now() + interval '5 minutes',
            updated_at = now()
        WHERE occurrence_id = ${options.occurrenceId}
          AND (lease_owner IS NULL OR lease_until < now())
        RETURNING occurrence_id
      `;
      if (reclaimed.length === 0) return { state: 'busy' };
    }
    if (options.overlap === 'cancel-previous') {
      await postgresQuery(transaction)`
        UPDATE archimancy_schedule_occurrences
        SET state = 'skipped',
            lease_owner = NULL,
            lease_until = NULL,
            updated_at = now()
        WHERE definition_id = ${options.definitionId}
          AND overlap_key = ${options.overlapKey}
          AND state = 'running'
          AND occurrence_id <> ${options.occurrenceId}
      `;
    }
    if (options.overlap === 'skip') {
      const active = await postgresQuery<{ occurrence_id: string }>(transaction)`
        SELECT occurrence_id
        FROM archimancy_schedule_occurrences
        WHERE definition_id = ${options.definitionId}
          AND overlap_key = ${options.overlapKey}
          AND state = 'running'
          AND lease_owner IS NOT NULL
          AND lease_until >= now()
          AND occurrence_id <> ${options.occurrenceId}
        LIMIT 1
      `;
      if (active.length > 0) {
        const receipt = {
          occurrenceId: options.occurrenceId,
          definitionId: options.definitionId,
          instanceId: options.instanceId,
          scheduledAt: options.scheduledAt,
          state: 'skipped' as const,
          attempts: 0,
        };
        await postgresQuery(transaction)`
          INSERT INTO archimancy_schedule_occurrences
            (occurrence_id, definition_id, overlap_key, state, receipt)
          VALUES
            (${options.occurrenceId}, ${options.definitionId}, ${options.overlapKey}, 'skipped', ${postgresJson(transaction, receipt)}::jsonb)
          ON CONFLICT (occurrence_id) DO NOTHING
        `;
        return { state: 'skipped', receipt };
      }
    }
    const owner = randomUUID();
    await postgresQuery(transaction)`
      INSERT INTO archimancy_schedule_occurrences
        (occurrence_id, definition_id, overlap_key, state, lease_owner, lease_until)
      VALUES
        (${options.occurrenceId}, ${options.definitionId}, ${options.overlapKey}, 'running', ${owner}, now() + interval '5 minutes')
      ON CONFLICT (occurrence_id) DO UPDATE
      SET lease_owner = ${owner},
          lease_until = now() + interval '5 minutes',
          updated_at = now()
      WHERE archimancy_schedule_occurrences.state = 'running'
    `;
    return { state: 'claimed', owner };
  });
}

async function completeOccurrence(
  sql: ApplicationPostgresSql,
  id: string,
  owner: string,
  receipt: ApplicationScheduleOccurrenceReceipt,
): Promise<boolean> {
  // The released lease schema admits `succeeded` and `skipped` as terminal
  // states. Until its rolling format migration completes, a terminal failure
  // uses the latter storage sentinel while the canonical receipt retains
  // `state: failed`. Older readers already treat this row as terminal and
  // return the receipt instead of executing the effect again.
  const persistedState = receipt.state === 'failed' ? 'skipped' : receipt.state;
  const rows = await postgresQuery<{ occurrence_id: string }>(sql)`
    UPDATE archimancy_schedule_occurrences
    SET state = ${persistedState},
        receipt = ${postgresJson(sql, JSON.parse(JSON.stringify(receipt)))}::jsonb,
        lease_owner = NULL,
        lease_until = NULL,
        updated_at = now()
    WHERE occurrence_id = ${id}
      AND state = 'running'
      AND lease_owner = ${owner}
    RETURNING occurrence_id
  `;
  return rows.length === 1;
}

function isNonRetryableScheduleBudgetError(error: { readonly name?: string; readonly code?: string } | undefined): boolean {
  return error?.name === 'ApplicationQueryBudgetExceededError'
    || error?.code === 'ARCHIMANCY_QUERY_BUDGET_EXCEEDED';
}

function admissionFailureIsTerminal<TInput extends object, TResult>(
  options: PostgresScheduleAdmissionAuthorityOptions<TInput, TResult>,
  receipt?: ApplicationScheduleOccurrenceReceipt<TResult>,
): boolean {
  if (isNonRetryableScheduleBudgetError(receipt?.error)) return true;
  if (options.admission.attempt >= options.handle.definition.retry.maxAttempts) return true;
  const scheduledAt = Date.parse(options.admission.scheduledAt);
  return Number.isFinite(scheduledAt)
    && Date.now() - scheduledAt >= options.handle.definition.retry.maximumAgeSeconds * 1_000;
}

async function releaseOccurrence(
  sql: ApplicationPostgresSql,
  id: string,
  owner: string,
  receipt: ApplicationScheduleOccurrenceReceipt,
): Promise<void> {
  await postgresQuery(sql)`
    UPDATE archimancy_schedule_occurrences
    SET receipt = ${postgresJson(sql, JSON.parse(JSON.stringify(receipt)))}::jsonb,
        lease_owner = NULL,
        lease_until = now(),
        updated_at = now()
    WHERE occurrence_id = ${id}
      AND state = 'running'
      AND lease_owner = ${owner}
  `;
}

function required(value: string, label: string): string {
  if (!value.trim()) throw new Error(`${label} is required.`);
  return value;
}
