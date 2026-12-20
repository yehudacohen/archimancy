/**
 * Server-side workspace authority of the maintained Agentic identity: the
 * owner or member role a principal holds in an active workspace. Interactive
 * admission and scheduled revalidation read the same rows.
 */
import postgres, { type Sql } from 'postgres';
import { applicationPostgresIdleTimeoutSeconds } from '@archimancy/archimancy/postgres-runtime-contract';

export interface AgenticWorkspaceAccess {
  readonly workspaceId: string;
  readonly role:
    | 'workspace-owner'
    | 'workspace-administrator'
    | 'workspace-member';
}

export type AgenticWorkspaceAccessLookup = (input: {
  readonly workspaceId: string;
  readonly principalId: string;
}) => Promise<AgenticWorkspaceAccess | undefined>;

const databaseClients = new Map<string, Sql>();

export async function lookupAgenticWorkspaceAccess(
  input: {
    readonly workspaceId: string;
    readonly principalId: string;
  },
): Promise<AgenticWorkspaceAccess | undefined> {
  const sql = agenticDatabaseClient();
  const rows = await sql<readonly {
    readonly workspace_id: string;
    readonly owner_principal_id: string;
    readonly membership_role: string | null;
  }[]>`
    SELECT
      workspace.id::text AS workspace_id,
      workspace.owner_principal_id,
      membership.role AS membership_role
    FROM workspaces AS workspace
    LEFT JOIN workspace_memberships AS membership
      ON membership.workspace_id = workspace.id
      AND membership.identity_id = ${input.principalId}
    WHERE workspace.id = ${input.workspaceId}::uuid
      AND workspace.state = 'active'
      AND (
        workspace.owner_principal_id = ${input.principalId}
        OR membership.identity_id = ${input.principalId}
      )
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) return undefined;
  const role = row.owner_principal_id === input.principalId
    ? 'workspace-owner'
    : agenticWorkspaceRole(row.membership_role);
  return role
    ? Object.freeze({ workspaceId: row.workspace_id, role })
    : undefined;
}

function agenticDatabaseClient(): Sql {
  // @environment runtime ARCHIMANCY_DATABASE_APPLICATION_URL: the deploy target's binding for a database named
  //   `application` (`ARCHIMANCY_DATABASE_<NAME>_URL`).
  // @environment runtime ARCHIMANCY_DATABASE_PRIMARY_URL: the deploy target's binding for a database named `primary`.
  // @environment runtime DATABASE_URL: written into the workload by the deploy target.
  const databaseUrl =
    process.env.ARCHIMANCY_DATABASE_APPLICATION_URL?.trim()
    || process.env.ARCHIMANCY_DATABASE_PRIMARY_URL?.trim()
    || process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error(
      'Agentic workspace admission requires the generated application database binding.',
    );
  }
  let sql = databaseClients.get(databaseUrl);
  if (!sql) {
    sql = postgres(databaseUrl, {
      max: 4,
      idle_timeout: applicationPostgresIdleTimeoutSeconds,
      connect_timeout: 5,
      prepare: false,
    });
    databaseClients.set(databaseUrl, sql);
  }
  return sql;
}

function agenticWorkspaceRole(
  value: string | null,
): AgenticWorkspaceAccess['role'] | undefined {
  return value === 'workspace-owner'
    || value === 'workspace-administrator'
    || value === 'workspace-member'
    ? value
    : undefined;
}
