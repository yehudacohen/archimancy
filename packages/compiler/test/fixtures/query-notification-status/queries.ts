import type { ApplicationModelViewContext } from '@archimancy/archimancy';
import { type } from 'arktype';
import { and, eq, or } from 'drizzle-orm';
import { Notifications } from './modules';
import { database } from './providers';
import { Invitation, Membership, Workspace } from './schema';

export const DashboardInput = type({ workspaceId: 'string' });
export const DashboardOutput = type({
  invitations: type({
    state: "'pending' | 'queued' | 'delivering' | 'delivered' | 'failed' | 'unknown'",
    attempts: 'number',
    provider: 'string | null',
  }).array(),
}).or('null');

export async function loadDashboard(
  input: typeof DashboardInput.infer,
  context: ApplicationModelViewContext,
) {
  const client = context.database(database);
  const [workspace] = await client.select({
    id: Workspace.id,
    owner: Workspace.owner,
    role: Membership.role,
  })
    .from(Workspace)
    .leftJoin(Membership, and(eq(Membership.workspace, Workspace.id),
      eq(Membership.principal, context.principal.id)))
    .where(and(eq(Workspace.id, input.workspaceId),
      or(eq(Workspace.owner, context.principal.id), eq(Membership.principal, context.principal.id))))
    .limit(1);
  if (!workspace) return null;

  const invitations = workspace.owner === context.principal.id || workspace.role === 'administrator'
    ? await client.select({ id: Invitation.id }).from(Invitation)
      .where(eq(Invitation.workspace, workspace.id)).limit(250)
    : [];
  const ids = invitations.map(invitation => `neutral-invitation:${invitation.id}`);
  const results = ids.length > 0
    ? await Promise.all(ids.map(id => Notifications.status(id)))
    : [];
  const statusById = new Map(results.flatMap(status => status ? [[status.id, status] as const] : []));
  return {
    invitations: ids.map(id => {
      const status = statusById.get(id);
      return { state: status?.state ?? 'pending', attempts: status?.attempts ?? 0,
        provider: status?.provider ?? null };
    }),
  };
}
