/** @internal Only for the caller's own ephemeral readiness/bootstrap pool. */
export function applicationLocalSqlRetirement(
  pool: { end(options: { timeout: number }): Promise<unknown> },
  timeoutSeconds: number,
  authorityLost?: AbortSignal,
): { close(): Promise<unknown> } {
  let closing: Promise<unknown> | undefined;
  const retire = (timeout: number) => {
    closing ??= Promise.resolve().then(() => pool.end({ timeout })).finally(() => {
      authorityLost?.removeEventListener('abort', abort);
    });
    return closing;
  };
  const abort = () => {
    // Interrupt only this owned pool, never another backend. The caller must
    // still await its query/transaction and close(); no Promise.race receipt.
    void retire(0).catch(() => {});
  };
  authorityLost?.addEventListener('abort', abort, { once: true });
  if (authorityLost?.aborted) abort();
  return Object.freeze({ close: () => retire(timeoutSeconds) });
}
