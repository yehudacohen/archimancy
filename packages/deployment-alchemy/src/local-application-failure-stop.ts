/**
 * A Local application that fails after it started still stops like a clean stop when its own teardown completes:
 * processes are stopped, retain-policy stores are kept and the teardown proof (with restart evidence) is prepared.
 * The failure still escapes to the caller; this carrier only lets the owning authority record that proven stop,
 * so a later retained reopen can resume on the same stores instead of leaving them unreachable.
 *
 * The value rides on the thrown error under a registered symbol (not enumerable, so failure diagnostics never
 * serialize it) and is found again along the error's cause and aggregate members.
 */
const stopAfterFailure = Symbol.for('archimancy.localApplicationStopAfterFailure/v1');

/** Attach `stop` to `failure` (wrapping a non-Error value) and return the error to throw. */
export function withApplicationLocalStopAfterFailure(failure: unknown, stop: unknown): Error {
  const carrier = failure instanceof Error ? failure : new Error('Local application failed.', { cause: failure });
  Object.defineProperty(carrier, stopAfterFailure, { value: stop, enumerable: false, configurable: true, writable: false });
  return carrier;
}

/** The stop attached to `failure`, its cause chain or its aggregate members (bounded), if any. */
export function applicationLocalStopAfterFailure(failure: unknown): unknown {
  const pending: unknown[] = [failure];
  const seen = new Set<unknown>();
  while (pending.length && seen.size < 32) {
    const current = pending.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const own = Object.getOwnPropertyDescriptor(current, stopAfterFailure);
    if (own && 'value' in own && own.value !== undefined) return own.value;
    const cause = Object.getOwnPropertyDescriptor(current, 'cause');
    if (cause && 'value' in cause) pending.push(cause.value);
    const errors = Object.getOwnPropertyDescriptor(current, 'errors');
    if (errors && 'value' in errors && Array.isArray(errors.value)) pending.push(...errors.value.slice(0, 16));
  }
  return undefined;
}
