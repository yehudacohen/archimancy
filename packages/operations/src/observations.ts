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

const observationTable = 'archimancy_operational_observations';

// Keep `observed_at` out of secondary indexes and set `fillfactor=70` so idle
// readiness heartbeats stay HOT-update eligible. Existing legacy indexes are
// NEVER dropped or rebuilt inside this transactional startup block — use
// `rebuildLegacyObservationIndexesConcurrently(sql)` outside a transaction.
// Every DDL/DML branch is guarded against `current_schema()` / row existence so
// restricted roles execute zero writes on an already-migrated database.
export const applicationOperationalObservationPostgresSchemaStatements = [
  `DO $archimancy_obs$
DECLARE t oid;r record;b boolean;p text:=$p$(source='hatchet-workflow-runtime' AND id LIKE 'workflow:%:%') OR (source='application-signal-runtime' AND id LIKE 'signal:%') OR (source='application-ai-attempt-runtime' AND id LIKE 'ai:attempt:%') OR (source='application-operation-authority-runtime' AND id LIKE 'authority:receipt:%') OR (source='application-operation-authority-runtime' AND id LIKE 'authority:denial:%')$p$;
BEGIN
SELECT c.oid INTO t FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=current_schema() AND c.relname='${observationTable}';
IF t IS NULL THEN
CREATE TABLE ${observationTable}(application text NOT NULL,id text NOT NULL,domain text NOT NULL,subject text NOT NULL,authority text NOT NULL,state text NOT NULL,reason text,source text NOT NULL,causal_id text,evidence jsonb NOT NULL,observed_at timestamptz NOT NULL,expires_at timestamptz,PRIMARY KEY(application,id))WITH(fillfactor=70);
ELSIF EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid=t AND c.relkind='r' AND NOT EXISTS(SELECT 1 FROM pg_catalog.unnest(COALESCE(c.reloptions,ARRAY[]::text[]))o WHERE o LIKE 'fillfactor=%')) THEN
ALTER TABLE ${observationTable} SET(fillfactor=70);
END IF;
FOR r IN SELECT * FROM(VALUES('${observationTable}_domain_state_hot_idx','${observationTable}_domain_state_idx','application,domain,state'),('${observationTable}_subject_hot_idx','${observationTable}_subject_idx','application,subject'))v(n,l,k)LOOP
IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname=current_schema() AND c.relname IN(r.n,r.l)) THEN
EXECUTE format('CREATE INDEX %I ON ${observationTable}(%s)',r.n,r.k);
END IF;
END LOOP;
EXECUTE 'SELECT EXISTS(SELECT 1 FROM ${observationTable} WHERE '||p||')' INTO b;
IF b THEN EXECUTE 'DELETE FROM ${observationTable} WHERE '||p;END IF;
END $archimancy_obs$`,
] as const;

export interface RebuildLegacyObservationIndexesResult {
  readonly created: readonly string[];
  readonly dropped: readonly string[];
}

function isInTransactionBlockError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = Reflect.get(error, 'code');
  if (code === '25001') return true;
  const message = Reflect.get(error, 'message');
  return typeof message === 'string' && /cannot run inside a transaction block/iu.test(message);
}

function isConcurrentIndexRaceError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = Reflect.get(error, 'code');
  return code === '42P07' || code === '23505';
}

/**
 * Replaces legacy `archimancy_operational_observations` secondary indexes that
 * include `observed_at` using non-blocking `CREATE INDEX CONCURRENTLY` followed
 * by `DROP INDEX CONCURRENTLY`.
 *
 * Must be called on a non-transactional connection (`sql.unsafe(...)` outside
 * `BEGIN`). Safe when invoked concurrently from multiple runners: indexes
 * currently building in `pg_stat_progress_create_index` are never dropped, and
 * concurrent `42P07`/`23505` creation races are re-inspected rather than
 * failing. Callers on a shared pool should serialize with a dedicated-session
 * advisory lock when desired so only one runner executes DDL.
 */
export async function rebuildLegacyObservationIndexesConcurrently(
  sql: Pick<ApplicationAuthorityPostgresSql, 'unsafe'>,
): Promise<RebuildLegacyObservationIndexesResult> {
  const created: string[] = [];
  const dropped: string[] = [];
  const runConcurrentDdl = async (statement: string, tolerateRace = false): Promise<boolean> => {
    try {
      await sql.unsafe(statement);
      return true;
    } catch (error) {
      if (isInTransactionBlockError(error)) {
        throw new Error(
          'rebuildLegacyObservationIndexesConcurrently must be called outside a transaction block (PostgreSQL forbids CONCURRENTLY inside transactions).',
          { cause: error },
        );
      }
      if (tolerateRace && isConcurrentIndexRaceError(error)) {
        return false;
      }
      throw error;
    }
  };
  const inspectIndex = async (
    indexName: string,
  ): Promise<{ readonly valid: boolean; readonly building: boolean; readonly definition: string } | undefined> => {
    const rows = await sql.unsafe(
      `SELECT i.indisvalid AS valid,
              EXISTS (SELECT 1 FROM pg_catalog.pg_stat_progress_create_index p WHERE p.index_relid = c.oid) AS building,
              pg_catalog.pg_get_indexdef(c.oid) AS definition
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_catalog.pg_index i ON i.indexrelid = c.oid
       WHERE n.nspname = current_schema() AND c.relname = $1`,
      [indexName],
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      valid: row.valid === true,
      building: row.building === true,
      definition: typeof row.definition === 'string' ? row.definition : '',
    };
  };

  const observationIndexes = [
    {
      hotName: `${observationTable}_domain_state_hot_idx`,
      legacyName: `${observationTable}_domain_state_idx`,
      columns: 'application, domain, state',
    },
    {
      hotName: `${observationTable}_subject_hot_idx`,
      legacyName: `${observationTable}_subject_idx`,
      columns: 'application, subject',
    },
  ] as const;
  for (const spec of observationIndexes) {
    const legacy = await inspectIndex(spec.legacyName);
    const legacyHasObservedAt = legacy !== undefined && legacy.definition.includes('observed_at');
    let hot = await inspectIndex(spec.hotName);
    if (hot && !hot.valid) {
      // Never drop an index that another runner is actively building concurrently.
      if (hot.building) continue;
      await runConcurrentDdl(`DROP INDEX CONCURRENTLY IF EXISTS ${spec.hotName}`);
      hot = undefined;
    }
    if (!hot && legacyHasObservedAt) {
      const didCreate = await runConcurrentDdl(
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${spec.hotName} ON ${observationTable} (${spec.columns})`,
        true,
      );
      if (didCreate) created.push(spec.hotName);
      hot = await inspectIndex(spec.hotName);
    }
    if (legacyHasObservedAt && hot?.valid) {
      await runConcurrentDdl(`DROP INDEX CONCURRENTLY IF EXISTS ${spec.legacyName}`);
      dropped.push(spec.legacyName);
    }
  }
  return { created, dropped };
}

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
