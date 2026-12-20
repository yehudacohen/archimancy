import {
  type ApplicationRelationalModel,
  applicationCausalPrincipalContext,
  module,
} from '@archimancy/archimancy';
import { applicationDataLifecycleRequests } from '@archimancy/data-lifecycle';
import { WorkspaceGuardError, workspacePrincipalScopeFor } from './guards.js';
import {
  applicationWorkspaceInvitationRelations,
  applicationWorkspaceInvitations,
  applicationWorkspaceMembershipRelations,
  applicationWorkspaceMemberships,
  applicationWorkspaceRelations,
  applicationWorkspaces,
  applicationWorkspacesSchema,
} from './schema.js';

export * from './guards.js';
export * from './roles.js';
export * from './schema.js';

export interface WorkspaceLifecycleRequestDraft {
  readonly scope: 'workspace.export' | 'workspace.erasure';
  readonly targetId: string;
  readonly principalScope: string;
  readonly progress: {
    readonly completed: number;
    readonly unit: 'records';
    readonly details: Readonly<Record<string, unknown>>;
  };
}

/** Builds a workspace-scoped `@archimancy/data-lifecycle` export or erasure request draft. */
export function createWorkspaceDataLifecycleDraft(
  workspaceId: string,
  action: 'export' | 'erasure',
  details: Readonly<Record<string, unknown>> = {},
): WorkspaceLifecycleRequestDraft {
  return Object.freeze({
    scope: action === 'export' ? 'workspace.export' : 'workspace.erasure',
    targetId: workspaceId,
    principalScope: workspacePrincipalScopeFor(workspaceId),
    progress: Object.freeze({
      completed: 0,
      unit: 'records' as const,
      details: Object.freeze({ workspaceId, action, ...details }),
    }),
  });
}

function installWorkspaces() {
  // Atomic owner bootstrap: Workspace creation validates the authenticated creator,
  // enforces server-owned lifecycle fields, and atomically creates the creator's
  // active `workspace-owner` Membership inside the same transaction via `context.send`.
  applicationWorkspaces.create.beforeCommit(
    { history: true },
    async function bootstrapWorkspaceOwner(workspace, input, context) {
      const principal = context.principal;
      if (!principal) {
        throw new WorkspaceGuardError(
          'WORKSPACE_UNAUTHENTICATED',
          'Workspace creation requires an authenticated principal.',
        );
      }
      const ownerPrincipalId = applicationCausalPrincipalContext(principal).id;
      const scope = workspacePrincipalScopeFor(workspace.value.id);
      const slug = input.slug?.trim().toLowerCase() ?? workspace.value.slug.trim().toLowerCase();
      if (!slug || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(slug)) {
        throw new WorkspaceGuardError(
          'WORKSPACE_SCOPE_MISMATCH',
          `Invalid workspace slug "${slug}". Use lowercase alphanumeric characters and hyphens.`,
          { slug },
        );
      }
      workspace.patch({
        spec: {
          slug,
          principalScope: scope,
          ownerPrincipalId,
          state: 'active',
          createdAt: context.now,
          updatedAt: context.now,
        },
      });
      context.send(applicationWorkspaceMemberships.create, {
        id: context.id('workspace-owner-membership'),
        workspaceId: workspace.value.id,
        principalScope: scope,
        principalId: ownerPrincipalId,
        role: 'workspace-owner',
        status: 'active',
        revision: context.id('workspace-owner-membership-rev'),
      }, { targetKey: `workspace-owner-membership:${workspace.value.id}` });
    },
  );

  // Never allow granting `workspace-owner` via an invitation.
  applicationWorkspaceInvitations.create.beforeCommit(
    { history: true },
    async function guardWorkspaceInvitationCreation(_invitation, input) {
      if (input.role === 'workspace-owner') {
        throw new WorkspaceGuardError(
          'WORKSPACE_OWNER_INVITATION_FORBIDDEN',
          'Workspace ownership cannot be granted through an invitation.',
        );
      }
    },
  );

  // Atomic invitation acceptance: creates the invitee's active Membership inside
  // the same transaction when an invitation transitions to `accepted`.
  applicationWorkspaceInvitations.update.beforeCommit(
    { history: true },
    async function acceptWorkspaceInvitation(invitation, input, context) {
      const principal = context.principal;
      if (!principal) {
        throw new WorkspaceGuardError(
          'WORKSPACE_UNAUTHENTICATED',
          'Updating or accepting a workspace invitation requires an authenticated principal.',
        );
      }
      if (input.patch.status !== 'accepted') return;
      if (invitation.value.expiresAt && new Date(invitation.value.expiresAt).getTime() <= new Date(context.now).getTime()) {
        throw new WorkspaceGuardError(
          'WORKSPACE_INVITATION_INVALID',
          `Workspace invitation "${invitation.value.id}" has expired.`,
          { invitationId: invitation.value.id, expiresAt: invitation.value.expiresAt },
        );
      }
      const accepterPrincipalId = applicationCausalPrincipalContext(principal).id;
      const scope = workspacePrincipalScopeFor(invitation.value.workspaceId);
      invitation.patch({
        spec: {
          status: 'accepted',
          acceptedByPrincipalId: accepterPrincipalId,
          acceptedAt: context.now,
          updatedAt: context.now,
        },
      });
      context.send(applicationWorkspaceMemberships.create, {
        id: context.id('workspace-invited-membership'),
        workspaceId: invitation.value.workspaceId,
        principalScope: scope,
        principalId: accepterPrincipalId,
        role: invitation.value.role,
        status: 'active',
        invitedByPrincipalId: invitation.value.invitedByPrincipalId,
        revision: context.id('workspace-invited-membership-rev'),
      }, { targetKey: `workspace-invited-membership:${invitation.value.id}` });
    },
  );

  return {
    // typecast: app.include() registers this schema before installation and preserves promoted relational-model facets.
    Workspace: applicationWorkspaces as ApplicationRelationalModel<typeof applicationWorkspaces>,
    // typecast: app.include() preserves promoted relational-model facets on Membership.
    Membership: applicationWorkspaceMemberships as ApplicationRelationalModel<typeof applicationWorkspaceMemberships>,
    // typecast: app.include() preserves promoted relational-model facets on Invitation.
    Invitation: applicationWorkspaceInvitations as ApplicationRelationalModel<typeof applicationWorkspaceInvitations>,
    // typecast: app.include() preserves promoted relational-model facets on DataLifecycleRequest.
    DataLifecycleRequest: applicationDataLifecycleRequests as ApplicationRelationalModel<typeof applicationDataLifecycleRequests>,
    WorkspaceRelations: applicationWorkspaceRelations,
    MembershipRelations: applicationWorkspaceMembershipRelations,
    InvitationRelations: applicationWorkspaceInvitationRelations,
  };
}

/**
 * OSS multi-tenant workspace module unifying `Workspace`, `Membership`,
 * `Invitation`, atomic `beforeCommit` owner bootstrap, active-membership RLS
 * guards, role grants, and `@archimancy/data-lifecycle` requests.
 */
export const workspaces = module(
  'workspaces',
  { schema: applicationWorkspacesSchema },
  installWorkspaces,
);
