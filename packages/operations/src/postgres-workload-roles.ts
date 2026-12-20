// Per-workload PostgreSQL login roles (docs/per-workload-postgres-roles.md).
//
// Each workload that connects to an application database gets its own login
// role with exactly the table privileges its declared access needs, instead
// of the one shared runtime role. Two sets of statements bring a database to
// the declared state, as the database administrator:
//
// - `applicationPostgresWorkloadRoleStatements` runs in the privileged
//   setup's sync, before migrations, after its numbered step created the
//   role table: it creates missing roles, changes a password only
//   when it changed (an owner-only table keeps each role's password digest),
//   and drops this application's roles that are no longer declared.
// - `applicationPostgresWorkloadGrantStatements` runs after migrations, when
//   the tables exist: it grants each role exactly its declared privileges and
//   revokes every other table, sequence and schema privilege it holds.
//
// Both change nothing when nothing differs. Roles never own objects, never
// inherit, and never get BYPASSRLS, so row-level security keeps applying and a
// workload cannot change schemas or grants. The statements carry passwords:
// callers send them over stdin, never as a command-line argument.

import { createHash } from 'node:crypto';
import { applicationCommandBookkeepingFinalizeFunction, applicationCommandBookkeepingTables } from './command-bookkeeping.js';

export type PostgresWorkloadTableAccess = 'read' | 'append' | 'write';

/** A workload login role's declared access, without its password: what the grants need. */
export interface PostgresWorkloadRoleAccess {
  /** Login role name, from `applicationPostgresWorkloadRoleName`. */
  readonly role: string;
  /**
   * Tables the workload may use. `write` adds INSERT, UPDATE and DELETE (and sequence use) to SELECT; `append` adds
   * only INSERT (and sequence use). `columns` (only with `read`) grants SELECT on exactly those columns and no
   * table-level privilege.
   */
  readonly tables: readonly { readonly schema: string; readonly table: string; readonly access: PostgresWorkloadTableAccess;
    readonly columns?: readonly string[] }[];
  /** Functions in `public` the workload may execute, by name (every overload); for example a SECURITY DEFINER request function. */
  readonly functions?: readonly string[];
  /**
   * The most connections the role may hold at once (`CONNECTION LIMIT`): its workload's pods' pool ceilings during a
   * rollout. Without one the role has no limit of its own.
   */
  readonly connectionLimit?: number;
}

export interface PostgresWorkloadRole extends PostgresWorkloadRoleAccess {
  readonly password: string;
}

/**
 * A workload login role whose password a `psql` script reads from an environment variable when it runs, as a
 * cluster setup Job does with the password projected from its Secret. The password never enters the script.
 */
export interface PostgresWorkloadRoleFromEnvironment extends PostgresWorkloadRoleAccess {
  readonly passwordEnvironment: string;
}

/** The owner-only table recording each application's workload roles. */
export const postgresWorkloadRoleTable = 'archimancy_workload_roles';
const rolePrefix = 'archimancy_w_';
const identifier = /^[a-z_][a-z0-9_]{0,62}$/u;
const relationName = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/u;

export { applicationPostgresWorkloadRoleName } from '@archimancy/deployment-contract';

/**
 * Deterministic NOLOGIN owner role for the 7 partitioned command-bookkeeping tables.
 * Granted `WITH INHERIT TRUE` only to the runtime/migration role and the command
 * processor workload role so it can execute non-blocking `ALTER TABLE ... DETACH
 * PARTITION ... CONCURRENTLY` outside a transaction block while owning zero model
 * tables and holding no `CREATE` privilege on `public`.
 */
export function applicationPostgresBookkeepingOwnerRoleName(ownerRole: string): string {
  if (!identifier.test(ownerRole)) throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
  if (/^archimancy_o_[a-f0-9]{20}$/u.test(ownerRole)) {
    return ownerRole.replace(/^archimancy_o_/u, 'archimancy_bk_');
  }
  const digest = createHash('sha256').update(JSON.stringify(['archimancy.bookkeeping-owner-role/v1', ownerRole])).digest('hex').slice(0, 20);
  return `archimancy_bk_${digest}`;
}

function literal(value: string): string {
  if ([...value].some(character => character.charCodeAt(0) < 0x20)) throw new Error('POSTGRES_WORKLOAD_ROLE_LITERAL_INVALID');
  return `'${value.replaceAll("'", "''")}'`;
}

function assertRoles(application: string, ownerRole: string, roles: readonly PostgresWorkloadRoleAccess[]): void {
  if (!application || application.length > 512 || !identifier.test(ownerRole)) throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
  const names = new Set<string>();
  for (const entry of roles) {
    if (!entry.role.startsWith(rolePrefix) || !identifier.test(entry.role) || names.has(entry.role)) {
      throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
    }
    names.add(entry.role);
    const tables = new Set<string>();
    for (const table of entry.tables) {
      const key = `${table.schema}.${table.table}`;
      if (!relationName.test(table.schema) || !relationName.test(table.table) || tables.has(key) || !['read', 'append', 'write'].includes(table.access)) {
        throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
      }
      if (table.columns !== undefined && (table.access !== 'read' || table.columns.length === 0
        || new Set(table.columns).size !== table.columns.length || table.columns.some(column => !identifier.test(column)))) {
        throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
      }
      tables.add(key);
    }
    if (new Set(entry.functions ?? []).size !== (entry.functions ?? []).length || (entry.functions ?? []).some(name => !identifier.test(name))) {
      throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
    }
    if (entry.connectionLimit !== undefined && (!Number.isSafeInteger(entry.connectionLimit) || entry.connectionLimit < 1)) {
      throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
    }
  }
}

/**
 * The privileged setup step that creates the owner-only role table. It runs
 * once per database, so a retained volume gains it on its next reopen. The
 * runtime role keeps owning application and framework tables in this release.
 */
export function applicationPostgresWorkloadRoleSetupStatements(ownerRole: string): readonly string[] {
  if (!identifier.test(ownerRole)) throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
  const table = postgresWorkloadRoleTable;
  return [
    `CREATE TABLE public.${table} (role text PRIMARY KEY, application text NOT NULL, password_sha256 text NOT NULL)`,
    `ALTER TABLE public.${table} OWNER TO ${ownerRole}`,
    `REVOKE ALL ON public.${table} FROM PUBLIC`,
  ];
}

/** Creates, updates and drops this application's workload roles. Run in the privileged setup's sync, before migrations. */
export function applicationPostgresWorkloadRoleStatements(input: {
  readonly application: string;
  readonly ownerRole: string;
  readonly roles: readonly PostgresWorkloadRole[];
}): readonly string[] {
  assertRoles(input.application, input.ownerRole, input.roles);
  if (input.roles.some(entry => entry.password.length < 32)) throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
  return workloadRoleSyncStatements(
    input.application,
    input.ownerRole,
    input.roles.map(entry => ({
      role: entry.role,
      password: literal(entry.password),
      connectionLimit: entry.connectionLimit,
      bookkeepingDetach: entry.functions?.includes(applicationCommandBookkeepingFinalizeFunction) ?? false,
    })),
  );
}

const passwordEnvironmentName = /^[A-Z_][A-Z0-9_]{0,127}$/u;

/**
 * The `psql` script a cluster setup Job runs before migrations, as a role that may create roles (never a
 * superuser): the same statements as {@link applicationPostgresWorkloadRoleStatements}, with each password read
 * inside psql from its environment variable, so no password appears in the script, an argument or a log of it.
 * Roles it creates are granted back to it with SET and INHERIT, so it can later grant them their tables and
 * drop them when their workload goes away; they still never inherit, own objects or bypass row-level security.
 */
export function applicationPostgresWorkloadRolePsqlScript(input: {
  readonly application: string;
  readonly ownerRole: string;
  readonly roles: readonly PostgresWorkloadRoleFromEnvironment[];
}): string {
  assertRoles(input.application, input.ownerRole, input.roles);
  if (input.roles.some(entry => !passwordEnvironmentName.test(entry.passwordEnvironment))
    || new Set(input.roles.map(entry => entry.passwordEnvironment)).size !== input.roles.length) throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
  const setting = (index: number) => `archimancy.workload_password_${index}`;
  return [
    '\\set ON_ERROR_STOP on',
    ...input.roles.map((entry, index) => `\\getenv archimancy_password_${index} ${entry.passwordEnvironment}`),
    'BEGIN;',
    "SET LOCAL createrole_self_grant = 'set, inherit';",
    "SELECT pg_advisory_xact_lock(hashtextextended('archimancy.postgres-workload-roles', 0));",
    ...input.roles.map((_entry, index) => `SELECT set_config('${setting(index)}', :'archimancy_password_${index}', true) IS NOT NULL AS password_set;`),
    ...workloadRoleSyncStatements(
      input.application,
      input.ownerRole,
      input.roles.map((entry, index) => ({
        role: entry.role,
        password: `current_setting('${setting(index)}')`,
        connectionLimit: entry.connectionLimit,
        bookkeepingDetach: entry.functions?.includes(applicationCommandBookkeepingFinalizeFunction) ?? false,
      })),
    )
      .map(statement => `${statement};`),
    'COMMIT;',
    '',
  ].join('\n');
}

/**
 * One DO block per role, each password given as a SQL expression, which also sets the role's connection limit (none
 * when it declares none); then the removed roles are dropped.
 */
function workloadRoleSyncStatements(
  application: string,
  ownerRole: string,
  roles: readonly {
    readonly role: string;
    readonly password: string;
    readonly connectionLimit?: number | undefined;
    readonly bookkeepingDetach?: boolean | undefined;
  }[],
): readonly string[] {
  const app = literal(application), table = postgresWorkloadRoleTable;
  const declared = roles.map(entry => literal(entry.role)).join(', ') || 'NULL';
  const bookkeepingRole = roles.some(entry => entry.bookkeepingDetach)
    ? applicationPostgresBookkeepingOwnerRoleName(ownerRole)
    : undefined;
  return [
    ...(bookkeepingRole
      ? [`DO $archimancy_bookkeeping_owner_role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${literal(bookkeepingRole)}) THEN
    EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', ${literal(bookkeepingRole)});
  END IF;
END
$archimancy_bookkeeping_owner_role$`]
      : []),
    ...roles.map(entry => `DO $archimancy_workload_role$
DECLARE
  password text := ${entry.password};
  digest text;
BEGIN
  IF password IS NULL OR length(password) < 32 THEN
    RAISE EXCEPTION 'POSTGRES_WORKLOAD_ROLE_PASSWORD_INVALID';
  END IF;
  digest := encode(sha256(convert_to(password, 'UTF8')), 'hex');
  IF EXISTS (SELECT 1 FROM public.${table} WHERE role = ${literal(entry.role)} AND application <> ${app}) THEN
    RAISE EXCEPTION 'POSTGRES_WORKLOAD_ROLE_FOREIGN';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${literal(entry.role)}) THEN
    EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L', ${literal(entry.role)}, password);
  ELSIF NOT EXISTS (SELECT 1 FROM public.${table} WHERE role = ${literal(entry.role)}) THEN
    RAISE EXCEPTION 'POSTGRES_WORKLOAD_ROLE_FOREIGN';
  ELSIF NOT EXISTS (SELECT 1 FROM public.${table} WHERE role = ${literal(entry.role)} AND password_sha256 = digest) THEN
    EXECUTE format('ALTER ROLE %I PASSWORD %L', ${literal(entry.role)}, password);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${literal(entry.role)} AND rolconnlimit = ${entry.connectionLimit ?? -1}) THEN
    EXECUTE format('ALTER ROLE %I CONNECTION LIMIT %s', ${literal(entry.role)}, ${entry.connectionLimit ?? -1});
  END IF;
  INSERT INTO public.${table} AS existing (role, application, password_sha256) VALUES (${literal(entry.role)}, ${app}, digest)
    ON CONFLICT (role) DO UPDATE SET password_sha256 = EXCLUDED.password_sha256 WHERE existing.password_sha256 <> EXCLUDED.password_sha256;
END
$archimancy_workload_role$`),
    // A removed workload's role loses its privileges, then is dropped.
    `DO $archimancy_workload_role_removed$
DECLARE
  removed text;
BEGIN
  FOR removed IN SELECT role FROM public.${table} WHERE application = ${app} AND role NOT IN (${declared}) LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = removed) THEN
      EXECUTE format('DROP OWNED BY %I', removed);
      EXECUTE format('DROP ROLE %I', removed);
    END IF;
    DELETE FROM public.${table} WHERE role = removed;
  END LOOP;
END
$archimancy_workload_role_removed$`,
  ];
}

/**
 * One single-line statement per distinct declared table, in a stable order,
 * that fails with SQLSTATE 42P01 when the table does not exist. Run them before
 * the grants: a client that reports only a SQLSTATE and its statement's line
 * can then name the missing table, which is usually a model no migration
 * creates.
 */
export function applicationPostgresWorkloadTableChecks(roles: readonly PostgresWorkloadRoleAccess[]): readonly { readonly table: string; readonly statement: string }[] {
  const tables = new Set<string>();
  for (const entry of roles) {
    for (const table of entry.tables) {
      if (!relationName.test(table.schema) || !relationName.test(table.table)) throw new Error('POSTGRES_WORKLOAD_ROLE_INVALID');
      tables.add(`${table.schema}.${table.table}`);
    }
  }
  return [...tables].sort().map(table => {
    const [schema, name] = table.split('.');
    return Object.freeze({ table, statement: `SELECT ${literal(`"${schema}"."${name}"`)}::regclass` });
  });
}

/**
 * Grants each role exactly its declared table (or column) privileges and revokes the rest. Run after migrations.
 * A column-scoped table holds column SELECT only: any table-level privilege on it is revoked.
 */
export function applicationPostgresWorkloadGrantStatements(input: {
  readonly application: string;
  readonly ownerRole: string;
  readonly roles: readonly PostgresWorkloadRoleAccess[];
}): readonly string[] {
  assertRoles(input.application, input.ownerRole, input.roles);
  const bookkeepingRole = applicationPostgresBookkeepingOwnerRoleName(input.ownerRole);
  const needsBookkeepingOwnership = input.roles.some(entry => entry.functions?.includes(applicationCommandBookkeepingFinalizeFunction));
  const bookkeepingTableNames = applicationCommandBookkeepingTables.map(table => literal(table.name)).join(', ');
  const bookkeepingOwnershipStatements = needsBookkeepingOwnership
    ? [`DO $archimancy_bookkeeping_ownership$
DECLARE
  bk_role constant text := ${literal(bookkeepingRole)};
  bk_oid oid;
  tbl record;
  part record;
  previous_owner text;
  previous_lock_timeout text;
  granted_schema_create boolean := false;
BEGIN
  SELECT oid INTO bk_oid FROM pg_roles WHERE rolname = bk_role;
  IF bk_oid IS NULL THEN
    RETURN;
  END IF;
  FOR tbl IN
    SELECT c.oid, c.relname, c.relowner
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN (${bookkeepingTableNames})
      AND c.relkind = 'p'
    ORDER BY c.relname
  LOOP
    IF tbl.relowner <> bk_oid THEN
      SELECT rolname INTO previous_owner FROM pg_roles WHERE oid = tbl.relowner;
      IF previous_owner IS NOT NULL AND previous_owner <> bk_role
          AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = bk_oid AND member = tbl.relowner AND inherit_option) THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE', bk_role, previous_owner);
      END IF;
      IF NOT has_schema_privilege(bk_role, 'public', 'CREATE') THEN
        EXECUTE format('GRANT USAGE, CREATE ON SCHEMA public TO %I', bk_role);
        granted_schema_create := true;
      END IF;
      previous_lock_timeout := current_setting('lock_timeout');
      BEGIN
        PERFORM pg_catalog.set_config('lock_timeout', '2000ms', true);
        EXECUTE format('ALTER TABLE public.%I OWNER TO %I', tbl.relname, bk_role);
        PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
      EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
        PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
      END;
    END IF;
    FOR part IN
      SELECT c.relname, c.relowner
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = tbl.oid
        AND c.relowner <> bk_oid
      ORDER BY c.relname
    LOOP
      SELECT rolname INTO previous_owner FROM pg_roles WHERE oid = part.relowner;
      IF previous_owner IS NOT NULL AND previous_owner <> bk_role
          AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = bk_oid AND member = part.relowner AND inherit_option) THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE', bk_role, previous_owner);
      END IF;
      IF NOT has_schema_privilege(bk_role, 'public', 'CREATE') THEN
        EXECUTE format('GRANT USAGE, CREATE ON SCHEMA public TO %I', bk_role);
        granted_schema_create := true;
      END IF;
      previous_lock_timeout := current_setting('lock_timeout');
      BEGIN
        PERFORM pg_catalog.set_config('lock_timeout', '2000ms', true);
        EXECUTE format('ALTER TABLE public.%I OWNER TO %I', part.relname, bk_role);
        PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
      EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
        PERFORM pg_catalog.set_config('lock_timeout', previous_lock_timeout, true);
      END;
    END LOOP;
  END LOOP;
  IF granted_schema_create OR has_schema_privilege(bk_role, 'public', 'CREATE') THEN
    EXECUTE format('REVOKE CREATE ON SCHEMA public FROM %I', bk_role);
  END IF;
END
$archimancy_bookkeeping_ownership$`]
    : [];
  return [
    ...bookkeepingOwnershipStatements,
    ...input.roles.map(entry => {
      const desired = JSON.stringify(entry.tables.map(table => ({
        schema: table.schema, table: table.table,
        privileges: table.columns ? [] : table.access === 'write' ? ['DELETE', 'INSERT', 'SELECT', 'UPDATE']
          : table.access === 'append' ? ['INSERT', 'SELECT'] : ['SELECT'],
        columns: [...table.columns ?? []].sort(),
      })));
      const role = literal(entry.role);
      const functions = literal(JSON.stringify([...(entry.functions ?? [])].sort()));
      const grantBookkeepingDetach = entry.functions?.includes(applicationCommandBookkeepingFinalizeFunction) ?? false;
      return `DO $archimancy_workload_grants$
DECLARE
  desired jsonb := ${literal(desired)}::jsonb;
  functions jsonb := ${functions}::jsonb;
  bk_role constant text := ${literal(bookkeepingRole)};
  bk_oid oid;
  entry jsonb;
  held record;
  privilege text;
  granted text;
  relation regclass;
BEGIN
  SELECT oid INTO bk_oid FROM pg_roles WHERE rolname = bk_role;
  IF bk_oid IS NOT NULL THEN
    IF ${grantBookkeepingDetach ? 'true' : 'false'} THEN
      IF NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = bk_oid AND member = ${role}::regrole::oid AND inherit_option) THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE', bk_role, ${role});
      END IF;
    ELSIF EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = bk_oid AND member = ${role}::regrole::oid) THEN
      EXECUTE format('REVOKE %I FROM %I', bk_role, ${role});
    END IF;
  END IF;
  -- The role connects by its own grant, not by PUBLIC's default, so a database that revokes PUBLIC still admits it.
  -- A template database is never an application database (PGlite runs in template1).
  IF NOT (SELECT datistemplate FROM pg_database WHERE datname = current_database())
      AND NOT EXISTS (SELECT 1 FROM pg_database d, aclexplode(d.datacl) a WHERE d.datname = current_database() AND a.grantee = ${role}::regrole::oid AND a.privilege_type = 'CONNECT') THEN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), ${role});
  END IF;
  -- Every declared table must exist: a missing one is a migration that did not run.
  FOR entry IN SELECT * FROM jsonb_array_elements(desired) LOOP
    relation := to_regclass(format('%I.%I', entry->>'schema', entry->>'table'));
    IF relation IS NULL THEN RAISE EXCEPTION 'POSTGRES_WORKLOAD_GRANT_TABLE_MISSING'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_namespace n, aclexplode(n.nspacl) a WHERE n.nspname = entry->>'schema' AND a.grantee = ${role}::regrole::oid AND a.privilege_type = 'USAGE') THEN
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', entry->>'schema', ${role});
    END IF;
    FOR privilege IN SELECT * FROM jsonb_array_elements_text(entry->'privileges') LOOP
      IF NOT has_table_privilege(${role}, relation, privilege) THEN
        EXECUTE format('GRANT %s ON %s TO %I', privilege, relation, ${role});
      END IF;
    END LOOP;
    IF entry->'privileges' ? 'INSERT' THEN
      FOR held IN SELECT s.oid::regclass AS sequence FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
          WHERE d.refobjid = relation AND d.deptype IN ('a', 'i') LOOP
        IF NOT has_sequence_privilege(${role}, held.sequence, 'USAGE') THEN
          EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO %I', held.sequence, ${role});
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  -- Declared functions, by name in public; a missing one is a setup step that did not run.
  FOR entry IN SELECT * FROM jsonb_array_elements(functions) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = entry #>> '{}') THEN
      RAISE EXCEPTION 'POSTGRES_WORKLOAD_GRANT_FUNCTION_MISSING';
    END IF;
    FOR held IN SELECT p.oid::regprocedure AS routine FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = entry #>> '{}' LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = held.routine::oid AND a.grantee = ${role}::regrole::oid AND a.privilege_type = 'EXECUTE') THEN
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', held.routine, ${role});
      END IF;
    END LOOP;
  END LOOP;
  IF jsonb_array_length(functions) > 0 AND NOT EXISTS (SELECT 1 FROM pg_namespace n, aclexplode(n.nspacl) a WHERE n.nspname = 'public' AND a.grantee = ${role}::regrole::oid AND a.privilege_type = 'USAGE') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', ${role});
  END IF;
  -- Revoke execution of every function that is not declared.
  FOR held IN SELECT p.oid::regprocedure AS routine, p.proname, n.nspname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = ${role}::regrole::oid) LOOP
    IF held.nspname <> 'public' OR NOT functions ? held.proname THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', held.routine, ${role});
    END IF;
  END LOOP;
  -- Revoke every table privilege that is not declared.
  FOR held IN SELECT g.table_schema, g.table_name, g.privilege_type FROM information_schema.role_table_grants g
      WHERE g.grantee = ${role} LOOP
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(desired) d
        WHERE d->>'schema' = held.table_schema AND d->>'table' = held.table_name AND d->'privileges' ? held.privilege_type) THEN
      EXECUTE format('REVOKE %s ON %I.%I FROM %I', held.privilege_type, held.table_schema, held.table_name, ${role});
    END IF;
  END LOOP;
  -- Column-scoped reads, after the table revokes (a table-level REVOKE also revokes that privilege on every
  -- column). A missing column is a migration that did not run.
  FOR entry IN SELECT * FROM jsonb_array_elements(desired) WHERE jsonb_array_length(value->'columns') > 0 LOOP
    relation := to_regclass(format('%I.%I', entry->>'schema', entry->>'table'));
    FOR granted IN SELECT * FROM jsonb_array_elements_text(entry->'columns') LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = relation AND attname = granted AND attnum > 0 AND NOT attisdropped) THEN
        RAISE EXCEPTION 'POSTGRES_WORKLOAD_GRANT_COLUMN_MISSING';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = relation AND a.attname = granted
          AND x.grantee = ${role}::regrole::oid AND x.privilege_type = 'SELECT') THEN
        EXECUTE format('GRANT SELECT (%I) ON %s TO %I', granted, relation, ${role});
      END IF;
    END LOOP;
  END LOOP;
  -- Revoke every column privilege that is not a declared column-scoped read.
  FOR held IN SELECT a.attrelid::regclass AS relation, a.attname, x.privilege_type FROM pg_attribute a, aclexplode(a.attacl) x
      WHERE a.attacl IS NOT NULL AND x.grantee = ${role}::regrole::oid LOOP
    IF held.privilege_type <> 'SELECT' OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(desired) d
        WHERE to_regclass(format('%I.%I', d->>'schema', d->>'table')) = held.relation AND d->'columns' ? held.attname::text) THEN
      EXECUTE format('REVOKE %s (%I) ON %s FROM %I', held.privilege_type, held.attname, held.relation, ${role});
    END IF;
  END LOOP;
  -- Revoke sequence and schema use that no declared table needs.
  FOR held IN SELECT c.oid::regclass AS sequence, n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'S' AND EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = ${role}::regrole::oid) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_depend d JOIN jsonb_array_elements(desired) e
        ON d.refobjid = to_regclass(format('%I.%I', e->>'schema', e->>'table')) AND e->'privileges' ? 'INSERT'
        WHERE d.objid = held.sequence::oid AND d.deptype IN ('a', 'i')) THEN
      EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM %I', held.sequence, ${role});
    END IF;
  END LOOP;
  FOR held IN SELECT n.nspname FROM pg_namespace n
      WHERE EXISTS (SELECT 1 FROM aclexplode(n.nspacl) a WHERE a.grantee = ${role}::regrole::oid) LOOP
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(desired) e WHERE e->>'schema' = held.nspname)
        AND NOT (held.nspname = 'public' AND jsonb_array_length(functions) > 0) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA %I FROM %I', held.nspname, ${role});
    END IF;
  END LOOP;
END
$archimancy_workload_grants$`;
    }),
  ];
}

/**
 * The grants as one script for `psql` (or any client that runs it line by line): one transaction under an advisory
 * lock, one table check per line first, then the grant statements. A client that reports only a SQLSTATE and the
 * failing line can name a missing table through `tableCheckLines` (line number to `schema.table`). Local runs it
 * through `docker exec psql`; a cluster runs it from the grants Job after migrations.
 */
export function applicationPostgresWorkloadGrantScript(input: {
  readonly application: string;
  readonly ownerRole: string;
  readonly roles: readonly PostgresWorkloadRoleAccess[];
}): { readonly script: string; readonly tableCheckLines: ReadonlyMap<number, string> } {
  const statements = applicationPostgresWorkloadGrantStatements(input);
  const checks = applicationPostgresWorkloadTableChecks(input.roles);
  const prefix = ['BEGIN', "SELECT pg_advisory_xact_lock(hashtextextended('archimancy.postgres-workload-grants', 0))"];
  const script = [...prefix, ...checks.map(check => check.statement), ...statements, 'COMMIT'].map(statement => `${statement};\n`).join('');
  // Each statement before the checks, and each check, is one line.
  return Object.freeze({ script, tableCheckLines: new Map(checks.map((check, index) => [prefix.length + index + 1, check.table])) });
}
