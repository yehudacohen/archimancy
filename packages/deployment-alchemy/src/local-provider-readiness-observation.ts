import { performance } from 'node:perf_hooks';
import { fixedBackingObservationUnavailable, fixedBackingReadinessObservationDeadlineMs } from './local-fixed-capacity-command.js';
/** @internal Fixed source-owned probe facts; no credential, URL, payload or provider message. */
export type LocalProviderProbeOutcome = 'not-ready' | 'not-found' | 'access-denied' | 'connection-unavailable'
  | 'timed-out' | 'probe-unavailable' | 'late-success';
export type LocalProviderReadinessFamily = 'object-storage' | 'event-log' | 'workflow-engine' | 'actor-runtime' | 'postgres';
export interface LocalProviderProbeObservation {
  /** `backing-mount`: the provider's mounted fixed-capacity backing, read before the provider itself. */
  readonly check: 'bucket-head' | 'stream-read' | 'authenticated-engine' | 'restricted-role' | 'backing-mount';
  readonly outcome: LocalProviderProbeOutcome;
  readonly elapsedMs: number;
  readonly deadlineMs: number;
  readonly httpStatus?: number;
  readonly sqlState?: string;
}
export interface LocalRunningProviderReadinessObservation extends LocalProviderProbeObservation {
  readonly family: LocalProviderReadinessFamily;
  readonly memberDigest: string;
  readonly physicalState: 'running' | 'unobserved';
}
const probes = new WeakMap<object, LocalProviderProbeObservation>();
/** @internal First observation wins for an exception; not a portable authority proof. */
export function registerLocalProviderProbeObservation(cause: unknown, observation: LocalProviderProbeObservation): void {
  if (cause instanceof Error && !probes.has(cause)) probes.set(cause, Object.freeze({ ...observation }));
}
export function localProviderProbeObservation(cause: unknown): LocalProviderProbeObservation | undefined {
  return cause instanceof Error ? probes.get(cause) : undefined;
}

/** @internal Inspect only bounded own transport codes, never driver messages. */
export function localProviderTransportOutcome(cause: unknown): LocalProviderProbeOutcome {
  for (let depth = 0; cause && typeof cause === 'object' && depth < 4; depth++) {
    try {
      const code: unknown = Object.getOwnPropertyDescriptor(cause, 'code')?.value;
      if (typeof code === 'string' && ['ETIMEDOUT', 'CONNECT_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) return 'timed-out';
      if (typeof code === 'string' && ['ECONNRESET', 'ECONNREFUSED', 'ConnectionRefused', 'ECONNABORTED', 'EPIPE', 'CONNECTION_CLOSED', 'CONNECTION_ENDED', 'UND_ERR_SOCKET'].includes(code)) return 'connection-unavailable';
      cause = Object.getOwnPropertyDescriptor(cause, 'cause')?.value;
    } catch { return 'probe-unavailable'; }
  }
  return 'probe-unavailable';
}

/** @internal Read a provider's mounted backing for readiness. When the host's
 * disk tools give no answer the provider is unobserved, reported as its own
 * physical-observation code with a `backing-mount` probe fact (the passive
 * monitor then withholds Ready without ending or repairing the application).
 * A proven custody change or authority loss is rethrown unchanged. */
export async function observeLocalProviderBackingMount(assertBackingMounted: () => Promise<void>, physicalCode: string): Promise<void> {
  const began = performance.now();
  try { await assertBackingMounted(); }
  catch (cause) {
    const outcome = fixedBackingObservationUnavailable(cause);
    if (outcome === undefined) throw cause;
    const unavailable = new Error(physicalCode);
    registerLocalProviderProbeObservation(unavailable, { check: 'backing-mount', outcome,
      elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - began))),
      deadlineMs: fixedBackingReadinessObservationDeadlineMs });
    throw unavailable;
  }
}
