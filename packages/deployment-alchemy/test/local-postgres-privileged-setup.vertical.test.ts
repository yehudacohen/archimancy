import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import {
  type ApplicationAuthorityPostgresSql,
  applicationPostgresPrivilegedSetupScript,
  applicationPostgresRoleNames,
  applicationPostgresWorkloadGrantStatements,
  applicationPostgresWorkloadRoleName,
  createApplicationRuntimeSecretRequestKey,
  createFileApplicationRuntimeSecretKeyCustody,
  createPostgresApplicationRuntimeSecretVault,
  requestApplicationRuntimeSecretKeyAction,
  revokeApplicationRuntimeSecretWithCustodian,
  startApplicationRuntimeSecretCustodian,
} from '@archimancy/operations';
import { localApplicationFrameworkPostgresSchema } from '@archimancy/compiler/local-framework-schema';
import { applicationPostgresFrameworkTables, applicationPostgresRuntimeSecretTables, applicationPostgresScheduleTables, applicationPostgresStreamProcessorTables } from '@archimancy/deployment-contract';
import { postgresFrameworkTablesPresent } from '@archimancy/runtime/postgres-schema';
import { createPostgresApplicationScheduleStateAuthority } from '@archimancy/runtime-postgres/schedule-state';
import { listenApplicationPostgresChannel } from '@archimancy/runtime-postgres/sql';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { localPostgresBootstrapScript } from '../src/local-postgres-bootstrap.js';
import { createApplicationLocalPostgresWorkloadGrants, executeApplicationLocalPostgresWorkloadGrantScript } from '../src/local-postgres-workload-grants.js';
import { executeApplicationLocalPostgresPrivilegedSetupPsql } from '../src/postgres-retained-migration-psql.js';

const application = 'neutral-app', environment = 'dev';
const roles = applicationPostgresRoleNames(application, environment);

// Explicit owned-container opt-in; no existing database is touched.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('Local PostgreSQL privileged setup on a real container', () => {
  it('installs the owner objects as administrator over stdin, is a no-op on rerun and serves a custodian revoke, a schedule and a stream processor through workload roles', async () => {
    const name = `archimancy-privileged-setup-test-${randomUUID()}`;
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-privileged-setup-')));
    await chmod(directory, 0o700);
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const context = docker(['context', 'show']);
    const runtimePassword = randomBytes(24).toString('hex');
    const files = { admin: join(directory, 'postgres-password'), runtime: join(directory, 'runtime-password'),
      bootstrap: join(directory, 'runtime-bootstrap.sh'), keys: join(directory, 'runtime-secret-keys.json') };
    await writeFile(files.admin, randomBytes(24).toString('hex'), { mode: 0o600 });
    await writeFile(files.runtime, runtimePassword, { mode: 0o600 });
    await writeFile(files.bootstrap, localPostgresBootstrapScript(roles.runtimeRole), { mode: 0o755 });
    const keys = { a: { writer: createApplicationRuntimeSecretRequestKey(), custodian: createApplicationRuntimeSecretRequestKey() },
      b: { writer: createApplicationRuntimeSecretRequestKey(), custodian: createApplicationRuntimeSecretRequestKey() } };
    // The writer workload and the custodian reader each log in as their own role, with the vault
    // tables, a read of the request table and exactly their request function.
    const vaultTables = ['archimancy_runtime_secret_keys', 'archimancy_runtime_secret_generations', 'archimancy_runtime_secret_counters',
      'archimancy_runtime_secret_audit', 'archimancy_runtime_secret_use'].map(table => ({ schema: 'public', table, access: 'write' as const }));
    const tables = [...vaultTables, { schema: 'public', table: 'archimancy_runtime_secret_requests', access: 'read' as const }];
    const workloadRoles = [
      { role: applicationPostgresWorkloadRoleName(application, environment, 'workflow-worker.neutral', 'db'), password: randomBytes(24).toString('hex'),
        tables, functions: ['archimancy_runtime_secret_request'] },
      { role: applicationPostgresWorkloadRoleName(application, environment, 'provider:neutral-reader', 'db'), password: randomBytes(24).toString('hex'),
        tables, functions: ['archimancy_runtime_secret_complete'] },
      // A schedule workload and a stream processor get only their stores' migrated tables.
      { role: applicationPostgresWorkloadRoleName(application, environment, 'schedule-control.neutral', 'db'), password: randomBytes(24).toString('hex'),
        tables: applicationPostgresScheduleTables.map(table => ({ schema: 'public', table, access: 'write' as const })), functions: [] },
      { role: applicationPostgresWorkloadRoleName(application, environment, 'streamProcessor.neutral', 'db'), password: randomBytes(24).toString('hex'),
        tables: applicationPostgresStreamProcessorTables.map(table => ({ schema: 'public', table, access: 'write' as const })), functions: [] },
    ] as const;
    const [writerRole, custodianRole, scheduleRole, streamRole] = workloadRoles;
    const script = applicationPostgresPrivilegedSetupScript({ application, roles, workloadRoles, runtimeSecretRequestKeys: [
      { secret: 'secret-a', writerKey: keys.a.writer, custodianKey: keys.a.custodian },
      { secret: 'secret-b', writerKey: keys.b.writer, custodianKey: keys.b.custodian }] });
    let sql: ReturnType<typeof postgres> | undefined;
    const workloadSql: ReturnType<typeof postgres>[] = [];
    try {
      const containerId = docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432',
        '-e', 'POSTGRES_USER=archimancy', '-e', 'POSTGRES_DB=archimancy', '-e', 'POSTGRES_PASSWORD_FILE=/run/archimancy/postgres-password',
        '-e', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256',
        '-v', `${files.admin}:/run/archimancy/postgres-password:ro`, '-v', `${files.runtime}:/run/archimancy/runtime-password:ro`,
        '-v', `${files.bootstrap}:/docker-entrypoint-initdb.d/10-archimancy-runtime.sh:ro`, 'postgres:17-alpine']);
      const port = docker(['port', name, '5432/tcp']).split(':').at(-1);
      const setup = () => executeApplicationLocalPostgresPrivilegedSetupPsql(script, context, containerId);
      // The server restarts once after initdb; retry until the setup connects.
      const deadline = Date.now() + 60_000;
      for (;;) {
        try { await setup(); break; } catch (error) {
          if (Date.now() > deadline) throw error;
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
      const admin = (query: string) => docker(['exec', name, 'psql', '-X', '-At', '-U', 'archimancy', '-d', 'archimancy', '-c', query]);
      const versionRow = admin('SELECT component, version, xmin FROM archimancy_privileged_setup ORDER BY component');
      // Each numbered component is applied once: the request functions, then the workload role table.
      expect(versionRow).toMatch(/^archimancy\.runtime-secret-requests\|1\|\d+\narchimancy\.workload-roles\|1\|\d+$/u);
      const keyRows = admin('SELECT secret, xmin FROM archimancy_runtime_secret_request_keys ORDER BY secret');
      await setup();
      expect(admin('SELECT component, version, xmin FROM archimancy_privileged_setup ORDER BY component')).toBe(versionRow);
      expect(admin('SELECT secret, xmin FROM archimancy_runtime_secret_request_keys ORDER BY secret')).toBe(keyRows);
      expect(admin(`SELECT rolcanlogin, (SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = '${roles.runtimeRole}') FROM pg_roles WHERE rolname = '${roles.ownerRole}'`))
        .toBe('f|0');

      // The framework migration runs as the runtime role; then the administrator grants the workload roles.
      sql = postgres(`postgres://${roles.runtimeRole}:${runtimePassword}@127.0.0.1:${port}/archimancy`, { max: 2, onnotice: () => {} });
      await sql.unsafe(localApplicationFrameworkPostgresSchema());
      await executeApplicationLocalPostgresPrivilegedSetupPsql(applicationPostgresWorkloadGrantStatements({ application, ownerRole: roles.ownerRole, roles: workloadRoles })
        .map(statement => `${statement};\n`).join(''), context, containerId);
      await expect(sql.unsafe('SELECT * FROM archimancy_runtime_secret_request_keys')).rejects.toThrow(/permission denied/u);
      const roleUrl = (role: typeof workloadRoles[number]) => `postgres://${role.role}:${role.password}@127.0.0.1:${port}/archimancy`;
      const connect = (role: typeof workloadRoles[number]) => {
        const connection = postgres(roleUrl(role), { max: 2, onnotice: () => {} });
        workloadSql.push(connection);
        // typecast: postgres-js provides the unsafe and begin calls this boundary uses; its generics are wider.
        return [connection, connection as unknown as ApplicationAuthorityPostgresSql] as const;
      };
      const [writerConnection, writerSql] = connect(writerRole), [custodianConnection, custodianSql] = connect(custodianRole);
      // Each role executes only its own request function, and cannot read the keys.
      await expect(writerConnection.unsafe("SELECT archimancy_runtime_secret_complete('x', 'done', '{}', 'x')")).rejects.toThrow(/permission denied for function/u);
      await expect(custodianConnection.unsafe("SELECT archimancy_runtime_secret_request('x', 'x', 'x', 'x', 'x', 'x', 'x', 'x')")).rejects.toThrow(/permission denied for function/u);
      await expect(writerConnection.unsafe('SELECT * FROM archimancy_runtime_secret_request_keys')).rejects.toThrow(/permission denied/u);
      await expect(writerConnection.unsafe('CREATE TABLE archimancy_refused (id text)')).rejects.toThrow(/permission denied/u);
      // The schedule and stream processor stores only check their tables, so their roles need no CREATE.
      const schedule = createPostgresApplicationScheduleStateAuthority({ databaseUrl: roleUrl(scheduleRole), applicationId: application, environmentId: 'local' });
      try { expect(await schedule.pending()).toEqual([]); } finally { await schedule.close(); }
      const [scheduleConnection] = connect(scheduleRole);
      await scheduleConnection.unsafe("INSERT INTO archimancy_schedule_occurrences (occurrence_id, definition_id, overlap_key, state) VALUES ('neutral', 'neutral', 'neutral', 'skipped')");
      await expect(scheduleConnection.unsafe('SELECT * FROM archimancy_stream_processor_checkpoints')).rejects.toThrow(/permission denied/u);
      await expect(scheduleConnection.unsafe('CREATE TABLE archimancy_refused (id text)')).rejects.toThrow(/permission denied/u);
      // The stream processor store's own check and writes, as its role (the store itself is tested on PGlite).
      const [streamConnection] = connect(streamRole);
      expect(await postgresFrameworkTablesPresent(streamConnection, applicationPostgresStreamProcessorTables)).toBe(true);
      await streamConnection.unsafe("INSERT INTO archimancy_stream_processor_checkpoints (processor, stream, sequence) VALUES ('neutral', 'neutral.v1', 3)");
      await expect(streamConnection.unsafe('SELECT * FROM archimancy_schedule_instances')).rejects.toThrow(/permission denied/u);
      const custody = createFileApplicationRuntimeSecretKeyCustody({ path: files.keys, capabilities: ['create', 'open', 'destroy'] });
      const vault = createPostgresApplicationRuntimeSecretVault({ sql: custodianSql, application, custody });
      const actor = { id: 'provider:neutral-reader' };
      await vault.ensureSealingKey?.('secret-a', actor);
      await createPostgresApplicationRuntimeSecretVault({ sql: writerSql, application, custody: {} })
        .store('secret-a', { key: 'neutral-value' }, { id: 'workflow-worker:neutral' });
      // postgres-js must store the sealed box as a JSON object, not a JSON string.
      expect((await sql.unsafe("SELECT jsonb_typeof(sealed) AS type FROM archimancy_runtime_secret_generations"))[0]?.type).toBe('object');
      const keyFileBefore = JSON.parse(await readFile(files.keys, 'utf8'));
      const errors: string[] = [];
      const custodian = startApplicationRuntimeSecretCustodian({
        sql: { unsafe: (query, parameters) => custodianSql.unsafe(query, parameters),
          listen: (channel, onNotify) => listenApplicationPostgresChannel(roleUrl(custodianRole), channel, onNotify) },
        application, pollMs: 60_000, onError: code => errors.push(code),
        secrets: [{ name: 'secret-a', custodianKey: keys.a.custodian, writers: ['workflow-worker.neutral'] }],
        destroy: async (secret, keyIds) => {
          const destroyed = await custody.destroy?.(secret, keyIds) ?? false;
          await vault.ensureSealingKey?.(secret, actor);
          return destroyed;
        },
        rotate: async secret => ({ keyId: (await vault.rotateSealingKey(secret, actor)).keyId }),
      });
      try {
        // A writer of secret B cannot get secret A's keys destroyed.
        await expect(requestApplicationRuntimeSecretKeyAction(writerSql, { application, requestId: 'forged', secret: 'secret-a', kind: 'destroy',
          keyIds: ['none'], execution: 'run-b', workload: 'workflow-worker.neutral' }, keys.b.writer)).rejects.toThrow(/RUNTIME_SECRET_REQUEST_UNAUTHORIZED/u);
        // The poll is a minute away, so only LISTEN can complete this in time.
        const started = Date.now();
        const receipt = await revokeApplicationRuntimeSecretWithCustodian({ sql: writerSql, application, secret: 'secret-a',
          requestId: 'rsr_neutral_revoke', execution: 'run-a', workload: 'workflow-worker.neutral', writerKey: keys.a.writer,
          pollMs: 50, timeoutMs: 20_000 });
        expect(receipt).toMatchObject({ secret: 'secret-a', generations: [1], keyDestroyed: true });
        expect(Date.now() - started).toBeLessThan(20_000);
        expect(errors).toEqual([]);
      } finally { await custodian.stop(); }
      const keyFileAfter = JSON.parse(await readFile(files.keys, 'utf8'));
      const before = Object.keys(keyFileBefore.keys?.['secret-a'] ?? keyFileBefore['secret-a'] ?? {});
      expect(before).toHaveLength(1);
      expect(JSON.stringify(keyFileAfter)).not.toContain(before[0]);
      expect(await vault.current('secret-a')).toBeUndefined();
      expect((await sql.unsafe("SELECT count(*)::int AS count FROM archimancy_runtime_secret_keys WHERE secret = 'secret-a' AND state = 'active'"))[0]?.count).toBe(1);
      expect((await sql.unsafe("SELECT details FROM archimancy_runtime_secret_audit WHERE action = 'revoked'"))[0]?.details)
        .toEqual({ generations: [1], keyDestroyed: true, requestId: 'rsr_neutral_revoke' });

      // A restart keeps everything and the setup is still a no-op.
      await sql.end({ timeout: 5 }); sql = undefined;
      for (const connection of workloadSql.splice(0)) await connection.end({ timeout: 5 });
      docker(['restart', name]);
      const restarted = Date.now() + 60_000;
      for (;;) {
        try { await setup(); break; } catch (error) {
          if (Date.now() > restarted) throw error;
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
      expect(admin('SELECT component, version, xmin FROM archimancy_privileged_setup ORDER BY component')).toBe(versionRow);
      expect(admin("SELECT state FROM archimancy_runtime_secret_requests WHERE request_id = 'rsr_neutral_revoke'")).toBe('done');
    } finally {
      await sql?.end({ timeout: 5 });
      for (const connection of workloadSql) await connection.end({ timeout: 5 });
      try { docker(['rm', '-f', '-v', name]); } catch { /* not created */ }
      await rm(directory, { recursive: true, force: true });
    }
  }, 180_000);

  it('keeps two applications on one server apart: each workload is refused the other\'s tables, also after a legacy upgrade and a restart', async () => {
    const name = `archimancy-shared-server-test-${randomUUID()}`;
    const docker = (args: string[], input?: string) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...(input === undefined ? {} : { input }) }).trim();
    // As the administrator, over stdin, in one database.
    const admin = (database: string, script: string) => docker(['exec', '-i', name, 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', database, '-f', '-'], script);
    const password = () => randomBytes(24).toString('hex');
    // Wait for the server inside the container, then for its published port on the host (it can change on restart).
    // initdb's temporary server listens only on the socket, so TCP answers once the final server is up.
    const ready = async () => {
      const deadline = Date.now() + 60_000;
      for (;;) {
        try {
          docker(['exec', name, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'postgres']);
          const published = Number(docker(['port', name, '5432/tcp']).split(':').at(-1));
          await new Promise<void>((resolveOpen, rejectOpen) => {
            const socket = createConnection({ host: '127.0.0.1', port: published }, () => { socket.end(); resolveOpen(); });
            socket.once('error', rejectOpen);
          });
          return published;
        } catch { /* starting */ }
        if (Date.now() > deadline) throw new Error('postgres did not start');
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    };
    const tenants = ['neutral-first', 'neutral-second'].map((tenant, index) => {
      const names = applicationPostgresRoleNames(tenant, environment);
      const database = `tenant_${index}`, table = `records_${index}`;
      const reader = { role: applicationPostgresWorkloadRoleName(tenant, environment, 'reader', database), password: password(),
        tables: [{ schema: 'public', table, access: 'read' as const }] };
      return { application: tenant, names, database, table, runtimePassword: password(), reader };
    });
    const connections: ReturnType<typeof postgres>[] = [];
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', `POSTGRES_PASSWORD=${password()}`,
        '-e', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256', 'postgres:17-alpine']);
      let port = await ready();
      const connect = (role: string, secret: string, database: string) => {
        const connection = postgres(`postgres://${role}:${secret}@127.0.0.1:${port}/${database}`, { max: 1, onnotice: () => {} });
        connections.push(connection);
        return connection;
      };
      const setup = (tenant: typeof tenants[number], names = tenant.names) => admin(tenant.database, applicationPostgresPrivilegedSetupScript({
        application: tenant.application, roles: names, runtimeSecretRequestKeys: [], workloadRoles: [tenant.reader] }));
      const grant = (tenant: typeof tenants[number]) => admin(tenant.database, applicationPostgresWorkloadGrantStatements({
        application: tenant.application, ownerRole: tenant.names.ownerRole, roles: [tenant.reader] }).map(statement => `${statement};\n`).join(''));
      for (const tenant of tenants) {
        // What a fresh Local database's bootstrap does, here for a database on a shared server.
        admin('postgres', `CREATE DATABASE ${tenant.database};
CREATE ROLE ${tenant.names.runtimeRole} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD '${tenant.runtimePassword}';
GRANT CONNECT, CREATE ON DATABASE ${tenant.database} TO ${tenant.names.runtimeRole};`);
        admin(tenant.database, `GRANT USAGE, CREATE ON SCHEMA public TO ${tenant.names.runtimeRole};`);
      }
      const [first, second] = tenants;
      if (!first || !second) throw new Error('Expected two tenants');
      // The first database was set up before roles were namespaced, under the old server-wide owner.
      setup(first, { ownerRole: 'archimancy_owner', runtimeRole: first.names.runtimeRole });
      for (const tenant of tenants) {
        setup(tenant);
        await connect(tenant.names.runtimeRole, tenant.runtimePassword, tenant.database)
          .unsafe(`CREATE TABLE ${tenant.table} (id integer PRIMARY KEY); INSERT INTO ${tenant.table} VALUES (1)`);
        grant(tenant);
      }
      expect(admin('postgres', "SELECT count(*) FROM pg_roles WHERE rolname = 'archimancy_owner'")).toBe('0');
      expect(admin(first.database, "SELECT pg_get_userbyid(relowner) FROM pg_class WHERE relname = 'archimancy_privileged_setup'")).toBe(first.names.ownerRole);
      expect(new Set(tenants.flatMap(tenant => [tenant.names.ownerRole, tenant.names.runtimeRole, tenant.reader.role])).size).toBe(6);
      const versions = tenants.map(tenant => admin(tenant.database, 'SELECT component, version, xmin FROM archimancy_privileged_setup ORDER BY component'));
      const check = async () => {
        for (const [own, other] of [[first, second], [second, first]] as const) {
          expect(await connect(own.reader.role, own.reader.password, own.database).unsafe(`SELECT id FROM ${own.table}`)).toEqual([{ id: 1 }]);
          // The other application's reader and runtime role can reach the other database, but not its tables or setup.
          await expect(connect(other.reader.role, other.reader.password, own.database).unsafe(`SELECT id FROM ${own.table}`)).rejects.toThrow(/permission denied/u);
          const foreignRuntime = connect(other.names.runtimeRole, other.runtimePassword, own.database);
          await expect(foreignRuntime.unsafe(`SELECT id FROM ${own.table}`)).rejects.toThrow(/permission denied/u);
          await expect(foreignRuntime.unsafe('SELECT * FROM archimancy_workload_roles')).rejects.toThrow(/permission denied/u);
        }
      };
      await check();
      // Retained reopen: restart the server, rerun setup and grants (no-ops), reconnect.
      for (const connection of connections.splice(0)) await connection.end({ timeout: 5 });
      docker(['restart', name]);
      port = await ready();
      for (const tenant of tenants) { setup(tenant); grant(tenant); }
      expect(tenants.map(tenant => admin(tenant.database, 'SELECT component, version, xmin FROM archimancy_privileged_setup ORDER BY component'))).toEqual(versions);
      await check();
    } finally {
      for (const connection of connections) await connection.end({ timeout: 5 });
      try { docker(['rm', '-f', '-v', name]); } catch { /* not created */ }
    }
  }, 180_000);
  it('refuses the grants by name when a workload declares a model table no migration created, then grants once it exists', async () => {
    // The shape of a full application database: a host that reads models, a processor and a gateway
    // that write them, a schedule, a stream processor and a runtime secret writer, each with its own
    // role, plus a workload that keeps the runtime role for a deferred provider store. One model is
    // declared but none of the migrations creates its table.
    const name = `archimancy-grant-table-missing-test-${randomUUID()}`;
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-grant-table-missing-')));
    await chmod(directory, 0o700);
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const context = docker(['context', 'show']);
    const runtimePassword = randomBytes(24).toString('hex');
    const files = { admin: join(directory, 'postgres-password'), runtime: join(directory, 'runtime-password'), bootstrap: join(directory, 'runtime-bootstrap.sh') };
    await writeFile(files.admin, randomBytes(24).toString('hex'), { mode: 0o600 });
    await writeFile(files.runtime, runtimePassword, { mode: 0o600 });
    await writeFile(files.bootstrap, localPostgresBootstrapScript(roles.runtimeRole), { mode: 0o755 });
    const table = (name: string, access: 'read' | 'write') => ({ schema: 'public', table: name, access });
    const framework = applicationPostgresFrameworkTables.map(name => table(name, 'write'));
    const role = (workload: string, tables: readonly ReturnType<typeof table>[], functions: readonly string[] = []) => ({
      role: applicationPostgresWorkloadRoleName(application, environment, workload, 'db'), password: randomBytes(24).toString('hex'),
      tables: [...tables, ...framework], functions });
    const workloadRoles = [
      role('runtime:http:provider.application-host', [table('neutral_orders', 'read'), table('neutral_unmigrated', 'read')]),
      role('runtime:processor:processor.commands', [table('neutral_orders', 'write'), table('neutral_unmigrated', 'write')]),
      role('runtime:reactive:gateway.public', [table('neutral_orders', 'read'), table('neutral_unmigrated', 'write')]),
      role('runtime:reactive:schedule-control.neutral', applicationPostgresScheduleTables.map(name => table(name, 'write'))),
      role('runtime:reactive:streamProcessor.neutral', [table('neutral_orders', 'write'), ...applicationPostgresStreamProcessorTables.map(name => table(name, 'write'))]),
      role('runtime:workflow:workflow-worker.neutral', [...applicationPostgresRuntimeSecretTables.map(name => table(name, 'write')),
        table('archimancy_runtime_secret_requests', 'read')], ['archimancy_runtime_secret_request']),
    ].sort((left, right) => left.role.localeCompare(right.role));
    const deferred = [{ workload: 'runtime:http:server.neutral-delivery', stores: ['provider:NeutralDelivery.primary'] }];
    const grants = createApplicationLocalPostgresWorkloadGrants(application);
    const grant = () => {
      const declared = grants.declare('neutral-db', 'container', roles.ownerRole, workloadRoles, deferred, []);
      return grants.get('neutral-db', declared.configurationDigest);
    };
    let sql: ReturnType<typeof postgres> | undefined;
    try {
      const containerId = docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432',
        '-e', 'POSTGRES_USER=archimancy', '-e', 'POSTGRES_DB=archimancy', '-e', 'POSTGRES_PASSWORD_FILE=/run/archimancy/postgres-password',
        '-e', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256',
        '-v', `${files.admin}:/run/archimancy/postgres-password:ro`, '-v', `${files.runtime}:/run/archimancy/runtime-password:ro`,
        '-v', `${files.bootstrap}:/docker-entrypoint-initdb.d/10-archimancy-runtime.sh:ro`, 'postgres:17-alpine']);
      const port = docker(['port', name, '5432/tcp']).split(':').at(-1);
      const script = applicationPostgresPrivilegedSetupScript({ application, roles, workloadRoles, runtimeSecretRequestKeys: [] });
      const deadline = Date.now() + 60_000;
      for (;;) {
        try { await executeApplicationLocalPostgresPrivilegedSetupPsql(script, context, containerId); break; } catch (error) {
          if (Date.now() > deadline) throw error;
          await new Promise(resolve => setTimeout(resolve, 250));
        }
      }
      const admin = (query: string) => docker(['exec', name, 'psql', '-X', '-At', '-U', 'archimancy', '-d', 'archimancy', '-c', query]);
      // The migrations, as the runtime role: the framework schema and every model table but one.
      sql = postgres(`postgres://${roles.runtimeRole}:${runtimePassword}@127.0.0.1:${port}/archimancy`, { max: 1, onnotice: () => {} });
      await sql.unsafe(localApplicationFrameworkPostgresSchema());
      await sql.unsafe('CREATE TABLE neutral_orders (id serial PRIMARY KEY, note text)');
      const refused = executeApplicationLocalPostgresWorkloadGrantScript(grant(), context, containerId);
      await expect(refused).rejects.toThrow(/^LOCAL_POSTGRES_WORKLOAD_GRANT_TABLE_MISSING:table=public\.neutral_unmigrated$/u);
      const cause = await refused.catch((error: unknown) => error instanceof Error ? error.cause : undefined);
      expect(cause).toBeInstanceOf(Error);
      expect(cause instanceof Error ? cause.message : '').toMatch(/:action=apply-workload-grants:sqlstate=42P01:stateObservation=observed$/u);
      // The grants are one transaction: no role holds anything.
      expect(admin("SELECT count(*) FROM information_schema.role_table_grants WHERE grantee LIKE 'archimancy_w_%'")).toBe('0');
      // Once a migration creates the table, the same grants apply and every role logs in with exactly its tables.
      await sql.unsafe('CREATE TABLE neutral_unmigrated (id serial PRIMARY KEY, note text)');
      await executeApplicationLocalPostgresWorkloadGrantScript(grant(), context, containerId);
      for (const entry of workloadRoles) {
        const connection = postgres(`postgres://${entry.role}:${entry.password}@127.0.0.1:${port}/archimancy`, { max: 1, onnotice: () => {} });
        try {
          const reads = entry.tables.some(value => value.table === 'neutral_orders');
          if (reads) expect(await connection.unsafe('SELECT count(*)::int AS count FROM neutral_orders')).toEqual([{ count: 0 }]);
          else await expect(connection.unsafe('SELECT count(*) FROM neutral_orders')).rejects.toThrow(/permission denied/u);
        } finally { await connection.end({ timeout: 5 }); }
      }
    } finally {
      await sql?.end({ timeout: 5 });
      try { docker(['rm', '-f', '-v', name]); } catch { /* not created */ }
      await rm(directory, { recursive: true, force: true });
    }
  }, 180_000);
});
