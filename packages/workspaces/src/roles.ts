import type { KubernetesApplicationScope } from '@archimancy/archimancy';
import type { applicationDataLifecycleRequests } from '@archimancy/data-lifecycle';
import type {
  applicationWorkspaceInvitations,
  applicationWorkspaceMemberships,
  applicationWorkspaces,
  WorkspaceRole,
} from './schema.js';

export type WorkspaceGrantAction =
  | 'workspace.read'
  | 'workspace.update'
  | 'workspace.delete'
  | 'membership.read'
  | 'membership.manage'
  | 'invitation.read'
  | 'invitation.create'
  | 'invitation.revoke'
  | 'data-lifecycle.request'
  | 'data-lifecycle.read';

const VIEWER_GRANTS: readonly WorkspaceGrantAction[] = Object.freeze([
  'workspace.read',
  'membership.read',
]);

const MEMBER_GRANTS: readonly WorkspaceGrantAction[] = Object.freeze([
  'workspace.read',
  'membership.read',
  'invitation.read',
  'data-lifecycle.read',
]);

const ADMIN_GRANTS: readonly WorkspaceGrantAction[] = Object.freeze([
  'workspace.read',
  'workspace.update',
  'membership.read',
  'membership.manage',
  'invitation.read',
  'invitation.create',
  'invitation.revoke',
  'data-lifecycle.read',
  'data-lifecycle.request',
]);

const OWNER_GRANTS: readonly WorkspaceGrantAction[] = Object.freeze([
  'workspace.read',
  'workspace.update',
  'workspace.delete',
  'membership.read',
  'membership.manage',
  'invitation.read',
  'invitation.create',
  'invitation.revoke',
  'data-lifecycle.read',
  'data-lifecycle.request',
]);

export const DEFAULT_WORKSPACE_ROLE_GRANTS: Readonly<Record<WorkspaceRole, readonly WorkspaceGrantAction[]>> = Object.freeze({
  'workspace-viewer': VIEWER_GRANTS,
  'workspace-member': MEMBER_GRANTS,
  'workspace-administrator': ADMIN_GRANTS,
  'workspace-owner': OWNER_GRANTS,
});

export function workspaceGrantsForRole(role: WorkspaceRole): readonly WorkspaceGrantAction[] {
  return DEFAULT_WORKSPACE_ROLE_GRANTS[role];
}

export function hasWorkspaceRoleGrant(role: WorkspaceRole, action: WorkspaceGrantAction): boolean {
  return DEFAULT_WORKSPACE_ROLE_GRANTS[role].includes(action);
}

export interface InstalledWorkspacesModule {
  readonly Workspace: typeof applicationWorkspaces;
  readonly Membership: typeof applicationWorkspaceMemberships;
  readonly Invitation: typeof applicationWorkspaceInvitations;
  readonly DataLifecycleRequest: typeof applicationDataLifecycleRequests;
}

/**
 * Registers the four standard OSS workspace roles (`workspace-owner`,
 * `workspace-administrator`, `workspace-member`, `workspace-viewer`) on an
 * Archimancy application with least-privilege operation grants.
 */
export function bindWorkspaceRoleGrants(
  application: Pick<KubernetesApplicationScope, 'role'>,
  models: InstalledWorkspacesModule,
) {
  const viewer = application.role('workspace-viewer');
  const member = application.role('workspace-member').can(
    models.Workspace.create,
  );
  const administrator = application.role('workspace-administrator').can(
    models.Workspace.create,
    models.Workspace.update,
    models.Membership.create,
    models.Membership.update,
    models.Invitation.create,
    models.Invitation.update,
    models.DataLifecycleRequest.create,
  );
  const owner = application.role('workspace-owner').can(
    models.Workspace.create,
    models.Workspace.update,
    models.Workspace.delete,
    models.Membership.create,
    models.Membership.update,
    models.Membership.delete,
    models.Invitation.create,
    models.Invitation.update,
    models.Invitation.delete,
    models.DataLifecycleRequest.create,
    models.DataLifecycleRequest.update,
  );
  return Object.freeze({ viewer, member, administrator, owner });
}
