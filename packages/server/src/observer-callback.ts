/**
 * Runs a gateway observer without allowing consumer code to replace the
 * protocol result. JavaScript consumers may return a rejecting thenable even
 * when the public callback type is `void`.
 */
export function invokeApplicationObserver<TArgs extends readonly unknown[]>(
  observer: ((...args: TArgs) => unknown) | undefined,
  ...args: TArgs
): void {
  try {
    const result = observer?.(...args);
    void Promise.resolve(result).catch(() => undefined);
  } catch {
    // Consumer callback failures are outside the gateway protocol.
  }
}
