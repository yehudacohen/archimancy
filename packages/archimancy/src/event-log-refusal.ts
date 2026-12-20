const brand = Symbol.for('archimancy.event-log-refusal/v1');

/** Diagnostic codes of event-log refusals: `archimancy-eventlog-` and a lower-case kebab name. */
const refusalCodePattern = /^archimancy-eventlog-[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * The event log refused a publication for a reason that waiting will not
 * change: its binding is missing or invalid, the stream is not the one this
 * application needs, the workload is not authorized for the subject, or the
 * message itself breaks the log's limits. Only a configuration change or a
 * different message can succeed.
 *
 * An `ApplicationEventLogPublisher` rejects with this error exactly when its
 * provider's own error taxonomy says the refusal is permanent. Any other
 * rejection may be transient (the log is not ready yet, the connection was
 * reset), and callers that wait for a delivery keep waiting through it.
 */
export class ApplicationEventLogRefusalError extends Error {
  readonly retryable = false;
  readonly [brand] = true;

  constructor(readonly code: string, detail: string, options?: { readonly cause?: unknown }) {
    if (!refusalCodePattern.test(code)) throw new TypeError(`Invalid event-log refusal code ${JSON.stringify(code)}.`);
    super(`${code}: ${detail}`, options);
    this.name = 'ApplicationEventLogRefusalError';
  }
}

/** True for an {@link ApplicationEventLogRefusalError}, also across bundled copies of this module. */
export function isApplicationEventLogRefusal(error: unknown): error is ApplicationEventLogRefusalError {
  if (error instanceof ApplicationEventLogRefusalError) return true;
  if (!error || typeof error !== 'object') return false;
  try {
    return Reflect.get(error, brand) === true && typeof Reflect.get(error, 'code') === 'string';
  } catch {
    return false;
  }
}

/**
 * The durable record of a refusal: its diagnostic code and the event log's
 * own message, bounded. It carries no envelope content.
 */
export interface ApplicationEventLogRefusal {
  readonly code: string;
  readonly message: string;
}

/** The bounded, durable form of a refusal. */
export function applicationEventLogRefusal(error: ApplicationEventLogRefusalError): ApplicationEventLogRefusal {
  return { code: error.code, message: error.message.slice(0, 500) };
}

/** True for a durable refusal record read back from storage. */
export function isApplicationEventLogRefusalRecord(value: unknown): value is ApplicationEventLogRefusal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const code = Reflect.get(value, 'code');
  const message = Reflect.get(value, 'message');
  return typeof code === 'string' && refusalCodePattern.test(code) && typeof message === 'string';
}
