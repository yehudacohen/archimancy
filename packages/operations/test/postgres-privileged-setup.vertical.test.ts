import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityPostgresTransaction,
  applicationPostgresPrivilegedSetupScript,
  applicationPostgresRoleNames,
  applicationPostgresWorkloadRoleName,
  createApplicationRuntimeSecretRequestKey,
  postgresPrivilegedSetupScript,
  requestApplicationRuntimeSecretKeyAction,
} from '../src/index.js';

const roles = { ownerRole: 'neutral_owner', runtimeRole: 'neutral_runtime' };
const application = 'neutral-app';
let database: PGlite;
const sql: ApplicationAuthorityPostgresTransaction = {
  async unsafe(query, parameters = []) {
    return (await database.query<Record<string, unknown>>(query, [...parameters])).rows;
  },
};

const component = (steps: number, ownerRole = roles.ownerRole) => ({
  name: 'neutral.component',
  steps: [
    { version: 1, ownedObjects: { relations: ['neutral_private'] }, statements: [
      'CREATE TABLE neutral_private (id integer PRIMARY KEY, note text)',
      `ALTER TABLE neutral_private OWNER TO ${ownerRole}`,
      `REVOKE ALL ON neutral_private FROM PUBLIC`,
    ] },
    ...(steps >= 2 ? [{ version: 2, statements: ['ALTER TABLE neutral_private ADD COLUMN added text'] }] : []),
  ],
});

async function versions() {
  return (await sql.unsafe('SELECT component, version FROM archimancy_privileged_setup ORDER BY component'))
    .map(row => [row.component, row.version]);
}

beforeEach(async () => {
  database = new PGlite({ extensions: { pgcrypto } });
  await database.exec(`CREATE ROLE ${roles.runtimeRole} NOLOGIN; GRANT CREATE ON SCHEMA public TO ${roles.runtimeRole};`);
});

describe('versioned privileged PostgreSQL setup', () => {
  it('creates the owner role and an owner-only version table, and a rerun changes nothing', async () => {
    const script = postgresPrivilegedSetupScript({ roles, components: [component(1)] });
    await database.exec(script);
    expect(await versions()).toEqual([['neutral.component', 1]]);
    const [owner] = await sql.unsafe("SELECT rolcanlogin FROM pg_roles WHERE rolname = 'neutral_owner'");
    expect(owner).toEqual({ rolcanlogin: false });
    expect((await sql.unsafe("SELECT count(*)::int AS count FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = 'neutral_runtime'"))[0])
      .toEqual({ count: 0 });
    const before = await sql.unsafe('SELECT xmin::text AS row_version FROM archimancy_privileged_setup');
    await database.exec(script);
    expect(await sql.unsafe('SELECT xmin::text AS row_version FROM archimancy_privileged_setup')).toEqual(before);
    await database.exec('SET ROLE neutral_runtime');
    await expect(sql.unsafe('SELECT * FROM archimancy_privileged_setup')).rejects.toThrow(/permission denied/u);
    await expect(sql.unsafe('SELECT * FROM neutral_private')).rejects.toThrow(/permission denied/u);
  });

  it('applies only the delta of a newer version and refuses a version it does not know', async () => {
    await database.exec(postgresPrivilegedSetupScript({ roles, components: [component(1)] }));
    await database.exec("INSERT INTO neutral_private (id, note) VALUES (1, 'kept')");
    await database.exec(postgresPrivilegedSetupScript({ roles, components: [component(2)] }));
    expect(await versions()).toEqual([['neutral.component', 2]]);
    expect(await sql.unsafe('SELECT id, note, added FROM neutral_private')).toEqual([{ id: 1, note: 'kept', added: null }]);
    await expect(database.exec(postgresPrivilegedSetupScript({ roles, components: [component(1)] })))
      .rejects.toThrow(/POSTGRES_PRIVILEGED_SETUP_VERSION_AHEAD/u);
  });

  it('refuses objects the runtime role created first', async () => {
    await database.exec('SET ROLE neutral_runtime; CREATE TABLE neutral_private (id integer); RESET ROLE');
    await expect(database.exec(postgresPrivilegedSetupScript({ roles, components: [component(1)] })))
      .rejects.toThrow(/POSTGRES_PRIVILEGED_SETUP_FOREIGN_OWNER/u);
    // psql exits on the error and its session's transaction rolls back.
    await database.exec('ROLLBACK; DROP TABLE neutral_private; SET ROLE neutral_runtime; CREATE TABLE archimancy_privileged_setup (component text, version integer); RESET ROLE');
    await expect(database.exec(postgresPrivilegedSetupScript({ roles, components: [component(1)] })))
      .rejects.toThrow(/POSTGRES_PRIVILEGED_SETUP_FOREIGN_OWNER/u);
  });

  it('installs the runtime secret request schema and keeps request keys in sync', async () => {
    const writer = createApplicationRuntimeSecretRequestKey(), custodian = createApplicationRuntimeSecretRequestKey();
    const script = (keys: Parameters<typeof applicationPostgresPrivilegedSetupScript>[0]['runtimeSecretRequestKeys']) =>
      applicationPostgresPrivilegedSetupScript({ application, roles, workloadRoles: [], runtimeSecretRequestKeys: keys });
    await database.exec(script([{ secret: 'secret-a', writerKey: writer, custodianKey: custodian },
      { secret: 'secret-b', writerKey: createApplicationRuntimeSecretRequestKey(), custodianKey: createApplicationRuntimeSecretRequestKey() }]));
    expect(await versions()).toEqual([['archimancy.runtime-secret-requests', 1], ['archimancy.workload-roles', 1]]);
    const rows = await sql.unsafe('SELECT secret, xmin::text AS row_version FROM archimancy_runtime_secret_request_keys ORDER BY secret');
    expect(rows.map(row => row.secret)).toEqual(['secret-a', 'secret-b']);
    await database.exec(script([{ secret: 'secret-a', writerKey: writer, custodianKey: custodian }]));
    // The removed secret loses its row; the unchanged row is not rewritten.
    expect(await sql.unsafe('SELECT secret, xmin::text AS row_version FROM archimancy_runtime_secret_request_keys')).toEqual([rows[0]]);
    await database.exec('SET ROLE neutral_runtime');
    await expect(sql.unsafe('SELECT * FROM archimancy_runtime_secret_request_keys')).rejects.toThrow(/permission denied/u);
    const request = { application, requestId: 'request-1', secret: 'secret-a', kind: 'destroy' as const, keyIds: ['rsk_one'],
      execution: 'run-1', workload: 'workflow-worker:neutral' };
    await expect(requestApplicationRuntimeSecretKeyAction(sql, request, writer)).resolves.toBe('pending');
    await expect(requestApplicationRuntimeSecretKeyAction(sql, { ...request, requestId: 'request-2', secret: 'secret-b' }, writer))
      .rejects.toThrow(/RUNTIME_SECRET_REQUEST_UNAUTHORIZED/u);
  });

  it('names roles per application and environment', () => {
    const names = applicationPostgresRoleNames(application, 'dev');
    expect(names.ownerRole).toMatch(/^archimancy_o_[0-9a-f]{20}$/u);
    expect(names.runtimeRole).toMatch(/^archimancy_r_[0-9a-f]{20}$/u);
    expect(applicationPostgresRoleNames(application, 'dev')).toEqual(names);
    const others = [applicationPostgresRoleNames(application, 'staging'), applicationPostgresRoleNames('neutral-other', 'dev')];
    for (const other of others) expect([other.ownerRole, other.runtimeRole]).not.toContain(names.ownerRole);
    expect(applicationPostgresWorkloadRoleName(application, 'dev', 'reader', 'db'))
      .not.toBe(applicationPostgresWorkloadRoleName(application, 'staging', 'reader', 'db'));
    expect(() => applicationPostgresRoleNames(application, '')).toThrow(/ROLES_INVALID/u);
  });

  it('renames the old server-wide owner role of a database set up before namespacing', async () => {
    const legacy = { ownerRole: 'archimancy_owner', runtimeRole: roles.runtimeRole };
    await database.exec(postgresPrivilegedSetupScript({ roles: legacy, components: [component(1, legacy.ownerRole)] }));
    const named = { ownerRole: 'neutral_named_owner', runtimeRole: roles.runtimeRole };
    await database.exec(postgresPrivilegedSetupScript({ roles: named, components: [component(1, named.ownerRole)] }));
    expect(await sql.unsafe("SELECT rolname FROM pg_roles WHERE rolname IN ('archimancy_owner', 'neutral_named_owner')"))
      .toEqual([{ rolname: 'neutral_named_owner' }]);
    expect(await sql.unsafe("SELECT pg_get_userbyid(relowner) AS owner FROM pg_class WHERE relname IN ('archimancy_privileged_setup', 'neutral_private')"))
      .toEqual([{ owner: 'neutral_named_owner' }, { owner: 'neutral_named_owner' }]);
    // A fresh database leaves an unrelated role of the old name alone.
    database = new PGlite({ extensions: { pgcrypto } });
    await database.exec(`CREATE ROLE archimancy_owner NOLOGIN; CREATE ROLE ${roles.runtimeRole} NOLOGIN; GRANT CREATE ON SCHEMA public TO ${roles.runtimeRole};`);
    await database.exec(postgresPrivilegedSetupScript({ roles: named, components: [component(1, named.ownerRole)] }));
    expect(await sql.unsafe("SELECT rolname FROM pg_roles WHERE rolname IN ('archimancy_owner', 'neutral_named_owner') ORDER BY rolname"))
      .toEqual([{ rolname: 'archimancy_owner' }, { rolname: 'neutral_named_owner' }]);
  });

  it('refuses invalid roles, components and keys before rendering anything', () => {
    expect(() => postgresPrivilegedSetupScript({ roles: { ownerRole: 'same', runtimeRole: 'same' }, components: [] }))
      .toThrow(/ROLES_INVALID/u);
    expect(() => postgresPrivilegedSetupScript({ roles, components: [{ name: 'neutral.component', steps: [
      { version: 2, statements: ['SELECT 1'] }, { version: 1, statements: ['SELECT 1'] }] }] })).toThrow(/STEP_INVALID/u);
    const key = createApplicationRuntimeSecretRequestKey();
    expect(() => applicationPostgresPrivilegedSetupScript({ application, roles, workloadRoles: [], runtimeSecretRequestKeys: [{ secret: 'secret-a', writerKey: key, custodianKey: key }] }))
      .toThrow(/KEY_INVALID/u);
  });
});
