import { expect, it } from 'vitest';
import { classifyCompilerMemoryProbeFailure, compilerMemoryObservationGapExpired, compilerMemoryObservationGapPolicy, noteCompilerMemoryObservationUnavailable,
  LocalRuntimeCompilerMemoryObservationError } from '../src/pipeline/local-runtime-compiler-memory-observation.js';
it('classifies execution failures without copying values/messages or reading getters', () => {
  for (const [cause, check] of [[{ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: true }, 'probe-buffer'], [{ killed: true }, 'probe-timeout'],
    [{ code: 1 }, 'probe-exit'], [{ signal: 'SIGKILL' }, 'probe-signal'], [{ code: 'EACCES' }, 'probe-spawn']]) expect(classifyCompilerMemoryProbeFailure(cause)).toBe(check);
  expect(classifyCompilerMemoryProbeFailure(new LocalRuntimeCompilerMemoryObservationError('probe-own-row-missing'))).toBe('probe-own-row-missing');
  let reads = 0; expect(classifyCompilerMemoryProbeFailure(Object.defineProperty({}, 'code', { get() { reads++; return 'PRIVATE'; } }))).toBe('probe-spawn'); expect(reads).toBe(0);
});
it('expires the unavailable window by both consecutive count and monotonic elapsed time', () => {
  const { maximumUnavailableMs, maximumConsecutiveUnavailableSamples } = compilerMemoryObservationGapPolicy;
  const first = noteCompilerMemoryObservationUnavailable(undefined, 'probe-timeout', 0);
  expect(compilerMemoryObservationGapExpired(first, maximumUnavailableMs - 1)).toBe(false); expect(compilerMemoryObservationGapExpired(first, maximumUnavailableMs)).toBe(true);
  let gap = noteCompilerMemoryObservationUnavailable(first, 'probe-empty', 250);
  expect(gap.firstCheck).toBe('probe-timeout'); expect(compilerMemoryObservationGapExpired(gap, 500)).toBe(false);
  while (gap.count < maximumConsecutiveUnavailableSamples) gap = noteCompilerMemoryObservationUnavailable(gap, 'probe-spawn', 500);
  expect(compilerMemoryObservationGapExpired(gap, 500)).toBe(true);
});

it('tolerates a loaded host delaying the probe for seconds, not only for a few samples', () => {
  // Three late probes (750 ms) once retired a healthy compile under load; a loaded host is not a memory refusal.
  expect(compilerMemoryObservationGapPolicy.maximumUnavailableMs).toBeGreaterThanOrEqual(10_000);
  expect(compilerMemoryObservationGapPolicy.maximumProbeAgeMs).toBeGreaterThanOrEqual(10_000);
  let gap = noteCompilerMemoryObservationUnavailable(undefined, 'probe-timeout', 0);
  for (let at = 250; at < 5_000; at += 250) gap = noteCompilerMemoryObservationUnavailable(gap, 'probe-timeout', at);
  expect(compilerMemoryObservationGapExpired(gap, 5_000)).toBe(false);
});
