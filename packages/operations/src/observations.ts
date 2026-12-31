// typecast-file-boundary: PostgreSQL observation rows are validated and normalized before restoring the provider-neutral administrative contract.
import { withPostgresSharedSchema } from '@archimancy/runtime/postgres-schema';
import type {
  ApplicationAuthorityPostgresSql,
  ApplicationAuthorityPostgresTransaction,
} from './postgres.js';

export type ApplicationOperationalDomain =
  | 'installation'
  | 'provider'
  | 'workflow'
  | 'eventConsumer'
  | 'projection'
  | 'ai'
  | 'mcp'
  | 'authority'
  | 'identity'
  | 'objectStore'
  | 'database'
  | 'gateway';

export type ApplicationOperationalAuthority =
  | 'canonical'
  | 'delivery'
  | 'provider'
  | 'inferred';

export type ApplicationOperationalState =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'ready'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'degraded'
  | 'unknown';

export interface ApplicationOperationalObservation {
  readonly application: string;
  readonly id: string;
  readonly domain: ApplicationOperationalDomain;
  readonly subject: string;
  readonly authority: ApplicationOperationalAuthority;
  readonly state: ApplicationOperationalState;
  readonly reason?: string;
  readonly source: string;
  readonly causalId?: string;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly observedAt: string;
  readonly expiresAt?: string;
}

export type ApplicationOperationalObservationInput =
  Omit<ApplicationOperationalObservation, 'application'>;

function guardedObservationRelationSql(relationName: string, ddl: string): string {
  const trimmed = ddl.trim().replace(/;+$/u, '');
  return `DO $archimancy_obs_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = '${relationName}'
  ) THEN
    ${trimmed};
  END IF;
END
$archimancy_obs_ddl$`;
}

const legacyObservationPredicate = `(source = 'hatchet-workflow-runtime' AND id LIKE 'workflow:%:%')
      OR (source = 'application-signal-runtime' AND id LIKE 'signal:%')
      OR (source = 'application-ai-attempt-runtime' AND id LIKE 'ai:attempt:%')
      OR (source = 'application-operation-authority-runtime' AND id LIKE 'authority:receipt:%')
      OR (source = 'application-operation-authority-runtime' AND id LIKE 'authority:denial:%')`;

export const applicationOperationalObservationPostgresSchemaStatements = [
  guardedObservationRelationSql('archimancy_operational_observations', `CREATE TABLE IF NOT EXISTS archimancy_operational_observations (
    application text NOT NULL,
    id text NOT NULL,
    domain text NOT NULL,
    subject text NOT NULL,
    authority text NOT NULL,
    state text NOT NULL,
    reason text,
    source text NOT NULL,
    causal_id text,
    evidence jsonb NOT NULL,
    observed_at timestamptz NOT NULL,
    expires_at timestamptz,
    PRIMARY KEY (application, id)
  ) WITH (fillfactor = 70)`),
  // Keep `observed_at` out of secondary indexes so idle readiness heartbeats
  // updating `observed_at` / `expires_at` stay eligible for PostgreSQL HOT updates
  // instead of writing all three indexes on every refresh.
  guardedObservationRelationSql('archimancy_operational_observations_domain_state_idx', `CREATE INDEX IF NOT EXISTS archimancy_operational_observations_domain_state_idx
   ON archimancy_operational_observations (application, domain, state)`),
  guardedObservationRelationSql('archimancy_operational_observations_subject_idx', `CREATE INDEX IF NOT EXISTS archimancy_operational_observations_subject_idx
   ON archimancy_operational_observations (application, subject)`),
  `DO $archimancy_obs_fillfactor$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'archimancy_operational_observations'
      AND c.relkind = 'r'
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.unnest(COALESCE(c.reloptions, ARRAY[]::text[])) opt
        WHERE opt LIKE 'fillfactor=%'
      )
  ) THEN
    ALTER TABLE archimancy_operational_observations SET (fillfactor = 70);
  END IF;
END
$archimancy_obs_fillfactor$`,
  `DO $archimancy_obs_hot_idx$
DECLARE
  idx_oid oid;
BEGIN
  SELECT c.oid INTO idx_oid
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relname = 'archimancy_operational_observations_domain_state_idx';
  IF idx_oid IS NOT NULL AND pg_catalog.pg_get_indexdef(idx_oid) LIKE '%observed_at%' THEN
    DROP INDEX archimancy_operational_observations_domain_state_idx;
    CREATE INDEX archimancy_operational_observations_domain_state_idx
      ON archimancy_operational_observations (application, domain, state);
  END IF;
  SELECT c.oid INTO idx_oid
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relname = 'archimancy_operational_observations_subject_idx';
  IF idx_oid IS NOT NULL AND pg_catalog.pg_get_indexdef(idx_oid) LIKE '%observed_at%' THEN
    DROP INDEX archimancy_operational_observations_subject_idx;
    CREATE INDEX archimancy_operational_observations_subject_idx
      ON archimancy_operational_observations (application, subject);
  END IF;
END
$archimancy_obs_hot_idx$`,
  // v0.7 originally copied execution history into this current-state register.
  // Canonical workflow, signal, AI, and authority-audit stores already own that
  // history. Remove only those framework-authored legacy rows; new aggregate
  // IDs are stable by capability and are updated in place. In particular, an
  // operations-page poll must not create another observation that can evict
  // provider readiness from the same bounded snapshot.
  `DO $archimancy_obs_cleanup$
BEGIN
  IF EXISTS (SELECT 1 FROM archimancy_operational_observations WHERE ${legacyObservationPredicate}) THEN
    DELETE FROM archimancy_operational_observations WHERE ${legacyObservationPredicate};
  END IF;
END
$archimancy_obs_cleanup$`,
] as const;

export async function prepareApplicationOperationalObservationPostgres(
  sql: ApplicationAuthorityPostgresTransaction,
): Promise<void> {
  for (const statement of applicationOperationalObservationPostgresSchemaStatements) {
    await sql.unsafe(statement);
  }
}

/**
 * Canonical, provider-neutral current-state observation register.
 *
 * The application name is fixed at construction so a runtime cannot
 * accidentally write into another application's administrative view. The
 * maintained browser query exposes only a separate redacted projection of
 * these rows. It is deliberately not an execution log: workflow runs, signal
 * decisions, AI attempts, and authority receipts remain in their canonical
 * domain stores while one stable row per capability reports current health.
 */
const OBSERVATION_DEDUP_WINDOW_MS = 30_000;
const OBSERVATION_DEDUP_MAX_ENTRIES = 512;

export class PostgresApplicationOperationalObservationRepository {
  readonly #sql: ApplicationAuthorityPostgresSql;
  readonly #application: string;
  readonly #recentWrites = new Map<string, {
    readonly fingerprint: string;
    readonly observedMs: number;
    readonly expiresMs: number | undefined;
  }>();

  constructor(sql: ApplicationAuthorityPostgresSql, application: string) {
    if (!application.trim()) {
      throw new Error(
        'PostgreSQL operational observation repository requires a non-empty application name.',
      );
    }
    this.#sql = sql;
    this.#application = application;
  }

  prepare(mode: 'migrate' | 'verify' = 'migrate'): Promise<void> {
    if (mode === 'verify') {
      return this.#sql.unsafe('SELECT application, id, domain, subject, authority, state, source, evidence, observed_at FROM archimancy_operational_observations LIMIT 0').then(() => {});
    }
    return withPostgresSharedSchema<ApplicationAuthorityPostgresTransaction>(this.#sql, {}, transaction => prepareApplicationOperationalObservationPostgres(transaction));
  }

  /**
   * Records the observation. With `unlessBusy` inside a transaction it never waits for another transaction that is
   * recording the same observation: that one is as current, so this one leaves the register to it. A register many
   * concurrent transactions write (one row per operation) then serializes none of them.
   */
  async upsert(
    observation: ApplicationOperationalObservationInput,
    transaction: ApplicationAuthorityPostgresTransaction = this.#sql,
    options: { readonly unlessBusy?: boolean } = {},
  ): Promise<ApplicationOperationalObservation> {
    validateObservation(observation);
    const value: ApplicationOperationalObservation = Object.freeze({
      application: this.#application,
      ...observation,
      evidence: Object.freeze({ ...observation.evidence }),
    });
    const evidenceJson = JSON.stringify(value.evidence);
    const isStandaloneWrite = transaction === this.#sql;
    const observedMs = Date.parse(value.observedAt);
    const expiresMs = value.expiresAt ? Date.parse(value.expiresAt) : undefined;
    const fingerprint = `${value.domain}\0${value.subject}\0${value.authority}\0${value.state}\0${value.reason ?? ''}\0${value.source}\0${value.causalId ?? ''}\0${evidenceJson}`;
    if (isStandaloneWrite && Number.isFinite(observedMs)) {
      const previous = this.#recentWrites.get(value.id);
      if (
        previous !== undefined
        && previous.fingerprint === fingerprint
        && observedMs >= previous.observedMs
        && observedMs - previous.observedMs < OBSERVATION_DEDUP_WINDOW_MS
        && (
          (previous.expiresMs === undefined && expiresMs === undefined)
          || (previous.expiresMs !== undefined && previous.expiresMs - observedMs > OBSERVATION_DEDUP_WINDOW_MS)
        )
      ) {
        return value;
      }
    }
    const parameters = [
      value.application,
      value.id,
      value.domain,
      value.subject,
      value.authority,
      value.state,
      value.reason ?? null,
      value.source,
      value.causalId ?? null,
      evidenceJson,
      value.observedAt,
      value.expiresAt ?? null,
    ];
    await transaction.unsafe(
      `INSERT INTO archimancy_operational_observations
       (application, id, domain, subject, authority, state, reason, source, causal_id, evidence, observed_at, expires_at)
       ${options.unlessBusy && !isStandaloneWrite
    // Only the transaction holding the observation's lock records it; another one recording it now is as current,
    // so this one neither waits for its row nor its insert.
    ? `SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text::jsonb, $11::timestamptz, $12::timestamptz
       WHERE pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('archimancy.observation:' || $1 || ':' || $2, 0))`
    : `VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9,
         $10::text::jsonb, $11::timestamptz, $12::timestamptz
       )`}
       ON CONFLICT (application, id)
       DO UPDATE SET
         domain = EXCLUDED.domain,
         subject = EXCLUDED.subject,
         authority = EXCLUDED.authority,
         state = EXCLUDED.state,
         reason = EXCLUDED.reason,
         source = EXCLUDED.source,
         causal_id = EXCLUDED.causal_id,
         evidence = EXCLUDED.evidence,
         observed_at = EXCLUDED.observed_at,
         expires_at = EXCLUDED.expires_at
       WHERE (
         archimancy_operational_observations.domain,
         archimancy_operational_observations.subject,
         archimancy_operational_observations.authority,
         archimancy_operational_observations.state,
         archimancy_operational_observations.reason,
         archimancy_operational_observations.source,
         archimancy_operational_observations.causal_id,
         archimancy_operational_observations.evidence
       ) IS DISTINCT FROM (
         EXCLUDED.domain,
         EXCLUDED.subject,
         EXCLUDED.authority,
         EXCLUDED.state,
         EXCLUDED.reason,
         EXCLUDED.source,
         EXCLUDED.causal_id,
         EXCLUDED.evidence
       )
       OR (
         archimancy_operational_observations.expires_at IS DISTINCT FROM EXCLUDED.expires_at
         AND (
           archimancy_operational_observations.expires_at IS NULL
           OR EXCLUDED.expires_at IS NULL
           OR archimancy_operational_observations.expires_at - EXCLUDED.observed_at <= interval '30 seconds'
         )
       )
       OR EXCLUDED.observed_at - archimancy_operational_observations.observed_at >= interval '30 seconds'`,
      parameters,
    );
    if (isStandaloneWrite && Number.isFinite(observedMs)) {
      if (this.#recentWrites.size >= OBSERVATION_DEDUP_MAX_ENTRIES && !this.#recentWrites.has(value.id)) {
        const oldestKey = this.#recentWrites.keys().next().value;
        if (oldestKey !== undefined) this.#recentWrites.delete(oldestKey);
      }
      this.#recentWrites.set(value.id, {
        fingerprint,
        observedMs,
        expiresMs: expiresMs !== undefined && Number.isFinite(expiresMs) ? expiresMs : undefined,
      });
    } else if (!isStandaloneWrite) {
      this.#recentWrites.delete(value.id);
    }
    return value;
  }

  async list(options: {
    readonly domain?: ApplicationOperationalDomain;
    readonly limit?: number;
  } = {}): Promise<readonly ApplicationOperationalObservation[]> {
    const limit = options.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
      throw new Error('Operational observation list limit must be an integer from 1 through 1000.');
    }
    const rows = await this.#sql.unsafe(
      options.domain
        ? `SELECT application, id, domain, subject, authority, state, reason, source, causal_id, evidence, observed_at, expires_at
           FROM archimancy_operational_observations
           WHERE application = $1 AND domain = $2
           ORDER BY observed_at DESC, id
           LIMIT $3`
        : `SELECT application, id, domain, subject, authority, state, reason, source, causal_id, evidence, observed_at, expires_at
           FROM archimancy_operational_observations
           WHERE application = $1
           ORDER BY observed_at DESC, id
           LIMIT $2`,
      options.domain
        ? [this.#application, options.domain, limit]
        : [this.#application, limit],
    );
    return rows.map(decodeObservation);
  }
}

function validateObservation(
  observation: ApplicationOperationalObservationInput,
): void {
  for (const [field, value] of [
    ['id', observation.id],
    ['subject', observation.subject],
    ['source', observation.source],
    ['observedAt', observation.observedAt],
  ] as const) {
    if (!value.trim()) {
      throw new Error(`Operational observation ${field} must be non-empty.`);
    }
  }
  if (Number.isNaN(new Date(observation.observedAt).getTime())) {
    throw new Error('Operational observation observedAt must be an ISO timestamp.');
  }
  if (
    observation.expiresAt
    && Number.isNaN(new Date(observation.expiresAt).getTime())
  ) {
    throw new Error('Operational observation expiresAt must be an ISO timestamp.');
  }
}

function decodeObservation(
  row: Readonly<Record<string, unknown>>,
): ApplicationOperationalObservation {
  const evidence = typeof row.evidence === 'string'
    ? JSON.parse(row.evidence) as unknown
    : row.evidence;
  return {
    application: String(row.application),
    id: String(row.id),
    domain: String(row.domain) as ApplicationOperationalDomain,
    subject: String(row.subject),
    authority: String(row.authority) as ApplicationOperationalAuthority,
    state: String(row.state) as ApplicationOperationalState,
    ...(row.reason ? { reason: String(row.reason) } : {}),
    source: String(row.source),
    ...(row.causal_id ? { causalId: String(row.causal_id) } : {}),
    evidence:
      evidence && typeof evidence === 'object' && !Array.isArray(evidence)
        ? evidence as Readonly<Record<string, unknown>>
        : {},
    observedAt: timestampString(row.observed_at),
    ...(row.expires_at ? { expiresAt: timestampString(row.expires_at) } : {}),
  };
}

function timestampString(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}
