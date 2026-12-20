import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { applicationPostgresRoleNames, applicationPostgresTenantDatabaseScript } from '../src/index.js';

const input = { application: 'neutral-app', environment: 'staging', database: 'neutral_staging_main' };
const roles = applicationPostgresRoleNames(input.application, input.environment);
let database: PGlite;
const executed: string[] = [];

/**
 * Runs the script the way `psql -f` does, for the meta-commands it uses:
 * `\set` (a backtick value reads from `files`), `:'name'` literal
 * interpolation, `\gexec` (each result cell runs as a statement) and
 * `\connect`. The test stays connected to PGlite's own database, so `\connect`
 * only records the target and the framework setup runs there.
 */
async function psql(script: string, files: Readonly<Record<string, string>>): Promise<{ readonly connected?: string }> {
  const variables = new Map<string, string>();
  const interpolate = (text: string) => text.replace(/:'([a-z_]+)'/gu, (_match, name: string) => {
    const value = variables.get(name);
    if (value === undefined) throw new Error(`psql variable ${name} is not set`);
    return `'${value.replaceAll("'", "''")}'`;
  });
  let connected: string | undefined;
  const lines = script.split('\n');
  let buffer: string[] = [];
  for (const line of lines) {
    if (buffer.length === 0 && line.startsWith('\\set ')) {
      const [, name, value = ''] = /^\\set (\S+) ?(.*)$/u.exec(line) ?? [];
      if (!name) throw new Error(`unparsed ${line}`);
      const file = /^`cat (\S+)`$/u.exec(value)?.[1];
      variables.set(name, file ? (files[file] ?? '').trimEnd() : value);
      continue;
    }
    if (buffer.length === 0 && line.startsWith('\\connect ')) {
      connected = line.slice('\\connect '.length);
      continue;
    }
    if (line.endsWith(' \\gexec')) {
      const query = interpolate([...buffer, line.slice(0, -' \\gexec'.length)].join('\n'));
      buffer = [];
      for (const row of (await database.query<Record<string, string>>(query)).rows) {
        for (const statement of Object.values(row)) {
          executed.push(statement);
          await database.exec(statement);
        }
      }
      continue;
    }
    buffer.push(line);
  }
  const rest = buffer.join('\n').trim();
  if (rest) await database.exec(interpolate(rest));
  return connected ? { connected } : {};
}

beforeEach(() => {
  database = new PGlite({ extensions: { pgcrypto } });
  executed.length = 0;
});

/** What the cluster's operator declares before the script runs: the runtime role and the database it owns. */
async function declared(owner = roles.runtimeRole) {
  await database.exec(`CREATE ROLE ${roles.runtimeRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`);
  if (owner !== roles.runtimeRole) await database.exec(`CREATE ROLE ${owner} NOLOGIN`);
  await database.exec(`CREATE DATABASE ${input.database} OWNER ${owner}`);
}

describe('tenant database setup on a shared PostgreSQL server', () => {
  it('finishes a declared database: revokes PUBLIC, runs the framework setup, carries no secret and reruns idempotently', async () => {
    await declared();
    const script = applicationPostgresTenantDatabaseScript(input);
    expect(script).not.toMatch(/PASSWORD|CREATE DATABASE| LOGIN |cat /u);
    const first = await psql(script, {});
    expect(first.connected).toBe(input.database);
    expect(executed).toEqual([`REVOKE ALL ON DATABASE ${input.database} FROM PUBLIC`]);
    const [owner] = (await database.query<Record<string, unknown>>(`SELECT rolcanlogin FROM pg_roles WHERE rolname = '${roles.ownerRole}'`)).rows;
    expect(owner).toEqual({ rolcanlogin: false });
    const components = (await database.query<{ component: string }>('SELECT component FROM archimancy_privileged_setup ORDER BY component')).rows.map(({ component }) => component);
    expect(components).toEqual(['archimancy.runtime-secret-requests', 'archimancy.workload-roles']);
    executed.length = 0;
    await psql(script, {});
    expect(executed).toEqual([`REVOKE ALL ON DATABASE ${input.database} FROM PUBLIC`]);
  });

  it('refuses a database the operator has not created, and one that belongs to another role', async () => {
    await expect(psql(applicationPostgresTenantDatabaseScript(input), {})).rejects.toThrow('POSTGRES_TENANT_DATABASE_MISSING');
    await declared('someone_else');
    await expect(psql(applicationPostgresTenantDatabaseScript(input), {})).rejects.toThrow('POSTGRES_TENANT_DATABASE_FOREIGN_OWNER');
  });

  it('refuses a reserved or unsafe database name', () => {
    for (const name of ['postgres', 'template1', 'Main', 'a-b', "x'; DROP"]) {
      expect(() => applicationPostgresTenantDatabaseScript({ ...input, database: name })).toThrow('POSTGRES_TENANT_DATABASE_INVALID');
    }
  });
});
