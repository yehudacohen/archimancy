import { assertActiveWorkspaceMembership, workspacePrincipalScopeFor } from '@archimancy/workspaces';
import { expect, it } from 'vitest';

it('lets an active member in and keeps a viewer out of administration', () => {
  const context = { workspaceId: 'acme', workspaceState: 'active' as const, principalId: 'agent-1',
    trustedPrincipalScope: workspacePrincipalScopeFor('acme') };
  const membership = { workspaceId: 'acme', principalId: 'agent-1', role: 'workspace-viewer' as const, status: 'active' as const };

  expect(assertActiveWorkspaceMembership(context, membership).role).toBe('workspace-viewer');
  expect(() => assertActiveWorkspaceMembership(context, membership, { minimumRole: 'workspace-administrator' }))
    .toThrow(/WORKSPACE_ROLE_INSUFFICIENT/u);
  expect(() => assertActiveWorkspaceMembership({ ...context, trustedPrincipalScope: 'workspace:globex' }, membership))
    .toThrow(/WORKSPACE_SCOPE_MISMATCH/u);
});
