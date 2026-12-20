/**
 * PostgreSQL image init script for fresh owned databases. It creates the
 * application environment's runtime role (`applicationPostgresRoleNames`), so
 * the script records which role the database was created with. Password bytes
 * stay in a private file/environment/stdin, never command arguments or state.
 * psql's quoted variables perform SQL literal/identifier escaping.
 * Existing data volumes do not execute init scripts.
 */
export function localPostgresBootstrapScript(runtimeRole: string): string {
  if (!runtimeRoleName.test(runtimeRole)) throw new Error('LOCAL_POSTGRES_RUNTIME_ROLE_INVALID');
  return `#!/usr/bin/env bash
export ARCHIMANCY_RUNTIME_PASSWORD="$(cat /run/archimancy/runtime-password)"
psql -X --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 <<'ARCHIMANCY_SQL'
\\getenv runtime_password ARCHIMANCY_RUNTIME_PASSWORD
\\getenv database POSTGRES_DB
BEGIN;
CREATE ROLE ${runtimeRole} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD :'runtime_password';
GRANT CONNECT, CREATE ON DATABASE :"database" TO ${runtimeRole};
GRANT USAGE, CREATE ON SCHEMA public TO ${runtimeRole};
COMMIT;
ARCHIMANCY_SQL
unset ARCHIMANCY_RUNTIME_PASSWORD
`;
}

/**
 * A namespaced runtime role, or `archimancy_runtime`: the server-wide name a
 * retained database created before namespacing still uses.
 */
const runtimeRoleName = /^archimancy_(?:runtime|r_[0-9a-f]{20})$/u;

/** The runtime role an exact bootstrap script creates, or undefined for any other content. */
export function localPostgresBootstrapScriptRole(script: string): string | undefined {
  const role = /^CREATE ROLE (archimancy_[a-z0-9_]+) LOGIN /mu.exec(script)?.[1];
  return role && runtimeRoleName.test(role) && script === localPostgresBootstrapScript(role) ? role : undefined;
}

/** True for a runtime role name a Local database can have. */
export function isLocalPostgresRuntimeRole(role: unknown): role is string {
  return typeof role === 'string' && runtimeRoleName.test(role);
}
