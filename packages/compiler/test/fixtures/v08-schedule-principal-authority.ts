import { app, type ApplicationScheduleRecordedAuthority, schedule, type } from '@archimancy/archimancy';
import { agenticWorkspaceScheduleAuthority } from '@archimancy/start-agentic/schedule-authority';

const application = app('schedule-principal-authority', {
  namespace: 'schedule-principal-authority',
});

export const ValueHistorySchedule = schedule(
  {
    id: 'portfolio.value-history-schedule.v1',
    input: type({ portfolioId: 'string' }),
    authority: {
      runAs: 'principal',
      revalidate: async (recorded: ApplicationScheduleRecordedAuthority) =>
        recorded.principal.id === 'principal:alice' && recorded.trustedContext.workspaceRole === 'workspace-member'
          ? { state: 'current' as const, roles: ['authenticated'] }
          : { state: 'revoked' as const, reason: 'membership changed' },
    },
  },
  async (input, context) => ({ portfolioId: input.portfolioId, principalId: context.authority?.principalId }),
);

/** The Agentic workspace revalidator, as an app would select it. */
export const WorkspaceValueHistorySchedule = schedule(
  {
    id: 'portfolio.workspace-value-history.v1',
    input: type({ portfolioId: 'string' }),
    authority: { runAs: 'principal', revalidate: recorded => agenticWorkspaceScheduleAuthority(recorded) },
  },
  async (input, context) => ({ portfolioId: input.portfolioId, principalId: context.authority?.principalId }),
);

export const MaintenanceSchedule = schedule(
  { id: 'portfolio.maintenance.v1', every: '1h' },
  async context => ({ occurrenceId: context.occurrenceId }),
);

export const schedulePrincipalAuthority = application.composition;
