/** Raw typed-HTTP bytes, before webhook authentication or ordinary JSON policy.
 * Shares the maintained bounded-text reader's growth/cancellation shape, but
 * deliberately does not require UTF-8 or parse JSON before raw verification. */
export function applicationHttpBodyReaderSource(): string {
  return `async function readBody(request) {
  if (request.signal.aborted) throw new HttpFailure(400, 'invalid_request_body');
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  let captured = new Uint8Array(0);
  let size = 0;
  let complete = false;
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    try { void reader.cancel().catch(() => {}); } catch {}
  };
  // One pending read callback, rather than racing every chunk against one
  // permanently pending promise (which retains a reaction per chunk).
  let rejectRead;
  const abort = () => {
    if (rejectRead) rejectRead(new HttpFailure(400, 'invalid_request_body'));
    cancel();
  };
  request.signal.addEventListener('abort', abort, { once: true });
  try {
    if (request.signal.aborted) throw new HttpFailure(400, 'invalid_request_body');
    while (true) {
      const next = await new Promise((resolve, reject) => {
        rejectRead = reject;
        reader.read().then(resolve, reject);
      });
      rejectRead = undefined;
      if (request.signal.aborted) throw new HttpFailure(400, 'invalid_request_body');
      if (next.done) break;
      if (!(next.value instanceof Uint8Array)) throw new HttpFailure(400, 'invalid_request_body');
      // Byte budget only: transport deadlines and schema CPU remain caller-owned.
      if (next.value.byteLength > contract.maximumBodyBytes - size) {
        throw new HttpFailure(413, 'request_body_too_large');
      }
      if (next.value.byteLength === 0) continue;
      const required = size + next.value.byteLength;
      if (required > captured.byteLength) {
        const capacity = Math.min(contract.maximumBodyBytes, Math.max(required, captured.byteLength * 2, 1_024));
        const grown = new Uint8Array(capacity);
        grown.set(captured.subarray(0, size));
        captured = grown;
      }
      // Snapshot before another read can reuse producer-owned chunk storage.
      captured.set(next.value, size);
      size = required;
    }
    // Keep exact backing length as well as view length for raw signature users.
    const body = captured.slice(0, size);
    complete = true;
    return body;
  } finally {
    rejectRead = undefined;
    request.signal.removeEventListener('abort', abort);
    if (!complete) cancel();
    try { reader.releaseLock(); } catch {}
  }
}`;
}
