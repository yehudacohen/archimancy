import { type ApplicationTypeKroPlatformComposition, postgresTenantDatabasesComposition } from '@archimancy/deployment-typekro';
import { applicationPostgresTenantDatabaseScript } from '@archimancy/operations/postgres-privileged-setup';

interface TenantDatabaseInput {
  readonly application: string;
  readonly environment: string;
  readonly database: string;
}

function tenantDatabases(spec: unknown, id: string): readonly (TenantDatabaseInput & Record<string, unknown>)[] {
  const databases = spec && typeof spec === 'object' && 'databases' in spec ? spec.databases : undefined;
  if (!Array.isArray(databases)) throw new Error(`Platform composition ${id} spec lists no databases.`);
  return databases.map((entry: unknown, index) => {
    if (!entry || typeof entry !== 'object') throw new Error(`Platform composition ${id} database ${index} is not an object.`);
    // typecast: a non-null object from the plan's JSON spec; each field is checked below.
    const { application, environment, database } = entry as Record<string, unknown>;
    if (typeof application !== 'string' || typeof environment !== 'string' || typeof database !== 'string') {
      throw new Error(`Platform composition ${id} database ${index} needs application, environment and database.`);
    }
    // typecast: the same checked object, keeping its other fields.
    return { ...(entry as Record<string, unknown>), application, environment, database };
  });
}

const sqlIdentifier = /^[a-z_][a-z0-9_]{0,62}$/u;

/**
 * The database of a shared platform installation (for example the workflow
 * engine) on the shared server: one login role, created if missing with its
 * password set from `passwordFile` on every run, and the database it owns,
 * with CONNECT revoked from PUBLIC. The installation runs its own migrations
 * as that owner, so no framework objects are created.
 */
export function applicationAwsPlatformInstallationDatabaseScript(input: {
  readonly role: string;
  readonly database: string;
  readonly passwordFile: string;
  readonly connectionLimit?: number;
}): string {
  if (!sqlIdentifier.test(input.role) || !sqlIdentifier.test(input.database) || input.database === 'postgres' || input.database.startsWith('template')) {
    throw new Error('POSTGRES_INSTALLATION_DATABASE_INVALID');
  }
  if (!/^\/[A-Za-z0-9._/-]+$/u.test(input.passwordFile)) throw new Error('POSTGRES_INSTALLATION_DATABASE_INVALID');
  if (input.connectionLimit !== undefined && (!Number.isSafeInteger(input.connectionLimit) || input.connectionLimit < 1)) {
    throw new Error('POSTGRES_INSTALLATION_DATABASE_INVALID');
  }
  const role = `'${input.role}'`;
  const database = `'${input.database}'`;
  return [
    '\\set ON_ERROR_STOP on',
    `\\set role_password \`cat ${input.passwordFile}\``,
    `SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', ${role}) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${role}) \\gexec`,
    `SELECT format('ALTER ROLE %I PASSWORD %L', ${role}, :'role_password') \\gexec`,
    ...(input.connectionLimit === undefined ? [] : [
      `SELECT format('ALTER ROLE %I CONNECTION LIMIT %s', ${role}, ${input.connectionLimit}) \\gexec`,
    ]),
    `SELECT format('CREATE DATABASE %I OWNER %I', ${database}, ${role}) WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = ${database}) \\gexec`,
    `SELECT format('DO $installation$ BEGIN RAISE EXCEPTION %L; END $installation$', 'POSTGRES_INSTALLATION_DATABASE_FOREIGN_OWNER') FROM pg_database WHERE datname = ${database} AND pg_get_userbyid(datdba) <> ${role} \\gexec`,
    `SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', ${database}) \\gexec`,
    '',
  ].join('\n');
}

export function applicationAwsPostgresTenantDatabaseScript(input: {
  readonly application: string;
  readonly environment: string;
  readonly database: string;
  readonly connectionLimit?: number;
}): string {
  const base = applicationPostgresTenantDatabaseScript({
    application: input.application,
    environment: input.environment,
    database: input.database,
  });
  if (input.connectionLimit === undefined) return base;
  if (!sqlIdentifier.test(input.database) || input.database === 'postgres' || input.database.startsWith('template')) {
    throw new Error('POSTGRES_TENANT_DATABASE_INVALID');
  }
  if (input.connectionLimit !== -1 && (!Number.isSafeInteger(input.connectionLimit) || input.connectionLimit < 1)) {
    throw new Error('POSTGRES_TENANT_DATABASE_INVALID');
  }
  const database = `'${input.database}'`;
  const limitStatement = `SELECT format('ALTER DATABASE %I CONNECTION LIMIT %s', ${database}, ${input.connectionLimit}) \\gexec`;
  return `${base.endsWith('\n') ? base : `${base}\n`}${limitStatement}\n`;
}

/**
 * The platform's database setup Jobs. A product database, which CloudNativePG declared with its roles, gets the
 * framework's tenant script (the database ACL, optional aggregate `ALTER DATABASE ... CONNECTION LIMIT`, and the
 * framework's owner-only objects, as Local's privileged setup creates them); a shared installation's database gets
 * its login role and database from the installation script.
 */
export const applicationAwsPostgresTenantDatabasesComposition: ApplicationTypeKroPlatformComposition = {
  render(input) {
    const databases = tenantDatabases(input.spec, input.resourceId).map((tenant) => {
      if (typeof tenant.installationRole === 'string') {
        return {
          ...tenant,
          runtimeRole: tenant.installationRole,
          script: applicationAwsPlatformInstallationDatabaseScript({
            role: tenant.installationRole, database: tenant.database, passwordFile: '/work/password',
            ...(typeof tenant.connectionLimit === 'number' ? { connectionLimit: tenant.connectionLimit } : {}),
          }),
        };
      }
      if (tenant.connectionLimit !== undefined && typeof tenant.connectionLimit !== 'number') {
        throw new Error('POSTGRES_TENANT_DATABASE_INVALID');
      }
      return {
        ...tenant,
        script: applicationAwsPostgresTenantDatabaseScript({
          application: tenant.application,
          environment: tenant.environment,
          database: tenant.database,
          ...(typeof tenant.connectionLimit === 'number' ? { connectionLimit: tenant.connectionLimit } : {}),
        }),
      };
    });
    // typecast: the composition spec is a JSON object; only its databases are replaced.
    return postgresTenantDatabasesComposition.render({ ...input, spec: { ...(input.spec as object), databases } });
  },
};
