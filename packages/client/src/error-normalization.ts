/** Converts arbitrary transport failures into safe public client errors. */
export function normalizeApplicationClientStreamError(value: unknown): Error {
  try {
    if (value instanceof Error) return value;
  } catch {
    // Hostile or revoked proxies must not escape the public stream boundary.
  }
  return new Error('Application client stream operation failed.', { cause: value });
}

/**
 * Runs a consumer observer without allowing its failure to corrupt the
 * transport lifecycle. Public callbacks are typed as void, but JavaScript
 * consumers can still return thenables; attach a rejection handler before
 * releasing the result so neither form can become an unhandled rejection.
 */
export function invokeApplicationClientObserver<TObserver extends (...args: never[]) => unknown>(
  observer: TObserver,
  ...args: Parameters<TObserver>
): void {
  try {
    const result = observer(...args);
    void Promise.resolve(result).catch(() => undefined);
  } catch {
    // Consumer callback failures never replace the originating lifecycle
    // result or bypass the boundary's cleanup path.
  }
}
