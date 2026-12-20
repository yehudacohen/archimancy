/** Source-owned numeric/closed readiness observations. No URL, header, token,
 * response body, exception message or execution grant crosses this seam. */
export interface ApplicationProcessReadinessObservation {
  readonly checkIndex: number;
  readonly step: 'currentness-before' | 'request' | 'body-retirement' | 'currentness-after' | 'completed';
  readonly outcome: 'pending' | 'ready' | 'deadline-before-probe' | 'deadline-after-probe' | 'http-not-ready' | 'transport-unavailable';
  readonly elapsedMs: number;
  readonly deadlineAtUnixMs: number;
  readonly deadlineRemainingMs: number;
  readonly currentnessBeforeMs?: number;
  readonly requestMs?: number;
  readonly bodyRetirementMs?: number;
  readonly currentnessAfterMs?: number;
  readonly httpStatus?: number;
  readonly probeSignalAborted?: boolean;
}
