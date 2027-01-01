export interface ApplicationPostgresEndOptions {
  readonly timeout?: number;
}

export interface ApplicationPostgresSql {
  unsafe(query: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]>;
  begin<TResult>(operation: (transaction: ApplicationPostgresTransactionSql) => Promise<TResult>): Promise<TResult>;
  /** Provider-owned JSONB parameter encoder. Runtime adapters should expose it when available. */
  json?(value: unknown): unknown;
  end(options?: ApplicationPostgresEndOptions): Promise<void>;
}

export interface ApplicationPostgresTransactionSql {
  unsafe(query: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]>;
  json(value: unknown): unknown;
  /**
   * Drizzle transaction bound to this exact PostgreSQL transaction. Runtime
   * adapters populate it so function-native views observe staged model writes
   * and use savepoints instead of opening an inconsistent sibling connection.
   */
  readonly database?: unknown;
}

export interface ApplicationPostgresClientOptions {
  readonly max?: number;
  readonly idle_timeout?: number;
  readonly max_lifetime?: number;
  readonly connect_timeout?: number;
  readonly prepare?: boolean;
  readonly fetch_types?: boolean;
}

/**
 * Seconds an unused pooled connection stays open. The patched driver hands out the most recently used idle connection,
 * so a process with steady light traffic keeps reusing one warm connection while the extra connections a burst opened
 * stay idle and close after this window. A quiet process holds no connection. A pool that names its own
 * `idle_timeout` keeps it.
 */
export const applicationPostgresIdleTimeoutSeconds = 30;

/** Seconds a pooled connection lives before the pool closes it and opens a fresh one when next needed. */
export const applicationPostgresMaxLifetimeSeconds = 30 * 60;

/**
 * Environment variable naming the maximum lifetime in seconds of a pooled PostgreSQL client connection.
 * Workloads routed directly to load-balanced read Services (such as CloudNativePG's `<cluster>-r` Service)
 * can set a shorter lifetime (for example `90`) so sticky TCP connections rebalance after standby restarts.
 * Defaults to {@link applicationPostgresMaxLifetimeSeconds} (`1800`) when unset or empty.
 */
export const applicationPostgresMaxLifetimeEnvironment = 'ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS';

/** The pooled-connection maximum lifetime in seconds this process runs with, from {@link applicationPostgresMaxLifetimeEnvironment}. */
export function applicationPostgresProcessMaxLifetimeSeconds(
  environment: Readonly<Record<string, string | undefined>> | undefined = process.env,
): number {
  const declared = environment?.[applicationPostgresMaxLifetimeEnvironment];
  if (declared === undefined || declared === '') return applicationPostgresMaxLifetimeSeconds;
  const value = Number(declared);
  if (!/^[0-9]+$/u.test(declared) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS_INVALID: ${applicationPostgresMaxLifetimeEnvironment} must be a positive integer number of seconds.`);
  }
  return value;
}

/**
 * Environment variable a deployment sets to `true` when a read-only query workload connects to a standby or
 * read-only PostgreSQL endpoint (`read-service` or `read-pooler`), keeping catalog checks, authorization, and
 * frontier reads strictly free of write statements (`25006 read_only_sql_transaction`).
 */
export const applicationPostgresReadOnlyEnvironment = 'ARCHIMANCY_POSTGRES_READ_ONLY';

/** Whether this process is bound to a read-only PostgreSQL endpoint via {@link applicationPostgresReadOnlyEnvironment}. */
export function applicationPostgresProcessReadOnly(
  environment: Readonly<Record<string, string | undefined>> | undefined = process.env,
): boolean {
  const declared = environment?.[applicationPostgresReadOnlyEnvironment];
  if (declared === undefined || declared === '') return false;
  if (declared === 'true') return true;
  if (declared === 'false') return false;
  throw new Error(`ARCHIMANCY_POSTGRES_READ_ONLY_INVALID: ${applicationPostgresReadOnlyEnvironment} must be "true" or "false".`);
}

/** The pool options with the runtime's idle timeout and lifetime applied when the caller names none. */
export function applicationPostgresPoolOptions<T extends ApplicationPostgresClientOptions>(options: T): T & {
  readonly idle_timeout: number;
  readonly max_lifetime: number;
} {
  return {
    ...options,
    idle_timeout: options.idle_timeout ?? applicationPostgresIdleTimeoutSeconds,
    max_lifetime: options.max_lifetime ?? applicationPostgresProcessMaxLifetimeSeconds(),
  };
}

/**
 * Environment variable naming the most connections one process opens to one database through its shared pool. The
 * deployment sets it from the workload's declared concurrency ({@link applicationPostgresWorkloadPoolCeiling}); a
 * process started without it uses {@link applicationPostgresDefaultPoolMax}.
 */
export const applicationPostgresPoolMaxEnvironment = 'ARCHIMANCY_POSTGRES_POOL_MAX';

/**
 * Environment variable a deployment sets to `transaction` when the process's database connections go through a
 * transaction-mode pooler. Such a connection has no session: LISTEN never delivers, so the process uses adaptive
 * polling for wakeups ({@link applicationPostgresTransactionPooled}) instead of a listener that would stay silent.
 */
export const applicationPostgresPoolingEnvironment = 'ARCHIMANCY_POSTGRES_POOLING';

/** Whether this process's database connections go through a transaction-mode pooler. */
export function applicationPostgresTransactionPooled(
  environment: Readonly<Record<string, string | undefined>> | undefined = process.env,
): boolean {
  return environment?.[applicationPostgresPoolingEnvironment] === 'transaction';
}

/** Shared-pool ceiling for a process whose deployment declares none: request handling for a gateway or tool server. */
export const applicationPostgresDefaultPoolMax = 8;

/** Connections a worker keeps beyond its task and durable slots, for health, HTTP and request handling. */
export const applicationPostgresPoolReserve = 2;

/** Bounds of a shared-pool ceiling: computed ones stop at the cap, an explicit one at the maximum. */
export const applicationPostgresPoolMinimum = 2;
export const applicationPostgresComputedPoolCap = 16;
export const applicationPostgresPoolMaximum = 64;

/** The shared-pool ceiling this process runs with, from {@link applicationPostgresPoolMaxEnvironment}. */
export function applicationPostgresProcessPoolMax(
  environment: Readonly<Record<string, string | undefined>> | undefined = process.env,
): number {
  const declared = environment?.[applicationPostgresPoolMaxEnvironment];
  if (declared === undefined || declared === '') return applicationPostgresDefaultPoolMax;
  const value = Number(declared);
  if (!/^[0-9]+$/u.test(declared) || !Number.isSafeInteger(value)
    || value < applicationPostgresPoolMinimum || value > applicationPostgresPoolMaximum) {
    throw new Error(`ARCHIMANCY_POSTGRES_POOL_MAX_INVALID: ${applicationPostgresPoolMaxEnvironment} must be an integer from ${applicationPostgresPoolMinimum} to ${applicationPostgresPoolMaximum}.`);
  }
  return value;
}

/**
 * The shared-pool ceiling for a workload from its declared concurrency: its task and durable slots (or message
 * concurrency) plus {@link applicationPostgresPoolReserve}, from {@link applicationPostgresPoolMinimum} up to
 * {@link applicationPostgresComputedPoolCap}. A workload that declares no concurrency serves requests and gets
 * {@link applicationPostgresDefaultPoolMax}. An explicit `connections` wins, up to {@link applicationPostgresPoolMaximum}.
 */
export function applicationPostgresWorkloadPoolCeiling(declared: {
  readonly taskSlots?: number;
  readonly durableSlots?: number;
  readonly concurrency?: number;
  readonly connections?: number;
}): number {
  const counts = [declared.taskSlots, declared.durableSlots, declared.concurrency, declared.connections];
  if (counts.some(count => count !== undefined && (!Number.isSafeInteger(count) || count < 1))) {
    throw new Error('ARCHIMANCY_POSTGRES_POOL_CEILING_INVALID: declared concurrency must be positive integers.');
  }
  const bounded = (value: number, cap: number) => Math.min(cap, Math.max(applicationPostgresPoolMinimum, value));
  if (declared.connections !== undefined) return bounded(declared.connections, applicationPostgresPoolMaximum);
  const slots = (declared.taskSlots ?? 0) + (declared.durableSlots ?? 0) + (declared.concurrency ?? 0);
  return slots === 0 ? applicationPostgresDefaultPoolMax : bounded(slots + applicationPostgresPoolReserve, applicationPostgresComputedPoolCap);
}

/** Stable identity used by every PostgreSQL managed-model adapter. */
export function applicationManagedModelIdentityKey(identity: unknown): string {
  return createHash('sha256')
    .update(canonicalJsonV1String(identity, canonicalJsonCompatibleV1Policy))
    .digest('hex');
}

/** Stable desired-value digest shared by mutation and reconciliation runtimes. */
export function applicationManagedModelDesiredDigest(value: unknown): string {
  return createHash('sha256')
    .update(canonicalJsonV1String(value, canonicalJsonCompatibleV1Policy))
    .digest('hex');
}

/**
 * Versioned PostgreSQL authority used by managed relational models. The tables
 * are database-global and model/application scoped, so ordinary generated
 * model migrations may install them before `.managed()` is replayed.
 */
export function applicationManagedModelPostgresMigrationSql(schema = 'public'): readonly string[] {
  const namespace = postgresIdentifier(schema, 'managed-model schema');
  const schemaLiteral = `'${schema.replaceAll("'", "''")}'`;
  const lifecycle = `${namespace}.archimancy_managed_model_lifecycle`;
  const invalidations = `${namespace}.archimancy_managed_model_invalidations`;
  const activations = `${namespace}.archimancy_managed_model_activations`;
  const guardedRelation = (relationName: string, ddl: string) => `DO $archimancy_managed_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${schemaLiteral} AND c.relname = '${relationName}'
  ) THEN
    ${ddl.trim().replace(/;+$/u, '')};
  END IF;
END
$archimancy_managed_ddl$`;
  return [
    `DO $archimancy_managed_schema$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = ${schemaLiteral}) THEN
    CREATE SCHEMA IF NOT EXISTS ${namespace};
  END IF;
END
$archimancy_managed_schema$`,
    guardedRelation('archimancy_managed_model_lifecycle', `CREATE TABLE IF NOT EXISTS ${lifecycle} (
      application_id text NOT NULL,
      model_name text NOT NULL,
      identity_key text NOT NULL,
      identity jsonb NOT NULL,
      uid uuid NOT NULL,
      generation bigint NOT NULL CHECK (generation > 0),
      desired_digest text NOT NULL,
      resource_version bigint NOT NULL CHECK (resource_version > 0),
      status_schema_version text NOT NULL,
      status jsonb NOT NULL,
      conditions jsonb NOT NULL DEFAULT '[]'::jsonb,
      finalizers jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL,
      deletion_timestamp timestamptz,
      deletion_value jsonb,
      next_due_at timestamptz,
      invalidated boolean NOT NULL DEFAULT true,
      lease_fence bigint NOT NULL DEFAULT 0,
      lease_expires_at timestamptz,
      reconcile_id uuid,
      attempt integer NOT NULL DEFAULT 0,
      last_error text,
      PRIMARY KEY (application_id, model_name, identity_key),
      UNIQUE (application_id, model_name, uid)
    )`),
    guardedRelation('archimancy_managed_model_due_idx', `CREATE INDEX IF NOT EXISTS archimancy_managed_model_due_idx
      ON ${lifecycle} (application_id, model_name, invalidated, next_due_at, identity_key)`),
    `DO $archimancy_managed_col$
DECLARE
  rel oid;
BEGIN
  SELECT c.oid INTO rel FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = ${schemaLiteral} AND c.relname = 'archimancy_managed_model_lifecycle';
  IF rel IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = rel AND attname = 'deletion_value' AND NOT attisdropped
  ) THEN
    ALTER TABLE ${lifecycle} ADD COLUMN IF NOT EXISTS deletion_value jsonb;
  END IF;
END
$archimancy_managed_col$`,
    `DO $archimancy_managed_backfill$
BEGIN
  IF EXISTS (
    SELECT 1 FROM ${lifecycle}
    WHERE jsonb_typeof(status) = 'string'
       OR jsonb_typeof(conditions) = 'string'
       OR jsonb_typeof(finalizers) = 'string'
       OR (deletion_value IS NOT NULL AND jsonb_typeof(deletion_value) = 'string')
  ) THEN
    UPDATE ${lifecycle} SET
      status = CASE WHEN jsonb_typeof(status) = 'string' THEN (status #>> '{}')::jsonb ELSE status END,
      conditions = CASE WHEN jsonb_typeof(conditions) = 'string' THEN (conditions #>> '{}')::jsonb ELSE conditions END,
      finalizers = CASE WHEN jsonb_typeof(finalizers) = 'string' THEN (finalizers #>> '{}')::jsonb ELSE finalizers END,
      deletion_value = CASE
        WHEN deletion_value IS NOT NULL AND jsonb_typeof(deletion_value) = 'string'
          THEN (deletion_value #>> '{}')::jsonb
        ELSE deletion_value
      END
      WHERE jsonb_typeof(status) = 'string'
         OR jsonb_typeof(conditions) = 'string'
         OR jsonb_typeof(finalizers) = 'string'
         OR (deletion_value IS NOT NULL AND jsonb_typeof(deletion_value) = 'string');
  END IF;
END
$archimancy_managed_backfill$`,
    guardedRelation('archimancy_managed_model_invalidations', `CREATE TABLE IF NOT EXISTS ${invalidations} (
      sequence bigserial PRIMARY KEY,
      application_id text NOT NULL,
      model_name text NOT NULL,
      identity_key text NOT NULL,
      generation bigint NOT NULL,
      resource_version bigint NOT NULL,
      recorded_at timestamptz NOT NULL,
      UNIQUE (application_id, model_name, identity_key, resource_version)
    )`),
    `DO $archimancy_managed_inv_col$
DECLARE
  rel oid;
BEGIN
  SELECT c.oid INTO rel FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = ${schemaLiteral} AND c.relname = 'archimancy_managed_model_invalidations';
  IF rel IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = rel AND attname = 'resource_version' AND NOT attisdropped
  ) THEN
    ALTER TABLE ${invalidations} ADD COLUMN IF NOT EXISTS resource_version bigint;
  END IF;
  IF EXISTS (SELECT 1 FROM ${invalidations} WHERE resource_version IS NULL) THEN
    UPDATE ${invalidations} SET resource_version = generation WHERE resource_version IS NULL;
  END IF;
  IF rel IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = rel AND attname = 'resource_version' AND NOT attnotnull AND NOT attisdropped
  ) THEN
    ALTER TABLE ${invalidations} ALTER COLUMN resource_version SET NOT NULL;
  END IF;
END
$archimancy_managed_inv_col$`,
    guardedRelation('archimancy_managed_model_invalidation_version_uq', `CREATE UNIQUE INDEX IF NOT EXISTS archimancy_managed_model_invalidation_version_uq
      ON ${invalidations} (application_id, model_name, identity_key, resource_version)`),
    guardedRelation('archimancy_managed_model_activations', `CREATE TABLE IF NOT EXISTS ${activations} (
      application_id text NOT NULL,
      model_name text NOT NULL,
      status_schema_version text NOT NULL,
      cursor jsonb,
      activated_count bigint NOT NULL DEFAULT 0,
      completed boolean NOT NULL DEFAULT false,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY (application_id, model_name)
    )`),
  ];
}

function postgresIdentifier(value: string, label: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value)) {
    throw new Error(`${label} must be a PostgreSQL identifier.`);
  }
  return `"${value.replaceAll('"', '""')}"`;
}
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { canonicalJsonCompatibleV1Policy, canonicalJsonV1String } from '@archimancy/core';

export { createApplicationScopedPostgresSql } from './postgres-scoped-sql.js';
export { type ApplicationModelChangeLogExecute, applicationModelChangeLogMigrationStatements, applicationModelChangePositionFunction, positionApplicationModelChanges } from './model-change-log.js';

/**
 * The transaction-local settings (`set_config(..., true)`) the framework has installed in each open transaction, so
 * that the model calls of one transaction install its admitted context once rather than once a call. A savepoint
 * rollback reverts settings made after the savepoint, so whoever rolls one back restores (or forgets) the record.
 */
const installedTransactionSettings = new WeakMap<object, Map<string, string>>();

/** Installs the settings in one statement, skipping those the transaction already holds with the same value. */
export async function installApplicationPostgresTransactionSettings(
  transaction: ApplicationPostgresTransactionSql,
  settings: Iterable<readonly [setting: string, value: string]>,
): Promise<void> {
  const held = installedTransactionSettings.get(transaction);
  const changed = [...settings].filter(([setting, value]) => held?.get(setting) !== value);
  if (changed.length === 0) return;
  await transaction.unsafe(
    `SELECT ${changed.map((_, index) => `set_config($${2 * index + 1}, $${2 * index + 2}, true)`).join(', ')}`,
    changed.flat(),
  );
  const next = held ?? new Map<string, string>();
  for (const [setting, value] of changed) next.set(setting, value);
  installedTransactionSettings.set(transaction, next);
}

/** The settings the transaction holds now, to restore when it rolls back to a savepoint taken here. */
export function applicationPostgresTransactionSettingsCheckpoint(transaction: object): ReadonlyMap<string, string> {
  return new Map(installedTransactionSettings.get(transaction));
}

/** Restores the record after a rollback to the savepoint whose checkpoint this is. */
export function restoreApplicationPostgresTransactionSettings(transaction: object, checkpoint: ReadonlyMap<string, string>): void {
  installedTransactionSettings.set(transaction, new Map(checkpoint));
}

const activePostgresQueryCancelSignal = new AsyncLocalStorage<AbortSignal | undefined>();

/** @internal Runs `operation` with a framework-owned AbortSignal that cancels in-flight PostgreSQL queries (or clears it when `undefined`). */
export function runWithPostgresQueryCancelSignal<TResult>(signal: AbortSignal | undefined, operation: () => TResult): TResult {
  return activePostgresQueryCancelSignal.run(signal, operation);
}

/** @internal Returns the active framework PostgreSQL query-cancellation AbortSignal, if any. */
export function currentPostgresQueryCancelSignal(): AbortSignal | undefined {
  return activePostgresQueryCancelSignal.getStore();
}

/** Forgets the record, so the next call installs again: after a savepoint the framework did not checkpoint settles. */
export function forgetApplicationPostgresTransactionSettings(transaction: object): void {
  installedTransactionSettings.delete(transaction);
}
