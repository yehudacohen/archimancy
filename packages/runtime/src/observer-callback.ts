/**
 * Runs runtime telemetry without allowing consumer code to replace an
 * integrity result. Public callback types use `void`, but JavaScript callers
 * may return a rejecting thenable.
 */
export function invokeRuntimeObserver<TArgs extends readonly unknown[]>(
  observer: ((...args: TArgs) => unknown) | undefined,
  ...args: TArgs
): void {
  try {
    const result = observer?.(...args);
    void Promise.resolve(result).catch(() => undefined);
  } catch {
    // Integrity telemetry is outside the signing and verification result.
  }
}
