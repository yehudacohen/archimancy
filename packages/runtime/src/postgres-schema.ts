import { createHash } from 'node:crypto';

/**
 * Existing connected authority only. This helper owns transaction-scoped DDL
 * serialization; it grants no connection, migration, provider or adoption.
 */
export interface PostgresSharedSchemaTransaction {
  unsafe(query: string, parameters?: string[]): PromiseLike<unknown>;
}
export interface PostgresSharedSchemaClient<TTransaction extends PostgresSharedSchemaTransaction> {
  begin(work: (transaction: TTransaction) => Promise<void>): PromiseLike<void>;
}
/** Host-owned lock-wait policy; never read from HTTP, a graph, or ambient env. */
export interface PostgresSharedSchemaHostPolicy {
  readonly lockTimeoutMs: number;
}
/** Owner policy: match the existing native framework ten-second lock wait. */
export const DEFAULT_POSTGRES_SHARED_SCHEMA_HOST_POLICY: PostgresSharedSchemaHostPolicy = Object.freeze({ lockTimeoutMs: 10_000 });
/** Owner policy: permit finite tuning to one minute, below the 120s workload startup maximum. */
export const MAX_POSTGRES_SHARED_SCHEMA_LOCK_TIMEOUT_MS = 60_000;
export function resolvePostgresSharedSchemaHostPolicy(value?: PostgresSharedSchemaHostPolicy): PostgresSharedSchemaHostPolicy {
  if (value === undefined) return DEFAULT_POSTGRES_SHARED_SCHEMA_HOST_POLICY;
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Reflect.ownKeys(value).length !== 1 || !Object.hasOwn(value, 'lockTimeoutMs')) {
    throw new Error('POSTGRES_SHARED_SCHEMA_HOST_POLICY_INVALID');
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, 'lockTimeoutMs');
  const milliseconds: unknown = descriptor && Object.hasOwn(descriptor, 'value') && descriptor.enumerable ? descriptor.value : undefined;
  // PostgreSQL treats zero as disabling lock_timeout, so it is not an admitted bound.
  if (typeof milliseconds !== 'number' || !Number.isSafeInteger(milliseconds)
    || milliseconds < 1 || milliseconds > MAX_POSTGRES_SHARED_SCHEMA_LOCK_TIMEOUT_MS) {
    throw new Error('POSTGRES_SHARED_SCHEMA_HOST_POLICY_INVALID');
  }
  return Object.freeze({ lockTimeoutMs: milliseconds });
}
const lockQuery = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';
function captureIdentity(value: string): string {
  if (typeof value !== 'string' || !value || value !== value.trim() || /[\0\r\n]/u.test(value)) {
    throw new Error('POSTGRES_SHARED_SCHEMA_IDENTITY_INVALID');
  }
  return value;
}
function captureSchema(value: string): string {
  if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error('POSTGRES_SHARED_SCHEMA_SESSION_NAMESPACE_INVALID');
  return value;
}
function sessionSchema(value: unknown): string {
  if (!Array.isArray(value) || value.length !== 1 || !value[0] || typeof value[0] !== 'object') {
    throw new Error('POSTGRES_SHARED_SCHEMA_SESSION_NAMESPACE_INVALID');
  }
  const descriptor = Object.getOwnPropertyDescriptor(value[0], 'schema');
  if (!descriptor || !Object.hasOwn(descriptor, 'value') || typeof descriptor.value !== 'string') {
    throw new Error('POSTGRES_SHARED_SCHEMA_SESSION_NAMESPACE_INVALID');
  }
  return captureSchema(descriptor.value);
}

/**
 * @experimental Version-matched runtime bootstrap helper; no connection or migration authority.
 * One schema-wide lock precedes optional historical family aliases. This also
 * serializes CREATE SCHEMA across distinct runtime families. No SQL is retried,
 * suppressed, reordered within work, or translated into another error class.
 * The caller's transaction-bound driver retains its tagged SQL/json surface.
 * lock_timeout bounds every lock wait in this transaction, including DDL table
 * locks; it is not a total transaction or startup deadline. Unqualified callers
 * must align search_path with peers sharing physical tables: current_schema()
 * is session-selected, not canonicalization across different search paths.
 * Migration-owner locks remain separate; this is not cross-owner migration /
 * bootstrap serialization.
 */
export async function withPostgresSharedSchema<TTransaction extends PostgresSharedSchemaTransaction>(
  client: PostgresSharedSchemaClient<TTransaction>,
  input: {
    /** Exact already-validated declared schema. Omit for unqualified DDL. */
    readonly schema?: string;
    /** Source-owned existing 64-bit family keys, not application/invocation IDs. */
    readonly additionalLockIdentities?: readonly string[];
    readonly hostPolicy?: PostgresSharedSchemaHostPolicy;
  },
  work: (transaction: TTransaction) => Promise<void>,
): Promise<void> {
  // Capture before begin() can suspend; later host-object mutation cannot widen the wait.
  const policy = resolvePostgresSharedSchemaHostPolicy(input.hostPolicy);
  const declaredSchema = input.schema === undefined ? undefined : captureSchema(input.schema);
  const aliases = [...new Set((input.additionalLockIdentities ?? []).map(captureIdentity))].sort();
  await client.begin(async transaction => {
    await transaction.unsafe("SELECT pg_catalog.set_config('lock_timeout', $1, true)", [`${policy.lockTimeoutMs}ms`]);
    const schema = declaredSchema ?? sessionSchema(await transaction.unsafe('SELECT pg_catalog.current_schema() AS schema'));
    // Advisory locks are database-scoped. JSON keeps delimiter-like schema
    // names distinct without PostgreSQL-invalid NUL separators.
    const identity = JSON.stringify(['archimancy.postgres-shared-schema/v1', schema]);
    await transaction.unsafe(lockQuery, [identity]);
    for (const alias of aliases) if (alias !== identity) await transaction.unsafe(lockQuery, [alias]);
    await work(transaction);
  });
}

/** A connected client that can run one parameterized read. */
export interface PostgresFrameworkTableClient {
  unsafe(query: string, parameters: string[][]): PromiseLike<ArrayLike<unknown>>;
}

/**
 * Whether every named framework table exists in the session's search path.
 * A store whose tables the application's framework migration creates checks
 * this instead of creating them, so its workload's own login role needs no
 * CREATE on the schema. Reads the catalog only; creates and locks nothing.
 */
export async function postgresFrameworkTablesPresent(client: PostgresFrameworkTableClient, tables: readonly string[]): Promise<boolean> {
  const rows = await client.unsafe('SELECT count(DISTINCT name)::integer AS present FROM unnest($1::text[]) AS name WHERE pg_catalog.to_regclass(name) IS NOT NULL', [[...tables]]);
  const row = rows[0];
  return typeof row === 'object' && row !== null && Number(Reflect.get(row, 'present')) === new Set(tables).size;
}

/** The PostgreSQL search backend's tables, shared by every logical index in one schema. */
const postgresSearchTables = Object.freeze(['archimancy_search_indexes', 'archimancy_search_generations',
  'archimancy_search_documents', 'archimancy_search_applied_changes'] as const);

/**
 * The PostgreSQL search backend's idempotent schema in one schema. The
 * application's framework migration runs it for every search schema of its
 * database, so a search workload's own login role needs no CREATE; the search
 * runtime only checks these tables. The tables are partitioned by logical
 * index, revision and physical generation.
 */
export function postgresSearchSchemaStatements(schema = 'public'): readonly string[] {
  if (!/^[a-z_][a-z0-9_]*$/u.test(schema)) throw new Error('PostgreSQL search schema must be a lowercase SQL identifier.');
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const [indexes, generations, documents, applied] = postgresSearchTables.map(table => `${quote(schema)}.${quote(table)}`);
  const rawIndexName = (suffix: string) => `${suffix.slice(0, 50)}_${createHash('sha256').update(`${schema}:${suffix}`).digest('hex').slice(0, 10)}`;
  const guardedRelation = (relationName: string, ddl: string) => `DO $archimancy_search_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${literal(schema)} AND c.relname = ${literal(relationName)}
  ) THEN
    ${ddl.trim().replace(/;+$/u, '')};
  END IF;
END
$archimancy_search_ddl$`;
  const vectorIndex = rawIndexName('archimancy_search_documents_vector_idx');
  const jsonIndex = rawIndexName('archimancy_search_documents_json_idx');
  const generationIndex = rawIndexName('archimancy_search_documents_generation_idx');
  return [
    `DO $archimancy_search_schema$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = ${literal(schema)}) THEN
    CREATE SCHEMA IF NOT EXISTS ${quote(schema)};
  END IF;
END
$archimancy_search_schema$`,
    guardedRelation(postgresSearchTables[0], `CREATE TABLE IF NOT EXISTS ${indexes} (
      logical_index text NOT NULL,
      index_revision text NOT NULL,
      active_generation text NOT NULL,
      rebuilding_generation text,
      state text NOT NULL CHECK (state IN ('current', 'lagging', 'rebuildRequired')),
      retention_floor bigint NOT NULL DEFAULT 0 CHECK (retention_floor >= 0),
      source_high_watermark bigint NOT NULL DEFAULT 0 CHECK (source_high_watermark >= 0),
      last_applied_recorded_at timestamptz,
      previous_generations jsonb NOT NULL DEFAULT '[]'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (logical_index, index_revision)
    )`),
    guardedRelation(postgresSearchTables[1], `CREATE TABLE IF NOT EXISTS ${generations} (
      logical_index text NOT NULL,
      index_revision text NOT NULL,
      generation text NOT NULL,
      checkpoint bigint NOT NULL DEFAULT 0 CHECK (checkpoint >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (logical_index, index_revision, generation)
    )`),
    guardedRelation(postgresSearchTables[2], `CREATE TABLE IF NOT EXISTS ${documents} (
      logical_index text NOT NULL,
      index_revision text NOT NULL,
      generation text NOT NULL,
      document_id text NOT NULL,
      document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
      source_projection_revision text NOT NULL,
      search_text text NOT NULL DEFAULT '',
      search_vector tsvector GENERATED ALWAYS AS (
        to_tsvector('simple'::regconfig, search_text)
      ) STORED,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (logical_index, index_revision, generation, document_id)
    )`),
    guardedRelation(vectorIndex, `CREATE INDEX IF NOT EXISTS ${quote(vectorIndex)} ON ${documents} USING GIN (search_vector)`),
    guardedRelation(jsonIndex, `CREATE INDEX IF NOT EXISTS ${quote(jsonIndex)} ON ${documents} USING GIN (document jsonb_path_ops)`),
    guardedRelation(generationIndex, `CREATE INDEX IF NOT EXISTS ${quote(generationIndex)} ON ${documents} (
      logical_index,
      index_revision,
      generation,
      document_id
    )`),
    guardedRelation(postgresSearchTables[3], `CREATE TABLE IF NOT EXISTS ${applied} (
      logical_index text NOT NULL,
      index_revision text NOT NULL,
      generation text NOT NULL,
      commit_position bigint NOT NULL CHECK (commit_position > 0),
      change_id text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (logical_index, index_revision, generation, commit_position),
      UNIQUE (logical_index, index_revision, generation, change_id)
    )`),
  ];
}

const TRANSIENT_POSTGRES_SQLSTATES = new Set([
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '57P01',
  '57P02',
  '57P03',
]);
const TRANSIENT_POSTGRES_TRANSPORT_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECT_TIMEOUT',
]);
const TRANSIENT_PGBOUNCER_LOGIN_RETRY_PATTERN = /server_login_retry|server login has been failing/iu;
const TRANSIENT_08P01_MESSAGE_PATTERN = /server_login_retry|server login has been failing|server conn crashed|pgbouncer cannot connect to server|connect failed|connect timeout|server_connect_timeout|client_login_timeout|query_wait_timeout|server closed the connection unexpectedly|cannot connect now|too many clients|no more connections allowed|database system is starting up|database system is in recovery|database system is shutting down/iu;

/**
 * Read a property from an error object without invoking hostile own accessors.
 * Returns own data-property values directly, or falls back to `Reflect.get`
 * inside a `try/catch` for prototype getters such as `DOMException.name`.
 */
export function readSafePostgresErrorProperty(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor) {
    return Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  }
  try {
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
}

/**
 * Classifies transient PostgreSQL / PgBouncer startup and restart failures
 * without invoking hostile own accessors or exposing connection details.
 *
 * Matches connection-exception SQLSTATEs (`08000`, `08001`, `08003`, `08004`,
 * `08006`, `08007`), `57P01`-`57P03`, transport/driver codes (`ECONNREFUSED`,
 * `ECONNRESET`, `ETIMEDOUT`, `EPIPE`, `CONNECTION_CLOSED`, `CONNECTION_ENDED`,
 * `CONNECT_TIMEOUT`), `08P01` only when paired with a transient PgBouncer
 * login/connect/availability message, and narrow PgBouncer cached-login retry
 * messages (`server_login_retry`, `server login has been failing`).
 *
 * Walks `.cause` up to depth 6 with cycle detection. Permanent errors such as
 * `08P01` protocol violations, `28P01`, `3D000`, schema errors, and config
 * errors return `false`.
 */
export function isTransientPostgresConnectionError(error: unknown): boolean {
  const seen = new Set<object>();
  let current: unknown = error;
  for (let depth = 0; depth <= 6 && current !== null && typeof current === 'object'; depth += 1) {
    if (seen.has(current)) return false;
    seen.add(current);
    const code = readSafePostgresErrorProperty(current, 'code');
    const sqlState = readSafePostgresErrorProperty(current, 'sqlState');
    const message = readSafePostgresErrorProperty(current, 'message');
    const messageText = typeof message === 'string' ? message : '';
    for (const candidate of [code, sqlState]) {
      if (typeof candidate !== 'string') continue;
      if (
        TRANSIENT_POSTGRES_SQLSTATES.has(candidate)
        || TRANSIENT_POSTGRES_TRANSPORT_CODES.has(candidate)
      ) {
        return true;
      }
      if (candidate === '08P01' && TRANSIENT_08P01_MESSAGE_PATTERN.test(messageText)) {
        return true;
      }
    }
    if (messageText && TRANSIENT_PGBOUNCER_LOGIN_RETRY_PATTERN.test(messageText)) {
      return true;
    }
    current = readSafePostgresErrorProperty(current, 'cause');
  }
  return false;
}
