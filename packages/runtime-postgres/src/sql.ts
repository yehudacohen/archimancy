import {
  type ApplicationPostgresClientOptions,
  type ApplicationPostgresSql,
  type ApplicationPostgresTransactionSql,
  applicationPostgresPoolOptions,
  applicationPostgresTransactionPooled,
} from '@archimancy/archimancy/postgres-runtime-contract';
import type { ApplicationProviderPrivatePostgresRuntime } from '@archimancy/archimancy';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres, { type TransactionSql } from 'postgres';
import { createApplicationPostgresSqlFromNative, postgresTransactionDatabase } from './native-sql.js';
import { type ApplicationPostgresPoolCodecs, leaseApplicationPostgresPool } from './shared-pool.js';

export {
  type ApplicationPostgresPoolCodecs,
  applicationPostgresSharedPoolOptions,
  leaseApplicationPostgresPool,
} from './shared-pool.js';
import { defineCapabilityMethod, EffectContractSchemaVersion, type CapabilityEffectMethod, type JsonObject, type RuntimeSchema } from '@archimancy/core';

/** Private connected client supplied by the admitted deployment runtime. */
export interface ApplicationPostgresRoleObservationRuntime {
  readonly value: Pick<ApplicationPostgresSql, 'unsafe'>;
}

/**
 * Bind a restricted-role observation to an exact provider contribution.
 * Invoke through the shared effect runner under current endpoint/credential
 * authority. The observation is not proof of application/schema readiness.
 */
export function createApplicationPostgresRoleObservationMethod(options: {
  readonly application: string;
  readonly planDigest: string;
  readonly database: string;
  readonly role: string;
  readonly inputSchema: RuntimeSchema<JsonObject>;
  readonly resultSchema: RuntimeSchema<JsonObject>;
}): CapabilityEffectMethod<JsonObject, JsonObject, ApplicationPostgresRoleObservationRuntime> {
  const { application, planDigest, database, role } = options;
  if (!/^sha256:[a-f0-9]{64}$/u.test(planDigest) || !database.trim() || !role.trim()) {
    throw new Error('PostgreSQL role observation requires an exact plan and runtime identity.');
  }
  const inputSchema = Object.freeze({ ...options.inputSchema });
  const resultSchema = Object.freeze({ ...options.resultSchema });
  const validateInput = inputSchema.validate.bind(inputSchema);
  const matches = (value: JsonObject) => value.planDigest === planDigest && Object.keys(value).length === 1;
  return defineCapabilityMethod({
    effect: {
      apiVersion: EffectContractSchemaVersion,
      identity: { application, capability: 'PostgresRuntimeIdentity', method: 'observe', revision: 'v1' },
      input: { ...inputSchema, validate(value) {
        const checked = validateInput(value);
        if (!checked.ok) return checked;
        if (!matches(checked.value)) return { ok: false, error: {
          code: 'SCHEMA_INVALID', message: 'PostgreSQL role observation input does not match its admitted plan.', severity: 'error', context: {},
        } };
        return checked;
      } },
      result: resultSchema,
      guarantees: ['unfencedExternal'],
      authority: { operationId: 'deployment.readiness', reauthorizeOnRetry: true },
      idempotency: { mode: 'none' }, fencing: { mode: 'none' },
      receipt: { authority: 'framework', observation: 'unsupported' },
      retry: { mode: 'never', maximumAttempts: 1 }, cancellation: { mode: 'unsupported' },
    },
    async invoke(input, runtime) {
      if (!matches(input)) throw new Error('PostgreSQL role observation input does not match its admitted plan.');
      const observed = await assertApplicationPostgresRestrictedRole(runtime.value, { database, role });
      return { planDigest, ...observed, restrictedRole: true, observedAt: new Date().toISOString() };
    },
  });
}

/**
 * Verify the connected session's restricted runtime identity without changing it.
 * The caller owns endpoint/credential admission and bounded client lifecycle.
 * This does not prove application schema readiness, tenant policies or table ACLs.
 */
export async function assertApplicationPostgresRestrictedRole(
  sql: Pick<ApplicationPostgresSql, 'unsafe'>,
  expected: { readonly database: string; readonly role: string },
): Promise<{ readonly database: string; readonly role: string }> {
  const { database, role } = expected;
  const query = sql.unsafe.bind(sql);
  if (!database.trim() || !role.trim()) throw new Error('PostgreSQL runtime identity requires an explicit database and role.');
  try {
    const rows = await query(`SELECT pg_catalog.current_database() AS database, current_user AS role,
      session_user AS session_role, pg_catalog.current_setting('row_security') AS row_security,
      r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication,
      r.rolinherit, r.rolcanlogin,
      EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid) AS has_membership
      FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`);
    const observed = rows[0];
    if (rows.length !== 1 || !observed || observed.database !== database || observed.role !== role
      || observed.session_role !== role || observed.row_security !== 'on' || observed.rolcanlogin !== true
      || [observed.rolsuper, observed.rolbypassrls, observed.rolcreatedb, observed.rolcreaterole,
        observed.rolreplication, observed.rolinherit, observed.has_membership].some(value => value !== false)) {
      throw new Error('Unqualified runtime role.');
    }
    return Object.freeze({ database, role });
  } catch {
    // Provider errors may contain connection or credential details.
    throw new Error('PostgreSQL restricted runtime identity could not be verified.');
  }
}

/**
 * A lease on this process's shared pool for `url` (see `leaseApplicationPostgresPool`). Its `end()` ends the lease;
 * the pool closes with its last lease. Pool size comes from the process (`ARCHIMANCY_POSTGRES_POOL_MAX`), not from
 * `options`, which older callers still pass.
 */
export function createApplicationPostgresSql(url: string, _options: ApplicationPostgresClientOptions = {}): ApplicationPostgresSql {
  return createApplicationPostgresSqlFromNative(leaseApplicationPostgresPool(postgres, url));
}

/** A relational (Drizzle) view of this process's shared pool for `url`. */
export function createApplicationPostgresDrizzle(url: string, _options: ApplicationPostgresClientOptions = {}) {
  const native = leaseApplicationPostgresPool(postgres, url, { codecs: 'relational' });
  return {
    client: createApplicationPostgresSqlFromNative(native),
    database: drizzle(native),
  };
}

/**
 * The driver client of a lease on this process's shared pool for `url`, for generated workloads and stores that use
 * the driver directly. `codecs: 'relational'` for a client that Drizzle wraps.
 */
export function leaseApplicationPostgresClient(url: string, options: { readonly codecs?: ApplicationPostgresPoolCodecs } = {}) {
  return leaseApplicationPostgresPool(postgres, url, options.codecs ? { codecs: options.codecs } : {});
}

/** Generated selected-workload adapter. Keep only the owner's end operation
 * outside the constructor-facing runtime. */
export function createApplicationProviderPrivatePostgresRuntime(
  url: string,
  database: string,
  _options: ApplicationPostgresClientOptions = {},
): { readonly runtime: ApplicationProviderPrivatePostgresRuntime; readonly end: ApplicationPostgresSql['end'] } {
  const native = leaseApplicationPostgresPool(postgres, url);
  const dialect = new PgDialect();
  const sql: ApplicationProviderPrivatePostgresRuntime['sql'] = {
    // typecast: the postgres-js generic is wider than this stable boundary.
    unsafe: native.unsafe.bind(native) as ApplicationPostgresSql['unsafe'],
    // Wrap the awaited result so postgres-js's array-of-promises overload
    // does not reinterpret the callback's generic result type.
    begin: async operation => {
      const { value } = await native.begin(async transaction => ({
        value: await operation(Object.freeze({
          // typecast: same stable wire call signatures as the root SQL boundary above.
          unsafe: transaction.unsafe.bind(transaction) as ApplicationPostgresTransactionSql['unsafe'],
          json: transaction.json.bind(transaction),
        })),
      }));
      return value;
    },
  };
  let relational: ReturnType<typeof postgres> | undefined;
  let ending: Promise<void> | undefined;
  const transaction: ApplicationProviderPrivatePostgresRuntime['transaction'] = async (operation, config) => {
    if (ending) throw new Error('ARCHIMANCY_PRIVATE_POSTGRES_RUNTIME_CLOSED');
    // Drizzle configures the postgres-js codecs for the entire client. Keep
    // those codecs off the legacy SQL pool, especially its JSON encoders.
    // The typed pool is lazy and uses the same selected endpoint and role.
    // biome-ignore lint/suspicious/noAssignInExpressions: memoizes the shared value on first use.
    const client = relational ??= drizzle(leaseApplicationPostgresPool(postgres, url, { codecs: 'relational' })).$client;
    const { value } = await client.begin(async driver => ({
      value: await withScopedPostgresTransaction(driver, async scoped => {
        const db = postgresTransactionDatabase(scoped, dialect);
        if (config) await db.setTransaction(config);
        return operation(db);
      }),
    }));
    return value;
  };
  const end: ApplicationPostgresSql['end'] = closeOptions => {
    ending ??= (async () => {
      const clients = relational ? [native, relational] : [native];
      const outcomes = await Promise.allSettled(clients.map(async client => client.end(closeOptions)));
      const errors = outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : []);
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, 'Provider-private PostgreSQL retirement failed.');
    })();
    return ending;
  };
  return { runtime: Object.freeze({ sql: Object.freeze(sql), database, transaction }), end };
}

/**
 * LISTEN on one channel through its own connection, for framework loops that
 * wake on a notification (the runtime secret custodian). The payload is
 * passed through; `unlisten` stops listening and closes the connection.
 */
export async function listenApplicationPostgresChannel(
  url: string, channel: string, onNotify: (payload: string) => void,
): Promise<{ readonly unlisten: () => Promise<void> }> {
  if (!/^[a-z_][a-z0-9_]{0,62}$/u.test(channel)) throw new Error('ARCHIMANCY_POSTGRES_CHANNEL_INVALID');
  // A transaction-mode pooler gives a connection no session, so a notification would never arrive.
  if (applicationPostgresTransactionPooled()) throw new Error('ARCHIMANCY_POSTGRES_LISTEN_POOLED');
  // A dedicated client, never the shared pool: LISTEN pins its session.
  const native = postgres(url, applicationPostgresPoolOptions({ max: 1 }));
  try {
    const subscription = await native.listen(channel, onNotify);
    return Object.freeze({ async unlisten() {
      try { await subscription.unlisten(); } finally { await native.end({ timeout: 5 }); }
    } });
  } catch (error) {
    await native.end({ timeout: 5 }).catch(() => undefined);
    throw error;
  }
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

function readSafeErrorProperty(value: object, key: string): unknown {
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
    const code = readSafeErrorProperty(current, 'code');
    const sqlState = readSafeErrorProperty(current, 'sqlState');
    const message = readSafeErrorProperty(current, 'message');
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
    current = readSafeErrorProperty(current, 'cause');
  }
  return false;
}

/** Retry metadata emitted when `retryTransientPostgresStartup` schedules another attempt. */
export interface RetryTransientPostgresStartupInfo {
  readonly attempt: number;
  readonly delayMs: number;
  readonly elapsedMs: number;
  readonly error: unknown;
  readonly label?: string;
}

/** Options controlling bounded exponential backoff for transient PostgreSQL startup errors. */
export interface RetryTransientPostgresStartupOptions {
  /** Maximum total elapsed time before rethrowing the latest transient error. Defaults to `30_000`. */
  readonly maxElapsedMs?: number;
  /** Initial retry delay in milliseconds before jitter. Defaults to `250`. */
  readonly initialDelayMs?: number;
  /** Maximum retry delay cap in milliseconds before jitter. Defaults to `2_000`. */
  readonly maxDelayMs?: number;
  /** Optional non-secret label included in default structured retry logs. */
  readonly label?: string;
  /** Optional retry hook; when omitted, emits a non-secret JSON log line to `console.warn`. */
  readonly onRetry?: (info: RetryTransientPostgresStartupInfo) => void;
  /** Optional sleep function for deterministic testing. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Optional clock function returning milliseconds for deterministic testing. */
  readonly now?: () => number;
  /** Optional random source returning `[0, 1)` for jitter. */
  readonly random?: () => number;
}

/**
 * Retries a PostgreSQL startup operation with bounded exponential backoff and
 * jitter only when it fails with a transient connection/restart error.
 * Permanent errors (e.g. `28P01`, `3D000`, schema or config errors) are
 * rethrown immediately on the first attempt with zero delay.
 */
export async function retryTransientPostgresStartup<T>(
  operation: () => Promise<T>,
  options: RetryTransientPostgresStartupOptions = {},
): Promise<T> {
  const maxElapsedMs = options.maxElapsedMs ?? 30_000;
  const initialDelayMs = options.initialDelayMs ?? 250;
  const maxDelayMs = options.maxDelayMs ?? 2_000;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? (() => Math.random());
  const startedAt = now();
  let attempt = 0;
  let baseDelayMs = initialDelayMs;
  while (true) {
    attempt += 1;
    try {
      return await operation();
    } catch (error) {
      if (!isTransientPostgresConnectionError(error)) {
        throw error;
      }
      const elapsedMs = Math.max(0, now() - startedAt);
      const remainingMs = maxElapsedMs - elapsedMs;
      if (remainingMs <= 0) {
        throw error;
      }
      const jittered = Math.max(1, Math.round(baseDelayMs * (0.5 + random() * 0.5)));
      const delayMs = Math.min(jittered, maxDelayMs, remainingMs);
      if (options.onRetry) {
        options.onRetry({
          attempt,
          delayMs,
          elapsedMs,
          error,
          ...(options.label !== undefined ? { label: options.label } : {}),
        });
      } else {
        const code = error && typeof error === 'object'
          ? readSafeErrorProperty(error, 'code') ?? readSafeErrorProperty(error, 'sqlState')
          : undefined;
        console.warn(JSON.stringify({
          event: 'archimancy-postgres-startup-retry',
          ...(options.label !== undefined ? { label: options.label } : {}),
          attempt,
          delayMs,
          elapsedMs,
          ...(typeof code === 'string' && /^[0-9A-Z_]+$/u.test(code) ? { code } : {}),
        }));
      }
      await sleep(delayMs);
      baseDelayMs = Math.min(maxDelayMs, baseDelayMs * 2);
    }
  }
}

type PostgresTransactionDriver = Pick<TransactionSql, 'unsafe' | 'savepoint'>;

async function withScopedPostgresTransaction<T>(
  driver: TransactionSql,
  operation: (scoped: PostgresTransactionDriver) => Promise<T>,
): Promise<T> {
  let open = true;
  const assertOpen = () => {
    if (!open) throw new Error('ARCHIMANCY_PRIVATE_POSTGRES_TRANSACTION_CLOSED');
  };
  const scoped: PostgresTransactionDriver = {
    unsafe: (...args) => {
      assertOpen();
      return driver.unsafe(...args);
    },
    // Drizzle uses the callback-only savepoint form.
    // typecast: postgres-js also declares a named and tagged-template overload.
    savepoint: ((work: (transaction: PostgresTransactionDriver) => Promise<unknown>) => {
      assertOpen();
      return driver.savepoint(transaction => withScopedPostgresTransaction(transaction, work));
    }) as TransactionSql['savepoint'],
  };
  try { return await operation(scoped); }
  finally { open = false; }
}
