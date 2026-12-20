import type {
  ApplicationScheduleAuthorityRevalidation,
  ApplicationScheduleRecordedAuthority,
} from '@archimancy/archimancy/schedule';
import {
  type AgenticWorkspaceAccessLookup,
  lookupAgenticWorkspaceAccess,
} from './workspace-access.js';

/**
 * Revalidator for per-principal schedules of Agentic apps:
 * `schedule({ ..., authority: { runAs: 'principal', revalidate: agenticWorkspaceScheduleAuthority } }, ...)`.
 *
 * It reads the same workspace rows interactive admission reads. The occurrence
 * runs only while the recorded principal still holds the recorded role in the
 * recorded active workspace; otherwise the instance pauses. A schedule
 * configured without a selected workspace is refused (no personal fallback).
 */
export function agenticWorkspaceScheduleAuthority(
  recorded: ApplicationScheduleRecordedAuthority,
): Promise<ApplicationScheduleAuthorityRevalidation> {
  return revalidateAgenticWorkspaceScheduleAuthority(recorded, lookupAgenticWorkspaceAccess);
}

/** Deterministic seam; production uses {@link agenticWorkspaceScheduleAuthority}. */
export async function revalidateAgenticWorkspaceScheduleAuthority(
  recorded: ApplicationScheduleRecordedAuthority,
  lookup: AgenticWorkspaceAccessLookup,
): Promise<ApplicationScheduleAuthorityRevalidation> {
  const workspaceId = recorded.trustedContext.workspaceId;
  const role = recorded.trustedContext.workspaceRole;
  if (typeof workspaceId !== 'string' || !workspaceId || typeof role !== 'string' || !role) {
    return { state: 'revoked', reason: 'the schedule was configured without an admitted workspace.' };
  }
  const access = await lookup({ workspaceId, principalId: recorded.principal.id });
  if (!access || access.workspaceId !== workspaceId) {
    return { state: 'revoked', reason: 'the principal no longer belongs to the workspace, or the workspace is inactive.' };
  }
  if (access.role !== role) {
    return { state: 'revoked', reason: `the principal's workspace role changed from ${role} to ${access.role}.` };
  }
  return { state: 'current', roles: ['authenticated', access.role] };
}
