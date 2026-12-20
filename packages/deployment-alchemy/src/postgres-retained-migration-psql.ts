import { isApplicationPemCertificateBundle } from '@archimancy/deployment-contract';
import { isLocalPostgresRuntimeRole } from './local-postgres-bootstrap.js';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationFailureSqlState, registerApplicationFailureDiagnostic } from './application-failure-diagnostics.js';

/** @internal Diagnostic label from the existing selected migration planner. */
export type ApplicationPostgresMigrationPsqlAction =
  | 'apply-source-supplemental' | 'record-exact-adoption'
  | 'apply-archimancy-framework' | 'apply-after-framework'
  | 'apply-privileged-setup' | 'apply-workload-grants';

type PsqlFailureKind = 'process-exit' | 'executable-unavailable' | 'stdin' | 'early-exit';

const psqlActions = new Set<string>([
  'apply-source-supplemental', 'record-exact-adoption',
  'apply-archimancy-framework', 'apply-after-framework',
  'apply-privileged-setup', 'apply-workload-grants',
]);

/**
 * Bounded ASCII line projection, not retained stderr. PostgreSQL's sqlstate
 * verbosity emits no primary message/detail/context. Unknown or conflicting
 * output stays unknown; an observed code is diagnostic, never authority.
 */
function migrationSqlStateObservation() {
  let examinedBytes = 0;
  let line = '';
  let lineTooLong = false;
  let capacity = false;
  let observed: string | undefined;
  let firstStatementLine: number | undefined;
  let ambiguous = false;
  const finishLine = () => {
    if (!lineTooLong) {
      const match = /^(?:psql:<stdin>:([1-9][0-9]{0,9}): )?(?:ERROR|FATAL|PANIC): {1,2}([0-9A-Z]{5})\r?$/u.exec(line);
      const code = applicationFailureSqlState(match?.[2]);
      if (code) {
        if (observed && observed !== code) ambiguous = true;
        if (observed === undefined) {
          observed = code;
          // Associate only the FIRST accepted SQLSTATE line. A later prefixed
          // line cannot invent a coordinate for an earlier unprefixed error.
          if (match?.[1]) firstStatementLine = Number(match[1]);
        }
      }
    }
    line = '';
    lineTooLong = false;
  };
  return {
    write(value: Buffer) {
      const remaining = Math.max(0, 65_536 - examinedBytes);
      if (value.byteLength > remaining) capacity = true;
      for (const byte of value.subarray(0, remaining)) {
        examinedBytes++;
        if (byte === 10) finishLine();
        else if (line.length < 256 && !lineTooLong) line += String.fromCharCode(byte);
        else { line = ''; lineTooLong = true; }
      }
    },
    finish() {
      finishLine();
      const status: 'capacity' | 'ambiguous' | 'observed' | 'missing' = capacity ? 'capacity' : ambiguous ? 'ambiguous' : observed ? 'observed' : 'missing';
      return { status, sqlState: status === 'observed' ? observed ?? null : null,
        ...(status === 'observed' && firstStatementLine !== undefined ? { statementLine: firstStatementLine } : {}) };
    },
  };
}

/**
 * Package-internal psql effect used by retained migration reconciliation.
 * SQL is written only through stdin; process failures are reduced to stable,
 * credential-free diagnostics.
 */
export async function executeApplicationPostgresRetainedMigrationPsql(
  sql: string,
  connection: string,
  action?: ApplicationPostgresMigrationPsqlAction,
  authority?: ApplicationPostgresServerAuthority,
): Promise<void> {
  const canonical = canonicalApplicationPostgresConnection(connection);
  const server = applicationPostgresServerVerification(canonical, authority);
  // The selected CA is the only trust root and no client identity is offered.
  const trust = server ? await mkdtemp(join(tmpdir(), 'archimancy-postgres-tls-')) : undefined;
  try {
    const environment = postgresEnvironment(canonical);
    // @environment user PATH: Passed on to the tools Archimancy starts, which are found through it: `psql` for retained
    //   database migrations, `bun` for the web build of `archimancy dev`, and Python for `@archimancy/ml` decision
    //   models.
    const processEnvironment: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      LC_ALL: 'C',
      ...environment,
    };
    if (server && trust) {
      const rootCertificate = join(trust, 'root.crt');
      await writeFile(rootCertificate, server.certificateAuthority, { mode: 0o600 });
      Object.assign(processEnvironment, {
        PGSSLMODE: 'verify-full', PGSSLROOTCERT: rootCertificate, PGSSLCRL: join(trust, 'no.crl'), PGSSLCRLDIR: join(trust, 'no-crl'),
        PGSSLCERT: join(trust, 'no-client.crt'), PGSSLKEY: join(trust, 'no-client.key'),
        PGHOST: server.serverName, ...(server.address ? { PGHOSTADDR: server.address } : {}),
      });
    }
    // @environment user TMPDIR: Passed on to `psql` during retained database migrations.
    if (process.env.TMPDIR) processEnvironment.TMPDIR = process.env.TMPDIR;
    await executeMigrationCommand('psql', [
      '-X', '-d', 'require_auth=password,md5,scram-sha-256 gssencmode=disable',
      '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate', '-v', 'SHOW_CONTEXT=never', '-f', '-',
    ], sql, processEnvironment, action);
  } finally {
    if (trust) await rm(trust, { recursive: true, force: true });
  }
}

/**
 * The declared server authority for an encrypted retained-migration connection:
 * the PEM certificate authority both clients trust, and the server name its
 * certificate must carry. The connection's address may differ (a forwarded port).
 */
export interface ApplicationPostgresServerAuthority {
  readonly certificateAuthority: string;
  readonly serverName: string;
}

/**
 * @internal One verification decision shared by psql and postgres-js. A
 * plaintext URI needs no authority; any encrypted mode requires one and is
 * verified in full against the declared CA and server name, never downgraded.
 */
export function applicationPostgresServerVerification(
  canonical: string, authority: ApplicationPostgresServerAuthority | undefined,
): { readonly certificateAuthority: string; readonly serverName: string; readonly address?: string } | undefined {
  const url = new URL(canonical);
  if (url.searchParams.get('sslmode') === 'disable') {
    if (authority) throw new Error('POSTGRES_RETAINED_MIGRATION_TLS_REQUIRED');
    return undefined;
  }
  if (!authority) throw new Error('POSTGRES_RETAINED_MIGRATION_TLS_AUTHORITY_REQUIRED');
  const { certificateAuthority, serverName } = authority;
  if (!isApplicationPemCertificateBundle(certificateAuthority)
    || !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/u.test(serverName) || isIP(serverName) !== 0) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_TLS_AUTHORITY_INVALID');
  }
  const host = postgresHostname(url);
  if (isIP(host) !== 0) return { certificateAuthority, serverName, address: host };
  if (host !== serverName) throw new Error('POSTGRES_RETAINED_MIGRATION_TLS_SERVER_NAME_MISMATCH');
  return { certificateAuthority, serverName };
}

/** @internal Uses psql already owned by the admitted PostgreSQL container. */
export async function executeApplicationLocalPostgresMigrationPsql(
  sql: string, context: string, containerId: string, runtimeRole: string,
  action?: ApplicationPostgresMigrationPsqlAction,
): Promise<void> {
  if (!context || /[\r\n\0]/u.test(context) || !/^[a-f0-9]{64}$/u.test(containerId) || !isLocalPostgresRuntimeRole(runtimeRole)) {
    throw new Error('POSTGRES_NATIVE_MIGRATION_CONTAINER_INVALID');
  }
  // This fixed command reads the existing restricted password inside its owned
  // container. Neither SQL nor credential values enter host/container argv.
  // TCP and explicit authentication/transport options avoid socket-trust or a
  // separate host libpq credential source. No host psql installation is needed.
  const command = `set -eu; export LC_ALL=C; unset PGSERVICE PGSERVICEFILE PGOPTIONS PGHOSTADDR PGSSLKEY PGSSLCERT PGSSLROOTCERT; PGPASSFILE=/dev/null; PGSERVICEFILE=/dev/null; PGPASSWORD="$(cat /run/archimancy/runtime-password)"; test -n "$PGPASSWORD"; export PGPASSWORD PGPASSFILE PGSERVICEFILE; exec psql -X --host=127.0.0.1 --username=${runtimeRole} --dbname='dbname=archimancy require_auth=password,md5,scram-sha-256 gssencmode=disable sslmode=disable' -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -v SHOW_CONTEXT=never -f -`;
  await executeMigrationCommand('docker', ['--context', context, 'exec', '--interactive',
    '--user', 'postgres', containerId, 'sh', '-c', command], sql,
  { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C',
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}) }, action);
}

/**
 * @internal Runs the versioned privileged setup as the database administrator
 * inside its owned container. The script (which carries key material) goes
 * over stdin; the administrator password is read from the mounted file inside
 * the container. Neither enters argv, and failures report only a SQLSTATE.
 */
export async function executeApplicationLocalPostgresPrivilegedSetupPsql(
  sql: string, context: string, containerId: string,
  action: 'apply-privileged-setup' | 'apply-workload-grants' = 'apply-privileged-setup',
): Promise<void> {
  if (!context || /[\r\n\0]/u.test(context) || !/^[a-f0-9]{64}$/u.test(containerId)) {
    throw new Error('POSTGRES_NATIVE_MIGRATION_CONTAINER_INVALID');
  }
  const command = "set -eu; export LC_ALL=C; unset PGSERVICE PGSERVICEFILE PGOPTIONS PGHOSTADDR PGSSLKEY PGSSLCERT PGSSLROOTCERT; PGPASSFILE=/dev/null; PGSERVICEFILE=/dev/null; PGPASSWORD=\"$(cat /run/archimancy/postgres-password)\"; test -n \"$PGPASSWORD\"; export PGPASSWORD PGPASSFILE PGSERVICEFILE; exec psql -X -q --host=127.0.0.1 --username=archimancy --dbname='dbname=archimancy require_auth=password,md5,scram-sha-256 gssencmode=disable sslmode=disable' -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -v SHOW_CONTEXT=never -f -";
  await executeMigrationCommand('docker', ['--context', context, 'exec', '--interactive',
    '--user', 'postgres', containerId, 'sh', '-c', command], sql,
  { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C',
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}) }, action);
}

/** Shared awaited stdin/retirement contract; not a caller-supplied executor. */
async function executeMigrationCommand(
  executable: string, args: readonly string[], sql: string, processEnvironment: NodeJS.ProcessEnv,
  action?: ApplicationPostgresMigrationPsqlAction,
): Promise<void> {
  if (action !== undefined && !psqlActions.has(action)) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_PSQL_ACTION_INVALID');
  }
  await new Promise<void>((resolve, reject) => {
    // These non-secret connection parameters are explicit so an older libpq
    // rejects an unsupported authentication constraint rather than ignoring
    // an unknown environment variable. Endpoint/password still come only from
    // the selected environment below.
    const child = spawn(executable, [...args], {
      env: processEnvironment,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let errorBytes = 0;
    const sqlState = migrationSqlStateObservation();
    let settled = false;
    let inputFinished = false;
    let processClosed = false;
    let processSucceeded = false;
    let processExitCode: number | null = null;
    let processSignal: NodeJS.Signals | null = null;
    let failureKind: PsqlFailureKind = 'process-exit';
    let pendingFailure: Error | undefined;
    let forcedRetirement: NodeJS.Timeout | undefined;
    const clearForcedRetirement = () => {
      if (!forcedRetirement) return;
      clearTimeout(forcedRetirement);
      forcedRetirement = undefined;
    };
    const succeed = () => {
      if (settled || !inputFinished || !processClosed || !processSucceeded) return;
      settled = true;
      clearForcedRetirement();
      resolve();
    };
    const rejectAfterRetirement = () => {
      if (settled || !processClosed || !pendingFailure) return;
      settled = true;
      clearForcedRetirement();
      const diagnostic = sqlState.finish();
      const failure = new Error(pendingFailure.message
        + ':action=' + (action ?? 'unspecified')
        + ':sqlstate=' + (diagnostic.sqlState ?? 'unknown') + ':stateObservation=' + diagnostic.status);
      registerApplicationFailureDiagnostic(failure, {
        class: 'Error', code: 'POSTGRES_RETAINED_MIGRATION_PSQL_FAILED', phase: 'migration',
        reason: failureKind, exitCode: processExitCode, signal: processSignal,
        postgresMigration: Object.freeze({
          action: action ?? 'unspecified', sqlState: diagnostic.sqlState,
          stateObservation: diagnostic.status, stderrBytes: Math.min(Number.MAX_SAFE_INTEGER, errorBytes),
          ...(diagnostic.statementLine === undefined ? {} : { statementLine: diagnostic.statementLine }),
        }),
      });
      reject(failure);
    };
    const requestSignal = (signal: NodeJS.Signals) => {
      try {
        child.kill(signal);
      } catch {
        // A failed request is not terminal evidence. The pending operation and
        // its caller-owned lease remain held until close is observed.
      }
    };
    const fail = (error: Error, options: {
      processWasNeverCreated?: boolean;
      kind?: PsqlFailureKind;
    } = {}) => {
      if (settled || pendingFailure) return;
      pendingFailure = error;
      failureKind = options.kind ?? 'process-exit';
      child.stdin.destroy();
      if (options.processWasNeverCreated) {
        processClosed = true;
        rejectAfterRetirement();
        return;
      }
      if (processClosed) {
        rejectAfterRetirement();
        return;
      }
      // A signal request is not evidence that the process retired. Keep the
      // operation/lease pending until close is observed; escalate once to
      // SIGKILL, but never unwind merely because kill() returned true.
      requestSignal('SIGTERM');
      forcedRetirement = setTimeout(() => {
        if (!processClosed) requestSignal('SIGKILL');
      }, 1_000);
      forcedRetirement.unref?.();
    };
    child.stderr.on('data', (value: Buffer) => {
      errorBytes += value.byteLength;
      sqlState.write(value);
    });
    child.once('error', () => fail(
      new Error('POSTGRES_RETAINED_MIGRATION_PSQL_UNAVAILABLE'),
      { processWasNeverCreated: child.pid === undefined, kind: 'executable-unavailable' },
    ));
    child.once('close', (code, signal) => {
      processClosed = true;
      processExitCode = code;
      processSignal = signal;
      processSucceeded = code === 0;
      if (pendingFailure) {
        rejectAfterRetirement();
        return;
      }
      if (!processSucceeded) {
        fail(new Error(`POSTGRES_RETAINED_MIGRATION_PSQL_FAILED:${code ?? signal ?? 'unknown'}:${errorBytes}`));
        return;
      }
      if (!inputFinished) {
        fail(new Error(`POSTGRES_RETAINED_MIGRATION_PSQL_FAILED:early-exit:${errorBytes}`), { kind: 'early-exit' });
        return;
      }
      succeed();
    });
    child.stdin.on('error', () => {
      fail(new Error(`POSTGRES_RETAINED_MIGRATION_PSQL_FAILED:stdin:${errorBytes}`), { kind: 'stdin' });
    });
    child.stdin.once('finish', () => {
      inputFinished = true;
      succeed();
    });
    child.stdin.end(sql);
  });
}

/** @internal One selected authority shared by postgres-js and psql. */
export function canonicalApplicationPostgresConnection(connection: string): string {
  let url: URL;
  try {
    url = new URL(connection);
  } catch {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_INVALID');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !url.hostname || !url.username
    || !url.pathname.slice(1) || /[\r\n\0]/u.test(connection)) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_INVALID');
  }
  const supported = new Set(['sslmode', 'gssencmode', 'options', 'application_name']);
  if ([...url.searchParams.keys()].some(key => !supported.has(key))) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_OPTIONS_UNSUPPORTED');
  }
  // The retained executor's installed postgres-js driver accepts password
  // authentication through its explicit client options. libpq's sslcert and
  // sslkey query parameters configure TLS identity for psql, but they are not
  // an equivalent authentication binding in postgres-js. Reject a
  // certificate-only URI before Secret observation can lead to any database
  // effect rather than claiming parity that the selected driver cannot honor.
  if (url.password.length === 0) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_INVALID');
  }
  const sslmode = url.searchParams.get('sslmode') ?? 'disable';
  // Plaintext, or TLS the caller requires. An encrypted mode is executed only
  // with a declared server authority (applicationPostgresServerVerification),
  // and both clients then verify it in full. Opportunistic modes could fall
  // back to plaintext, so they are refused rather than silently downgraded.
  if (!['disable', 'require', 'verify-ca', 'verify-full'].includes(sslmode)) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_OPTIONS_UNSUPPORTED');
  }
  url.searchParams.set('sslmode', sslmode);
  // libpq otherwise defaults gssencmode to "prefer" and may consult a cached
  // Kerberos credential independently of the selected password authority.
  // postgres-js has no equivalent GSS path, so retain client parity by
  // requiring and supplying an explicit disable before any database effect.
  const gssencmode = url.searchParams.get('gssencmode') ?? 'disable';
  if (gssencmode !== 'disable') {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_OPTIONS_UNSUPPORTED');
  }
  url.searchParams.set('gssencmode', gssencmode);
  if (!url.searchParams.has('application_name')) {
    url.searchParams.set('application_name', 'archimancy-retained-migration');
  }
  url.searchParams.sort();
  if (!url.port) url.port = '5432';
  const port = Number(url.port);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_INVALID');
  }
  url.protocol = 'postgresql:';
  url.hash = '';
  return url.toString();
}

function postgresEnvironment(connection: string): Readonly<Record<string, string>> {
  const url = new URL(connection);
  const query = new Map(url.searchParams);
  const supported = new Map([
    ['sslmode', 'PGSSLMODE'], ['gssencmode', 'PGGSSENCMODE'],
    ['options', 'PGOPTIONS'], ['application_name', 'PGAPPNAME'],
  ]);
  if ([...query.keys()].some(key => !supported.has(key))) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_OPTIONS_UNSUPPORTED');
  }
  const env: Record<string, string> = {
    PGHOST: postgresHostname(url),
    PGPORT: url.port || '5432',
    PGDATABASE: decodeURIComponent(url.pathname.replace(/^\//u, '')),
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGPASSFILE: '/dev/null',
    PGSERVICEFILE: '/dev/null',
    PGREQUIREAUTH: 'password,md5,scram-sha-256',
    PGCONNECT_TIMEOUT: '10',
  };
  for (const [key, value] of query) {
    const environmentKey = supported.get(key);
    if (!environmentKey) {
      throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_OPTIONS_UNSUPPORTED');
    }
    env[environmentKey] = value;
  }
  if (!env.PGHOST || !env.PGDATABASE || !env.PGUSER) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_INVALID');
  }
  return Object.freeze(env);
}

/** Both libpq and postgres-js require the scalar IPv6 host without URI brackets. */
export function postgresHostname(url: URL): string {
  const hostname = url.hostname;
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}
