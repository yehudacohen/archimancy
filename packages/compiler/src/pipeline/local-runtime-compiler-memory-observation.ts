import { isProxy } from 'node:util/types';
/** Closed, value-free observation failures. Never raw ps output/error text. */
export const compilerMemoryObservationChecks = ['probe-platform', 'probe-timeout', 'probe-age-bound', 'probe-buffer', 'probe-spawn', 'probe-exit', 'probe-signal',
  'probe-output-type', 'probe-output-bytes', 'probe-empty', 'probe-row-count', 'probe-row-format', 'probe-row-integer', 'probe-duplicate-pid',
  'probe-rss-overflow', 'probe-own-row-missing', 'watchdog-message-invalid', 'watchdog-active-build-bound', 'watchdog-sample-unexpected'] as const;
export type LocalRuntimeCompilerMemoryObservationCheck = typeof compilerMemoryObservationChecks[number];
/** How long the compiler may run without a group memory sample before it is
 * retired. A loaded host delays the scoped `ps` probe by seconds; that is not a
 * memory refusal. Every sample that does arrive is still checked against the
 * group cap, so the blind window bounds only how late an excess is seen. */
export const compilerMemoryObservationGapPolicy = Object.freeze({ maximumConsecutiveUnavailableSamples: 60, maximumUnavailableMs: 15_000, maximumProbeAgeMs: 15_000 });
export interface LocalRuntimeCompilerMemoryObservationFailure {
  readonly check: LocalRuntimeCompilerMemoryObservationCheck;
  readonly firstCheck: LocalRuntimeCompilerMemoryObservationCheck;
  readonly consecutiveUnavailableSamples: number;
  readonly unavailableForMs: number;
  readonly completedSamples: number;
  readonly activeBuildCount: number;
}
export function isCompilerMemoryObservationCheck(value: unknown): value is LocalRuntimeCompilerMemoryObservationCheck {
  return typeof value === 'string' && compilerMemoryObservationChecks.some(check => check === value);
}
export class LocalRuntimeCompilerMemoryObservationError extends Error {
  constructor(readonly check: LocalRuntimeCompilerMemoryObservationCheck) { super('LOCAL_RUNTIME_COMPILER_WATCHDOG_INVALID'); }
}
export function classifyCompilerMemoryProbeFailure(cause: unknown): LocalRuntimeCompilerMemoryObservationCheck {
  if (!cause || typeof cause !== 'object' || isProxy(cause)) return 'probe-spawn';
  if (cause instanceof LocalRuntimeCompilerMemoryObservationError) {
    const check = Object.getOwnPropertyDescriptor(cause, 'check')?.value;
    return isCompilerMemoryObservationCheck(check) ? check : 'probe-spawn';
  }
  const code = Object.getOwnPropertyDescriptor(cause, 'code')?.value;
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'probe-buffer';
  if (Object.getOwnPropertyDescriptor(cause, 'killed')?.value === true) return 'probe-timeout';
  if (typeof Object.getOwnPropertyDescriptor(cause, 'signal')?.value === 'string') return 'probe-signal';
  return typeof code === 'number' ? 'probe-exit' : 'probe-spawn';
}
export interface CompilerMemoryObservationGap {
  readonly firstAt: number; readonly firstCheck: LocalRuntimeCompilerMemoryObservationCheck;
  readonly check: LocalRuntimeCompilerMemoryObservationCheck; readonly count: number;
}
export function noteCompilerMemoryObservationUnavailable(prior: CompilerMemoryObservationGap | undefined,
  check: LocalRuntimeCompilerMemoryObservationCheck, now: number): CompilerMemoryObservationGap {
  return Object.freeze({ firstAt: prior?.firstAt ?? now, firstCheck: prior?.firstCheck ?? check, check, count: (prior?.count ?? 0) + 1 });
}
export function compilerMemoryObservationGapExpired(gap: CompilerMemoryObservationGap, now: number): boolean {
  return gap.count >= compilerMemoryObservationGapPolicy.maximumConsecutiveUnavailableSamples || now - gap.firstAt >= compilerMemoryObservationGapPolicy.maximumUnavailableMs;
}
