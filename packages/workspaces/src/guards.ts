import { postgres, trustedContext, type } from '@archimancy/archimancy';
import type { WorkspaceMembershipStatus, WorkspaceRole, WorkspaceState } from './schema.js';

export type WorkspaceGuardErrorCode =
  | 'WORKSPACE_MEMBERSHIP_REQUIRED'
  | 'WORKSPACE_ROLE_INSUFFICIENT'
  | 'WORKSPACE_SCOPE_MISMATCH'
  | 'WORKSPACE_SUSPENDED_OR_ARCHIVED'
  | 'WORKSPACE_OWNER_INVITATION_FORBIDDEN'
  | 'WORKSPACE_INVITATION_INVALID'
  | 'WORKSPACE_UNAUTHENTICATED';

export class WorkspaceGuardError extends Error {
  readonly code: WorkspaceGuardErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: WorkspaceGuardErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(`${code}: ${message}`);
    this.name = 'WorkspaceGuardError';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

export const WORKSPACE_ROLE_RANK: Readonly<Record<WorkspaceRole, number>> = Object.freeze({
  'workspace-viewer': 1,
  'workspace-member': 2,
  'workspace-administrator': 3,
  'workspace-owner': 4,
});

export interface WorkspaceMembershipRecord {
  readonly workspaceId: string;
  readonly principalId: string;
  readonly principalScope?: string;
  readonly role: WorkspaceRole;
  readonly status: WorkspaceMembershipStatus;
}

export interface WorkspaceContextSnapshot {
  readonly workspaceId: string;
  readonly workspaceState?: WorkspaceState;
  readonly principalId: string;
  readonly trustedPrincipalScope?: string;
}

/** Canonical RLS scope key for a workspace id. */
export function workspacePrincipalScopeFor(workspaceId: string): string {
  const normalized = workspaceId.trim();
  if (!normalized) {
    throw new WorkspaceGuardError(
      'WORKSPACE_SCOPE_MISMATCH',
      'Workspace id cannot be empty when computing a workspace principal scope.',
    );
  }
  return `workspace:${normalized}`;
}

/**
 * Trusted-context definition + PostgreSQL RLS policy aligned with the
 * `principalScope` column across `Workspace`, `Membership`, `Invitation`, and
 * `DataLifecycleRequest`.
 */
export const WorkspacePrincipalScope = trustedContext('principalScope', {
  schema: type('string > 0'),
});

export function createWorkspaceRlsAccessPolicy() {
  return postgres.rls({
    context: WorkspacePrincipalScope,
    column: 'principalScope',
  });
}

/**
 * Fail-closed active-membership RLS guard verifying that:
 * 1. The workspace is active (not suspended or archived).
 * 2. The caller's trusted RLS scope matches the target workspace scope (when supplied).
 * 3. The principal holds an `active` membership row in that exact workspace.
 * 4. If `minimumRole` is specified, the membership meets or exceeds that role rank.
 */
export function assertActiveWorkspaceMembership(
  context: WorkspaceContextSnapshot,
  membership: WorkspaceMembershipRecord | null | undefined,
  options: { readonly minimumRole?: WorkspaceRole } = {},
): WorkspaceMembershipRecord {
  if (!context.principalId.trim()) {
    throw new WorkspaceGuardError(
      'WORKSPACE_UNAUTHENTICATED',
      'Workspace access requires an authenticated principal.',
      { workspaceId: context.workspaceId },
    );
  }
  if (context.workspaceState && context.workspaceState !== 'active') {
    throw new WorkspaceGuardError(
      'WORKSPACE_SUSPENDED_OR_ARCHIVED',
      `Workspace "${context.workspaceId}" is "${context.workspaceState}" and cannot admit mutations or reads.`,
      { workspaceId: context.workspaceId, state: context.workspaceState },
    );
  }
  const expectedScope = workspacePrincipalScopeFor(context.workspaceId);
  if (
    context.trustedPrincipalScope !== undefined
    && context.trustedPrincipalScope !== expectedScope
    && context.trustedPrincipalScope !== context.workspaceId
  ) {
    throw new WorkspaceGuardError(
      'WORKSPACE_SCOPE_MISMATCH',
      `Trusted RLS scope "${context.trustedPrincipalScope}" does not match workspace "${context.workspaceId}".`,
      { workspaceId: context.workspaceId, trustedPrincipalScope: context.trustedPrincipalScope },
    );
  }
  if (
    !membership
    || membership.workspaceId !== context.workspaceId
    || membership.principalId !== context.principalId
    || membership.status !== 'active'
  ) {
    throw new WorkspaceGuardError(
      'WORKSPACE_MEMBERSHIP_REQUIRED',
      `Principal "${context.principalId}" does not hold an active membership in workspace "${context.workspaceId}".`,
      {
        workspaceId: context.workspaceId,
        principalId: context.principalId,
        membershipStatus: membership?.status ?? 'missing',
      },
    );
  }
  if (options.minimumRole) {
    const actualRank = WORKSPACE_ROLE_RANK[membership.role];
    const requiredRank = WORKSPACE_ROLE_RANK[options.minimumRole];
    if (actualRank < requiredRank) {
      throw new WorkspaceGuardError(
        'WORKSPACE_ROLE_INSUFFICIENT',
        `Role "${membership.role}" is insufficient; "${options.minimumRole}" or higher is required.`,
        {
          workspaceId: context.workspaceId,
          principalId: context.principalId,
          role: membership.role,
          minimumRole: options.minimumRole,
        },
      );
    }
  }
  return membership;
}
