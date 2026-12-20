import { performance } from 'node:perf_hooks';
import { probeApplicationLocalFixedCapacityHost } from './local-fixed-capacity-host-probe.js';

export interface ApplicationLocalFixedCapacityHostPreflightObservation {
  readonly state: 'running' | 'ready' | 'failed';
  readonly elapsedMs: number;
}

/** Host-owned lifetime only; no caller-selected probe or physical application binding. */
export function createApplicationLocalFixedCapacityHostPreflight(privateRoot: string) {
  const controller = new AbortController();
  let pending: Promise<unknown> | undefined;
  let closing: Promise<void> | undefined;
  let closed = false;
  let began: number | undefined;
  let observed: ApplicationLocalFixedCapacityHostPreflightObservation | undefined;
  return Object.freeze({
    async check(): Promise<void> {
      if (closed) throw new Error('LOCAL_FIXED_BACKING_HOST_PROBE_CLOSED');
      if (!pending) {
        began = performance.now();
        pending = probeApplicationLocalFixedCapacityHost(privateRoot, controller.signal).then(result => {
          observed = Object.freeze({ state: 'ready', elapsedMs: result.elapsedMs });
        }, cause => {
          observed = Object.freeze({ state: 'failed', elapsedMs: Math.max(0, Math.round(performance.now() - (began ?? performance.now()))) });
          throw cause;
        });
      }
      await pending;
      if (closed) throw new Error('LOCAL_FIXED_BACKING_HOST_PROBE_CLOSED');
    },
    observation(): ApplicationLocalFixedCapacityHostPreflightObservation | undefined {
      if (observed) return observed;
      return began === undefined ? undefined : Object.freeze({ state: 'running', elapsedMs: Math.max(0, Math.round(performance.now() - began)) });
    },
    close(): Promise<void> {
      closed = true; controller.abort();
      // Abort requests setup cancellation, never retirement completion. Join
      // the same promise, including exact cleanup, and retain its rejection.
      closing ??= (async () => { await pending; })();
      return closing;
    },
  });
}
