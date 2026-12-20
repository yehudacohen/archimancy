import { module } from '@archimancy/archimancy';
import { type } from 'arktype';
import { application } from './app';
import { database } from './providers';
import { DashboardInput, DashboardOutput, loadDashboard } from './queries';
import { Invitation, Membership, Workspace } from './schema';

const workspaces = module('neutral-workspaces', { schema: { Workspace, Membership, Invitation } }, currentApplication => {
  const Dashboard = Workspace.view({
    input: DashboardInput,
    output: DashboardOutput,
    database,
    reads: [Membership, Invitation],
    authorize: ({ principal }) => principal.id.length > 0,
    budgets: { timeoutMs: 2_000, maxRows: 500, maxResultBytes: 256_000 },
  }, loadDashboard);
  const Sibling = Workspace.view({
    input: type({ id: 'string' }),
    output: type({ marker: 'string' }),
    database,
    authorize: ({ principal }) => principal.id.length > 0,
  }, async function readSibling(input) {
    return { marker: `sibling:${input.id}` };
  });
  currentApplication.role('authenticated').can(Dashboard, Sibling);
  currentApplication.role('workspace-owner').can(Dashboard);
  currentApplication.role('workspace-administrator').can(Dashboard);
  currentApplication.role('workspace-member').can(Dashboard);
  return { Workspace, Membership, Invitation, Dashboard, Sibling };
});
export const Workspaces = application.include(workspaces);
export const { Dashboard, Sibling } = Workspaces;
