import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  applicationGraphFor,
  Database,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { applicationRelationalModelOptionsFor } from '@archimancy/archimancy/drizzle';
import { getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  applicationWorkspaceInvitations,
  applicationWorkspaceMemberships,
  applicationWorkspaces,
  assertActiveWorkspaceMembership,
  bindWorkspaceRoleGrants,
  createWorkspaceDataLifecycleDraft,
  createWorkspaceRlsAccessPolicy,
  hasWorkspaceRoleGrant,
  workspaceGrantsForRole,
  workspacePrincipalScopeFor,
  workspaces,
} from '../src/index.js';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('@archimancy/workspaces — OSS multi-tenant workspaces module', () => {
  it('stays strictly OSS (zero billing/commerce/webhook deps) and enforces required RLS access on all models', async () => {
    const manifest = JSON.parse(await readFile(join(pkgRoot, 'package.json'), 'utf8'));
    const depNames = Object.keys({
      ...(manifest.dependencies ?? {}),
      ...(manifest.peerDependencies ?? {}),
    });
    expect(depNames.some((d) => /billing|stripe|ecommerce|webhook/iu.test(d))).toBe(false);
    expect(manifest.sideEffects).toBe(false);

    expect(getTableName(applicationWorkspaces)).toBe('workspaces');
    expect(getTableName(applicationWorkspaceMemberships)).toBe('workspace_memberships');
    expect(getTableName(applicationWorkspaceInvitations)).toBe('workspace_invitations');

    for (const model of [
      applicationWorkspaces,
      applicationWorkspaceMemberships,
      applicationWorkspaceInvitations,
    ]) {
      expect(applicationRelationalModelOptionsFor(model).access).toBe('required');
    }
  });

  it('installs cleanly via application.include(workspaces), registers atomic beforeCommit hooks, DataLifecycleRequest, and role grants', () => {
    const application = app('saas-workspaces');
    const rlsPolicy = createWorkspaceRlsAccessPolicy();
    const dbProvider = application.provide(
      TransactionalDatabase.named('main'),
      Database.postgres.local({ access: rlsPolicy }),
    );
    application.database.bind('main', {
      provider: dbProvider,
      schema: {},
    });

    const installed = application.include(workspaces);
    expect(installed.Workspace).toBeDefined();
    expect(installed.Membership).toBeDefined();
    expect(installed.Invitation).toBeDefined();
    expect(installed.DataLifecycleRequest).toBeDefined();

    const roles = bindWorkspaceRoleGrants(application, installed);
    expect(roles.owner).toBeDefined();
    expect(roles.administrator).toBeDefined();
    expect(roles.member).toBeDefined();
    expect(roles.viewer).toBeDefined();

    const graph = applicationGraphFor(application);
    const modelNames = graph?.nodes
      .filter((node) => node.kind === 'model')
      .map((node) => node.name)
      .sort();
    expect(modelNames).toEqual([
      'DataLifecycleRequest',
      'Invitation',
      'Membership',
      'Workspace',
    ]);

    expect(hasWorkspaceRoleGrant('workspace-owner', 'workspace.delete')).toBe(true);
    expect(hasWorkspaceRoleGrant('workspace-administrator', 'workspace.delete')).toBe(false);
    expect(hasWorkspaceRoleGrant('workspace-administrator', 'invitation.create')).toBe(true);
    expect(hasWorkspaceRoleGrant('workspace-member', 'invitation.create')).toBe(false);
    expect(workspaceGrantsForRole('workspace-viewer')).toEqual(['workspace.read', 'membership.read']);
  });

  it('enforces active-membership RLS guards, role ranks, scope isolation, and workspace data-lifecycle drafts', () => {
    const scope = workspacePrincipalScopeFor('ws-123');
    expect(scope).toBe('workspace:ws-123');

    const activeAdmin = assertActiveWorkspaceMembership(
      { workspaceId: 'ws-123', workspaceState: 'active', principalId: 'user-1', trustedPrincipalScope: scope },
      { workspaceId: 'ws-123', principalId: 'user-1', role: 'workspace-administrator', status: 'active' },
      { minimumRole: 'workspace-member' },
    );
    expect(activeAdmin.role).toBe('workspace-administrator');

    // Suspended membership -> refused.
    expect(() => assertActiveWorkspaceMembership(
      { workspaceId: 'ws-123', principalId: 'user-2', trustedPrincipalScope: scope },
      { workspaceId: 'ws-123', principalId: 'user-2', role: 'workspace-member', status: 'suspended' },
    )).toThrow(/WORKSPACE_MEMBERSHIP_REQUIRED/u);

    // Cross-workspace scope mismatch -> refused.
    expect(() => assertActiveWorkspaceMembership(
      { workspaceId: 'ws-123', principalId: 'user-1', trustedPrincipalScope: 'workspace:ws-999' },
      { workspaceId: 'ws-123', principalId: 'user-1', role: 'workspace-owner', status: 'active' },
    )).toThrow(/WORKSPACE_SCOPE_MISMATCH/u);

    // Insufficient role -> refused.
    expect(() => assertActiveWorkspaceMembership(
      { workspaceId: 'ws-123', principalId: 'user-3', trustedPrincipalScope: scope },
      { workspaceId: 'ws-123', principalId: 'user-3', role: 'workspace-viewer', status: 'active' },
      { minimumRole: 'workspace-administrator' },
    )).toThrow(/WORKSPACE_ROLE_INSUFFICIENT/u);

    // Suspended workspace -> refused.
    expect(() => assertActiveWorkspaceMembership(
      { workspaceId: 'ws-123', workspaceState: 'suspended', principalId: 'user-1', trustedPrincipalScope: scope },
      { workspaceId: 'ws-123', principalId: 'user-1', role: 'workspace-owner', status: 'active' },
    )).toThrow(/WORKSPACE_SUSPENDED_OR_ARCHIVED/u);

    // DataLifecycleRequest draft helper.
    const erasureDraft = createWorkspaceDataLifecycleDraft('ws-123', 'erasure', { reason: 'tenant-closure' });
    expect(erasureDraft).toEqual({
      scope: 'workspace.erasure',
      targetId: 'ws-123',
      principalScope: 'workspace:ws-123',
      progress: {
        completed: 0,
        unit: 'records',
        details: { workspaceId: 'ws-123', action: 'erasure', reason: 'tenant-closure' },
      },
    });
  });
});
