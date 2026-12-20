import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import * as Effect from 'effect/Effect';
import postgres from 'postgres';
import { beforeEach, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(),
  spawn: calls.spawn,
}));

import { applicationReaggregateFailure } from '../src/application-failure-diagnostics.js';
import { withApplicationAlchemyDeploymentLease } from '../src/deployment-lease.js';
import { acquireApplicationAlchemyLease } from '../src/lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { applicationPostgresRetainedMigrationClientArgumentsForTest } from '../src/postgres-retained-migration-executor.js';
import {
  canonicalApplicationPostgresConnection,
  executeApplicationPostgresRetainedMigrationPsql,
  executeApplicationLocalPostgresMigrationPsql,
} from '../src/postgres-retained-migration-psql.js';
import {
  ApplicationRetainedMigrationArtifactBinding,
  applicationRetainedMigrationArtifactBindingProvider,
} from '../src/retained-migration-artifact-binding.js';

beforeEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('runs native phase SQL through the owned container psql, never host credentials or SQL argv', async () => {
  vi.stubEnv('PGPASSWORD', 'hostile-host-password');
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  const sql = 'SELECT 12345;\n';
  const execution = executeApplicationLocalPostgresMigrationPsql(sql, 'inert-daemon', 'a'.repeat(64), 'archimancy_runtime');
  const invocation = calls.spawn.mock.calls[0];
  expect(invocation?.[0]).toBe('docker');
  expect(invocation?.[1]?.slice(0, 7)).toEqual(['--context', 'inert-daemon', 'exec', '--interactive', '--user', 'postgres', 'a'.repeat(64)]);
  expect(JSON.stringify(invocation?.[1])).not.toContain(sql);
  expect(JSON.stringify(invocation?.[1])).not.toContain('hostile-host-password');
  expect(invocation?.[2]?.env).not.toHaveProperty('PGPASSWORD');
  expect(invocation?.[1]?.at(-1)).toContain('--username=archimancy_runtime --dbname');
  expect(invocation?.[1]?.at(-1)).toContain('PGPASSFILE=/dev/null');
  expect(invocation?.[1]?.at(-1)).toContain('require_auth=password,md5,scram-sha-256');
  child.stdin.emit('finish'); child.emit('close', 0, null);
  await expect(execution).resolves.toBeUndefined();
});


it.each(['apply-source-supplemental', 'record-exact-adoption', 'apply-archimancy-framework', 'apply-after-framework'] as const)(
  'retains only the selected %s action and SQLSTATE after joined process failure',
  async action => {
    const child = inertChild();
    calls.spawn.mockReturnValue(child);
    const execution = executeApplicationLocalPostgresMigrationPsql(
      'SELECT 12345;\n', 'inert-daemon', 'a'.repeat(64), 'archimancy_runtime', action,
    );
    const failure = execution.catch(cause => cause);
    const command = calls.spawn.mock.calls[0]?.[1]?.at(-1);
    expect(command).toContain('export LC_ALL=C;');
    expect(command).toContain('-v VERBOSITY=sqlstate -v SHOW_CONTEXT=never');
    child.stderr.write('unretained-private-value\npsql:<stdin>:17: ERROR:  42');
    child.stderr.write('501\n');
    child.emit('close', 3, null);
    const cause: unknown = await failure;
    expect(cause).toBeInstanceOf(Error);
    if (!(cause instanceof Error)) throw new Error('Expected fixed migration diagnostic.');
    expect(cause.message).toContain(':action=' + action + ':sqlstate=42501:stateObservation=observed');
    expect(cause.message).not.toMatch(/unretained|private|SELECT|12345|inert-daemon/);
    expect(cause).not.toHaveProperty('cause');
    const composite = applicationReaggregateFailure([cause], [], 'fixed migration operation');
    expect(composite).toMatchObject({
      primaryFailure: {
        code: 'POSTGRES_RETAINED_MIGRATION_PSQL_FAILED', phase: 'migration',
        reason: 'process-exit', exitCode: 3, signal: null,
        postgresMigration: { action, sqlState: '42501', stateObservation: 'observed' },
      },
    });
    expect(JSON.stringify(composite)).not.toMatch(/unretained|private|SELECT|12345|inert-daemon/);
  },
);

it.each([
  { label: 'first prefixed error', output: 'psql:<stdin>:17: ERROR:  P0001\npsql:<stdin>:28: ERROR:  P0001\n', line: 17 },
  { label: 'chunked CRLF', output: 'psql:<stdin>:9999999999: ERROR:  P0001\r\n', line: 9999999999 },
  { label: 'unprefixed first error', output: 'ERROR:  P0001\npsql:<stdin>:28: ERROR:  P0001\n' },
  { label: 'conflicting states', output: 'psql:<stdin>:17: ERROR:  P0001\nERROR:  42501\n' },
  { label: 'capacity', output: 'psql:<stdin>:17: ERROR:  P0001\n' + 'x'.repeat(65_536) },
  { label: 'out of bound coordinate', output: 'psql:<stdin>:10000000000: ERROR:  P0001\n' },
  { label: 'attached private message', output: 'psql:<stdin>:17: ERROR:  P0001 secret-value\n' },
  { label: 'context lookalike', output: 'CONTEXT: psql:<stdin>:17: ERROR:  P0001\n' },
])('associates only a bounded first observed statement coordinate ($label)', async ({ output, line }) => {
  const child = inertChild(); calls.spawn.mockReturnValue(child);
  const execution = executeApplicationLocalPostgresMigrationPsql(
    'SELECT 12345;\n', 'inert-daemon', 'a'.repeat(64), 'archimancy_runtime', 'apply-archimancy-framework',
  );
  const failure = execution.catch(cause => cause);
  // Chunk every byte to exercise framing independently of stderr chunk shape.
  for (const byte of Buffer.from(output)) child.stderr.write(Buffer.from([byte]));
  child.emit('close', 3, null);
  const cause: unknown = await failure;
  const composite = applicationReaggregateFailure([cause], [], 'fixed migration operation');
  expect(composite).toMatchObject({ primaryFailure: { code: 'POSTGRES_RETAINED_MIGRATION_PSQL_FAILED',
    postgresMigration: { action: 'apply-archimancy-framework' } } });
  if (!composite || typeof composite !== 'object') throw new Error('Expected fixed migration diagnostic.');
  const projection = Reflect.get(composite, 'primaryFailure').postgresMigration;
  if (line === undefined) expect(projection).not.toHaveProperty('statementLine');
  else expect(projection.statementLine).toBe(line);
  expect(JSON.stringify(composite)).not.toMatch(/secret-value|SELECT|12345|inert-daemon|CONTEXT/);
});

it.each([
  { label: 'missing', output: 'secret-value', status: 'missing' },
  { label: 'message attached', output: 'ERROR:  42501 secret-value\n', status: 'missing' },
  { label: 'wrong code grammar', output: 'ERROR:  42-01\n', status: 'missing' },
  { label: 'unknown SQLSTATE class', output: 'ERROR:  ZZ999\n', status: 'missing' },
  { label: 'success code', output: 'ERROR:  00000\n', status: 'missing' },
  { label: 'conflicting codes', output: 'ERROR:  42501\nERROR:  42P01\n', status: 'ambiguous' },
  { label: 'overlong line', output: 'x'.repeat(300) + 'ERROR:  42501\n', status: 'missing' },
  { label: 'total capacity', output: 'ERROR:  42501\n' + 'x'.repeat(65_536), status: 'capacity' },
])('keeps $label SQLSTATE output unknown and never retains its body', async ({ output, status }) => {
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  const execution = executeApplicationPostgresRetainedMigrationPsql(
    'SELECT 12345;\n', 'postgres://selected:secret@database/app', 'apply-archimancy-framework',
  );
  const failure = execution.catch(cause => cause);
  child.stderr.write(output);
  child.emit('close', 3, null);
  const cause: unknown = await failure;
  if (!(cause instanceof Error)) throw new Error('Expected fixed migration diagnostic.');
  expect(cause.message).toContain(':action=apply-archimancy-framework:sqlstate=unknown:stateObservation=' + status);
  expect(cause.message).not.toMatch(/secret|selected|database|SELECT|12345/);
  expect(cause.message.length).toBeLessThan(220);
});


it('registers late SQLSTATE metadata only after a stdin failure has actually joined close', async () => {
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  const execution = executeApplicationLocalPostgresMigrationPsql(
    'SELECT 1;\n', 'inert-daemon', 'a'.repeat(64), 'archimancy_runtime', 'apply-source-supplemental',
  );
  let settled = false;
  const failure = execution.catch(cause => { settled = true; return cause; });
  child.stdin.emit('error', new Error('unretained-secret-error'));
  child.stderr.write('ERROR:  P0001\nERROR:  P0001\n');
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
  child.emit('close', 1, null);
  const cause: unknown = await failure;
  expect(cause).toMatchObject({
    message: expect.stringContaining(':action=apply-source-supplemental:sqlstate=P0001:stateObservation=observed'),
  });
  expect(applicationReaggregateFailure([cause], [], 'fixed operation')).toMatchObject({
    primaryFailure: { reason: 'stdin', exitCode: 1, signal: null, postgresMigration: {
      sqlState: 'P0001', stateObservation: 'observed', stderrBytes: 28,
    } },
  });
});


it('admits an exact-boundary diagnostic without expanding its byte limit', async () => {
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  const execution = executeApplicationPostgresRetainedMigrationPsql(
    'SELECT 1;\n', 'postgres://selected:secret@database/app', 'apply-archimancy-framework',
  );
  const failure = execution.catch(cause => cause);
  child.stderr.write('ERROR:  42501\n' + 'x'.repeat(65_536 - 14));
  child.emit('close', 3, null);
  await expect(failure).resolves.toMatchObject({
    message: expect.stringContaining(':sqlstate=42501:stateObservation=observed'),
  });
});

it('does not project caller-shaped migration metadata from an unregistered error', () => {
  const cause = Object.assign(new Error('unretained-private-body'), {
    postgresMigration: { action: 'apply-archimancy-framework', sqlState: '42501' },
  });
  expect(applicationReaggregateFailure([cause], [], 'fixed operation')).toMatchObject({
    primaryFailure: { class: 'Error' },
  });
  expect(Reflect.get(cause, 'primaryFailure')).not.toHaveProperty('postgresMigration');
});

it('rejects a nonplanner diagnostic label before either adapter spawns', async () => {
  await expect(Reflect.apply(executeApplicationPostgresRetainedMigrationPsql, undefined, [
    'SELECT 1;\n', 'postgres://selected:secret@database/app', 'unretained-private-label',
  ])).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_PSQL_ACTION_INVALID');
  await expect(Reflect.apply(executeApplicationLocalPostgresMigrationPsql, undefined, [
    'SELECT 1;\n', 'inert-daemon', 'a'.repeat(64), 'archimancy_runtime', 'unretained-private-label',
  ])).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_PSQL_ACTION_INVALID');
  expect(calls.spawn).not.toHaveBeenCalled();
});

it('finishes a bounded SQLSTATE line at close and does not turn an error-looking success into failure', async () => {
  const failed = inertChild();
  calls.spawn.mockReturnValue(failed);
  const execution = executeApplicationPostgresRetainedMigrationPsql(
    'SELECT 1;\n', 'postgres://selected:secret@database/app', 'record-exact-adoption',
  );
  const failure = execution.catch(cause => cause);
  failed.stderr.write('ERROR:  42P01');
  failed.emit('close', 3, null);
  await expect(failure).resolves.toMatchObject({
    message: expect.stringContaining(':sqlstate=42P01:stateObservation=observed'),
  });
  const successful = inertChild();
  calls.spawn.mockReturnValue(successful);
  const success = executeApplicationPostgresRetainedMigrationPsql(
    'SELECT 1;\n', 'postgres://selected:secret@database/app', 'record-exact-adoption',
  );
  successful.stderr.write('ERROR:  42501\n');
  successful.stdin.emit('finish');
  successful.emit('close', 0, null);
  await expect(success).resolves.toBeUndefined();
});

it('rejects ambiguous native container identities before spawning any phase command', async () => {
  await expect(executeApplicationLocalPostgresMigrationPsql('SELECT 1', 'inert', 'container-name', 'archimancy_runtime')).rejects.toThrow('CONTAINER_INVALID');
  // The role is interpolated into the in-container command, so only a runtime role name is accepted.
  await expect(executeApplicationLocalPostgresMigrationPsql('SELECT 1', 'inert', 'a'.repeat(64), 'postgres; true')).rejects.toThrow('CONTAINER_INVALID');
  expect(calls.spawn).not.toHaveBeenCalled();
});

it('rejects certificate-only authentication that the selected postgres-js driver cannot honor', () => {
  vi.stubEnv('PGPASSWORD', 'hostile-ambient-password');
  expect(() => canonicalApplicationPostgresConnection(
    'postgres://selected@database/application?sslmode=verify-full&sslcert=%2Frun%2Fclient.crt&sslkey=%2Frun%2Fclient.key',
  )).toThrow('POSTGRES_RETAINED_MIGRATION_CONNECTION_OPTIONS_UNSUPPORTED');
  expect(() => canonicalApplicationPostgresConnection(
    'postgres://database/application?sslmode=verify-full&sslcert=%2Frun%2Fclient.crt&sslkey=%2Frun%2Fclient.key',
  )).toThrow('POSTGRES_RETAINED_MIGRATION_CONNECTION_INVALID');
  expect(() => canonicalApplicationPostgresConnection(
    'postgres://selected@database/application?sslmode=require',
  )).toThrow('POSTGRES_RETAINED_MIGRATION_CONNECTION_INVALID');
  for (const option of [
    'sslrootcert=%2Frun%2Fca.crt',
    'channel_binding=require',
    'connect_timeout=30',
  ]) {
    expect(() => canonicalApplicationPostgresConnection(
      `postgres://selected:secret@database/application?sslmode=verify-full&${option}`,
    )).toThrow('POSTGRES_RETAINED_MIGRATION_CONNECTION_OPTIONS_UNSUPPORTED');
  }
  // Required TLS is admitted, but neither client runs it without a declared server authority.
  for (const sslmode of ['require', 'verify-full']) {
    const encrypted = `postgres://selected:secret@database/application?sslmode=${sslmode}`;
    expect(canonicalApplicationPostgresConnection(encrypted)).toContain(`sslmode=${sslmode}`);
    expect(() => applicationPostgresRetainedMigrationClientArgumentsForTest(encrypted))
      .toThrow('POSTGRES_RETAINED_MIGRATION_TLS_AUTHORITY_REQUIRED');
  }
  // Opportunistic modes could fall back to plaintext.
  for (const sslmode of ['prefer', 'allow']) {
    expect(() => canonicalApplicationPostgresConnection(
      `postgres://selected:secret@database/application?sslmode=${sslmode}`,
    )).toThrow('POSTGRES_RETAINED_MIGRATION_CONNECTION_OPTIONS_UNSUPPORTED');
  }
  expect(() => canonicalApplicationPostgresConnection(
    'postgres://selected:secret@database/application?sslmode=disable&gssencmode=prefer',
  )).toThrow('POSTGRES_RETAINED_MIGRATION_CONNECTION_OPTIONS_UNSUPPORTED');
});

it('supplies explicit password, TLS mode, startup options and timeout identically to both real clients', async () => {
  vi.stubEnv('PGPASSWORD', 'hostile-ambient-password');
  vi.stubEnv('PGAPPNAME', 'hostile-ambient-application');
  vi.stubEnv('PGCONNECT_TIMEOUT', '99');
  vi.stubEnv('PGHOST', 'hostile-ambient-host');
  vi.stubEnv('PGPORT', '6543');
  vi.stubEnv('PGUSER', 'hostile-ambient-user');
  vi.stubEnv('PGSSLMODE', 'require');
  vi.stubEnv('PGGSSENCMODE', 'prefer');
  vi.stubEnv('PGREQUIREAUTH', 'gss');
  vi.stubEnv('KRB5CCNAME', '/hostile/ambient/ticket-cache');
  vi.stubEnv('HOME', '/hostile/home');
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  const connection = 'postgres://selected:secret@database/application?sslmode=disable&application_name=retained&options=-c%20statement_timeout%3D5000';
  expect(canonicalApplicationPostgresConnection(connection)).toBe(
    'postgresql://selected:secret@database:5432/application?application_name=retained&gssencmode=disable&options=-c+statement_timeout%3D5000&sslmode=disable',
  );
  const driverArguments = applicationPostgresRetainedMigrationClientArgumentsForTest(connection);
  const client = postgres(driverArguments.options);
  expect(client.options).toMatchObject({
    host: ['database'],
    port: [5432],
    database: 'application',
    user: 'selected',
    pass: 'secret',
    ssl: false,
    connect_timeout: 10,
    connection: {
      application_name: 'retained',
      options: '-c statement_timeout=5000',
    },
  });
  const execution = executeApplicationPostgresRetainedMigrationPsql('SELECT 1;\n', connection);
  expect(calls.spawn.mock.calls[0]?.[2]?.env).toMatchObject({
    PGHOST: 'database',
    PGPORT: '5432',
    PGDATABASE: 'application',
    PGUSER: 'selected',
    PGPASSWORD: 'secret',
    PGSSLMODE: 'disable',
    PGGSSENCMODE: 'disable',
    PGREQUIREAUTH: 'password,md5,scram-sha-256',
    PGAPPNAME: 'retained',
    PGOPTIONS: '-c statement_timeout=5000',
    PGCONNECT_TIMEOUT: '10',
  });
  expect(calls.spawn.mock.calls[0]?.[2]?.env).not.toHaveProperty('HOME');
  expect(calls.spawn.mock.calls[0]?.[2]?.env).not.toHaveProperty('KRB5CCNAME');
  child.exitCode = 0;
  child.stdin.emit('finish');
  child.emit('close', 0, null);
  await expect(execution).resolves.toBeUndefined();
  await client.end({ timeout: 0 });
});

it('derives psql endpoint and credentials only from the canonical selected URI', async () => {
  vi.stubEnv('PGPORT', '6543');
  vi.stubEnv('PGUSER', 'ambient-user');
  vi.stubEnv('PGPASSWORD', 'ambient-password');
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  const execution = executeApplicationPostgresRetainedMigrationPsql(
    'SELECT 1;\n',
    'postgres://selected:secret@database/app',
  );
  const invocation = calls.spawn.mock.calls[0];
  expect(invocation?.[0]).toBe('psql');
  expect(invocation?.[1]).toEqual([
    '-X', '-d', 'require_auth=password,md5,scram-sha-256 gssencmode=disable',
    '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate', '-v', 'SHOW_CONTEXT=never', '-f', '-',
  ]);
  expect(invocation?.[2]?.env).toMatchObject({
    PGHOST: 'database',
    PGPORT: '5432',
    PGDATABASE: 'app',
    PGUSER: 'selected',
    PGPASSWORD: 'secret',
    PGPASSFILE: '/dev/null',
    PGSERVICEFILE: '/dev/null',
    PGSSLMODE: 'disable',
    PGGSSENCMODE: 'disable',
    PGREQUIREAUTH: 'password,md5,scram-sha-256',
    PGAPPNAME: 'archimancy-retained-migration',
    PGCONNECT_TIMEOUT: '10',
  });
  child.exitCode = 1;
  child.emit('close', 1, null);
  await expect(execution).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_PSQL_FAILED:1:0');
});

it('passes the exact selected IPv6 endpoint to both real clients without scalar host splitting', async () => {
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  const connection = 'postgres://selected:secret@[2001:db8::1]/application';
  const driverArguments = applicationPostgresRetainedMigrationClientArgumentsForTest(connection);
  const client = postgres(driverArguments.options);
  expect(client.options).toMatchObject({
    host: ['2001:db8::1'],
    port: [5432],
    database: 'application',
    user: 'selected',
    pass: 'secret',
  });

  const execution = executeApplicationPostgresRetainedMigrationPsql('SELECT 1;\n', connection);
  expect(calls.spawn.mock.calls[0]?.[2]?.env).toMatchObject({
    PGHOST: '2001:db8::1',
    PGPORT: '5432',
    PGDATABASE: 'application',
    PGUSER: 'selected',
    PGPASSWORD: 'secret',
    PGSSLMODE: 'disable',
    PGGSSENCMODE: 'disable',
    PGREQUIREAUTH: 'password,md5,scram-sha-256',
  });
  child.stdin.emit('finish');
  child.exitCode = 0;
  child.emit('close', 0, null);
  await expect(execution).resolves.toBeUndefined();
  await client.end({ timeout: 0 });
});

it('contains an asynchronous stdin EPIPE after psql exits before consuming the captured source', async () => {
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  const execution = executeApplicationPostgresRetainedMigrationPsql(
    'SELECT 1;\n'.repeat(2_000),
    'postgres://app:password@database:5432/app',
  );
  await vi.waitFor(() => expect(child.stdin.listenerCount('error')).toBeGreaterThan(0));
  const outcome = expect(execution).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_PSQL_FAILED:1:0');
  child.exitCode = 1;
  child.emit('close', 1, null);
  expect(() => child.stdin.emit('error', new Error('EPIPE'))).not.toThrow();
  await outcome;
  expect(child.kill).not.toHaveBeenCalled();
});

it('contains a stdin stream failure, terminates the child, and settles only once', async () => {
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  const execution = executeApplicationPostgresRetainedMigrationPsql(
    'SELECT 1;\n'.repeat(2_000),
    'postgres://app:password@database:5432/app',
  );
  await vi.waitFor(() => expect(child.stdin.listenerCount('error')).toBeGreaterThan(0));
  let settled = false;
  const outcome = execution.then(
    () => 'resolved',
    error => `rejected:${error instanceof Error ? error.message : String(error)}`,
  ).finally(() => { settled = true; });
  child.stdin.emit('error', new Error('EPIPE'));
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
  child.exitCode = 1;
  child.emit('close', 1, null);
  child.emit('error', new Error('late child error'));
  await expect(outcome).resolves.toBe('rejected:POSTGRES_RETAINED_MIGRATION_PSQL_FAILED:stdin:0:action=unspecified:sqlstate=unknown:stateObservation=missing');
  expect(child.kill).toHaveBeenCalledOnce();
  expect(child.stdin.listenerCount('error')).toBeGreaterThan(0);
});

it('keeps failure pending when retirement signals are refused until close is observed', async () => {
  vi.useFakeTimers();
  const child = inertChild();
  child.kill.mockReturnValue(false);
  calls.spawn.mockReturnValue(child);
  let settled = false;
  const execution = executeApplicationPostgresRetainedMigrationPsql(
    'SELECT 1;\n'.repeat(2_000),
    'postgres://app:password@database:5432/app',
  );
  const outcome = execution.then(
    () => 'resolved',
    error => `rejected:${error instanceof Error ? error.message : String(error)}`,
  ).finally(() => { settled = true; });

  child.stdin.emit('error', new Error('EPIPE'));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(child.kill).toHaveBeenNthCalledWith(1, 'SIGTERM');
  expect(child.kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
  expect(settled).toBe(false);

  child.exitCode = 1;
  child.emit('close', 1, null);
  await expect(outcome).resolves.toBe('rejected:POSTGRES_RETAINED_MIGRATION_PSQL_FAILED:stdin:0:action=unspecified:sqlstate=unknown:stateObservation=missing');
});

it('rejects an unavailable executable without claiming a child retirement signal', async () => {
  const child = inertChild();
  child.pid = undefined;
  calls.spawn.mockReturnValue(child);
  const execution = executeApplicationPostgresRetainedMigrationPsql(
    'SELECT 1;\n',
    'postgres://app:password@database:5432/app',
  );
  child.emit('error', new Error('ENOENT'));
  const failure: unknown = await execution.catch(cause => cause);
  expect(failure).toMatchObject({ message: expect.stringContaining('POSTGRES_RETAINED_MIGRATION_PSQL_UNAVAILABLE') });
  expect(applicationReaggregateFailure([failure], [], 'fixed operation')).toMatchObject({
    primaryFailure: { reason: 'executable-unavailable', exitCode: null, signal: null,
      postgresMigration: { sqlState: null, stateObservation: 'missing' } },
  });
  expect(child.kill).not.toHaveBeenCalled();
});

it('holds the real deployment lease through sibling interruption until the owned psql child closes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-psql-interruption-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'retained', name: 'psql-interruption' });
  const child = inertChild();
  child.kill.mockReturnValue(false);
  calls.spawn.mockReturnValue(child);
  let psqlStarted: (() => void) | undefined;
  const started = new Promise<void>(resolve => { psqlStarted = resolve; });
  let settled = false;
  const layer = applicationRetainedMigrationArtifactBindingProvider({
    reconcile: async (deploymentNodeId) => {
      psqlStarted?.();
      await executeApplicationPostgresRetainedMigrationPsql(
        'SELECT 1;\n'.repeat(2_000),
        'postgres://selected:secret@database/application',
      );
      return { artifactId: deploymentNodeId, executed: 'record-exact-adoption', ready: true };
    },
  });
  const retainedProps = {
    deploymentNodeId: 'artifact.retained',
    digest: `sha256:${'a'.repeat(64)}`,
    immutableReference: `drizzle-postgres-v7:sha256:${'a'.repeat(64)}`,
  };
  try {
    const deployment = withApplicationAlchemyDeploymentLease(
      { stateRoot: root, owner: 'retained-owner', leaseTtlMs: 300 },
      identity,
      async () => Effect.runPromise(Effect.gen(function* () {
        const provider = yield* ApplicationRetainedMigrationArtifactBinding.Provider;
        yield* Effect.all([
          provider.reconcile({
            id: 'artifact.retained', fqn: 'fixture::artifact.retained', instanceId: 'fixture',
            olds: retainedProps, news: retainedProps,
            output: { ...retainedProps, ready: true },
            // typecast: this inert provider never accesses Alchemy session services.
            session: {} as never, bindings: [],
          }),
          Effect.tryPromise({
            try: async () => {
              await started;
              throw new Error('SIBLING_PROVIDER_FAILED');
            },
            catch: cause => cause instanceof Error ? cause : new Error(String(cause)),
          }),
        ], { concurrency: 'unbounded' });
      }).pipe(Effect.provide(layer))),
    ).finally(() => { settled = true; });

    await started;
    child.stdin.emit('error', new Error('EPIPE'));
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    await new Promise(resolve => setTimeout(resolve, 450));
    expect(settled).toBe(false);
    await expect(acquireApplicationAlchemyLease(root, identity, {
      owner: 'competing-owner', ttlMs: 300, acquireTimeoutMs: 30, retryIntervalMs: 5,
    })).rejects.toThrow('locked by retained-owner');

    child.exitCode = 1;
    child.emit('close', 1, null);
    await expect(deployment).rejects.toThrow('SIBLING_PROVIDER_FAILED');
    const successor = await acquireApplicationAlchemyLease(root, identity, { owner: 'successor' });
    await successor.release();
  } finally {
    if (!settled) {
      child.exitCode = 1;
      child.emit('close', 1, null);
    }
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps an expired lease fenced after renewal loss until the real provider child retires', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-psql-renewal-loss-'));
  const identity = applicationAlchemyOperationalIdentity({ application: 'retained', name: 'psql-renewal-loss' });
  const child = inertChild();
  calls.spawn.mockReturnValue(child);
  let psqlStarted: (() => void) | undefined;
  const started = new Promise<void>(resolve => { psqlStarted = resolve; });
  let settled = false;
  let assertLeaseCurrent: (() => Promise<void>) | undefined;
  let postRetirementCheckFailed = false;
  let leaseDirectoryWritable = true;
  const layer = applicationRetainedMigrationArtifactBindingProvider({
    reconcile: async (deploymentNodeId) => {
      psqlStarted?.();
      await executeApplicationPostgresRetainedMigrationPsql(
        'SELECT 1;\n'.repeat(2_000),
        'postgres://selected:secret@database/application',
      );
      try {
        await assertLeaseCurrent?.();
      } catch (cause) {
        postRetirementCheckFailed = true;
        throw cause;
      }
      return { artifactId: deploymentNodeId, executed: 'record-exact-adoption', ready: true };
    },
  });
  const retainedProps = {
    deploymentNodeId: 'artifact.retained',
    digest: `sha256:${'a'.repeat(64)}`,
    immutableReference: `drizzle-postgres-v7:sha256:${'a'.repeat(64)}`,
  };
  try {
    const deployment = withApplicationAlchemyDeploymentLease(
      { stateRoot: root, owner: 'retained-owner', leaseTtlMs: 300 },
      identity,
      async lease => {
        assertLeaseCurrent = lease.assertCurrent;
        return Effect.runPromise(Effect.gen(function* () {
          const provider = yield* ApplicationRetainedMigrationArtifactBinding.Provider;
          yield* provider.reconcile({
            id: 'artifact.retained', fqn: 'fixture::artifact.retained', instanceId: 'fixture',
            olds: retainedProps, news: retainedProps,
            output: { ...retainedProps, ready: true },
            // typecast: the inert provider does not access Alchemy session services.
            session: {} as never, bindings: [],
          });
        }).pipe(Effect.provide(layer)));
      },
    ).finally(() => { settled = true; });

    await started;
    // Reads remain available, but the heartbeat's atomic sibling write cannot
    // begin. Keep the failure in place beyond the persisted TTL.
    await chmod(join(root, 'leases'), 0o500);
    leaseDirectoryWritable = false;
    await new Promise(resolve => setTimeout(resolve, 450));
    expect(settled).toBe(false);
    await chmod(join(root, 'leases'), 0o700);
    leaseDirectoryWritable = true;

    await expect(acquireApplicationAlchemyLease(root, identity, {
      owner: 'competing-owner', ttlMs: 300, acquireTimeoutMs: 30, retryIntervalMs: 5,
    })).rejects.toThrow('unresolved in-flight work');

    child.stdin.emit('finish');
    child.exitCode = 0;
    child.emit('close', 0, null);
    const failure: unknown = await deployment.then(() => undefined, cause => cause);
    expect(failure).toBeInstanceOf(AggregateError);
    if (!(failure instanceof AggregateError)) throw new Error('Expected joined authority failures');
    // Both the operation's expired-claim refusal and the renewal IO failure
    // must survive retirement; neither may replace or hide the other.
    expect(failure.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'EACCES' }),
      expect.objectContaining({ message: expect.stringContaining('expired') }),
    ]));
    expect(postRetirementCheckFailed).toBe(true);

    const successor = await acquireApplicationAlchemyLease(root, identity, { owner: 'successor' });
    await successor.release();
  } finally {
    if (!leaseDirectoryWritable) await chmod(join(root, 'leases'), 0o700);
    if (!settled) {
      child.stdin.emit('finish');
      child.exitCode = 0;
      child.emit('close', 0, null);
    }
    await rm(root, { recursive: true, force: true });
  }
});

function inertChild() {
  // typecast: extend the inert EventEmitter fixture with stream/process fields;
  // typecast: every declared field is initialized below before the fixture escapes.
  const child = new EventEmitter() as EventEmitter & {
    stdin: Writable;
    stdout: PassThrough;
    stderr: PassThrough;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    pid: number | undefined;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdin = new Writable({ write(_chunk, _encoding, _callback) {
    // Intentionally retain buffered input until the fake child exits.
  } });
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.pid = 42;
  child.kill = vi.fn(() => {
    child.signalCode = 'SIGTERM';
    return true;
  });
  return child;
}
