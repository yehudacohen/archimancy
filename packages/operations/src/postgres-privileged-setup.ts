// Versioned privileged PostgreSQL setup.
//
// Some database objects must not belong to the role the workloads connect as:
// a SECURITY DEFINER function that checks a proof, a key table the workloads
// cannot read, and later one login role per workload. This module renders the
// one SQL script that creates them. The deployment backend runs it as the
// database administrator (on Local through `docker exec psql` over stdin; in
// a cluster from a privileged migration Job), every time the database is
// reconciled.
//
// Role names come from `applicationPostgresRoleNames(application,
// environment)`, because PostgreSQL roles are server-wide.
//
// The script is one transaction. It creates the owner role (NOLOGIN, never
// granted to the runtime role) and an owner-only table recording, per
// component, the version applied. Each component lists numbered steps; a
// step runs only when the recorded version is below its number, so a rerun
// with nothing new changes nothing and a newer version applies only its
// delta. A recorded version above what this script knows is refused, as is
// an object the setup would own that already exists under another owner.
// After the steps, sync statements bring data rows (such as keys) to the
// desired state; they are written to change nothing when nothing differs.
//
// The script carries key material, so callers send it over stdin or a
// private file, never as a command-line argument, and log no part of it.
import { applicationPostgresRoleNames as contractRoleNames } from '@archimancy/deployment-contract';
import { applicationPostgresWorkloadRoleSetupStatements, applicationPostgresWorkloadRoleStatements, type PostgresWorkloadRole, postgresWorkloadRoleTable } from './postgres-workload-roles.js';
import { applicationRuntimeSecretRequestSchemaStatements } from './runtime-secret-requests.js';

export { applicationPostgresBookkeepingOwnerRoleName, applicationPostgresWorkloadGrantScript, applicationPostgresWorkloadGrantStatements, applicationPostgresWorkloadRoleName, applicationPostgresWorkloadRolePsqlScript, applicationPostgresWorkloadTableChecks, type PostgresWorkloadRole, type PostgresWorkloadRoleAccess, type PostgresWorkloadRoleFromEnvironment } from './postgres-workload-roles.js';

export interface PostgresPrivilegedSetupStep {
  /** Positive, strictly increasing within the component. */
  readonly version: number;
  /** Tables and functions this step creates and gives to the owner role. */
  readonly ownedObjects?: { readonly relations?: readonly string[]; readonly functions?: readonly string[] };
  readonly statements: readonly string[];
}

export interface PostgresPrivilegedSetupComponent {
  /** Stable name recorded in the version table, for example `archimancy.runtime-secret-requests`. */
  readonly name: string;
  readonly steps: readonly PostgresPrivilegedSetupStep[];
}

export interface PostgresPrivilegedSetupRoles {
  /** NOLOGIN role that owns privileged objects. */
  readonly ownerRole: string;
  /** The role workloads connect as. It must already exist. */
  readonly runtimeRole: string;
}

export const postgresPrivilegedSetupVersionTable = 'archimancy_privileged_setup';
/** The server-wide owner role name used before roles were namespaced; only renamed, never created. */
const legacyPostgresOwnerRole = 'archimancy_owner';

const identifier = /^[a-z_][a-z0-9_]{0,62}$/u;
const componentName = /^[a-z][a-z0-9.-]{0,127}$/u;

function quotedLiteral(value: string): string {
  if ([...value].some(character => character.charCodeAt(0) < 0x20)) throw new Error('POSTGRES_PRIVILEGED_SETUP_LITERAL_INVALID');
  return `'${value.replaceAll("'", "''")}'`;
}

/** A dollar-quote tag that does not occur in `body`. */
function dollarQuoted(body: string, hint: string): string {
  for (let index = 0; ; index += 1) {
    const tag = `$archimancy_${hint}_${index}$`;
    if (!body.includes(tag)) return `${tag}${body}${tag}`;
  }
}

function assertRoles(roles: PostgresPrivilegedSetupRoles): void {
  if (!identifier.test(roles.ownerRole) || !identifier.test(roles.runtimeRole) || roles.ownerRole === roles.runtimeRole) {
    throw new Error('POSTGRES_PRIVILEGED_SETUP_ROLES_INVALID');
  }
}

function assertComponents(components: readonly PostgresPrivilegedSetupComponent[]): void {
  const names = new Set<string>();
  for (const component of components) {
    if (!componentName.test(component.name) || names.has(component.name) || component.steps.length === 0) {
      throw new Error('POSTGRES_PRIVILEGED_SETUP_COMPONENT_INVALID');
    }
    names.add(component.name);
    let previous = 0;
    for (const step of component.steps) {
      if (!Number.isSafeInteger(step.version) || step.version <= previous || step.statements.length === 0) {
        throw new Error('POSTGRES_PRIVILEGED_SETUP_STEP_INVALID');
      }
      previous = step.version;
      for (const name of [...(step.ownedObjects?.relations ?? []), ...(step.ownedObjects?.functions ?? [])]) {
        if (!identifier.test(name)) throw new Error('POSTGRES_PRIVILEGED_SETUP_STEP_INVALID');
      }
    }
  }
}

/**
 * Renders the privileged setup script. Run it as a superuser (or a role that
 * may create roles and change object owners) in the application database.
 */
export function postgresPrivilegedSetupScript(input: {
  readonly roles: PostgresPrivilegedSetupRoles;
  readonly components: readonly PostgresPrivilegedSetupComponent[];
  /** Idempotent statements run after every component is current. */
  readonly sync?: readonly string[];
}): string {
  assertRoles(input.roles);
  assertComponents(input.components);
  const owner = input.roles.ownerRole;
  const runtime = input.roles.runtimeRole;
  const table = postgresPrivilegedSetupVersionTable;
  const prologue = `DO ${dollarQuoted(`
BEGIN
  -- A database set up before roles were namespaced keeps its objects under
  -- the old server-wide owner name; give that role this database's name.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${quotedLiteral(owner)})
      AND (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = to_regclass('public.${table}')) = ${quotedLiteral(legacyPostgresOwnerRole)} THEN
    ALTER ROLE ${legacyPostgresOwnerRole} RENAME TO ${owner};
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${quotedLiteral(owner)}) THEN
    CREATE ROLE ${owner} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${quotedLiteral(runtime)}) THEN
    RAISE EXCEPTION 'POSTGRES_PRIVILEGED_SETUP_RUNTIME_ROLE_MISSING';
  END IF;
  IF pg_has_role(${quotedLiteral(runtime)}, ${quotedLiteral(owner)}, 'MEMBER') THEN
    RAISE EXCEPTION 'POSTGRES_PRIVILEGED_SETUP_OWNER_ROLE_GRANTED';
  END IF;
  IF to_regclass('public.${table}') IS NULL THEN
    CREATE TABLE public.${table} (
      component text PRIMARY KEY,
      version integer NOT NULL CHECK (version > 0),
      applied_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.${table} OWNER TO ${owner};
    REVOKE ALL ON public.${table} FROM PUBLIC;
  ELSIF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = to_regclass('public.${table}')) <> ${quotedLiteral(owner)} THEN
    RAISE EXCEPTION 'POSTGRES_PRIVILEGED_SETUP_FOREIGN_OWNER';
  END IF;
END`, 'prologue')}`;
  const componentBlocks = input.components.map(component => {
    const latest = component.steps.at(-1)?.version ?? 0;
    const steps = component.steps.map(step => {
      const relations = step.ownedObjects?.relations ?? [];
      const functions = step.ownedObjects?.functions ?? [];
      const ownerCheck = relations.length || functions.length ? `
    IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN (${relations.map(quotedLiteral).join(', ') || 'NULL'}) AND pg_get_userbyid(c.relowner) <> ${quotedLiteral(owner)})
      OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname IN (${functions.map(quotedLiteral).join(', ') || 'NULL'}) AND pg_get_userbyid(p.proowner) <> ${quotedLiteral(owner)}) THEN
      RAISE EXCEPTION 'POSTGRES_PRIVILEGED_SETUP_FOREIGN_OWNER';
    END IF;` : '';
      const statements = step.statements.map((statement, index) => `
    EXECUTE ${dollarQuoted(statement, `s${step.version}_${index}`)};`).join('');
      return `
  IF applied < ${step.version} THEN${ownerCheck}${statements}
  END IF;`;
    }).join('');
    return `DO ${dollarQuoted(`
DECLARE
  applied integer;
BEGIN
  SELECT version INTO applied FROM public.${table} WHERE component = ${quotedLiteral(component.name)};
  applied := coalesce(applied, 0);
  IF applied > ${latest} THEN
    RAISE EXCEPTION 'POSTGRES_PRIVILEGED_SETUP_VERSION_AHEAD';
  END IF;${steps}
  IF applied < ${latest} THEN
    INSERT INTO public.${table} (component, version) VALUES (${quotedLiteral(component.name)}, ${latest})
      ON CONFLICT (component) DO UPDATE SET version = EXCLUDED.version, applied_at = now();
  END IF;
END`, 'component')}`;
  });
  return [
    'BEGIN',
    "SELECT pg_advisory_xact_lock(hashtextextended('archimancy.postgres-privileged-setup', 0))",
    prologue,
    ...componentBlocks,
    ...(input.sync ?? []),
    'COMMIT',
  ].map(statement => `${statement};\n`).join('');
}

/**
 * The owner and runtime role names of one application environment (named in `@archimancy/deployment-contract`, so
 * every lowering names them alike). The owner role owns privileged framework objects; the runtime role is what
 * migrations, framework setup and deferred workloads connect as.
 */
export function applicationPostgresRoleNames(application: string, environment: string): PostgresPrivilegedSetupRoles {
  return contractRoleNames(application, environment);
}

/**
 * The framework's privileged components, oldest step first. Add a step to
 * change what exists; never edit a released step, because databases that
 * already applied it will not run it again.
 */
export function applicationPostgresPrivilegedSetupComponents(roles: PostgresPrivilegedSetupRoles): readonly PostgresPrivilegedSetupComponent[] {
  return [{
    name: 'archimancy.runtime-secret-requests',
    steps: [{
      version: 1,
      ownedObjects: {
        relations: ['archimancy_runtime_secret_requests', 'archimancy_runtime_secret_request_keys'],
        functions: ['archimancy_runtime_secret_request', 'archimancy_runtime_secret_complete'],
      },
      statements: applicationRuntimeSecretRequestSchemaStatements(roles),
    }],
  }, {
    // docs/per-workload-postgres-roles.md: the owner-only record of each
    // application's workload login roles.
    name: 'archimancy.workload-roles',
    steps: [{
      version: 1,
      ownedObjects: { relations: [postgresWorkloadRoleTable] },
      statements: applicationPostgresWorkloadRoleSetupStatements(roles.ownerRole),
    }],
  }];
}

export interface ApplicationRuntimeSecretRequestKeyRow {
  readonly secret: string;
  readonly writerKey: Buffer;
  readonly custodianKey: Buffer;
}

/**
 * Brings the runtime secret request keys of `application` to exactly
 * `keys`: rows for secrets no longer declared are removed, changed keys are
 * replaced and identical rows are left untouched.
 */
export function applicationRuntimeSecretRequestKeySyncStatements(
  application: string, keys: readonly ApplicationRuntimeSecretRequestKeyRow[],
): readonly string[] {
  if (!application || application.length > 512) throw new Error('POSTGRES_PRIVILEGED_SETUP_LITERAL_INVALID');
  const secrets = new Set<string>();
  for (const key of keys) {
    if (!/^[a-z][a-z0-9-]{0,62}$/u.test(key.secret) || secrets.has(key.secret)
      || key.writerKey.length < 32 || key.custodianKey.length < 32 || key.writerKey.equals(key.custodianKey)) {
      throw new Error('POSTGRES_PRIVILEGED_SETUP_KEY_INVALID');
    }
    secrets.add(key.secret);
  }
  const app = quotedLiteral(application);
  const remove = keys.length
    ? `DELETE FROM archimancy_runtime_secret_request_keys WHERE application = ${app} AND secret NOT IN (${[...secrets].map(quotedLiteral).join(', ')})`
    : `DELETE FROM archimancy_runtime_secret_request_keys WHERE application = ${app}`;
  return [remove, ...keys.map(key => `INSERT INTO archimancy_runtime_secret_request_keys AS existing (application, secret, writer_key, custodian_key)
  VALUES (${app}, ${quotedLiteral(key.secret)}, decode('${key.writerKey.toString('hex')}', 'hex'), decode('${key.custodianKey.toString('hex')}', 'hex'))
  ON CONFLICT (application, secret) DO UPDATE SET writer_key = EXCLUDED.writer_key, custodian_key = EXCLUDED.custodian_key
  WHERE (existing.writer_key, existing.custodian_key) IS DISTINCT FROM (EXCLUDED.writer_key, EXCLUDED.custodian_key)`)];
}

/** The complete framework privileged setup script for one application database. */
export function applicationPostgresPrivilegedSetupScript(input: {
  readonly application: string;
  readonly runtimeSecretRequestKeys: readonly ApplicationRuntimeSecretRequestKeyRow[];
  /** Every workload login role of this application in this database. */
  readonly workloadRoles: readonly PostgresWorkloadRole[];
  /** From `applicationPostgresRoleNames`; on Local the runtime role is the one the database was created with. */
  readonly roles: PostgresPrivilegedSetupRoles;
}): string {
  const roles = input.roles;
  return postgresPrivilegedSetupScript({
    roles,
    components: applicationPostgresPrivilegedSetupComponents(roles),
    sync: [...applicationRuntimeSecretRequestKeySyncStatements(input.application, input.runtimeSecretRequestKeys),
      ...applicationPostgresWorkloadRoleStatements({ application: input.application, ownerRole: roles.ownerRole, roles: input.workloadRoles })],
  });
}

/**
 * A `psql` script that finishes one tenant database on a shared server after the cluster's operator created it and
 * its roles declaratively (on CloudNativePG, a `Database` resource owned by the environment's runtime role, and
 * managed roles): it refuses a database that is missing or owned by another role, revokes `CONNECT` from `PUBLIC`
 * so other tenants' roles cannot connect, and then runs, inside the database, the framework privileged setup (its
 * NOLOGIN owner role and owner-only tables). Workload login roles are added by the application's own setup, which
 * knows their table access. No operator resource expresses a database ACL or these objects, so this stays SQL.
 *
 * Run it with `psql -v ON_ERROR_STOP=1 -f` as a superuser connected to the `postgres` database. It carries no
 * secret; rerunning it changes nothing.
 */
export function applicationPostgresTenantDatabaseScript(input: {
  readonly application: string;
  readonly environment: string;
  readonly database: string;
}): string {
  const roles = applicationPostgresRoleNames(input.application, input.environment);
  if (!identifier.test(input.database) || input.database === 'postgres' || input.database.startsWith('template')) {
    throw new Error('POSTGRES_TENANT_DATABASE_INVALID');
  }
  const runtime = quotedLiteral(roles.runtimeRole);
  const database = quotedLiteral(input.database);
  return [
    '\\set ON_ERROR_STOP on',
    `SELECT format('DO $tenant$ BEGIN RAISE EXCEPTION %L; END $tenant$', 'POSTGRES_TENANT_DATABASE_MISSING') WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = ${database}) \\gexec`,
    // The database must belong to this environment's runtime role.
    `SELECT format('DO $tenant$ BEGIN RAISE EXCEPTION %L; END $tenant$', 'POSTGRES_TENANT_DATABASE_FOREIGN_OWNER') FROM pg_database WHERE datname = ${database} AND pg_get_userbyid(datdba) <> ${runtime} \\gexec`,
    `SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', ${database}) \\gexec`,
    `\\connect ${input.database}`,
    postgresPrivilegedSetupScript({
      roles,
      components: applicationPostgresPrivilegedSetupComponents(roles),
    }).trimEnd(),
    '',
  ].join('\n');
}
