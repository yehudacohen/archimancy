import { expect, it } from 'vitest';
import { assertHttpRequestBodyBudget, readBoundedHttpRequestText } from '../src/http-body.js';

function streamed(body: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const init = { method: 'POST', body, duplex: 'half', ...(signal ? { signal } : {}) };
  return new Request('https://neutral.test/body', init);
}

it.each([0, -1, 0.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('refuses invalid byte budget %s', maximum => {
  expect(() => assertHttpRequestBodyBudget(maximum)).toThrow('positive safe integer');
});

it.each([' \n {"text":"é","escaped":"\\u0061"} \t', 'not JSON', '{"input":{},"input":{}}'])('preserves text exactly without owning JSON semantics: %s', async text => {
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
    controller.close();
  } });
  const result = await readBoundedHttpRequestText(streamed(body), bytes.byteLength);
  expect(result).toMatchObject({ ok: true, text });
  expect(result.ok && result.bytes).toEqual(bytes);
});

it('retains original BOM bytes independently of normal decoded text semantics', async () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]);
  const result = await readBoundedHttpRequestText(new Request('https://neutral.test', { method: 'POST', body: bytes }), 5);
  expect(result).toMatchObject({ ok: true, text: '{}' }); expect(result.ok && result.bytes).toEqual(bytes);
});

it('stops the crossing chunk without reading a tail or waiting for cancellation', async () => {
  let pulls = 0, cancellations = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) { pulls++; controller.enqueue(new Uint8Array(4)); },
    cancel() { cancellations++; return new Promise<void>(() => {}); },
  }, { highWaterMark: 0 });
  expect(await readBoundedHttpRequestText(streamed(body), 7)).toEqual({ ok: false, error: 'request_too_large' });
  expect(pulls).toBe(2); expect(cancellations).toBe(1); expect(body.locked).toBe(false);
});

it('checks a declared overflow without reading or draining the source', async () => {
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({ pull(controller) { pulls++; controller.enqueue(new Uint8Array(1)); } }, { highWaterMark: 0 });
  const request = streamed(body); request.headers.set('content-length', '9');
  expect(await readBoundedHttpRequestText(request, 8)).toEqual({ ok: false, error: 'request_too_large' });
  expect(pulls).toBe(0); await request.body?.cancel();
});

it('rejects invalid UTF-8 without replacement decoding', async () => {
  const request = new Request('https://neutral.test', { method: 'POST', body: new Uint8Array([0xff]) });
  expect(await readBoundedHttpRequestText(request, 8)).toEqual({ ok: false, error: 'invalid_body' });
});

it('settles an aborted pending read without disclosing its reason', async () => {
  const abort = new AbortController(); let started: () => void = () => {};
  const reading = new Promise<void>(resolve => { started = resolve; });
  const body = new ReadableStream<Uint8Array>({ pull() { started(); return new Promise<void>(() => {}); } }, { highWaterMark: 0 });
  const result = readBoundedHttpRequestText(streamed(body, abort.signal), 8);
  await reading; abort.abort(new Error('neutral private reason'));
  expect(await result).toEqual({ ok: false, error: 'invalid_body' }); expect(body.locked).toBe(false);
});
