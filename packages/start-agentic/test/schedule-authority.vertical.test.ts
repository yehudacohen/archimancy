import type { ApplicationScheduleRecordedAuthority } from '@archimancy/archimancy';
import { revalidateAgenticWorkspaceScheduleAuthority } from '@archimancy/start-agentic/schedule-authority';
import { describe, expect, it } from 'vitest';

function recorded(trustedContext: Record<string, string>): ApplicationScheduleRecordedAuthority {
  return {
    apiVersion: 'archimancy.scheduleAuthority/v1alpha1',
    runAs: 'principal',
    principal: { id: 'principal:alice', identity: { id: 'identity:alice', kind: 'human', issuer: 'archimancy://test', subject: 'alice' } },
    trustedContext,
    trustedContextDigest: 'sha256:alice',
    authorityRevision: 'authority:test',
    catalogRevision: 'catalog:test',
    recordedBy: { principalId: 'principal:alice', kind: 'human' },
    recordedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('Agentic workspace schedule authority', () => {
  const lookups: Array<{ workspaceId: string; principalId: string }> = [];
  const lookup = (rows: Record<string, 'workspace-owner' | 'workspace-administrator' | 'workspace-member'>) =>
    async (input: { workspaceId: string; principalId: string }) => {
      lookups.push(input);
      const role = rows[`${input.workspaceId}/${input.principalId}`];
      return role ? { workspaceId: input.workspaceId, role } : undefined;
    };

  it('admits the recorded role in the recorded workspace with the principal current roles', async () => {
    await expect(revalidateAgenticWorkspaceScheduleAuthority(
      recorded({ workspaceId: 'ws-a', workspaceRole: 'workspace-member' }),
      lookup({ 'ws-a/principal:alice': 'workspace-member' }),
    )).resolves.toEqual({ state: 'current', roles: ['authenticated', 'workspace-member'] });
    expect(lookups.at(-1)).toEqual({ workspaceId: 'ws-a', principalId: 'principal:alice' });
  });

  it('revokes a removed member, a changed role and a schedule without a workspace', async () => {
    await expect(revalidateAgenticWorkspaceScheduleAuthority(
      recorded({ workspaceId: 'ws-a', workspaceRole: 'workspace-member' }), lookup({}),
    )).resolves.toMatchObject({ state: 'revoked', reason: expect.stringContaining('no longer belongs') });
    await expect(revalidateAgenticWorkspaceScheduleAuthority(
      recorded({ workspaceId: 'ws-a', workspaceRole: 'workspace-owner' }),
      lookup({ 'ws-a/principal:alice': 'workspace-member' }),
    )).resolves.toMatchObject({ state: 'revoked', reason: expect.stringContaining('role changed') });
    const before = lookups.length;
    await expect(revalidateAgenticWorkspaceScheduleAuthority(
      recorded({ principalScope: 'principal:alice' }), lookup({}),
    )).resolves.toMatchObject({ state: 'revoked', reason: expect.stringContaining('without an admitted workspace') });
    expect(lookups).toHaveLength(before);
  });
});
