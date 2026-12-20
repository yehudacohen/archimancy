export type BoundedHttpRequestTextResult =
  | { readonly ok: true; readonly text: string; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly error: 'invalid_body' | 'request_too_large' };

/** @internal Transport byte budget, not application admission or a deadline. */
export function assertHttpRequestBodyBudget(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError('HTTP request maxBytes must be a positive safe integer.');
  }
}

/**
 * Read in-budget UTF-8 text without reserializing its wire meaning. Adapted from
 * the maintained gateway JSON reader; JSON/schema/authority remain caller-owned.
 * A source can already have allocated one chunk; transport deadlines remain
 * transport-owned. Best-effort cancellation never delays a known refusal.
 */
export async function readBoundedHttpRequestText(request: Request, maxBytes: number): Promise<BoundedHttpRequestTextResult> {
  assertHttpRequestBodyBudget(maxBytes);
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) {
    return { ok: false, error: 'request_too_large' };
  }
  if (!request.body || request.signal.aborted) return { ok: false, error: 'invalid_body' };
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try { reader = request.body.getReader(); } catch { return { ok: false, error: 'invalid_body' }; }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts: string[] = [];
  let captured = new Uint8Array(0);
  let bytes = 0;
  let abort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => {
      reject(new Error('HTTP request body aborted.'));
      void reader.cancel().catch(() => {});
    };
  });
  request.signal.addEventListener('abort', abort, { once: true });
  try {
    if (request.signal.aborted) abort();
    while (true) {
      const chunk = await Promise.race([reader.read(), aborted]);
      if (request.signal.aborted) return { ok: false, error: 'invalid_body' };
      if (chunk.done) break;
      if (!(chunk.value instanceof Uint8Array)) {
        void reader.cancel().catch(() => {});
        return { ok: false, error: 'invalid_body' };
      }
      if (chunk.value.byteLength > maxBytes - bytes) {
        void reader.cancel().catch(() => {});
        return { ok: false, error: 'request_too_large' };
      }
      if (chunk.value.byteLength === 0) continue;
      const required = bytes + chunk.value.byteLength;
      if (required > captured.byteLength) {
        const next = new Uint8Array(Math.min(maxBytes, Math.max(required, captured.byteLength * 2, 1_024)));
        next.set(captured.subarray(0, bytes)); captured = next;
      }
      // Snapshot producer-owned bytes before decoding; callers can reconstruct
      // a bounded authentication Request without teeing the incoming stream.
      captured.set(chunk.value, bytes);
      const snapshot = captured.subarray(bytes, required);
      bytes += chunk.value.byteLength;
      parts.push(decoder.decode(snapshot, { stream: true }));
    }
    parts.push(decoder.decode());
    return { ok: true, text: parts.join(''), bytes: captured.subarray(0, bytes) };
  } catch {
    void reader.cancel().catch(() => {});
    return { ok: false, error: 'invalid_body' };
  } finally {
    request.signal.removeEventListener('abort', abort);
    try { reader.releaseLock(); } catch { /* retain the known body result */ }
  }
}
