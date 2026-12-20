import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applicationCommandBookkeepingFinalizeFunction,
  applicationCommandBookkeepingMaintenanceFunction,
  applicationCommandBookkeepingPostgresSchemaStatements,
  applicationPostgresBookkeepingOwnerRoleName,
  applicationPostgresWorkloadGrantScript,
  applicationPostgresWorkloadGrantStatements,
  applicationPostgresWorkloadRoleName,
  applicationPostgresWorkloadRolePsqlScript,
  applicationPostgresWorkloadRoleSetupStatements,
  applicationPostgresWorkloadRoleStatements,
  applicationPostgresWorkloadTableChecks,
  type PostgresWorkloadRole,
} from '../src/index.js';
import { applicationPostgresRoleNames } from '../src/postgres-privileged-setup.js';

const application = 'neutral-app', ownerRole = 'neutral_owner';
const reader = applicationPostgresWorkloadRoleName(application, 'dev', 'reader', 'db');
const writer = applicationPostgresWorkloadRoleName(application, 'dev', 'writer', 'db');
const password = (seed: string) => seed.repeat(32).slice(0, 40);
let database: PGlite;

async function sync(roles: readonly PostgresWorkloadRole[]) {
  for (const statement of applicationPostgresWorkloadRoleStatements({ application, ownerRole, roles })) await database.exec(statement);
  for (const statement of applicationPostgresWorkloadGrantStatements({ application, ownerRole, roles })) await database.exec(statement);
}
async function as<T>(role: string, query: string): Promise<T[]> {
  await database.exec(`SET ROLE ${role}`);
  try { return (await database.query<T>(query)).rows; } finally { await database.exec('RESET ROLE'); }
}
const declared: readonly PostgresWorkloadRole[] = [
  { role: reader, password: password('r'), tables: [{ schema: 'public', table: 'orders', access: 'read' }] },
  { role: writer, password: password('w'), tables: [{ schema: 'public', table: 'orders', access: 'write' }, { schema: 'public', table: 'audit', access: 'write' }] },
];

beforeEach(async () => {
  database = new PGlite();
  await database.exec(`CREATE ROLE ${ownerRole} NOLOGIN;
    CREATE TABLE orders (id serial PRIMARY KEY, note text); CREATE TABLE audit (id serial PRIMARY KEY, note text);
    CREATE TABLE private_notes (id integer PRIMARY KEY, note text); INSERT INTO private_notes VALUES (1, 'secret');`);
  for (const statement of applicationPostgresWorkloadRoleSetupStatements(ownerRole)) await database.exec(statement);
});

describe('per-workload PostgreSQL roles', () => {
  it('names roles exactly as before the names moved to the deployment contract, so retained databases keep them', () => {
    const digest = (value: unknown[], length: number) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, length);
    expect(reader).toBe(`archimancy_w_${digest(['archimancy.workload-role/v2', application, 'dev', 'reader', 'db'], 24)}`);
    expect(applicationPostgresRoleNames(application, 'dev')).toEqual({
      ownerRole: `archimancy_o_${digest(['archimancy.postgres-roles/v1', application, 'dev'], 20)}`,
      runtimeRole: `archimancy_r_${digest(['archimancy.postgres-roles/v1', application, 'dev'], 20)}`,
    });
  });

  it('gives each workload only its declared tables and refuses everything else', async () => {
    await sync(declared);
    await as(writer, "INSERT INTO orders (note) VALUES ('first')");
    await as(writer, "INSERT INTO audit (note) VALUES ('wrote')");
    expect(await as(reader, 'SELECT note FROM orders')).toEqual([{ note: 'first' }]);
    await expect(as(reader, "INSERT INTO orders (note) VALUES ('no')")).rejects.toThrow(/permission denied/u);
    // A cross-workload read: the reader never declared the writer's audit table.
    await expect(as(reader, 'SELECT * FROM audit')).rejects.toThrow(/permission denied/u);
    await expect(as(writer, 'SELECT * FROM private_notes')).rejects.toThrow(/permission denied/u);
    await expect(as(writer, 'CREATE TABLE created_by_workload (id integer)')).rejects.toThrow(/permission denied/u);
    await expect(as(writer, 'ALTER TABLE orders ADD COLUMN extra text')).rejects.toThrow(/must be owner/u);
    // No database CREATE, so no schema of its own (its CONNECT grant is checked in the real-container roles e2e).
    for (const role of [reader, writer]) await expect(as(role, 'CREATE SCHEMA created_by_workload')).rejects.toThrow(/permission denied for database/u);
    const [flags] = (await database.query<Record<string, boolean>>(`SELECT rolcanlogin, rolsuper, rolinherit, rolbypassrls, rolcreaterole, rolcreatedb
      FROM pg_roles WHERE rolname = '${writer}'`)).rows;
    expect(flags).toEqual({ rolcanlogin: true, rolsuper: false, rolinherit: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });
  });

  it('changes nothing on a rerun, narrows a changed grant and drops a removed workload', async () => {
    await sync(declared);
    const snapshot = () => database.query(`SELECT rolname, xmin::text FROM pg_authid WHERE rolname LIKE 'archimancy_w_%' ORDER BY 1`).then(result => result.rows);
    const acl = () => database.query("SELECT relname, relacl::text FROM pg_class WHERE relname IN ('orders', 'audit', 'orders_id_seq', 'audit_id_seq') ORDER BY 1").then(result => result.rows);
    const [roles, grants] = [await snapshot(), await acl()];
    await sync(declared);
    expect([await snapshot(), await acl()]).toEqual([roles, grants]);
    // The writer now only reads orders, and the reader is removed.
    await sync([{ role: writer, password: password('w'), tables: [{ schema: 'public', table: 'orders', access: 'read' }] }]);
    await expect(as(writer, "INSERT INTO orders (note) VALUES ('no')")).rejects.toThrow(/permission denied/u);
    await expect(as(writer, 'SELECT * FROM audit')).rejects.toThrow(/permission denied/u);
    expect((await database.query(`SELECT 1 FROM pg_roles WHERE rolname = '${reader}'`)).rows).toEqual([]);
  });

  it('grants exactly the declared functions, which stay revoked from everyone else', async () => {
    await database.exec(`CREATE FUNCTION neutral_request(p text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$ SELECT p $$;
      CREATE FUNCTION neutral_complete(p text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$ SELECT p $$;
      ALTER FUNCTION neutral_request(text) OWNER TO ${ownerRole}; ALTER FUNCTION neutral_complete(text) OWNER TO ${ownerRole};
      REVOKE ALL ON FUNCTION neutral_request(text) FROM PUBLIC; REVOKE ALL ON FUNCTION neutral_complete(text) FROM PUBLIC;`);
    const withFunctions = (functions: readonly string[]) => declared.map(entry => entry.role === writer ? { ...entry, functions } : entry);
    await sync(withFunctions(['neutral_request']));
    expect(await as(writer, "SELECT neutral_request('ok') AS value")).toEqual([{ value: 'ok' }]);
    await expect(as(writer, "SELECT neutral_complete('no')")).rejects.toThrow(/permission denied/u);
    await expect(as(reader, "SELECT neutral_request('no')")).rejects.toThrow(/permission denied/u);
    // A function no longer declared is revoked on the next sync.
    await sync(withFunctions(['neutral_complete']));
    await expect(as(writer, "SELECT neutral_request('no')")).rejects.toThrow(/permission denied/u);
    expect(await as(writer, "SELECT neutral_complete('ok') AS value")).toEqual([{ value: 'ok' }]);
    await expect(sync(withFunctions(['neutral_absent']))).rejects.toThrow(/POSTGRES_WORKLOAD_GRANT_FUNCTION_MISSING/u);
  });

  it('grants a column-scoped read as column SELECT only, narrowing a table grant and revoking undeclared columns', async () => {
    await database.exec("INSERT INTO private_notes VALUES (2, 'hidden')");
    const columns = (selected: readonly string[]): readonly PostgresWorkloadRole[] => [{ role: reader, password: password('r'),
      tables: [{ schema: 'public', table: 'private_notes', access: 'read', columns: selected }] }];
    // The reader first held the whole table; the column-scoped declaration takes the table grant away.
    await sync([{ role: reader, password: password('r'), tables: [{ schema: 'public', table: 'private_notes', access: 'read' }] }]);
    expect(await as(reader, 'SELECT note FROM private_notes WHERE id = 2')).toEqual([{ note: 'hidden' }]);
    await sync(columns(['id']));
    expect(await as(reader, 'SELECT max(id) AS id FROM private_notes')).toEqual([{ id: 2 }]);
    await expect(as(reader, 'SELECT note FROM private_notes')).rejects.toThrow(/permission denied/u);
    await expect(as(reader, 'SELECT * FROM private_notes')).rejects.toThrow(/permission denied/u);
    await expect(as(reader, 'UPDATE private_notes SET id = id')).rejects.toThrow(/permission denied/u);
    expect((await database.query(`SELECT count(*)::int AS count FROM information_schema.role_table_grants WHERE grantee = '${reader}'`)).rows)
      .toEqual([{ count: 0 }]);
    // A rerun changes nothing; a narrower list revokes the column it no longer names.
    const acl = () => database.query("SELECT attname, attacl::text FROM pg_attribute WHERE attrelid = 'private_notes'::regclass AND attnum > 0 ORDER BY 1")
      .then(result => result.rows);
    await sync(columns(['id', 'note']));
    const before = await acl();
    await sync(columns(['id', 'note']));
    expect(await acl()).toEqual(before);
    expect(await as(reader, 'SELECT note FROM private_notes WHERE id = 1')).toEqual([{ note: 'secret' }]);
    await sync(columns(['id']));
    await expect(as(reader, 'SELECT note FROM private_notes')).rejects.toThrow(/permission denied/u);
    await expect(sync(columns(['absent']))).rejects.toThrow(/POSTGRES_WORKLOAD_GRANT_COLUMN_MISSING/u);
    await database.exec('ROLLBACK');
    expect(() => applicationPostgresWorkloadGrantStatements({ application, ownerRole, roles: [{ role: reader,
      tables: [{ schema: 'public', table: 'private_notes', access: 'write', columns: ['id'] }] }] })).toThrow(/POSTGRES_WORKLOAD_ROLE_INVALID/u);
  });

  it('checks each distinct declared table once, on its own line, failing with 42P01 when it is missing', async () => {
    const checks = applicationPostgresWorkloadTableChecks([...declared, { role: reader, password: password('r'), tables: [{ schema: 'public', table: 'absent', access: 'read' }] }]);
    expect(checks.map(check => check.table)).toEqual(['public.absent', 'public.audit', 'public.orders']);
    expect(checks.every(check => !check.statement.includes('\n'))).toBe(true);
    for (const check of checks.slice(1)) await database.exec(check.statement);
    await expect(database.exec(checks[0]?.statement ?? '')).rejects.toMatchObject({ code: '42P01' });
  });

  it('refuses a missing declared table and a role this setup does not own', async () => {
    await expect(sync([{ role: reader, password: password('r'), tables: [{ schema: 'public', table: 'absent', access: 'read' }] }]))
      .rejects.toThrow(/POSTGRES_WORKLOAD_GRANT_TABLE_MISSING/u);
    await database.exec('ROLLBACK');
    await database.exec(`CREATE ROLE ${writer} LOGIN`);
    await expect(sync(declared)).rejects.toThrow(/POSTGRES_WORKLOAD_ROLE_FOREIGN/u);
  });

  it('limits each role to its declared connections, and lifts a limit it no longer declares', async () => {
    const limits = () => database.query<{ rolname: string; rolconnlimit: number }>(
      `SELECT rolname, rolconnlimit FROM pg_roles WHERE rolname IN ('${reader}', '${writer}') ORDER BY rolname`).then(result => result.rows);
    const [first, second] = declared;
    if (!first || !second) throw new Error('missing declared roles');
    await sync([{ ...first, connectionLimit: 19 }, { ...second, connectionLimit: 7 }]);
    expect(await limits()).toEqual([{ rolname: reader, rolconnlimit: 19 }, { rolname: writer, rolconnlimit: 7 }]);
    await sync([{ ...first, connectionLimit: 12 }, second]);
    expect(await limits()).toEqual([{ rolname: reader, rolconnlimit: 12 }, { rolname: writer, rolconnlimit: -1 }]);
    expect(() => applicationPostgresWorkloadRoleStatements({ application, ownerRole, roles: [{ ...first, connectionLimit: 0 }] }))
      .toThrow(/POSTGRES_WORKLOAD_ROLE_INVALID/u);
  });

  it('a cluster Job syncs the same roles as a non-superuser that may create roles, with passwords from its environment', async () => {
    // The cluster's provisioner: CREATEROLE, a member of the owner and of the role owning the tables, never a superuser.
    await database.exec(`CREATE ROLE neutral_runtime NOLOGIN; ALTER TABLE orders OWNER TO neutral_runtime; ALTER TABLE audit OWNER TO neutral_runtime;
      ALTER TABLE private_notes OWNER TO neutral_runtime;
      CREATE ROLE neutral_provisioner LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS; GRANT ${ownerRole}, neutral_runtime TO neutral_provisioner;`);
    const environment: Record<string, string> = { ARCHIMANCY_WORKLOAD_PASSWORD_0: password('r'), ARCHIMANCY_WORKLOAD_PASSWORD_1: password('w') };
    const fromEnvironment = declared.map(({ password: _password, ...access }, index) => ({ ...access, passwordEnvironment: `ARCHIMANCY_WORKLOAD_PASSWORD_${index}`,
      connectionLimit: 5 + index }));
    const script = applicationPostgresWorkloadRolePsqlScript({ application, ownerRole, roles: fromEnvironment });
    expect(script).not.toContain(password('r'));
    expect(script).not.toMatch(/(?<!NO)BYPASSRLS/u);
    // What psql does with the script: read each password variable from the environment and interpolate it.
    const variables = new Map<string, string>();
    const sql = script.split('\n').flatMap(line => {
      const read = /^\\getenv (\S+) (\S+)$/u.exec(line);
      if (read?.[1] && read[2]) { variables.set(read[1], environment[read[2]] ?? ''); return []; }
      return line.startsWith('\\') ? [] : [line.replace(/:'([a-z0-9_]+)'/gu, (_match, name: string) => `'${variables.get(name) ?? ''}'`)];
    }).join('\n');
    const run = async () => {
      await database.exec('SET ROLE neutral_provisioner');
      try {
        await database.exec(sql);
        // Through its membership in the owning role, the provisioner may grant the tables to the roles it created.
        await database.exec(`GRANT SELECT ON orders TO ${reader}`);
      } finally { await database.exec('RESET ROLE'); }
      // PGlite keeps pg_database from non-superusers (PostgreSQL grants it to PUBLIC), so the grants script, which
      // reads it, runs as the administrator here; the cluster's grants Job runs it as the provisioner.
      await database.exec(applicationPostgresWorkloadGrantScript({ application, ownerRole, roles: declared }).script);
    };
    await run();
    // The provisioner sets each role's connection limit too.
    expect((await database.query(`SELECT rolconnlimit FROM pg_roles WHERE rolname IN ('${reader}', '${writer}') ORDER BY rolname`)).rows)
      .toEqual([{ rolconnlimit: 5 }, { rolconnlimit: 6 }]);
    await as(writer, "INSERT INTO orders (note) VALUES ('from the cluster')");
    expect(await as(reader, 'SELECT note FROM orders')).toEqual([{ note: 'from the cluster' }]);
    await expect(as(reader, 'SELECT * FROM audit')).rejects.toThrow(/permission denied/u);
    await expect(as(writer, 'SELECT * FROM private_notes')).rejects.toThrow(/permission denied/u);
    // The digest is the same one Local records, so a rerun changes nothing.
    const recorded = () => database.query('SELECT role, password_sha256 FROM archimancy_workload_roles ORDER BY role').then(result => result.rows);
    const before = await recorded();
    await run();
    expect(await recorded()).toEqual(before);
    for (const statement of applicationPostgresWorkloadRoleStatements({ application, ownerRole, roles: declared })) await database.exec(statement);
    expect(await recorded()).toEqual(before);
    const flags = await database.query<Record<string, boolean>>(`SELECT rolbypassrls, rolsuper, rolinherit, rolcreaterole FROM pg_roles WHERE rolname IN ('${reader}', '${writer}')`);
    expect(flags.rows).toEqual([0, 1].map(() => ({ rolbypassrls: false, rolsuper: false, rolinherit: false, rolcreaterole: false })));
  });

  it('grants a dedicated bookkeeping owner role WITH INHERIT TRUE only to processor roles so NOINHERIT workers can DETACH PARTITION CONCURRENTLY without gaining schema CREATE or model ownership', async () => {
    for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
      await database.exec(statement);
    }
    await database.exec('DROP TABLE archimancy_model_history_default');
    await database.exec("CREATE TABLE archimancy_model_history_p20250101 PARTITION OF archimancy_model_history FOR VALUES FROM ('2025-01-01T00:00:00Z') TO ('2025-01-02T00:00:00Z')");

    const processor = applicationPostgresWorkloadRoleName(application, 'dev', 'processor', 'db');
    const processorRoles: readonly PostgresWorkloadRole[] = [
      ...declared,
      {
        role: processor,
        password: password('p'),
        tables: [
          { schema: 'public', table: 'orders', access: 'write' },
          { schema: 'public', table: 'archimancy_model_history', access: 'write' },
        ],
        functions: [
          applicationCommandBookkeepingMaintenanceFunction,
          applicationCommandBookkeepingFinalizeFunction,
        ],
      },
    ];
    await sync(processorRoles);

    const bkRole = applicationPostgresBookkeepingOwnerRoleName(ownerRole);
    const bkFlags = await database.query<Record<string, boolean>>(
      `SELECT rolcanlogin, rolsuper, rolinherit, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = '${bkRole}'`,
    );
    expect(bkFlags.rows).toEqual([{
      rolcanlogin: false,
      rolsuper: false,
      rolinherit: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
    }]);

    // Processor role keeps NOINHERIT, cannot CREATE TABLE or alter model tables, yet can DETACH PARTITION CONCURRENTLY and finalize!
    await expect(as(processor, 'CREATE TABLE processor_refused (id integer)')).rejects.toThrow(/permission denied/u);
    await expect(as(processor, 'ALTER TABLE orders ADD COLUMN nope text')).rejects.toThrow(/must be owner/u);
    await expect(as(processor, 'SELECT * FROM private_notes')).rejects.toThrow(/permission denied/u);
    // Non-processor roles cannot detach bookkeeping partitions.
    await expect(as(writer, 'ALTER TABLE archimancy_model_history DETACH PARTITION archimancy_model_history_p20250101 CONCURRENTLY')).rejects.toThrow(/must be owner/u);

    // Execute DETACH CONCURRENTLY and finalize as the NOINHERIT processor role.
    await database.exec(`SET ROLE ${processor}`);
    try {
      await database.query('ALTER TABLE public.archimancy_model_history DETACH PARTITION public.archimancy_model_history_p20250101 CONCURRENTLY');
      const finalized = await database.query<{ dropped: boolean }>(
        "SELECT archimancy_finalize_detached_bookkeeping_partition('archimancy_model_history', 'archimancy_model_history_p20250101') AS dropped",
      );
      expect(finalized.rows).toEqual([{ dropped: true }]);
    } finally {
      await database.exec('RESET ROLE');
    }
    await expect(database.query("SELECT to_regclass('archimancy_model_history_p20250101') AS rel"))
      .resolves.toMatchObject({ rows: [{ rel: null }] });
  });
});
