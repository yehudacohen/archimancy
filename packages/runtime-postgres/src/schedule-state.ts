// typecast-file-boundary: PostgreSQL JSONB rows are validated by schema version and identity before provider hydration.
import { postgresFrameworkTablesPresent } from '@archimancy/runtime/postgres-schema';
import {
	type ApplicationScheduleConvergenceResult,
	type ApplicationScheduleManagementReceipt,
	type ApplicationScheduleStateAuthority,
	type ApplicationScheduleStateRecord,
	applicationScheduleDesiredStateDigest,
	applicationScheduleDesiredStateRecord,
	assertApplicationScheduleManagementAuthority,
} from '@archimancy/archimancy/schedule-state-runtime';
import postgres from 'postgres';
import { leaseApplicationPostgresPool } from './shared-pool.js';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { createApplicationPostgresSqlFromNative } from './native-sql.js';
import { postgresJson, postgresQuery, type PostgresStatementExecutor } from './statement.js';

export interface PostgresApplicationScheduleStateAuthorityOptions {
	/** Opens and owns a pool. Give this or `sql`. */
	readonly databaseUrl?: string;
	/** A connected client the caller owns, such as an embedded database. The authority never ends it. */
	readonly sql?: ApplicationPostgresSql;
	readonly applicationId: string;
	readonly environmentId: string;
}

export interface PostgresApplicationScheduleStateAuthority
	extends ApplicationScheduleStateAuthority {
	close(): Promise<void>;
}

/**
 * PostgreSQL authority for schedule desired state and management evidence.
 * Provider resources are projections: this record is committed first so a
 * failed provider mutation is safely retryable after process restart.
 */
export function createPostgresApplicationScheduleStateAuthority(
	options: PostgresApplicationScheduleStateAuthorityOptions,
): PostgresApplicationScheduleStateAuthority {
	if (options.sql && options.databaseUrl !== undefined) {
		throw new Error('PostgreSQL schedule state authority takes sql or databaseUrl, not both.');
	}
	const names = options.sql ? ['applicationId', 'environmentId'] as const : ['databaseUrl', 'applicationId', 'environmentId'] as const;
	for (const name of names) {
		if (!options[name]?.trim()) {
			throw new Error(
				`PostgreSQL schedule state authority ${name} is required.`,
			);
		}
	}
	const ownsSql = !options.sql;
	const sql: ApplicationPostgresSql = options.sql
		?? createApplicationPostgresSqlFromNative(leaseApplicationPostgresPool(postgres, options.databaseUrl ?? ''));
	let initialized: Promise<void> | undefined;
	const ensure = () => (initialized ??= verifyScheduleStateAuthority(sql)
		.catch((error: unknown) => { initialized = undefined; throw error; }));

	return {
		async reconcile(request) {
			await ensure();
			const fencingRevision = optionalFencingRevision(request.instance.fencingRevision);
			const digest = applicationScheduleDesiredStateDigest(
				request.definition,
				request.instance,
			);
			const desired = applicationScheduleDesiredStateRecord(
				request.definition,
				request.instance,
			);
			return sql.begin(async (transaction) => {
				await transaction.unsafe("SELECT pg_catalog.set_config('lock_timeout', '5000ms', true), pg_catalog.set_config('statement_timeout', '15000ms', true)");
				await lockScheduleCapacity(transaction, options);
				await lockScheduleState(
					transaction,
					options,
					request.definition.id,
					request.instance.id,
				);
				const prior = await readScheduleState(
					transaction,
					options,
					request.definition.id,
					request.instance.id,
				);
				assertApplicationScheduleManagementAuthority({
					definitionId: request.definition.id,
					instanceId: request.instance.id,
					authority: request.definition.authority,
					management: request.management,
					prior: prior?.state === 'active' ? prior.management ?? undefined : undefined,
				});
				const priorFencingRevision = parseStoredFencingRevision(prior?.fencing_revision ?? null);
				if (
					fencingRevision !== undefined &&
					priorFencingRevision !== undefined &&
					fencingRevision < priorFencingRevision
				) {
					return convergence(
						request.definition.id,
						request.instance.id,
						prior?.revision ?? request.instance.revision,
						'stale',
						prior?.management ?? request.management,
						priorFencingRevision,
					);
				}
				if (
					prior?.state === 'active' &&
					prior.revision === request.instance.revision &&
					(fencingRevision === undefined || priorFencingRevision === undefined || fencingRevision === priorFencingRevision)
				) {
					if (prior.digest !== digest) {
						throw new Error(
							`Schedule ${request.definition.id}:${request.instance.id} revision ${request.instance.revision} conflicts with different desired state.`,
						);
					}
					if (request.management || (fencingRevision !== undefined && priorFencingRevision === undefined)) {
						await postgresQuery(transaction)`
              UPDATE archimancy_schedule_instances
              SET management = ${request.management ? postgresJson(transaction, jsonValue(request.management)) : prior.management ? postgresJson(transaction, jsonValue(prior.management)) : null}::jsonb,
                  fencing_revision = ${fencingRevision ?? priorFencingRevision ?? null},
                  authority_pause = NULL,
                  projection_state = 'pending',
                  updated_at = now()
              WHERE application_id = ${options.applicationId}
                AND environment_id = ${options.environmentId}
                AND definition_id = ${request.definition.id}
                AND instance_id = ${request.instance.id}
            `;
					}
					return convergence(
						request.definition.id,
						request.instance.id,
						request.instance.revision,
						'unchanged',
						request.management,
						fencingRevision ?? priorFencingRevision,
					);
				}
				const advancedFencing =
					fencingRevision !== undefined &&
					priorFencingRevision !== undefined &&
					fencingRevision > priorFencingRevision;
				if (
					request.definition.configuration !== 'fixed' &&
					!advancedFencing &&
					prior?.state === 'active' &&
					compareRevision(request.instance.revision, prior.revision) < 0
				) {
					throw new Error(
						`Schedule ${request.definition.id}:${request.instance.id} revision ${request.instance.revision} is stale; current revision is ${prior.revision}.`,
					);
				}
				if (request.maximumActiveInstances !== undefined) {
					const maximum = request.maximumActiveInstances;
					if (!Number.isSafeInteger(maximum) || maximum < 1) {
						throw new Error('Schedule maximumActiveInstances must be a positive integer.');
					}
					const [{ count = 0 } = {}] = await postgresQuery<{ readonly count: number }>(transaction)`
            SELECT count(*)::int AS count
            FROM archimancy_schedule_instances
            WHERE application_id = ${options.applicationId}
              AND environment_id = ${options.environmentId}
              AND state = 'active'
          `;
					if (prior?.state !== 'active' && count >= maximum) {
						throw new Error(
							`Schedule instance ceiling ${maximum} is exhausted for this application environment.`,
						);
					}
				}
				await postgresQuery(transaction)`
          INSERT INTO archimancy_schedule_instances (
            application_id, environment_id, definition_id, instance_id,
            revision, fencing_revision, digest, state, desired, management, updated_at
          ) VALUES (
            ${options.applicationId}, ${options.environmentId},
            ${request.definition.id}, ${request.instance.id},
            ${request.instance.revision}, ${fencingRevision ?? null}, ${digest}, 'active',
            ${postgresJson(transaction, jsonValue(desired))}::jsonb,
            ${
							request.management
								? postgresJson(transaction, jsonValue(request.management))
								: null
						}::jsonb,
            now()
          )
          ON CONFLICT (application_id, environment_id, definition_id, instance_id)
          DO UPDATE SET
            revision = EXCLUDED.revision,
            fencing_revision = EXCLUDED.fencing_revision,
            digest = EXCLUDED.digest,
            state = 'active',
            projection_state = 'pending',
            desired = EXCLUDED.desired,
            management = EXCLUDED.management,
            authority_pause = NULL,
            updated_at = now()
        `;
				return convergence(
					request.definition.id,
					request.instance.id,
					request.instance.revision,
					prior?.state === 'active' ? 'updated' : 'created',
					request.management,
					fencingRevision,
				);
			});
		},

		async remove(definitionId, instanceId, management, removeOptions) {
			await ensure();
			const fencingRevision = optionalFencingRevision(removeOptions?.fencingRevision);
			return sql.begin(async (transaction) => {
				await transaction.unsafe("SELECT pg_catalog.set_config('lock_timeout', '5000ms', true), pg_catalog.set_config('statement_timeout', '15000ms', true)");
				await lockScheduleCapacity(transaction, options);
				await lockScheduleState(transaction, options, definitionId, instanceId);
				const prior = await readScheduleState(
					transaction,
					options,
					definitionId,
					instanceId,
				);
				const priorFencingRevision = parseStoredFencingRevision(prior?.fencing_revision ?? null);
				if (
					fencingRevision !== undefined &&
					priorFencingRevision !== undefined &&
					fencingRevision < priorFencingRevision
				) {
					return convergence(
						definitionId,
						instanceId,
						prior?.revision ?? management?.revision ?? 'removed',
						'stale',
						prior?.management ?? management,
						priorFencingRevision,
					);
				}
				const revision = prior?.revision ?? management?.revision ?? 'removed';
				const nextFencingRevision = fencingRevision ?? priorFencingRevision;
				await postgresQuery(transaction)`
          INSERT INTO archimancy_schedule_instances (
            application_id, environment_id, definition_id, instance_id,
            revision, fencing_revision, digest, state, desired, management, updated_at
          ) VALUES (
            ${options.applicationId}, ${options.environmentId},
            ${definitionId}, ${instanceId}, ${revision}, ${nextFencingRevision ?? null},
            ${prior?.digest ?? ''}, 'removed', NULL,
            ${management ? postgresJson(transaction, jsonValue(management)) : null}::jsonb,
            now()
          )
          ON CONFLICT (application_id, environment_id, definition_id, instance_id)
          DO UPDATE SET
            fencing_revision = EXCLUDED.fencing_revision,
            state = 'removed',
            projection_state = 'pending',
            desired = NULL,
            management = EXCLUDED.management,
            authority_pause = NULL,
            updated_at = now()
        `;
				return convergence(
					definitionId,
					instanceId,
					revision,
					prior?.state === 'active' ? 'removed' : 'unchanged',
					management,
					nextFencingRevision,
				);
			});
		},

		async pending() {
			await ensure();
			const rows = await postgresQuery<ScheduleStateRecordRow>(sql)`
        SELECT definition_id, instance_id, revision, fencing_revision, digest, state,
               projection_state, desired, management, updated_at
        FROM archimancy_schedule_instances
        WHERE application_id = ${options.applicationId}
          AND environment_id = ${options.environmentId}
          AND projection_state = 'pending'
        ORDER BY definition_id, instance_id
      `;
			return rows.map(scheduleStateRecord);
		},

		async recoveryCandidates() {
			await ensure();
			const rows = await postgresQuery<ScheduleStateRecordRow>(sql)`
        SELECT definition_id, instance_id, revision, fencing_revision, digest, state,
               projection_state, desired, management, updated_at
        FROM archimancy_schedule_instances
        WHERE application_id = ${options.applicationId}
          AND environment_id = ${options.environmentId}
          AND (state = 'active' OR projection_state = 'pending')
        ORDER BY definition_id, instance_id
      `;
			return rows.map(scheduleStateRecord);
		},

		async markProjected(definitionId, instanceId, revision, state) {
			await ensure();
			const rows = await postgresQuery<{ readonly definition_id: string }>(sql)`
        UPDATE archimancy_schedule_instances
        SET projection_state = 'applied', updated_at = now()
        WHERE application_id = ${options.applicationId}
          AND environment_id = ${options.environmentId}
          AND definition_id = ${definitionId}
          AND instance_id = ${instanceId}
          AND revision = ${revision}
          AND state = ${state}
        RETURNING definition_id
      `;
			if (rows.length !== 1) {
				await postgresQuery(sql)`
          UPDATE archimancy_schedule_instances
          SET projection_state = 'pending', updated_at = now()
          WHERE application_id = ${options.applicationId}
            AND environment_id = ${options.environmentId}
            AND definition_id = ${definitionId}
            AND instance_id = ${instanceId}
        `;
				return false;
			}
			return true;
		},
		async close() {
			if (ownsSql) await sql.end({ timeout: 5 });
		},
	};
}

interface ScheduleStateRow {
	readonly revision: string;
	readonly fencing_revision: string | number | null;
	readonly digest: string;
	readonly state: 'active' | 'removed';
	readonly projection_state: 'pending' | 'applied';
	readonly management: ApplicationScheduleManagementReceipt | null;
}

interface ScheduleStateRecordRow extends ScheduleStateRow {
	readonly definition_id: string;
	readonly instance_id: string;
	readonly desired: Record<string, unknown> | null;
	readonly updated_at: Date | string;
}

function guardedScheduleStateRelationSql(relationName: string, ddl: string): string {
	const trimmed = ddl.trim().replace(/;+$/u, '');
	return `DO $archimancy_sched_state_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = '${relationName}'
  ) THEN
    ${trimmed};
  END IF;
END
$archimancy_sched_state_ddl$`;
}

function guardedScheduleStateAddColumnSql(columnDefinition: string): string {
	const columnName = columnDefinition.trim().split(/\s+/u)[0] ?? '';
	return `DO $archimancy_sched_state_col$
DECLARE
  rel oid;
BEGIN
  SELECT c.oid INTO rel FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relname = 'archimancy_schedule_instances';
  IF rel IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = rel AND attname = '${columnName}' AND NOT attisdropped
  ) THEN
    ALTER TABLE archimancy_schedule_instances ADD COLUMN IF NOT EXISTS ${columnDefinition};
  END IF;
END
$archimancy_sched_state_col$`;
}

/**
 * The schedule state table, as the application's framework migration creates
 * it. The authority itself only checks that the table exists.
 */
export const applicationScheduleStatePostgresSchemaStatements = [
	guardedScheduleStateRelationSql(
		'archimancy_schedule_instances',
		`CREATE TABLE IF NOT EXISTS archimancy_schedule_instances (
  application_id text NOT NULL,
  environment_id text NOT NULL,
  definition_id text NOT NULL,
  instance_id text NOT NULL,
  revision text NOT NULL,
  digest text NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'removed')),
  projection_state text NOT NULL DEFAULT 'pending'
    CHECK (projection_state IN ('pending', 'applied')),
  desired jsonb,
  management jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (application_id, environment_id, definition_id, instance_id)
)`,
	),
	guardedScheduleStateAddColumnSql("projection_state text NOT NULL DEFAULT 'pending'"),
	guardedScheduleStateRelationSql(
		'archimancy_schedule_instances_state',
		`CREATE INDEX IF NOT EXISTS archimancy_schedule_instances_state
ON archimancy_schedule_instances (application_id, environment_id, state)`,
	),
	// Sticky diagnostic of a per-principal instance whose authority was revoked;
	// a reconcile (fresh authority) clears it.
	guardedScheduleStateAddColumnSql('authority_pause jsonb'),
	// Optional monotonic fencing revision for ignoring out-of-order reconciles.
	guardedScheduleStateAddColumnSql('fencing_revision bigint'),
] as const;

async function verifyScheduleStateAuthority(sql: ApplicationPostgresSql): Promise<void> {
	if (!await postgresFrameworkTablesPresent(sql, ['archimancy_schedule_instances'])) {
		throw new Error('SCHEDULE_STATE_SCHEMA_MISSING: archimancy_schedule_instances is not migrated.');
	}
}

async function lockScheduleState(
	sql: PostgresStatementExecutor,
	options: PostgresApplicationScheduleStateAuthorityOptions,
	definitionId: string,
	instanceId: string,
): Promise<void> {
	const [authorityKey, instanceKey] = applicationScheduleStateLockKeysForTest(
		options,
		definitionId,
		instanceId,
	);
	await sql.unsafe('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
		authorityKey,
		instanceKey,
	]);
}

async function lockScheduleCapacity(
	sql: PostgresStatementExecutor,
	options: PostgresApplicationScheduleStateAuthorityOptions,
): Promise<void> {
	await sql.unsafe('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
		JSON.stringify([options.applicationId, options.environmentId]),
		'schedule-capacity',
	]);
}

/** @internal Exported only for deterministic wire-boundary regression tests. */
export function applicationScheduleStateLockKeysForTest(
	options: Pick<
		PostgresApplicationScheduleStateAuthorityOptions,
		'applicationId' | 'environmentId'
	>,
	definitionId: string,
	instanceId: string,
): readonly [authorityKey: string, instanceKey: string] {
	// PostgreSQL text parameters cannot contain NUL. JSON array encoding is both
	// unambiguous and safe for arbitrary non-NUL PostgreSQL text identities.
	return [
		JSON.stringify([options.applicationId, options.environmentId]),
		JSON.stringify([definitionId, instanceId]),
	];
}

async function readScheduleState(
	sql: PostgresStatementExecutor,
	options: PostgresApplicationScheduleStateAuthorityOptions,
	definitionId: string,
	instanceId: string,
): Promise<ScheduleStateRow | undefined> {
	const rows = await postgresQuery<ScheduleStateRow>(sql)`
    SELECT revision, fencing_revision, digest, state, projection_state, management
    FROM archimancy_schedule_instances
    WHERE application_id = ${options.applicationId}
      AND environment_id = ${options.environmentId}
      AND definition_id = ${definitionId}
      AND instance_id = ${instanceId}
    FOR UPDATE
  `;
	return rows[0];
}

function scheduleStateRecord(
	row: ScheduleStateRecordRow,
): ApplicationScheduleStateRecord {
	const fencingRevision = parseStoredFencingRevision(row.fencing_revision);
	return Object.freeze({
		schemaVersion: 'archimancy.scheduleState/v1alpha1',
		definitionId: row.definition_id,
		instanceId: row.instance_id,
		revision: row.revision,
		...(fencingRevision !== undefined ? { fencingRevision } : {}),
		digest: row.digest,
		state: row.state,
		projection: row.projection_state,
		...(row.desired
			? { desired: row.desired as import('@archimancy/core').JsonObject }
			: {}),
		...(row.management ? { management: row.management } : {}),
		updatedAt:
			row.updated_at instanceof Date
				? row.updated_at.toISOString()
				: new Date(row.updated_at).toISOString(),
	});
}

function convergence(
	definitionId: string,
	instanceId: string,
	revision: string,
	state: ApplicationScheduleConvergenceResult['state'],
	management?: ApplicationScheduleManagementReceipt,
	fencingRevision?: number,
): ApplicationScheduleConvergenceResult {
	return {
		definitionId,
		instanceId,
		revision,
		...(fencingRevision !== undefined ? { fencingRevision } : {}),
		state,
		...(management ? { management } : {}),
	};
}

function optionalFencingRevision(value: unknown): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
		throw new Error('archimancy-schedule-fencing-revision-invalid: fencingRevision must be a non-negative safe integer.');
	}
	return value;
}

function parseStoredFencingRevision(value: string | number | null): number | undefined {
	if (value === null || value === undefined) return undefined;
	const parsed = typeof value === 'number' ? value : /^\d+$/u.test(value) ? Number(value) : Number.NaN;
	return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function compareRevision(left: string, right: string): number {
	if (/^\d+$/u.test(left) && /^\d+$/u.test(right)) {
		return BigInt(left) < BigInt(right)
			? -1
			: BigInt(left) > BigInt(right)
				? 1
				: 0;
	}
	return left.localeCompare(right);
}

function jsonValue(value: unknown): postgres.JSONValue {
	return JSON.parse(JSON.stringify(value)) as postgres.JSONValue;
}
