/**
 * The engine-backed capabilities a workload can serve without: actors,
 * workflows, schedules and the event log. A workload keeps serving everything
 * else while one of them is attaching or its engine is unreachable.
 */
export type ApplicationEngineCapability = 'actors' | 'workflows' | 'schedules' | 'events';

const brand = Symbol.for('archimancy.capability-unavailable/v1');

/**
 * The capability's engine cannot take this call right now: the workload has
 * not attached to it yet, or the engine refused or did not answer. Nothing was
 * admitted under a new identity, so the caller retries the same call with the
 * same idempotency key after `retryAfterSeconds`. It is never a reason for the
 * process to exit, and it is not a business rejection.
 */
export class ApplicationCapabilityUnavailableError extends Error {
  readonly code = 'ARCHIMANCY_CAPABILITY_UNAVAILABLE';
  readonly retryable = true;
  readonly status = 503;
  readonly [brand] = true;

  constructor(
    readonly capability: ApplicationEngineCapability,
    readonly retryAfterSeconds = 1,
    options?: { readonly cause?: unknown },
  ) {
    super(`ARCHIMANCY_CAPABILITY_UNAVAILABLE: the ${capability} engine is not available to this workload yet; retry with the same idempotency key.`, options);
    this.name = 'ApplicationCapabilityUnavailableError';
  }
}

/** True for an {@link ApplicationCapabilityUnavailableError}, also across bundled copies of this module. */
export function isApplicationCapabilityUnavailableError(error: unknown): error is ApplicationCapabilityUnavailableError {
  if (error instanceof ApplicationCapabilityUnavailableError) return true;
  if (!error || typeof error !== 'object') return false;
  try {
    return Reflect.get(error, brand) === true;
  } catch {
    return false;
  }
}

/** How one engine-backed capability of this workload stands right now. */
export interface ApplicationCapabilityReadiness {
  readonly capability: ApplicationEngineCapability;
  /** `attaching` while the workload has not joined the engine yet (it keeps trying in the background). */
  readonly state: 'ready' | 'attaching' | 'closed';
  readonly attempts: number;
  readonly since: string;
  /** Bounded failure class of the latest attachment attempt, never a message or URL. */
  readonly lastFailure?: string;
}
