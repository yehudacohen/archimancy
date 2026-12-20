// Each company that uses the support inbox is a workspace. People join it by invitation, and its tickets are
// visible only to callers admitted into that workspace.
import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { bindWorkspaceRoleGrants, createWorkspaceRlsAccessPolicy, workspaces } from '@archimancy/workspaces';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// Row-level security keyed on the trusted `principalScope` context, the same key the workspace tables use.
const access = createWorkspaceRlsAccessPolicy();
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres());
});
const provider = application.inject(TransactionalDatabase.named('support'));

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  // `workspace:<workspace id>`: the workspace this ticket belongs to.
  principalScope: text('principal_scope').notNull(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'),
});
const database = application.database.bind('support', { provider, schema: { tickets }, migrations: './migrations', access });

// Workspace, Membership, Invitation and DataLifecycleRequest models, with their atomic hooks.
export const installed = application.include(workspaces);
export const { Workspace, Membership, Invitation } = installed;

// workspace-owner, workspace-administrator, workspace-member and workspace-viewer, with least-privilege grants.
export const workspaceRoles = bindWorkspaceRoleGrants(application, installed);

// A product model inside a workspace: every read and write is filtered by the caller's workspace.
export const Ticket = application.model(tickets, { name: 'Ticket', database, access: 'required' });
workspaceRoles.member.can(Ticket.create.all(), Ticket.update.all());

export const composition = application.composition;
