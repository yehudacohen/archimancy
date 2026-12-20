import { expect, it } from 'vitest';
import { applicationCombinedFailure, registerApplicationRecoveryFailureDiagnostic } from '../src/application-failure-diagnostics.js';
import type { ApplicationProcessReadinessObservation } from '../src/application-process-readiness-observation.js';

it('retains closed probe fields through the actual registered primary failure summary', () => {
  const cause = new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
  const probe: ApplicationProcessReadinessObservation = Object.freeze({ checkIndex: 0, step: 'completed', outcome: 'deadline-after-probe',
    elapsedMs: 1001, deadlineAtUnixMs: 1100, deadlineRemainingMs: 0, httpStatus: 200,
    currentnessBeforeMs: 0, requestMs: 0, bodyRetirementMs: 0, currentnessAfterMs: 1001 });
  registerApplicationRecoveryFailureDiagnostic(cause, { phase: 'http-readiness', check: 'process-readiness', elapsedMs: 1001,
    resourceId: 'runtime:framework:neutral-authority', processReadiness: probe });
  expect(applicationCombinedFailure([cause], [], 'neutral failure')).toBe(cause);
  expect(cause).toMatchObject({ primaryFailure: { recovery: { phase: 'http-readiness', check: 'process-readiness', processReadiness: probe } } });
  registerApplicationRecoveryFailureDiagnostic(cause, { phase: 'providers', check: 'runtime-authority', elapsedMs: 2000 });
  applicationCombinedFailure([cause], [], 'later wrapper');
  expect(cause).toMatchObject({ primaryFailure: { recovery: { phase: 'http-readiness', processReadiness: probe } } });
});
