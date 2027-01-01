import {
  type ApplicationCapabilityReadiness,
  ApplicationCapabilityUnavailableError,
  type ApplicationEngineCapability,
  isApplicationCapabilityUnavailableError,
} from '@archimancy/archimancy/actor-runtime';
import { isTransientRivetCapacityError, rivetRetryAfterHintMs } from './transient-capacity.js';

/**
 * A workload's attachment to the Rivet engine for one capability. The engine
 * is one dependency among several: a workload whose engine is unreachable or
 * starved keeps serving what does not need it, keeps attaching in the
 * background with capped, jittered backoff, and refuses only the calls that
 * need the engine, with a typed retryable {@link ApplicationCapabilityUnavailableError}.
 */
export interface RivetEngineAttachment<T> {
  readonly capability: ApplicationEngineCapability;
  readiness(): ApplicationCapabilityReadiness;
  /**
   * The attached value. While attaching, waits up to `waitMs` (default: the
   * attachment's admission wait) and then refuses with a retryable unavailability.
   */
  require(waitMs?: number): Promise<T>;
  /** Stops attaching and releases what was attached. */
  close(): Promise<void>;
}

export interface RivetEngineAttachmentOptions<T> {
  readonly capability: ApplicationEngineCapability;
  /** One attachment attempt. It releases whatever it acquired before it throws. */
  readonly attach: () => Promise<T>;
  readonly release: (value: T) => Promise<void>;
  /** How long a call waits for a pending attachment before it is refused. Defaults to 5 seconds. */
  readonly admissionWaitMs?: number;
  readonly initialDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly random?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Observes each failed attempt; defaults to one bounded JSON log line per attempt. */
  readonly onRetry?: (event: { readonly capability: ApplicationEngineCapability; readonly attempt: number; readonly delayMs: number; readonly failure: string }) => void;
}

const defaultAdmissionWaitMs = 5_000;
const defaultInitialDelayMs = 250;
const defaultMaxDelayMs = 30_000;

/** Starts attaching at once, in the background; the returned attachment never rejects on its own. */
export function attachRivetEngine<T>(options: RivetEngineAttachmentOptions<T>): RivetEngineAttachment<T> {
  const capability = options.capability;
  const admissionWaitMs = options.admissionWaitMs ?? defaultAdmissionWaitMs;
  const initialDelayMs = Math.max(1, options.initialDelayMs ?? defaultInitialDelayMs);
  const maxDelayMs = Math.max(initialDelayMs, options.maxDelayMs ?? defaultMaxDelayMs);
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? abortableSleep;
  const onRetry = options.onRetry ?? ((event) => {
    console.warn(JSON.stringify({ event: 'archimancy-engine-attach-retry', ...event }));
  });
  const stop = new AbortController();
  let state: ApplicationCapabilityReadiness['state'] = 'attaching';
  let attempts = 0;
  let since = new Date().toISOString();
  let lastFailure: string | undefined;
  let attached: { readonly value: T } | undefined;
  const waiters = new Set<() => void>();
  const wake = () => { for (const waiter of [...waiters]) waiter(); };
  const current = () => attached;

  const loop = (async () => {
    for (let attempt = 1; !stop.signal.aborted; attempt += 1) {
      attempts = attempt;
      try {
        const value = await options.attach();
        if (stop.signal.aborted) {
          await options.release(value).catch(() => undefined);
          return;
        }
        attached = { value };
        state = 'ready';
        since = new Date().toISOString();
        lastFailure = undefined;
        wake();
        return;
      } catch (cause) {
        if (stop.signal.aborted) return;
        lastFailure = rivetEngineFailureClass(cause);
        const exponential = Math.min(maxDelayMs, initialDelayMs * 2 ** Math.min(attempt - 1, 20));
        const sample = random();
        const jittered = Math.round(exponential / 2 + (Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5) * exponential / 2);
        const delayMs = Math.min(maxDelayMs, Math.max(jittered, rivetRetryAfterHintMs(cause) ?? 0));
        try { onRetry({ capability, attempt, delayMs, failure: lastFailure }); } catch { /* Observation never stops attachment. */ }
        await sleep(delayMs, stop.signal);
      }
    }
  })();
  // The loop handles its own failures; nothing it does may become an unhandled rejection.
  loop.catch(() => undefined);

  return {
    capability,
    readiness() {
      return { capability, state, attempts, since, ...(lastFailure ? { lastFailure } : {}) };
    },
    async require(waitMs = admissionWaitMs) {
      if (attached) return attached.value;
      if (state === 'closed') throw new ApplicationCapabilityUnavailableError(capability);
      if (waitMs > 0) {
        await new Promise<void>((resolve) => {
          const done = () => { clearTimeout(timer); waiters.delete(done); resolve(); };
          const timer = setTimeout(done, waitMs);
          timer.unref?.();
          waiters.add(done);
        });
      }
      // The wait may have ended because the background attempt succeeded.
      const settled = current();
      if (settled) return settled.value;
      throw new ApplicationCapabilityUnavailableError(capability, Math.max(1, Math.ceil(Math.min(maxDelayMs, initialDelayMs * 2 ** Math.min(attempts, 20)) / 1_000)));
    },
    async close() {
      if (state === 'closed') return;
      state = 'closed';
      stop.abort();
      wake();
      await loop;
      const held = attached;
      attached = undefined;
      if (held) await options.release(held.value);
    },
  };
}

/**
 * True when a call failed because the engine could not take it: a capacity or
 * availability refusal, a guard that timed out waiting for the actor's host,
 * or a transport failure reaching the engine. Business and validation errors
 * are not engine unavailability and keep their own meaning.
 */
export function isRivetEngineUnavailableError(cause: unknown): boolean {
  if (isApplicationCapabilityUnavailableError(cause)) return true;
  if (isTransientRivetCapacityError(cause)) return true;
  return rivetEngineFailureClass(cause) !== 'other';
}

/**
 * Rethrows an engine-unavailable failure as the capability's typed retryable
 * unavailability; every other failure is rethrown unchanged.
 */
export function rivetCapabilityFailure(capability: ApplicationEngineCapability, cause: unknown): never {
  if (isApplicationCapabilityUnavailableError(cause)) throw cause;
  if (isRivetEngineUnavailableError(cause)) {
    const hint = rivetRetryAfterHintMs(cause);
    throw new ApplicationCapabilityUnavailableError(capability, hint === undefined ? 1 : Math.max(1, Math.ceil(hint / 1_000)), { cause });
  }
  throw cause;
}

const transportCodes = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CLOSED',
]);
/** Engine guard and registration codes that mean "no host or engine could take this yet". */
const engineCodes = new Set(['request_timeout', 'actor_ready_timeout', 'service_unavailable', 'no_responders', 'connect_unavailable']);

/** A bounded class of an attachment or call failure, for readiness and logs; never a message or URL. */
export function rivetEngineFailureClass(cause: unknown): 'transport' | 'engine-refused' | 'registration-timeout' | 'other' {
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (typeof current !== 'object') return 'other';
    try {
      const code = Reflect.get(current, 'code');
      const group = Reflect.get(current, 'group');
      if (typeof code === 'string' && transportCodes.has(code)) return 'transport';
      if (typeof code === 'string' && engineCodes.has(code) && (group === undefined || group === 'guard' || group === 'actor' || group === 'envoy')) return 'engine-refused';
      const message = Reflect.get(current, 'message');
      if (typeof message === 'string' && /(?:RivetKit registry did not register with the Engine|serverful envoy startup timed out|failed to fetch metadata)/iu.test(message)) return 'registration-timeout';
      if (isTransientRivetCapacityError(current)) return 'engine-refused';
      current = Reflect.get(current, 'cause');
    } catch {
      return 'other';
    }
  }
  return 'other';
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
