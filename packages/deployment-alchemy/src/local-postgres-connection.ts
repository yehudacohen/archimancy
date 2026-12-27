import { applicationLocalSqlRetirement } from './local-sql-retirement.js';
import { readFile } from 'node:fs/promises';
import * as Redacted from 'effect/Redacted';
import postgres from 'postgres';
import { readApplicationLocalPostgresArtifacts } from './local-postgres-artifacts.js';
import { isLocalPostgresRuntimeRole } from './local-postgres-bootstrap.js';

/**
 * @internal Resolve the restricted native connection only at an admitted runtime
 * boundary. The physical graph must authorize the endpoint and consumer first.
 * This function does not select a provider or grant database/network authority.
 * Its resolved value must never enter Alchemy props, outputs or persisted state.
 */
export async function applicationLocalPostgresRuntimeConnection(input: {
  readonly artifactDirectory: string;
  readonly hostname: '127.0.0.1' | 'host.docker.internal';
  readonly port: number;
}): Promise<Readonly<{ role: string; connection: Redacted.Redacted<string> }>> {
  try {
    // Retain the endpoint checked before credential I/O; caller mutation must not redirect it.
    const { artifactDirectory, hostname, port } = input;
    if (!['127.0.0.1', 'host.docker.internal'].includes(hostname)
      || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid native database endpoint.');
    }
    const artifacts = await readApplicationLocalPostgresArtifacts(artifactDirectory);
    const password = await readFile(artifacts.runtimeBootstrap.credentialFile, 'utf8');
    if (!password || /[\r\n\0]/u.test(password)) throw new Error('Invalid runtime credential.');
    const url = new URL('postgresql://127.0.0.1/archimancy');
    url.hostname = hostname;
    url.port = String(port);
    url.username = artifacts.runtimeRole;
    // WHATWG URL setters preserve literal percent signs. Encode the raw value
    // explicitly so PostgreSQL clients can safely percent-decode it once.
    url.password = encodeURIComponent(password);
    return Object.freeze({ role: artifacts.runtimeRole, connection: Redacted.make(url.toString()) });
  } catch {
    throw new Error('Native PostgreSQL runtime connection could not be admitted; credential details are withheld.');
  }
}

interface RestrictedRoleRow {
  readonly role: string;
  readonly database: string;
  readonly canLogin: boolean;
  readonly superuser: boolean;
  readonly bypassRls: boolean;
  readonly createDb: boolean;
  readonly createRole: boolean;
  readonly replication: boolean;
  readonly inherit: boolean;
  readonly memberships: number;
  readonly rowSecurity: string;
}

/**
 * Ephemeral, process-local runtime binding issued only after restricted SQL
 * readiness. The credential-bearing value is closure-held and deliberately
 * absent from enumerable state, plans, receipts and provider outputs.
 */
export interface ApplicationLocalPostgresRuntimeBindingCapability {
  readonly apiVersion: 'archimancy.localPostgresRuntimeBinding/v1alpha1';
  readonly endpoint: {
    readonly protocol: 'postgresql';
    readonly hostname: '127.0.0.1' | 'host.docker.internal';
    readonly port: number;
  };
  /** The database's runtime role (`applicationPostgresRoleNames`, or the legacy name of a retained database). */
  readonly role: string;
  readonly database: 'archimancy';
  environmentValue(): string;
}

const issuedRuntimeBindings = new WeakSet<object>();

/** @internal Pure capability wrapper; SQL readiness owns when it may be issued. */
export function applicationLocalPostgresRuntimeBindingCapability(input: {
  readonly hostname: '127.0.0.1' | 'host.docker.internal';
  readonly port: number;
  readonly role: string;
  readonly connection: Redacted.Redacted<string>;
}): ApplicationLocalPostgresRuntimeBindingCapability {
  const hostname = input.hostname;
  const port = input.port;
  const role = input.role;
  const connection = Redacted.value(input.connection);
  if (!['127.0.0.1', 'host.docker.internal'].includes(hostname)
    || !Number.isInteger(port) || port < 1 || port > 65535 || !isLocalPostgresRuntimeRole(role)) {
    throw new Error('LOCAL_POSTGRES_RUNTIME_PROJECTION_INVALID');
  }
  const value = () => connection;
  const capability: ApplicationLocalPostgresRuntimeBindingCapability = {
    apiVersion: 'archimancy.localPostgresRuntimeBinding/v1alpha1',
    endpoint: Object.freeze({ protocol: 'postgresql', hostname, port }),
    role,
    database: 'archimancy',
    environmentValue: value,
  };
  Object.defineProperty(capability, 'environmentValue', {
    enumerable: false,
    configurable: false,
    writable: false,
    value: capability.environmentValue,
  });
  issuedRuntimeBindings.add(capability);
  return Object.freeze(capability);
}

interface RestrictedReadinessDiagnostic {
  readonly phase: 'query' | 'row-count' | 'role-policy' | 'close';
  readonly check?: string;
  readonly sqlState?: string;
  readonly cleanupFailed?: boolean;
}
function restrictedRoleCheck(row: RestrictedRoleRow | undefined, role: string): string | undefined {
  if (!row) return 'row-missing';
  const expected: RestrictedRoleRow = { role, database: 'archimancy', canLogin: true,
    superuser: false, bypassRls: false, createDb: false, createRole: false, replication: false,
    inherit: false, memberships: 0, rowSecurity: 'on' };
  for (const key of Object.keys(expected)) {
    if (Reflect.get(row, key) !== Reflect.get(expected, key)) return key;
  }
  return undefined;
}
// PostgreSQL17 AppendixA classes; unknown/custom classes and transport codes
// are omitted rather than mislabelled. This is a class filter, not an exhaustive
// individual-code registry: https://www.postgresql.org/docs/17/errcodes-appendix.html
const postgresSqlStateClasses = new Set(['00', '01', '02', '03', '08', '09', '0A', '0B', '0F', '0L', '0P', '0Z',
  '20', '21', '22', '23', '24', '25', '26', '27', '28', '2B', '2D', '2F', '34', '38', '39', '3B', '3D', '3F',
  '40', '42', '44', '53', '54', '55', '57', '58', 'F0', 'HV', 'P0', 'XX']);
/** Only own data-property PostgreSQL-class-shaped codes; no raw driver details. */
function readinessSqlState(cause: unknown): string | undefined {
  if (!cause || typeof cause !== 'object') return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(cause, 'code');
  const value: unknown = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  return typeof value === 'string' && value.length === 5 && /^[0-9A-Z]{5}$/u.test(value)
    && postgresSqlStateClasses.has(value.slice(0, 2)) ? value : undefined;
}
// The server is starting, recovering or shutting down (57P01-57P03), or the
// connection was refused or dropped before it could answer (connection-exception
// codes 08000/08001/08003/08004/08006/08007, transport codes, 08P01 only for
// transient PgBouncer connect/login/availability messages, or narrow PgBouncer
// server_login_retry messages). Another attempt can succeed; a protocol error,
// role or policy answer cannot change by retrying.
const transientSqlStates = new Set([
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
const transientTransportCodes = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECT_TIMEOUT',
]);
const transientPgBouncerLoginRetryPattern = /server_login_retry|server login has been failing/iu;
const transient08P01MessagePattern = /server_login_retry|server login has been failing|server conn crashed|pgbouncer cannot connect to server|connect failed|connect timeout|server_connect_timeout|client_login_timeout|query_wait_timeout|server closed the connection unexpectedly|cannot connect now|too many clients|no more connections allowed|database system is starting up|database system is in recovery|database system is shutting down/iu;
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
function transientReadinessCause(cause: unknown): boolean {
  const seen = new Set<object>();
  let current: unknown = cause;
  for (let depth = 0; depth <= 6 && current !== null && typeof current === 'object'; depth += 1) {
    if (seen.has(current)) return false;
    seen.add(current);
    const sqlState = readinessSqlState(current);
    if (sqlState && transientSqlStates.has(sqlState)) return true;
    const message = readSafeErrorProperty(current, 'message');
    const messageText = typeof message === 'string' ? message : '';
    for (const key of ['code', 'sqlState']) {
      const value = readSafeErrorProperty(current, key);
      if (typeof value !== 'string') continue;
      if (transientSqlStates.has(value) || transientTransportCodes.has(value)) return true;
      if (value === '08P01' && transient08P01MessagePattern.test(messageText)) return true;
    }
    if (messageText && transientPgBouncerLoginRetryPattern.test(messageText)) return true;
    current = readSafeErrorProperty(current, 'cause');
  }
  return false;
}
/** Host policy bound for a starting server to answer one readiness probe. */
const transientReadinessDeadlineMs = 30_000;
/**
 * Repeats one complete probe attempt (its own connection, query and close)
 * while its query fails transiently, within the deadline. Any other outcome,
 * including the last transient failure at the deadline, is returned as is.
 */
async function withTransientReadinessRetry(attempt: () => Promise<{ readonly failure?: RestrictedReadinessDiagnostic; readonly transient?: boolean }>,
  authorityLost?: AbortSignal): Promise<{ readonly failure?: RestrictedReadinessDiagnostic }> {
  const deadline = performance.now() + transientReadinessDeadlineMs;
  for (let delay = 50; ; delay = Math.min(delay * 2, 1_000)) {
    const result = await attempt();
    if (!result.transient || authorityLost?.aborted || performance.now() + delay >= deadline) return result;
    await new Promise(resolve => setTimeout(resolve, delay));
  }
}
function restrictedReadinessError(diagnostic: RestrictedReadinessDiagnostic): Error {
  // Keep the fixed outer message: the owning startup poll depends on this family.
  return Object.assign(new Error('LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID'),
    Object.freeze({ ...diagnostic, ...(diagnostic.sqlState ? { code: diagnostic.sqlState } : {}) }));
}
const restrictedRoleRows = (
  sql: ReturnType<typeof postgres>,
  allowedBookkeepingOwnerRole?: string,
) => (
  allowedBookkeepingOwnerRole
    ? sql<RestrictedRoleRow[]>`SELECT current_user AS role,
      current_database() AS database, r.rolcanlogin AS "canLogin",
      r.rolsuper AS "superuser", r.rolbypassrls AS "bypassRls",
      r.rolcreatedb AS "createDb", r.rolcreaterole AS "createRole", r.rolreplication AS replication,
      r.rolinherit AS inherit,
      (SELECT count(*)::integer FROM pg_auth_members m
        JOIN pg_roles g ON g.oid = m.roleid
        WHERE m.member = r.oid
          AND NOT (
            g.rolname = ${allowedBookkeepingOwnerRole}
            AND NOT g.rolcanlogin AND NOT g.rolsuper AND NOT g.rolbypassrls
            AND NOT g.rolcreatedb AND NOT g.rolcreaterole AND NOT g.rolreplication
            AND NOT g.rolinherit
            AND NOT EXISTS (SELECT 1 FROM pg_auth_members nested WHERE nested.member = g.oid)
          )
      ) AS memberships,
      current_setting('row_security') AS "rowSecurity"
      FROM pg_roles r WHERE r.rolname = current_user`
    : sql<RestrictedRoleRow[]>`SELECT current_user AS role,
      current_database() AS database, r.rolcanlogin AS "canLogin",
      r.rolsuper AS "superuser", r.rolbypassrls AS "bypassRls",
      r.rolcreatedb AS "createDb", r.rolcreaterole AS "createRole", r.rolreplication AS replication,
      r.rolinherit AS inherit,
      (SELECT count(*)::integer FROM pg_auth_members WHERE member = r.oid) AS memberships,
      current_setting('row_security') AS "rowSecurity"
      FROM pg_roles r WHERE r.rolname = current_user`
);

/**
 * @internal Readiness of one workload's own login role
 * (docs/per-workload-postgres-roles.md): it logs in, holds the same restricted
 * flags as the runtime role and owns no relation, so it cannot change schemas
 * or grants. Never returns rows or the connection.
 */
export async function assertApplicationLocalPostgresWorkloadRole(
  url: string,
  role: string,
  authorityLost?: AbortSignal,
  options?: { readonly allowedBookkeepingOwnerRole?: string },
): Promise<void> {
  authorityLost?.throwIfAborted();
  const { failure } = await withTransientReadinessRetry(async () => {
    const sql = postgres(url, { max: 1, connect_timeout: 5, idle_timeout: 1, prepare: false });
    const retirement = applicationLocalSqlRetirement(sql, 2, authorityLost);
    let failure: RestrictedReadinessDiagnostic | undefined;
    let transient = false;
    try {
      const rows = await restrictedRoleRows(sql, options?.allowedBookkeepingOwnerRole);
      const owned = await sql<{ count: number }[]>`SELECT count(*)::integer AS count FROM pg_class WHERE relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)`;
      const check = rows.length !== 1 ? 'exactly-one-role-row' : restrictedRoleCheck(rows[0], role) ?? (owned[0]?.count === 0 ? undefined : 'owns-relations');
      if (check) failure = { phase: 'role-policy', check };
    } catch (cause) {
      const sqlState = readinessSqlState(cause);
      failure = { phase: 'query', ...(sqlState ? { sqlState } : {}) };
      transient = transientReadinessCause(cause);
    }
    try { await retirement.close(); }
    catch { failure = { ...(failure ?? { phase: 'close' }), cleanupFailed: true }; transient = false; }
    return failure ? { failure, transient } : {};
  }, authorityLost);
  authorityLost?.throwIfAborted();
  if (failure) throw Object.assign(restrictedReadinessError(failure), { workloadRole: true });
}

/** Fixed readiness plus an ephemeral connection capability for the API-owned launcher. */
export async function observeApplicationLocalPostgresRestrictedRuntime(input: {
  readonly artifactDirectory: string;
  readonly hostname: '127.0.0.1' | 'host.docker.internal';
  readonly port: number;
}, authorityLost?: AbortSignal): Promise<ApplicationLocalPostgresRuntimeBindingCapability> {
  authorityLost?.throwIfAborted();
  // One immutable snapshot must authorize both the SQL connection and the
  // capability metadata issued after the asynchronous readiness boundary.
  const endpoint = Object.freeze({
    artifactDirectory: input.artifactDirectory,
    hostname: input.hostname,
    port: input.port,
  });
  const { role, connection } = await applicationLocalPostgresRuntimeConnection(endpoint);
  authorityLost?.throwIfAborted();
  let closeFailed = false;
  const { failure } = await withTransientReadinessRetry(async () => {
    const sql = postgres(Redacted.value(connection), { max: 1, connect_timeout: 5, idle_timeout: 1, prepare: false });
    const retirement = applicationLocalSqlRetirement(sql, 2, authorityLost);
    let failure: RestrictedReadinessDiagnostic | undefined;
    let transient = false;
    try {
      authorityLost?.throwIfAborted();
      const allowedBookkeepingOwnerRole = /^archimancy_r_[0-9a-f]{20}$/u.test(role)
        ? role.replace(/^archimancy_r_/u, 'archimancy_bk_')
        : undefined;
      const rows = await restrictedRoleRows(sql, allowedBookkeepingOwnerRole);
      if (rows.length !== 1) failure = { phase: 'row-count', check: 'exactly-one-role-row' };
      else {
        const check = restrictedRoleCheck(rows[0], role);
        if (check) failure = { phase: 'role-policy', check };
      }
    } catch (cause) {
      const sqlState = readinessSqlState(cause);
      failure = { phase: 'query', ...(sqlState ? { sqlState } : {}) };
      transient = transientReadinessCause(cause);
    }
    try { await retirement.close(); }
    catch (cause) {
      closeFailed = true;
      transient = false;
      const sqlState = readinessSqlState(cause);
      failure = failure ? { ...failure, cleanupFailed: true }
        : { phase: 'close', cleanupFailed: true, ...(sqlState ? { sqlState } : {}) };
    }
    return failure ? { failure, transient } : {};
  }, authorityLost);
  if (authorityLost?.aborted) {
    if (closeFailed) throw new AggregateError([authorityLost.reason, restrictedReadinessError({ phase: 'close', cleanupFailed: true })],
      'Local restricted readiness cancellation and connection retirement failed.', { cause: authorityLost.reason });
    authorityLost.throwIfAborted();
  }
  if (failure) throw restrictedReadinessError(failure);
  return applicationLocalPostgresRuntimeBindingCapability({
    hostname: endpoint.hostname,
    port: endpoint.port,
    role,
    connection,
  });
}


/** Host-owned diagnostic bounds, independent of application topology. */
const maximumStartupWaitRows = 64;
export interface ApplicationLocalPostgresStartupWaitObservation {
  readonly state: 'observed' | 'unavailable';
  readonly observedAtUnixMs: number;
  readonly elapsedMs: number;
  readonly reason?: 'binding-unissued' | 'currentness-or-query' | 'close';
  readonly sqlState?: string;
  readonly maximumConnections?: number;
  readonly activityTruncated?: boolean;
  readonly locksTruncated?: boolean;
  readonly activity?: readonly Readonly<{ pid: number; backendStartedAtUnixMs: number;
    state: string | null; waitEventType: string | null; waitEvent: string | null }>[];
  readonly locks?: readonly Readonly<{ pid: number; lockType: string; mode: string; granted: boolean;
    advisoryKey?: string; sameKeyGrantedPids?: readonly number[] }>[];
}
function waitField(row: unknown, name: string): unknown {
  if (!row || typeof row !== 'object') return undefined;
  const field = Object.getOwnPropertyDescriptor(row, name);
  return field && Object.hasOwn(field, 'value') ? field.value : undefined;
}
function waitNumber(row: unknown, name: string): number | undefined {
  const value = waitField(row, name);
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
function waitLabel(row: unknown, name: string): string | null {
  const value = waitField(row, name);
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9 _-]{0,63}$/u.test(value) ? value : null;
}

/**
 * @internal Fixed read-only snapshot at an owned startup failure, before child
 * disposal. The caller must re-prove the selected physical root and live epoch
 * at each frontier. No SQL, endpoint, credential, PID or role comes from a
 * diagnostic request. It is an observation, never a readiness/adoption grant.
 * Connection and SQL work are bounded by driver/server timeouts; custody checks
 * retain their existing semantics and are not claimed to have a hard deadline.
 */
export async function observeApplicationLocalPostgresStartupWaits(
  binding: ApplicationLocalPostgresRuntimeBindingCapability,
  assertCurrent: () => Promise<void>,
  signal?: AbortSignal,
): Promise<ApplicationLocalPostgresStartupWaitObservation> {
  const started = Date.now();
  const current = async () => {
    signal?.throwIfAborted();
    await assertCurrent();
    signal?.throwIfAborted();
  };
  const unavailable = (reason: NonNullable<ApplicationLocalPostgresStartupWaitObservation['reason']>, cause?: unknown) => {
    const sqlState = readinessSqlState(cause);
    return Object.freeze({ state: 'unavailable' as const, observedAtUnixMs: Date.now(), elapsedMs: Math.max(0, Date.now() - started), reason,
      ...(sqlState ? { sqlState } : {}) });
  };
  if (!issuedRuntimeBindings.has(binding)) return unavailable('binding-unissued');
  let sql: ReturnType<typeof postgres> | undefined;
  let observation: ApplicationLocalPostgresStartupWaitObservation | undefined;
  const abort = () => {
    // Diagnostic connection only. Closing it cancels its own read transaction,
    // never an application backend or the owning lifecycle.
    try { if (sql) void sql.end({ timeout: 0 }).catch(() => {}); }
    catch { /* Optional diagnostic cleanup cannot break the primary failure. */ }
  };
  try {
    await current();
    sql = postgres(binding.environmentValue(), { max: 1, connect_timeout: 2, idle_timeout: 1, prepare: false,
      connection: { statement_timeout: 1500, default_transaction_read_only: true, search_path: 'pg_catalog' } });
    signal?.addEventListener('abort', abort, { once: true });
    observation = await sql.begin('read only', async transaction => {
      await current();
      const activity = await transaction.unsafe(`SELECT pid,
        pg_catalog.floor(extract(epoch FROM backend_start) * 1000)::float8 AS "backendStartedAtUnixMs",
        state, wait_event_type AS "waitEventType", wait_event AS "waitEvent",
        pg_catalog.current_setting('max_connections')::integer AS "maximumConnections"
        FROM pg_catalog.pg_stat_activity WHERE datname = pg_catalog.current_database() AND usename = current_user
          AND pid <> pg_catalog.pg_backend_pid() ORDER BY pid LIMIT 65`);
      await current();
      const locks = await transaction.unsafe(`SELECT l.pid, l.locktype AS "lockType", l.mode, l.granted,
          l.database AS "databaseId", l.classid, l.objid, l.objsubid
        FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
        WHERE a.datname = pg_catalog.current_database() AND a.usename = current_user AND a.pid <> pg_catalog.pg_backend_pid()
        ORDER BY l.pid, l.locktype, l.mode, l.granted LIMIT 65`);
      await current();
      const observedActivity = activity.slice(0, maximumStartupWaitRows).flatMap(row => {
        const pid = waitNumber(row, 'pid'), backendStartedAtUnixMs = waitNumber(row, 'backendStartedAtUnixMs');
        return pid && backendStartedAtUnixMs ? [Object.freeze({ pid, backendStartedAtUnixMs,
          state: waitLabel(row, 'state'), waitEventType: waitLabel(row, 'waitEventType'), waitEvent: waitLabel(row, 'waitEvent') })] : [];
      });
      const observedLocks = locks.slice(0, maximumStartupWaitRows).flatMap(row => {
        const pid = waitNumber(row, 'pid'), lockType = waitLabel(row, 'lockType'), mode = waitLabel(row, 'mode');
        const granted = waitField(row, 'granted');
        const keyValues = ['databaseId', 'classid', 'objid', 'objsubid'].map(name => waitField(row, name));
        const advisoryKey = lockType === 'advisory' && keyValues.every(value => typeof value === 'number'
          && Number.isSafeInteger(value) && value >= 0 && value <= 4294967295) ? keyValues.join(':') : undefined;
        return pid && lockType && mode && typeof granted === 'boolean' ? [{ pid, lockType, mode, granted,
          ...(advisoryKey ? { advisoryKey } : {}) }] : [];
      });
      const maximumConnections = waitNumber(activity[0], 'maximumConnections');
      return Object.freeze({ state: 'observed' as const, observedAtUnixMs: Date.now(), elapsedMs: Math.max(0, Date.now() - started),
        ...(maximumConnections ? { maximumConnections } : {}), activityTruncated: activity.length > maximumStartupWaitRows,
        locksTruncated: locks.length > maximumStartupWaitRows,
        activity: Object.freeze(observedActivity), locks: Object.freeze(observedLocks.map(lock => Object.freeze({ ...lock,
          ...(lock.advisoryKey ? { sameKeyGrantedPids: Object.freeze([...new Set(observedLocks.filter(holder => holder.granted
            && holder.advisoryKey === lock.advisoryKey).map(holder => holder.pid))]) } : {}) }))) });
    });
    await current();
  } catch (cause) { observation = unavailable('currentness-or-query', cause); }
  try { if (sql) await sql.end({ timeout: 1 }); }
  catch (cause) { observation = unavailable('close', cause); }
  signal?.removeEventListener('abort', abort);
  // A lost epoch may not publish even a successful earlier snapshot.
  try { await current(); } catch { return unavailable('currentness-or-query'); }
  return observation ?? unavailable('currentness-or-query');
}
