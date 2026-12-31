// typecast-file-boundary: PostgreSQL JSONB rows cross into the versioned Job
// store contract only after the database constraints and row hydrator validate
// their identity, phase, lease, and terminal invariants.
import { postgresFrameworkTablesPresent, withPostgresSharedSchema } from '@archimancy/runtime/postgres-schema';
import { createHash } from 'node:crypto';
import {
  type ApplicationJobClaimRequest,
  ApplicationJobLeaseLostError,
  type ApplicationJobLeaseToken,
  type ApplicationJobPayloadPurgeResult,
  type ApplicationJobStore,
  type ApplicationJobStoreAdmission,
  type ApplicationJobStoreAdmissionResult,
  type ApplicationJobStoredFact,
  type ApplicationJobStoredRun,
  ApplicationJobStoreInvariantError,
  applicationBookkeepingInsertOnceSql,
  applicationJobAdmissionIntent,
  applicationJobLegacyIntentMatches,
  applicationJobLifecycleFact,
  applicationJobRecoveredResultExpiry,
  applicationJobStoreProtocol,
  applicationPublicStreamPostgresEnsureStatement,
  defaultApplicationJobLifecycleFactContracts,
} from '@archimancy/archimancy/job-store';
import {
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
} from '@archimancy/core';
import postgres from 'postgres';
import { leaseApplicationPostgresPool } from './shared-pool.js';
import {
  type ApplicationPostgresSql,
  type ApplicationPostgresTransactionSql,
} from '@archimancy/archimancy/postgres-runtime-contract';
import { createApplicationPostgresSqlFromNative } from './native-sql.js';
import { postgresJson, postgresQuery, type PostgresStatementExecutor, sqlFragment } from './statement.js';

export interface PostgresApplicationJobStoreOptions {
  /** Opens and owns a pool. Give this or `sql`. */
  readonly databaseUrl?: string;
  /**
   * A connected client the caller owns, such as an embedded database shared by
   * every store in one process. The store never ends it.
   */
  readonly sql?: ApplicationPostgresSql;
  readonly applicationId: string;
  readonly deploymentId: string;
  /** Pool size when the store opens its own client from `databaseUrl`. */
  readonly maximumConnections?: number;
}

export interface PostgresApplicationJobStore extends ApplicationJobStore {
  close(): Promise<void>;
}

interface JobRow {
  readonly run_id: string;
  readonly job_id: string;
  readonly admitted_at: Date | string;
  readonly input: object;
  readonly input_digest: string;
  readonly admission: ApplicationJobStoredRun['admission'];
  readonly events: ApplicationJobStoredRun['events'] | null;
  readonly phase: ApplicationJobStoredRun['phase'];
  readonly attempt: number;
  readonly maximum_attempts: number;
  readonly available_at: Date | string;
  readonly deadline: Date | string | null;
  readonly idempotency_scope: string | null;
  readonly intent_key: string | null;
  readonly lease_owner: string | null;
  readonly lease_epoch: number;
  readonly lease_expires_at: Date | string | null;
  readonly provider_dispatch: ApplicationJobStoredRun['providerDispatch'] | null;
  readonly provider_execution: ApplicationJobStoredRun['providerExecution'] | null;
  readonly provider_cleanups: ApplicationJobStoredRun['providerCleanups'] | null;
  readonly progress: ApplicationJobStoredRun['progress'] | null;
  readonly progress_digest: string | null;
  readonly progress_expires_at: Date | string | null;
  readonly cancellation: ApplicationJobStoredRun['cancellation'] | null;
  readonly outcome: ApplicationJobStoredRun['outcome'] | null;
  readonly outcome_digest: string | null;
  readonly terminal_at: Date | string | null;
  readonly result_expires_at: Date | string | null;
}

/** PostgreSQL transactional authority for finite Job admission and attempt leases. */
export function createPostgresApplicationJobStore(
  options: PostgresApplicationJobStoreOptions,
): PostgresApplicationJobStore {
  if (options.sql && options.databaseUrl !== undefined) throw new Error('PostgreSQL Job store takes sql or databaseUrl, not both.');
  const applicationId = nonEmpty(options.applicationId, 'PostgreSQL Job store applicationId');
  const deploymentId = nonEmpty(options.deploymentId, 'PostgreSQL Job store deploymentId');
  positiveInteger(options.maximumConnections ?? 4, 'PostgreSQL Job store maximumConnections');
  const ownsSql = !options.sql;
  const sql: ApplicationPostgresSql = options.sql ?? createApplicationPostgresSqlFromNative(leaseApplicationPostgresPool(
    postgres, nonEmpty(options.databaseUrl ?? '', 'PostgreSQL Job store databaseUrl'),
  ));
  let initialized: Promise<void> | undefined;
  const ensure = () => (initialized ??= withPostgresSharedSchema<ApplicationPostgresTransactionSql>(sql, {}, async transaction => {
    // Share the processor schema lease because jobs initialize public streams too.
    // IF NOT EXISTS alone does not serialize PostgreSQL catalog creation.
    await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      ['archimancy:stream-processor-schema:v1']);
    await ensureJobStore(transaction);
  }));

  const read = async (runId: string, executor: PostgresStatementExecutor = sql): Promise<ApplicationJobStoredRun | undefined> => {
    const rows = await postgresQuery<JobRow>(executor)`
      SELECT ${sqlFragment(jobColumns)}
      FROM archimancy_job_runs
      WHERE application_id = ${applicationId}
        AND deployment_id = ${deploymentId}
        AND run_id = ${runId}
    `;
    return rows[0] ? storedRun(rows[0]) : undefined;
  };

  const terminalOrLeaseLost = async (
    runId: string,
    lease: ApplicationJobLeaseToken,
    executor: PostgresStatementExecutor = sql,
  ): Promise<ApplicationJobStoredRun> => {
    const current = await read(runId, executor);
    if (!current) throw new ApplicationJobStoreInvariantError(`Job run ${runId} does not exist.`);
    if (current.phase === 'terminal') return current;
    throw new ApplicationJobLeaseLostError(runId, lease.owner, lease.epoch);
  };

  return {
    protocol: applicationJobStoreProtocol,
    async admit(admission): Promise<ApplicationJobStoreAdmissionResult> {
      await ensure();
      validateAdmission(admission);
      const intentKey = applicationJobAdmissionIntent(admission);
      return sql.begin(async (transaction) => {
        if (intentKey) {
          await lockIdempotency(transaction, applicationId, deploymentId, `intent:${intentKey}`);
          const matches: ApplicationJobStoredRun[] = [];
          const reserved = await postgresQuery<JobRow>(transaction)`SELECT ${sqlFragment(jobColumns)} FROM archimancy_job_runs
            WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId} AND intent_key = ${intentKey}`;
          matches.push(...reserved.map(storedRun));
          // Old writers must be stopped. No historical candidate is silently
          // pruned: page through every unreserved run for this contract.
          if (matches.length === 0) {
            let after = '';
            while (matches.length < 2) {
              const page = await postgresQuery<JobRow>(transaction)`SELECT ${sqlFragment(jobColumns)} FROM archimancy_job_runs
                WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}
                  AND job_id = ${admission.reference.job} AND intent_key IS NULL AND idempotency_scope IS NOT NULL
                  AND run_id > ${after} ORDER BY run_id LIMIT 500`;
              for (const row of page) {
                const run = storedRun(row);
                if (applicationJobLegacyIntentMatches(admission, run)) matches.push(run);
                if (matches.length >= 2) break;
              }
              if (page.length < 500) break;
              const last = page.at(-1);
              if (!last) break;
              after = last.run_id;
            }
          }
          const existing = matches[0];
          if (existing) {
            if (matches.length > 1 || existing.inputDigest !== digestInput(admission)
              || existing.idempotencyScope !== admission.idempotencyScope) {
              return { status: 'conflict', run: existing };
            }
            await postgresQuery(transaction)`UPDATE archimancy_job_runs SET intent_key = ${intentKey}
              WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId} AND run_id = ${existing.reference.runId}`;
            return { status: 'existing', run: { ...existing, intentKey } };
          }
        }
        if (admission.idempotencyScope) {
          await lockIdempotency(transaction, applicationId, deploymentId, admission.idempotencyScope);
          const existing = await readByIdempotency(transaction, applicationId, deploymentId, admission.idempotencyScope);
          if (existing) {
            return {
              status: existing.inputDigest === digestInput(admission) ? 'existing' : 'conflict',
              run: existing,
            };
          }
        }
        const rows = await postgresQuery<JobRow>(transaction)`
          INSERT INTO archimancy_job_runs (
            application_id, deployment_id, run_id, job_id, admitted_at,
            input, input_digest, admission, events, phase, attempt, maximum_attempts,
            available_at, deadline, idempotency_scope, intent_key
          ) VALUES (
            ${applicationId}, ${deploymentId}, ${admission.reference.runId},
            ${admission.reference.job}, ${admission.reference.admittedAt},
            ${postgresJson(transaction, jsonValue(admission.input))}::jsonb, ${digestInput(admission)},
            ${postgresJson(transaction, jsonValue(admission.admission))}::jsonb,
            ${postgresJson(transaction, jsonValue(admission.events ?? defaultApplicationJobLifecycleFactContracts(admission.reference.job)))}::jsonb,
            'queued', 0,
            ${admission.maximumAttempts}, ${admission.availableAt},
            ${admission.deadline ?? null}, ${admission.idempotencyScope ?? null}, ${intentKey ?? null}
          )
          RETURNING ${sqlFragment(jobColumns)}
        `;
        const row = rows[0];
        if (!row) throw new ApplicationJobStoreInvariantError('PostgreSQL did not return the admitted Job run.');
        return { status: 'admitted', run: storedRun(row) };
      });
    },
    async claim(request) {
      await ensure();
      validateClaim(request);
      return sql.begin(async (transaction) => {
        const rows = request.runId && request.jobs
          ? await postgresQuery<{ readonly run_id: string }>(transaction)`
              SELECT run_id
              FROM archimancy_job_runs
              WHERE application_id = ${applicationId}
                AND deployment_id = ${deploymentId}
                AND run_id = ${request.runId}
                AND job_id = ANY(${[...request.jobs]}::text[])
                AND phase <> 'terminal'
                AND available_at <= ${request.now}
                AND (phase = 'queued' OR lease_expires_at IS NULL OR lease_expires_at <= ${request.now})
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            `
          : request.runId
          ? await postgresQuery<{ readonly run_id: string }>(transaction)`
              SELECT run_id
              FROM archimancy_job_runs
              WHERE application_id = ${applicationId}
                AND deployment_id = ${deploymentId}
                AND run_id = ${request.runId}
                AND phase <> 'terminal'
                AND available_at <= ${request.now}
                AND (phase = 'queued' OR lease_expires_at IS NULL OR lease_expires_at <= ${request.now})
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            `
          : request.jobs
          ? await postgresQuery<{ readonly run_id: string }>(transaction)`
              SELECT run_id
              FROM archimancy_job_runs
              WHERE application_id = ${applicationId}
                AND deployment_id = ${deploymentId}
                AND phase <> 'terminal'
                AND available_at <= ${request.now}
                AND (phase = 'queued' OR lease_expires_at IS NULL OR lease_expires_at <= ${request.now})
                AND job_id = ANY(${[...request.jobs]}::text[])
              ORDER BY admitted_at, run_id
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            `
          : await postgresQuery<{ readonly run_id: string }>(transaction)`
              SELECT run_id
              FROM archimancy_job_runs
              WHERE application_id = ${applicationId}
                AND deployment_id = ${deploymentId}
                AND phase <> 'terminal'
                AND available_at <= ${request.now}
                AND (phase = 'queued' OR lease_expires_at IS NULL OR lease_expires_at <= ${request.now})
              ORDER BY admitted_at, run_id
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            `;
        const candidate = rows[0];
        if (!candidate) return undefined;
        const claimed = await postgresQuery<JobRow>(transaction)`
          UPDATE archimancy_job_runs
          SET phase = 'running',
              attempt = attempt + 1,
              lease_owner = ${request.owner},
              lease_epoch = lease_epoch + 1,
              lease_expires_at = (${request.now}::timestamptz + (${request.leaseSeconds} * interval '1 second')),
              updated_at = now()
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${candidate.run_id}
          RETURNING ${sqlFragment(jobColumns)}
        `;
        const row = claimed[0];
        if (!row) return undefined;
        const run = storedRun(row);
        const started = await postgresQuery<{ readonly present: number }>(transaction)`
          SELECT 1 AS present FROM archimancy_public_stream_events
          WHERE contract_name = ${run.events.started.name}
            AND contract_version = ${run.events.started.version}
            AND partition_key = ${run.reference.runId}
            AND envelope->'authority'->>'applicationId' = ${applicationId}
            AND envelope->'authority'->>'deploymentId' = ${deploymentId}
          LIMIT 1
        `;
        if (!started[0]) {
          await insertJobFact(transaction, applicationId, deploymentId, applicationJobLifecycleFact(run, 'started', {
            run: run.reference,
            attempt: run.attempt,
            startedAt: request.now,
          }, request.now));
        }
        return run;
      });
    },
    async heartbeat(runId, lease, now, leaseSeconds) {
      await ensure();
      positiveInteger(leaseSeconds, 'Job leaseSeconds');
      timestamp(now, 'Job heartbeat time');
      const rows = await postgresQuery<JobRow>(sql)`
        UPDATE archimancy_job_runs
        SET lease_expires_at = (${now}::timestamptz + (${leaseSeconds} * interval '1 second')),
            updated_at = now()
        WHERE application_id = ${applicationId}
          AND deployment_id = ${deploymentId}
          AND run_id = ${runId}
          AND phase <> 'terminal'
          AND lease_owner = ${lease.owner}
          AND lease_epoch = ${lease.epoch}
        RETURNING ${sqlFragment(jobColumns)}
      `;
      return rows[0] ? storedRun(rows[0]) : terminalOrLeaseLost(runId, lease);
    },
    async recordProgress(write) {
      await ensure();
      assertChronology(write.recordedAt, write.expiresAt, 'Job progress expiry');
      return sql.begin(async (transaction) => {
      const rows = await postgresQuery<JobRow>(transaction)`
        UPDATE archimancy_job_runs
        SET progress = jsonb_build_object(
              'run', jsonb_build_object(
                'protocol', 'archimancy.jobRuntime/v1alpha1',
                'job', job_id,
                'runId', run_id,
                'admittedAt', to_char(admitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
              ),
              'sequence', COALESCE((progress->>'sequence')::int, 0) + 1,
              'recordedAt', ${write.recordedAt}::text,
              'value', ${postgresJson(transaction, jsonValue(write.value))}::jsonb
            ),
            progress_digest = ${digestValue(write.value)},
            progress_expires_at = ${write.expiresAt},
            updated_at = now()
        WHERE application_id = ${applicationId}
          AND deployment_id = ${deploymentId}
          AND run_id = ${write.runId}
          AND phase <> 'terminal'
          AND lease_owner = ${write.lease.owner}
          AND lease_epoch = ${write.lease.epoch}
        RETURNING ${sqlFragment(jobColumns)}
      `;
      const row = rows[0];
      if (!row) return terminalOrLeaseLost(write.runId, write.lease, transaction);
      const run = storedRun(row);
      if (!run.progress) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} did not retain its committed progress snapshot.`);
      await insertJobFact(transaction, applicationId, deploymentId, applicationJobLifecycleFact(
        run,
        'progressed',
        run.progress,
        write.recordedAt,
      ));
      return run;
      });
    },
    async retry(write) {
      await ensure();
      timestamp(write.availableAt, 'Job retry availability');
      const rows = await postgresQuery<JobRow>(sql)`
        UPDATE archimancy_job_runs
        SET phase = 'queued', available_at = ${write.availableAt},
            lease_owner = NULL, lease_expires_at = NULL,
            provider_dispatch = NULL, provider_execution = NULL, updated_at = now()
        WHERE application_id = ${applicationId}
          AND deployment_id = ${deploymentId}
          AND run_id = ${write.runId}
          AND phase <> 'terminal'
          AND attempt < maximum_attempts
          AND lease_owner = ${write.lease.owner}
          AND lease_epoch = ${write.lease.epoch}
        RETURNING ${sqlFragment(jobColumns)}
      `;
      return rows[0] ? storedRun(rows[0]) : terminalOrLeaseLost(write.runId, write.lease);
    },
    async terminalize(write) {
      await ensure();
      assertChronology(write.terminalAt, write.resultExpiresAt, 'Job result expiry');
      return sql.begin(async (transaction) => {
      const rows = await postgresQuery<JobRow>(transaction)`
        UPDATE archimancy_job_runs
        SET phase = 'terminal', outcome = ${postgresJson(transaction, jsonValue(write.outcome))}::jsonb,
            outcome_digest = ${digestValue(write.outcome)}, terminal_at = ${write.terminalAt},
            result_expires_at = ${write.resultExpiresAt}, lease_owner = NULL,
            lease_expires_at = NULL, updated_at = now()
        WHERE application_id = ${applicationId}
          AND deployment_id = ${deploymentId}
          AND run_id = ${write.runId}
          AND phase <> 'terminal'
          AND lease_owner = ${write.lease.owner}
          AND lease_epoch = ${write.lease.epoch}
        RETURNING ${sqlFragment(jobColumns)}
      `;
      const row = rows[0];
      if (!row) return terminalOrLeaseLost(write.runId, write.lease, transaction);
      const run = storedRun(row);
      await insertJobFact(transaction, applicationId, deploymentId, terminalJobFact(run, write.outcome, write.terminalAt));
      return run;
      });
    },
    async cancel(write) {
      await ensure();
      assertChronology(write.requestedAt, write.resultExpiresAt, 'Cancelled Job result expiry');
      return sql.begin(async (transaction) => {
        const currentRows = await postgresQuery<JobRow>(transaction)`
          SELECT ${sqlFragment(jobColumns)}
          FROM archimancy_job_runs
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
          FOR UPDATE
        `;
        const currentRow = currentRows[0];
        if (!currentRow) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} does not exist.`);
        const current = storedRun(currentRow);
        if (current.phase === 'terminal') return current;
        const cancellation = current.cancellation ?? {
          run: current.reference,
          requestedAt: write.requestedAt,
          ...(write.reason?.trim() ? { reason: write.reason.trim() } : {}),
        };
        const queuedOutcome = current.phase === 'queued'
          && !write.awaitProviderConvergence
          && !current.providerDispatch
          && !current.providerExecution
          ? { status: 'cancelled' as const, ...(cancellation.reason ? { reason: cancellation.reason } : {}) }
          : undefined;
        const rows = await postgresQuery<JobRow>(transaction)`
          UPDATE archimancy_job_runs
          SET cancellation = ${postgresJson(transaction, jsonValue(cancellation))}::jsonb,
              phase = ${queuedOutcome ? 'terminal' : current.phase},
              outcome = ${queuedOutcome ? postgresJson(transaction, jsonValue(queuedOutcome)) : current.outcome ? postgresJson(transaction, jsonValue(current.outcome)) : null}::jsonb,
              outcome_digest = ${queuedOutcome ? digestValue(queuedOutcome) : current.outcomeDigest ?? null},
              terminal_at = ${queuedOutcome ? write.requestedAt : current.terminalAt ?? null},
              result_expires_at = ${current.resultExpiresAt ?? write.resultExpiresAt},
              lease_owner = ${queuedOutcome ? null : current.lease?.owner ?? null},
              lease_expires_at = ${queuedOutcome ? null : current.lease?.expiresAt ?? null},
              updated_at = now()
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
          RETURNING ${sqlFragment(jobColumns)}
        `;
        const row = rows[0];
        if (!row) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} disappeared during cancellation.`);
        const run = storedRun(row);
        if (queuedOutcome) {
          await insertJobFact(transaction, applicationId, deploymentId, terminalJobFact(run, queuedOutcome, write.requestedAt));
        }
        return run;
      });
    },
    async beginProviderDispatch(write) {
      await ensure();
      validateProviderDispatch(write);
      return sql.begin(async (transaction) => {
        const currentRows = await postgresQuery<JobRow>(transaction)`
          SELECT ${sqlFragment(jobColumns)}
          FROM archimancy_job_runs
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
          FOR UPDATE
        `;
        const row = currentRows[0];
        if (!row) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} does not exist.`);
        const current = storedRun(row);
        if (current.phase === 'terminal') return current;
        const activeDispatch = current.providerDispatch
          && Date.parse(current.providerDispatch.expiresAt) > Date.parse(write.startedAt)
          ? current.providerDispatch
          : undefined;
        const dispatch = {
          provider: write.provider.trim(),
          attempt: write.attempt,
          owner: write.owner.trim(),
          epoch: (current.providerDispatch?.epoch ?? 0) + 1,
          startedAt: write.startedAt,
          expiresAt: new Date(Date.parse(write.startedAt) + write.leaseSeconds * 1_000).toISOString(),
        };
        const expectedAttempt = current.phase === 'queued' ? current.attempt + 1 : Math.max(1, current.attempt);
        if (dispatch.attempt !== expectedAttempt) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} expected provider dispatch attempt ${expectedAttempt}, received ${dispatch.attempt}.`,
          );
        }
        if (current.providerExecution) {
          if (current.providerExecution.provider !== dispatch.provider
            || current.providerExecution.attempt !== dispatch.attempt) {
            throw new ApplicationJobStoreInvariantError(
              `Job run ${write.runId} already belongs to provider execution ${current.providerExecution.provider}/${current.providerExecution.attempt}.`,
            );
          }
          return current;
        }
        if (current.providerCleanups?.length) return current;
        if (current.cancellation && !current.providerDispatch) return current;
        if (activeDispatch
          && (activeDispatch.provider !== dispatch.provider
            || activeDispatch.attempt !== dispatch.attempt)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} has conflicting provider dispatch intent for attempt ${dispatch.attempt}.`,
          );
        }
        if (activeDispatch) return current;
        const updated = await postgresQuery<JobRow>(transaction)`
          UPDATE archimancy_job_runs
          SET provider_dispatch = ${postgresJson(transaction, jsonValue(dispatch))}::jsonb, updated_at = now()
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
            AND phase <> 'terminal'
          RETURNING ${sqlFragment(jobColumns)}
        `;
        return updated[0] ? storedRun(updated[0]) : current;
      });
    },
    async recordProviderExecution(write) {
      await ensure();
      validateProviderExecution(write);
      return sql.begin(async (transaction) => {
        const currentRows = await postgresQuery<JobRow>(transaction)`
          SELECT ${sqlFragment(jobColumns)}
          FROM archimancy_job_runs
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
          FOR UPDATE
        `;
        const row = currentRows[0];
        if (!row) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} does not exist.`);
        const current = storedRun(row);
        if (current.phase === 'terminal') return current;
        const execution = {
          provider: write.provider.trim(),
          identity: write.identity.trim(),
          attempt: write.attempt,
          dispatchedAt: write.dispatchedAt,
        };
        const expectedAttempt = current.phase === 'queued' ? current.attempt + 1 : Math.max(1, current.attempt);
        if (execution.attempt !== expectedAttempt) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} expected provider execution attempt ${expectedAttempt}, received ${execution.attempt}.`,
          );
        }
        if (current.providerExecution
          && (current.providerExecution.provider !== execution.provider
            || current.providerExecution.identity !== execution.identity
            || current.providerExecution.attempt !== execution.attempt)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} has conflicting provider execution identity for attempt ${execution.attempt}.`,
          );
        }
        if (current.providerDispatch
          && (current.providerDispatch.provider !== execution.provider
            || current.providerDispatch.attempt !== execution.attempt)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} provider execution does not match its durable dispatch intent.`,
          );
        }
        if (current.providerDispatch && (!write.dispatch
          || current.providerDispatch.owner !== write.dispatch.owner
          || current.providerDispatch.epoch !== write.dispatch.epoch)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} rejected a stale provider dispatch completion.`,
          );
        }
        if (current.providerCleanups?.some((cleanup) => cleanup.provider === execution.provider
          && cleanup.identity === execution.identity)) {
          throw new ApplicationJobStoreInvariantError(
            `Job run ${write.runId} cannot adopt provider execution ${execution.provider}/${execution.identity} while that physical identity remains under cleanup custody.`,
          );
        }
        const updated = await postgresQuery<JobRow>(transaction)`
          UPDATE archimancy_job_runs
          SET provider_dispatch = NULL,
              provider_execution = ${postgresJson(transaction, jsonValue(execution))}::jsonb, updated_at = now()
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
            AND phase <> 'terminal'
          RETURNING ${sqlFragment(jobColumns)}
        `;
        return updated[0] ? storedRun(updated[0]) : current;
      });
    },
    async recordProviderCleanup(write) {
      await ensure();
      validateProviderExecution(write);
      return sql.begin(async (transaction) => {
        const rows = await postgresQuery<JobRow>(transaction)`
          SELECT ${sqlFragment(jobColumns)} FROM archimancy_job_runs
          WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId} FOR UPDATE
        `;
        const row = rows[0];
        if (!row) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} does not exist.`);
        const current = storedRun(row);
        const cleanup = {
          provider: write.provider.trim(), identity: write.identity.trim(),
          attempt: write.attempt, dispatchedAt: write.dispatchedAt,
        };
        if (current.providerExecution?.provider === cleanup.provider
          && current.providerExecution.identity === cleanup.identity) return current;
        if (current.providerCleanups?.some((candidate) => candidate.provider === cleanup.provider
          && candidate.identity === cleanup.identity)) return current;
        const cleanups = [...(current.providerCleanups ?? []), cleanup];
        const updated = await postgresQuery<JobRow>(transaction)`
          UPDATE archimancy_job_runs
          SET provider_cleanups = ${postgresJson(transaction, jsonValue(cleanups))}::jsonb, updated_at = now()
          WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
          RETURNING ${sqlFragment(jobColumns)}
        `;
        return updated[0] ? storedRun(updated[0]) : current;
      });
    },
    async completeProviderCleanup(write) {
      await ensure();
      const provider = nonEmpty(write.provider, 'Job provider cleanup provider');
      const identity = nonEmpty(write.identity, 'Job provider cleanup identity');
      return sql.begin(async (transaction) => {
        const rows = await postgresQuery<JobRow>(transaction)`
          SELECT ${sqlFragment(jobColumns)} FROM archimancy_job_runs
          WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId} FOR UPDATE
        `;
        const row = rows[0];
        if (!row) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} does not exist.`);
        const current = storedRun(row);
        const cleanups = (current.providerCleanups ?? []).filter((candidate) =>
          candidate.provider !== provider || candidate.identity !== identity);
        const updated = await postgresQuery<JobRow>(transaction)`
          UPDATE archimancy_job_runs
          SET provider_cleanups = ${cleanups.length > 0
            ? postgresJson(transaction, jsonValue(cleanups))
            : null}::jsonb, updated_at = now()
          WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
          RETURNING ${sqlFragment(jobColumns)}
        `;
        return updated[0] ? storedRun(updated[0]) : current;
      });
    },
    async recoveryCandidates(query) {
      await ensure();
      timestamp(query.now, 'Job recovery query time');
      positiveInteger(query.limit, 'Job recovery query limit');
      if (query.after) timestamp(query.after.admittedAt, 'Job recovery cursor admission time');
      const rows = query.after
        ? await postgresQuery<JobRow>(sql)`
            SELECT ${sqlFragment(jobColumns)}
            FROM archimancy_job_runs
            WHERE application_id = ${applicationId}
              AND deployment_id = ${deploymentId}
              AND ((provider_cleanups IS NOT NULL AND jsonb_array_length(provider_cleanups) > 0)
                OR (phase <> 'terminal' AND (cancellation IS NOT NULL
                  OR (phase = 'queued' AND available_at <= ${query.now})
                  OR (phase = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ${query.now}))))
              AND (admitted_at, run_id) > (${query.after.admittedAt}::timestamptz, ${query.after.runId})
            ORDER BY admitted_at, run_id
            LIMIT ${query.limit}
          `
        : await postgresQuery<JobRow>(sql)`
            SELECT ${sqlFragment(jobColumns)}
            FROM archimancy_job_runs
            WHERE application_id = ${applicationId}
              AND deployment_id = ${deploymentId}
              AND ((provider_cleanups IS NOT NULL AND jsonb_array_length(provider_cleanups) > 0)
                OR (phase <> 'terminal' AND (cancellation IS NOT NULL
                  OR (phase = 'queued' AND available_at <= ${query.now})
                  OR (phase = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ${query.now}))))
            ORDER BY admitted_at, run_id
            LIMIT ${query.limit}
          `;
      return rows.map(storedRun);
    },
    async recoverCancellation(write) {
      await ensure();
      const recoveredAt = timestamp(write.recoveredAt, 'Job cancellation recovery time');
      return sql.begin(async (transaction) => {
        const rows = await postgresQuery<JobRow>(transaction)`
          SELECT ${sqlFragment(jobColumns)}
          FROM archimancy_job_runs
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
          FOR UPDATE
        `;
        const row = rows[0];
        if (!row) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} does not exist.`);
        const current = storedRun(row);
        if (current.phase === 'terminal') return current;
        if (!current.cancellation) {
          throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} has no durable cancellation request to recover.`);
        }
        if (current.lease && Date.parse(current.lease.expiresAt) > recoveredAt) return current;
        if (current.providerDispatch) return current;
        if (!current.resultExpiresAt) {
          throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} has no cancellation result-retention boundary.`);
        }
        const outcome = {
          status: 'cancelled' as const,
          ...(current.cancellation.reason ? { reason: current.cancellation.reason } : {}),
        };
        const resultExpiresAt = applicationJobRecoveredResultExpiry(current, write.recoveredAt);
        const updated = await postgresQuery<JobRow>(transaction)`
          UPDATE archimancy_job_runs
          SET phase = 'terminal', outcome = ${postgresJson(transaction, jsonValue(outcome))}::jsonb,
              outcome_digest = ${digestValue(outcome)}, terminal_at = ${write.recoveredAt},
              result_expires_at = ${resultExpiresAt}, lease_owner = NULL,
              lease_expires_at = NULL, updated_at = now()
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
            AND phase <> 'terminal'
          RETURNING ${sqlFragment(jobColumns)}
        `;
        const recoveredRow = updated[0];
        if (!recoveredRow) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} disappeared during cancellation recovery.`);
        const recovered = storedRun(recoveredRow);
        await insertJobFact(transaction, applicationId, deploymentId, terminalJobFact(recovered, outcome, write.recoveredAt));
        return recovered;
      });
    },
    async recoverAttempt(write) {
      await ensure();
      const recoveredAt = timestamp(write.recoveredAt, 'Job attempt recovery time');
      assertChronology(write.recoveredAt, write.resultExpiresAt, 'Job recovery result expiry');
      return sql.begin(async (transaction) => {
        const rows = await postgresQuery<JobRow>(transaction)`
          SELECT ${sqlFragment(jobColumns)}
          FROM archimancy_job_runs
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
          FOR UPDATE
        `;
        const row = rows[0];
        if (!row) throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} does not exist.`);
        const current = storedRun(row);
        if (current.phase === 'terminal') return current;
        if (current.cancellation) {
          throw new ApplicationJobStoreInvariantError(`Job run ${write.runId} must recover its cancellation before its attempt.`);
        }
        const queuedProviderAttempt = current.phase === 'queued' && current.providerExecution
          && current.providerExecution.attempt === current.attempt + 1
          ? current.providerExecution.attempt
          : undefined;
        if (current.phase === 'queued' && queuedProviderAttempt === undefined) return current;
        if (current.phase === 'running'
          && (!current.lease || Date.parse(current.lease.expiresAt) > recoveredAt)) return current;
        const consumedAttempt = queuedProviderAttempt ?? current.attempt;
        if (consumedAttempt < current.maximumAttempts) {
          if (current.phase === 'queued') {
            const requeued = await postgresQuery<JobRow>(transaction)`
              UPDATE archimancy_job_runs
              SET attempt = ${consumedAttempt}, available_at = ${write.recoveredAt},
                  provider_dispatch = NULL, provider_execution = NULL, updated_at = now()
              WHERE application_id = ${applicationId}
                AND deployment_id = ${deploymentId}
                AND run_id = ${write.runId}
                AND phase = 'queued'
                AND provider_execution->>'identity' = ${current.providerExecution?.identity ?? ''}
              RETURNING ${sqlFragment(jobColumns)}
            `;
            return requeued[0] ? storedRun(requeued[0]) : current;
          }
          const requeued = await postgresQuery<JobRow>(transaction)`
            UPDATE archimancy_job_runs
            SET phase = 'queued', available_at = ${write.recoveredAt},
                lease_owner = NULL, lease_expires_at = NULL,
                provider_dispatch = NULL, provider_execution = NULL, updated_at = now()
            WHERE application_id = ${applicationId}
              AND deployment_id = ${deploymentId}
              AND run_id = ${write.runId}
              AND phase = 'running'
              AND lease_epoch = ${current.lease?.epoch ?? 0}
              AND lease_expires_at <= ${write.recoveredAt}
            RETURNING ${sqlFragment(jobColumns)}
          `;
          return requeued[0] ? storedRun(requeued[0]) : current;
        }
        const outcome = {
          status: 'failed' as const,
          failure: {
            kind: 'execution' as const,
            code: 'JOB_EXECUTION_LOST',
            message: 'The provider workload terminated before the Job attempt committed a durable result.',
            retryable: false,
          },
        };
        const terminal = current.phase === 'queued'
          ? await postgresQuery<JobRow>(transaction)`
          UPDATE archimancy_job_runs
          SET attempt = ${consumedAttempt}, phase = 'terminal',
              outcome = ${postgresJson(transaction, jsonValue(outcome))}::jsonb,
              outcome_digest = ${digestValue(outcome)}, terminal_at = ${write.recoveredAt},
              result_expires_at = ${write.resultExpiresAt}, lease_owner = NULL,
              lease_expires_at = NULL, updated_at = now()
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
            AND phase = 'queued'
            AND provider_execution->>'identity' = ${current.providerExecution?.identity ?? ''}
          RETURNING ${sqlFragment(jobColumns)}
        `
          : await postgresQuery<JobRow>(transaction)`
          UPDATE archimancy_job_runs
          SET phase = 'terminal', outcome = ${postgresJson(transaction, jsonValue(outcome))}::jsonb,
              outcome_digest = ${digestValue(outcome)}, terminal_at = ${write.recoveredAt},
              result_expires_at = ${write.resultExpiresAt}, lease_owner = NULL,
              lease_expires_at = NULL, updated_at = now()
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND run_id = ${write.runId}
            AND phase = 'running'
            AND lease_epoch = ${current.lease?.epoch ?? 0}
            AND lease_expires_at <= ${write.recoveredAt}
          RETURNING ${sqlFragment(jobColumns)}
        `;
        const terminalRow = terminal[0];
        if (!terminalRow) return current;
        const recovered = storedRun(terminalRow);
        await insertJobFact(transaction, applicationId, deploymentId, terminalJobFact(recovered, outcome, write.recoveredAt));
        return recovered;
      });
    },
    async read(runId) {
      await ensure();
      return read(runId);
    },
    async purge({ now }): Promise<ApplicationJobPayloadPurgeResult> {
      await ensure();
      return sql.begin(async (transaction) => {
        const outcomes = await postgresQuery<{ readonly run_id: string }>(transaction)`
          UPDATE archimancy_job_runs
          SET outcome = NULL, updated_at = now()
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND outcome IS NOT NULL
            AND result_expires_at <= ${now}
          RETURNING run_id
        `;
        const progress = await postgresQuery<{ readonly run_id: string }>(transaction)`
          UPDATE archimancy_job_runs
          SET progress = NULL, updated_at = now()
          WHERE application_id = ${applicationId}
            AND deployment_id = ${deploymentId}
            AND progress IS NOT NULL
            AND progress_expires_at <= ${now}
          RETURNING run_id
        `;
        return { outcomes: outcomes.length, progress: progress.length };
      });
    },
    async close() {
      if (ownsSql) await sql.end({ timeout: 5 });
    },
  };
}

const jobColumns = `
  run_id, job_id, admitted_at, input, input_digest, admission, events, phase,
  attempt, maximum_attempts, available_at, deadline, idempotency_scope, intent_key,
  lease_owner, lease_epoch, lease_expires_at, progress, progress_digest,
  provider_dispatch, provider_execution, provider_cleanups,
  progress_expires_at, cancellation, outcome, outcome_digest, terminal_at,
  result_expires_at
`;

const requiredJobRunColumns: readonly string[] = Object.freeze([
  'events',
  'intent_key',
  'provider_dispatch',
  'provider_execution',
  'provider_cleanups',
]);

const requiredJobRunIndexes: readonly string[] = Object.freeze([
  'archimancy_job_runs_intent',
  'archimancy_job_runs_legacy_intent',
  'archimancy_job_runs_claim',
]);

const upgradeJobRunsColumnsSql = `DO $archimancy_job_runs_cols$
DECLARE
  rel oid := pg_catalog.to_regclass('archimancy_job_runs');
BEGIN
  IF rel IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'events' AND NOT attisdropped) THEN
      ALTER TABLE archimancy_job_runs ADD COLUMN IF NOT EXISTS events jsonb;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'intent_key' AND NOT attisdropped) THEN
      ALTER TABLE archimancy_job_runs ADD COLUMN IF NOT EXISTS intent_key text;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'provider_dispatch' AND NOT attisdropped) THEN
      ALTER TABLE archimancy_job_runs ADD COLUMN IF NOT EXISTS provider_dispatch jsonb;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'provider_execution' AND NOT attisdropped) THEN
      ALTER TABLE archimancy_job_runs ADD COLUMN IF NOT EXISTS provider_execution jsonb;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = rel AND attname = 'provider_cleanups' AND NOT attisdropped) THEN
      ALTER TABLE archimancy_job_runs ADD COLUMN IF NOT EXISTS provider_cleanups jsonb;
    END IF;
  END IF;
END
$archimancy_job_runs_cols$`;

/**
 * The durable finite Job store table and its indexes, as the application's
 * framework migration creates them. A job workload's own least-privilege login
 * role needs no CREATE privilege when these tables are already migrated.
 */
export const applicationJobStorePostgresSchemaStatements: readonly string[] = Object.freeze([
  `CREATE TABLE IF NOT EXISTS archimancy_job_runs (
    application_id text NOT NULL,
    deployment_id text NOT NULL,
    run_id text NOT NULL,
    job_id text NOT NULL,
    admitted_at timestamptz NOT NULL,
    input jsonb NOT NULL,
    input_digest text NOT NULL,
    admission jsonb NOT NULL,
    events jsonb,
    intent_key text,
    phase text NOT NULL CHECK (phase IN ('queued', 'running', 'terminal')),
    attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    maximum_attempts integer NOT NULL CHECK (maximum_attempts >= 1),
    available_at timestamptz NOT NULL,
    deadline timestamptz,
    idempotency_scope text,
    lease_owner text,
    lease_epoch integer NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
    lease_expires_at timestamptz,
    provider_dispatch jsonb,
    provider_execution jsonb,
    provider_cleanups jsonb,
    progress jsonb,
    progress_digest text,
    progress_expires_at timestamptz,
    cancellation jsonb,
    outcome jsonb,
    outcome_digest text,
    terminal_at timestamptz,
    result_expires_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (application_id, deployment_id, run_id),
    UNIQUE (application_id, deployment_id, idempotency_scope),
    CHECK ((phase = 'terminal') = (terminal_at IS NOT NULL)),
    CHECK (phase = 'terminal' OR outcome IS NULL)
  )`,
  upgradeJobRunsColumnsSql,
  `CREATE UNIQUE INDEX IF NOT EXISTS archimancy_job_runs_intent
    ON archimancy_job_runs (application_id, deployment_id, intent_key) WHERE intent_key IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS archimancy_job_runs_legacy_intent
    ON archimancy_job_runs (application_id, deployment_id, job_id, run_id)
    WHERE intent_key IS NULL AND idempotency_scope IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS archimancy_job_runs_claim
    ON archimancy_job_runs (application_id, deployment_id, phase, available_at, lease_expires_at, admitted_at)`,
]);

const migratedJobStoreTables: readonly string[] = Object.freeze([
  'archimancy_job_runs',
  'archimancy_public_stream_events',
]);

async function jobStoreSchemaReady(sql: PostgresStatementExecutor): Promise<boolean> {
  if (!await postgresFrameworkTablesPresent(sql, migratedJobStoreTables)) return false;
  if (!await postgresFrameworkTablesPresent(sql, requiredJobRunIndexes)) return false;
  const rows = await sql.unsafe(
    `SELECT count(DISTINCT attname)::integer AS present
     FROM pg_catalog.pg_attribute
     WHERE attrelid = pg_catalog.to_regclass('archimancy_job_runs')
       AND attname = ANY($1::text[])
       AND NOT attisdropped`,
    [[...requiredJobRunColumns]],
  );
  const row = rows[0];
  return typeof row === 'object' && row !== null && Number(Reflect.get(row, 'present')) === requiredJobRunColumns.length;
}

async function ensureJobStore(sql: PostgresStatementExecutor): Promise<void> {
  // Migrated databases already own the Job store (all upgraded columns and
  // indexes) and public stream tables, so least-privilege workload roles skip
  // all DDL at startup while legacy pre-upgrade tables still run ALTER upgrades.
  if (await jobStoreSchemaReady(sql)) return;
  await postgresQuery(sql)`
    CREATE TABLE IF NOT EXISTS archimancy_job_runs (
      application_id text NOT NULL,
      deployment_id text NOT NULL,
      run_id text NOT NULL,
      job_id text NOT NULL,
      admitted_at timestamptz NOT NULL,
      input jsonb NOT NULL,
      input_digest text NOT NULL,
      admission jsonb NOT NULL,
      events jsonb,
      intent_key text,
      phase text NOT NULL CHECK (phase IN ('queued', 'running', 'terminal')),
      attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
      maximum_attempts integer NOT NULL CHECK (maximum_attempts >= 1),
      available_at timestamptz NOT NULL,
      deadline timestamptz,
      idempotency_scope text,
      lease_owner text,
      lease_epoch integer NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),
      lease_expires_at timestamptz,
      provider_dispatch jsonb,
      provider_execution jsonb,
      provider_cleanups jsonb,
      progress jsonb,
      progress_digest text,
      progress_expires_at timestamptz,
      cancellation jsonb,
      outcome jsonb,
      outcome_digest text,
      terminal_at timestamptz,
      result_expires_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (application_id, deployment_id, run_id),
      UNIQUE (application_id, deployment_id, idempotency_scope),
      CHECK ((phase = 'terminal') = (terminal_at IS NOT NULL)),
      CHECK (phase = 'terminal' OR outcome IS NULL)
    )
  `;
  await sql.unsafe(upgradeJobRunsColumnsSql);
  await sql.unsafe(`DO $archimancy_job_runs_idx$
BEGIN
  IF pg_catalog.to_regclass('archimancy_job_runs_intent') IS NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS archimancy_job_runs_intent
      ON archimancy_job_runs (application_id, deployment_id, intent_key) WHERE intent_key IS NOT NULL;
  END IF;
  IF pg_catalog.to_regclass('archimancy_job_runs_legacy_intent') IS NULL THEN
    CREATE INDEX IF NOT EXISTS archimancy_job_runs_legacy_intent
      ON archimancy_job_runs (application_id, deployment_id, job_id, run_id)
      WHERE intent_key IS NULL AND idempotency_scope IS NOT NULL;
  END IF;
  IF pg_catalog.to_regclass('archimancy_job_runs_claim') IS NULL THEN
    CREATE INDEX IF NOT EXISTS archimancy_job_runs_claim
      ON archimancy_job_runs (application_id, deployment_id, phase, available_at, lease_expires_at, admitted_at);
  END IF;
END
$archimancy_job_runs_idx$`);
  await ensurePublicStreamStore(sql);
}

async function ensurePublicStreamStore(sql: PostgresStatementExecutor): Promise<void> {
  await sql.unsafe(applicationPublicStreamPostgresEnsureStatement);
}

async function insertJobFact(
  transaction: ApplicationPostgresTransactionSql,
  applicationId: string,
  deploymentId: string,
  fact: ApplicationJobStoredFact,
): Promise<void> {
  const id = scopedJobFactId(applicationId, deploymentId, fact.id);
  const envelope = {
    ...fact.envelope,
    id,
    authority: { applicationId, deploymentId },
  };
  if (fact.kind === 'progressed') {
    await postgresQuery(transaction)`
      DELETE FROM archimancy_public_stream_events
      WHERE contract_name = ${fact.contract.name}
        AND contract_version = ${fact.contract.version}
        AND partition_key = ${fact.partitionKey}
        AND envelope->'authority'->>'applicationId' = ${applicationId}
        AND envelope->'authority'->>'deploymentId' = ${deploymentId}
    `;
  }
  // The public stream is partitioned by time, so the event id is held unique
  // by a transaction lock on it rather than by an index.
  await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`public-stream-event:${id}`]);
  const rows = await transaction.unsafe(
    applicationBookkeepingInsertOnceSql('archimancy_public_stream_events', 'id', {
      id: '$1::text', contract_name: '$2::text', contract_version: '$3::text', partition_key: '$4::text',
      envelope: '$5::jsonb', payload: '$6::jsonb', context_digest: '$7::text', recorded_at: '$8::timestamptz',
    }, { envelopePayload: 'separate' }),
    [id, fact.contract.name, fact.contract.version, fact.partitionKey, postgresJson(transaction, jsonValue(envelope)), postgresJson(transaction, jsonValue(fact.payload)), fact.contextDigest, fact.recordedAt],
  );
  if (!rows[0]) {
    throw new ApplicationJobStoreInvariantError(
      `Job lifecycle fact ${id} conflicts with a previously committed event.`,
    );
  }
}

function scopedJobFactId(
  applicationId: string,
  deploymentId: string,
  factId: string,
): string {
  return `job-fact:${createHash('sha256')
    .update(canonicalJsonV1String(
      { applicationId, deploymentId, factId },
      canonicalJsonCompatibleV1Policy,
    ))
    .digest('hex')}`;
}

function terminalJobFact(
  run: ApplicationJobStoredRun,
  outcome: NonNullable<ApplicationJobStoredRun['outcome']>,
  completedAt: string,
): ApplicationJobStoredFact {
  const payload = outcome.status === 'succeeded'
    ? { run: run.reference, completedAt, output: outcome.output }
    : outcome.status === 'failed'
      ? { run: run.reference, completedAt, failure: outcome.failure }
      : outcome.status === 'cancelled'
        ? { run: run.reference, completedAt, ...(outcome.reason ? { reason: outcome.reason } : {}) }
        : { run: run.reference, completedAt, deadline: outcome.deadline };
  return applicationJobLifecycleFact(run, outcome.status, payload, completedAt);
}

async function lockIdempotency(
  sql: ApplicationPostgresTransactionSql,
  applicationId: string,
  deploymentId: string,
  scope: string,
): Promise<void> {
  await sql.unsafe('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
    JSON.stringify([applicationId, deploymentId]),
    scope,
  ]);
}

async function readByIdempotency(
  sql: ApplicationPostgresTransactionSql,
  applicationId: string,
  deploymentId: string,
  scope: string,
): Promise<ApplicationJobStoredRun | undefined> {
  const rows = await postgresQuery<JobRow>(sql)`
    SELECT ${sqlFragment(jobColumns)}
    FROM archimancy_job_runs
    WHERE application_id = ${applicationId}
      AND deployment_id = ${deploymentId}
      AND idempotency_scope = ${scope}
    FOR UPDATE
  `;
  return rows[0] ? storedRun(rows[0]) : undefined;
}

function storedRun(row: JobRow): ApplicationJobStoredRun {
  const reference: ApplicationJobStoredRun['reference'] = {
    protocol: 'archimancy.jobRuntime/v1alpha1',
    job: row.job_id,
    runId: row.run_id,
    admittedAt: iso(row.admitted_at),
  };
  return {
    reference,
    input: row.input,
    inputDigest: row.input_digest,
    admission: row.admission,
    events: row.events ?? defaultApplicationJobLifecycleFactContracts(row.job_id),
    phase: row.phase,
    attempt: Number(row.attempt),
    maximumAttempts: Number(row.maximum_attempts),
    admittedAt: reference.admittedAt,
    availableAt: iso(row.available_at),
    ...(row.deadline ? { deadline: iso(row.deadline) } : {}),
    ...(row.idempotency_scope ? { idempotencyScope: row.idempotency_scope } : {}),
    ...(row.intent_key ? { intentKey: row.intent_key } : {}),
    ...(row.lease_owner && row.lease_expires_at ? {
      lease: { owner: row.lease_owner, epoch: Number(row.lease_epoch), expiresAt: iso(row.lease_expires_at) },
    } : {}),
    ...(row.provider_dispatch ? { providerDispatch: row.provider_dispatch } : {}),
    ...(row.provider_execution ? { providerExecution: row.provider_execution } : {}),
    ...(row.provider_cleanups?.length ? { providerCleanups: row.provider_cleanups } : {}),
    ...(row.progress ? { progress: row.progress } : {}),
    ...(row.progress_digest ? { progressDigest: row.progress_digest } : {}),
    ...(row.progress_expires_at ? { progressExpiresAt: iso(row.progress_expires_at) } : {}),
    ...(row.cancellation ? { cancellation: row.cancellation } : {}),
    ...(row.outcome ? { outcome: row.outcome } : {}),
    ...(row.outcome_digest ? { outcomeDigest: row.outcome_digest } : {}),
    ...(row.terminal_at ? { terminalAt: iso(row.terminal_at) } : {}),
    ...(row.result_expires_at ? { resultExpiresAt: iso(row.result_expires_at) } : {}),
  };
}

function digestInput(admission: ApplicationJobStoreAdmission): string {
  return digestValue(admission.input);
}

function digestValue(value: unknown): string {
  return `sha256:${createHash('sha256')
    .update(canonicalJsonV1String(value, canonicalJsonCompatibleV1Policy))
    .digest('hex')}`;
}

function jsonValue(value: unknown): never {
  // typecast: postgres-js accepts JSON-compatible data while its generic JSON
  // helper declaration is narrower than the validated framework payloads.
  return value as never;
}

function validateClaim(request: ApplicationJobClaimRequest): void {
  nonEmpty(request.owner, 'Job lease owner');
  if (request.runId !== undefined) nonEmpty(request.runId, 'Job run ID');
  positiveInteger(request.leaseSeconds, 'Job leaseSeconds');
  if (!Number.isFinite(Date.parse(request.now))) throw new TypeError('Job claim time must be an ISO timestamp.');
}

function validateAdmission(admission: ApplicationJobStoreAdmission): void {
  positiveInteger(admission.maximumAttempts, 'Job maximumAttempts');
  const admittedAt = timestamp(admission.reference.admittedAt, 'Job admission time');
  timestamp(admission.availableAt, 'Job availability time');
  if (admission.deadline && timestamp(admission.deadline, 'Job deadline') < admittedAt) {
    throw new TypeError('Job deadline precedes admission.');
  }
}

function validateProviderExecution(write: {
  readonly provider: string;
  readonly identity: string;
  readonly attempt: number;
  readonly dispatchedAt: string;
  readonly dispatch?: { readonly owner: string; readonly epoch: number };
}): void {
  nonEmpty(write.provider, 'Job provider execution provider');
  nonEmpty(write.identity, 'Job provider execution identity');
  positiveInteger(write.attempt, 'Job provider execution attempt');
  timestamp(write.dispatchedAt, 'Job provider execution dispatch time');
  if (write.dispatch) {
    nonEmpty(write.dispatch.owner, 'Job provider dispatch completion owner');
    positiveInteger(write.dispatch.epoch, 'Job provider dispatch completion epoch');
  }
}

function validateProviderDispatch(write: {
  readonly provider: string;
  readonly attempt: number;
  readonly owner: string;
  readonly startedAt: string;
  readonly leaseSeconds: number;
}): void {
  nonEmpty(write.provider, 'Job provider dispatch provider');
  nonEmpty(write.owner, 'Job provider dispatch owner');
  positiveInteger(write.attempt, 'Job provider dispatch attempt');
  positiveInteger(write.leaseSeconds, 'Job provider dispatch leaseSeconds');
  timestamp(write.startedAt, 'Job provider dispatch start time');
}

function assertChronology(start: string, end: string, label: string): void {
  if (timestamp(end, label) <= timestamp(start, label)) {
    throw new TypeError(`${label} must be later than its source transition.`);
  }
}

function timestamp(value: string, label: string): number {
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) throw new TypeError(`${label} must be an ISO timestamp.`);
  return milliseconds;
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function nonEmpty(value: string, label: string): string {
  if (!value.trim()) throw new TypeError(`${label} is required.`);
  return value.trim();
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${label} must be a positive integer.`);
  return value;
}
