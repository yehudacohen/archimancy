/**
 * Runs an application-owned observer without allowing consumer code to
 * replace the framework lifecycle result. The public callback types use
 * `void`, but JavaScript consumers may return a rejecting thenable.
 */
export function invokeApplicationObserver<TArgs extends readonly unknown[]>(
  observer: ((...args: TArgs) => unknown) | undefined,
  ...args: TArgs
): void {
  try {
    const result = observer?.(...args);
    void Promise.resolve(result).catch(() => undefined);
  } catch {
    // Consumer callback failures are outside the application lifecycle.
  }
}
