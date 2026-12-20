import type { ApplicationRelationalModel } from '@archimancy/archimancy';
import {
  authenticatedPrincipalId,
  causalPrincipalId,
  field,
  index,
  model,
  pgEnum,
  relations,
  uniqueIndex,
} from '@archimancy/archimancy/drizzle';
import { applicationDataLifecycleRequests } from '@archimancy/data-lifecycle';

export const applicationWorkspaceState = pgEnum('workspace_state', [
  'active',
  'suspended',
  'archived',
]);

export const applicationWorkspaceRole = pgEnum('workspace_role', [
  'workspace-owner',
  'workspace-administrator',
  'workspace-member',
  'workspace-viewer',
]);

export const applicationWorkspaceMembershipStatus = pgEnum('workspace_membership_status', [
  'active',
  'suspended',
  'removed',
]);

export const applicationWorkspaceInvitationStatus = pgEnum('workspace_invitation_status', [
  'pending',
  'accepted',
  'revoked',
  'expired',
]);

export type WorkspaceState = 'active' | 'suspended' | 'archived';
export type WorkspaceRole =
  | 'workspace-owner'
  | 'workspace-administrator'
  | 'workspace-member'
  | 'workspace-viewer';
export type WorkspaceMembershipStatus = 'active' | 'suspended' | 'removed';
export type WorkspaceInvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

const workspaceTable = model(
  'workspaces',
  {
    id: field.uuid('id').defaultRandom().primaryKey(),
    principalScope: field.text('principal_scope').notNull().default(causalPrincipalId),
    slug: field.text('slug').notNull(),
    name: field.text('name').notNull(),
    state: applicationWorkspaceState('state').notNull().default('active'),
    ownerPrincipalId: field.text('owner_principal_id').notNull().default(authenticatedPrincipalId),
    revision: field.text('revision').notNull().default(''),
    createdAt: field.timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('workspaces_slug_uidx').on(table.slug),
    index('workspaces_scope_state_idx').on(table.principalScope, table.state),
  ],
  { name: 'Workspace', access: 'required', revision: 'revision' },
);
export const applicationWorkspaces: ApplicationRelationalModel<typeof workspaceTable> = workspaceTable;

const membershipTable = model(
  'workspace_memberships',
  {
    id: field.uuid('id').defaultRandom().primaryKey(),
    workspaceId: field.uuid('workspace_id').notNull().references(() => applicationWorkspaces.id, { onDelete: 'cascade' }),
    principalScope: field.text('principal_scope').notNull().default(causalPrincipalId),
    principalId: field.text('principal_id').notNull(),
    role: applicationWorkspaceRole('role').notNull().default('workspace-member'),
    status: applicationWorkspaceMembershipStatus('status').notNull().default('active'),
    invitedByPrincipalId: field.text('invited_by_principal_id'),
    revision: field.text('revision').notNull().default(''),
    createdAt: field.timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('workspace_memberships_workspace_principal_uidx').on(table.workspaceId, table.principalId),
    index('workspace_memberships_principal_status_idx').on(table.principalId, table.status),
    index('workspace_memberships_scope_idx').on(table.principalScope),
  ],
  { name: 'Membership', access: 'required', revision: 'revision' },
);
export const applicationWorkspaceMemberships: ApplicationRelationalModel<typeof membershipTable> = membershipTable;

const invitationTable = model(
  'workspace_invitations',
  {
    id: field.uuid('id').defaultRandom().primaryKey(),
    workspaceId: field.uuid('workspace_id').notNull().references(() => applicationWorkspaces.id, { onDelete: 'cascade' }),
    principalScope: field.text('principal_scope').notNull().default(causalPrincipalId),
    email: field.text('email').notNull(),
    role: applicationWorkspaceRole('role').notNull().default('workspace-member'),
    status: applicationWorkspaceInvitationStatus('status').notNull().default('pending'),
    tokenDigest: field.text('token_digest').notNull().default(''),
    invitedByPrincipalId: field.text('invited_by_principal_id').notNull().default(authenticatedPrincipalId),
    acceptedByPrincipalId: field.text('accepted_by_principal_id'),
    acceptedAt: field.timestamp('accepted_at', { withTimezone: true, mode: 'string' }),
    expiresAt: field.timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
    revision: field.text('revision').notNull().default(''),
    createdAt: field.timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: field.timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    index('workspace_invitations_workspace_status_idx').on(table.workspaceId, table.status),
    index('workspace_invitations_email_idx').on(table.email),
    index('workspace_invitations_scope_idx').on(table.principalScope),
  ],
  { name: 'Invitation', access: 'required', revision: 'revision' },
);
export const applicationWorkspaceInvitations: ApplicationRelationalModel<typeof invitationTable> = invitationTable;

export const applicationWorkspaceRelations = relations(applicationWorkspaces, ({ many }) => ({
  memberships: many(applicationWorkspaceMemberships),
  invitations: many(applicationWorkspaceInvitations),
}));

export const applicationWorkspaceMembershipRelations = relations(applicationWorkspaceMemberships, ({ one }) => ({
  workspace: one(applicationWorkspaces, {
    fields: [applicationWorkspaceMemberships.workspaceId],
    references: [applicationWorkspaces.id],
  }),
}));

export const applicationWorkspaceInvitationRelations = relations(applicationWorkspaceInvitations, ({ one }) => ({
  workspace: one(applicationWorkspaces, {
    fields: [applicationWorkspaceInvitations.workspaceId],
    references: [applicationWorkspaces.id],
  }),
}));

export const applicationWorkspacesSchema = Object.freeze({
  applicationWorkspaces,
  applicationWorkspaceMemberships,
  applicationWorkspaceInvitations,
  applicationDataLifecycleRequests,
  applicationWorkspaceRelations,
  applicationWorkspaceMembershipRelations,
  applicationWorkspaceInvitationRelations,
});
