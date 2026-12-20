/** Closed passive exact-error observation; no exception traversal or authority. */
export { applicationFailureObservation, type ApplicationFailureObservation, type ApplicationFailureStartupPhase } from './application-failure-diagnostics.js';
/** @internal Version-matched native API failure composition; no resource/credential authority. */
export { applicationReaggregateFailure, applicationFreshHostPortFailure, applicationFreshManagedPortFailure, type ApplicationFreshManagedPortFailureObservation, type ApplicationFailureDiagnostic } from './application-failure-diagnostics.js';
