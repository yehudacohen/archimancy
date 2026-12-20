import { expect, it, vi } from 'vitest';
import { parseUnambiguousGatewayJson, readBoundedGatewayJson } from '../src/gateway-json.js';

it.each([
  '{"value":1,"value":2}',
  String.raw`{"value":1,"val\u0075e":2}`,
  '{"input":{"value":1,"value":2}}',
  '{"input":[{"value":1,"value":2}]}',
  String.raw`{"input":{"\u0061":1,"a":2}}`,
  String.raw`{"input":{"😀":1,"\ud83d\ude00":2}}`,
  '{"__proto__":{},"__proto__":{}}',
])('rejects duplicate decoded names before object materialization: %s', text => {
  expect(() => parseUnambiguousGatewayJson(text)).toThrow('Invalid gateway JSON');
});

it.each([
  '{"left":{"value":1},"right":{"value":2}}',
  '{"items":[{"value":1},{"value":2}]}',
  String.raw`{"text":"quoted \"value\":1,\"value\":2","slash":"\\"}`,
  '{"a":1,"A":2,"é":3,"é":4}',
  '{"__proto__":{"safe":true},"constructor":"data"}',
  '[true,false,null,-12.5e2,"unicode λ"]',
])('preserves unique-name standard JSON semantics: %s', text => {
  expect(parseUnambiguousGatewayJson(text)).toEqual(JSON.parse(text));
});

it.each(['{"a":1,}', '{/*comment*/"a":1}', '{"a":undefined}', '{"a":01}', '{"a":"\\x20"}', '', '{} {}'])
  ('rejects non-JSON extensions and malformed syntax: %s', text => {
    expect(() => parseUnambiguousGatewayJson(text)).toThrow();
  });

it('bounds combined object/array depth before recursive parsing can overflow', () => {
  expect(parseUnambiguousGatewayJson(`${'['.repeat(128)}0${']'.repeat(128)}`)).toBeDefined();
  expect(() => parseUnambiguousGatewayJson(`${'['.repeat(129)}0${']'.repeat(129)}`)).toThrow('Invalid gateway JSON');
});

function streamingRequest(body: ReadableStream<Uint8Array>, signal?: AbortSignal): Request {
  const init: RequestInit & { duplex: 'half' } = { method: 'POST', body, duplex: 'half', ...(signal ? { signal } : {}) };
  return new Request('https://gateway.test/command', init);
}

it('counts raw UTF-8 bytes across chunks and handles split multibyte code points', async () => {
  const bytes = new TextEncoder().encode('{"value":"λ"}');
  const split = bytes.indexOf(0xce) + 1;
  const request = streamingRequest(new ReadableStream({ start(controller) {
    controller.enqueue(bytes.slice(0, split)); controller.enqueue(bytes.slice(split)); controller.close();
  } }));
  expect(await readBoundedGatewayJson(request, bytes.length)).toEqual({ ok: true, value: { value: 'λ' } });
  const tooSmall = new Request('https://gateway.test/command', { method: 'POST', body: '{"value":"λ"}' });
  expect(await readBoundedGatewayJson(tooSmall, bytes.length - 1)).toEqual({ ok: false, error: 'request_too_large' });
});

it('stops over-budget reads despite a small content-length hint and nonsettling cancellation', async () => {
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(20)); }, cancel });
  const request = streamingRequest(body);
  request.headers.set('content-length', '1');
  expect(await readBoundedGatewayJson(request, 10)).toEqual({ ok: false, error: 'request_too_large' });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);
});

it('rejects invalid UTF-8 rather than admitting a replacement-decoded value', async () => {
  const bytes = new Uint8Array([123, 34, 118, 34, 58, 34, 0xc3, 0x28, 34, 125]);
  const request = streamingRequest(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }));
  expect(await readBoundedGatewayJson(request, 100)).toEqual({ ok: false, error: 'invalid_json' });
});

it('a transport abort settles a pending read without waiting for source cancellation', async () => {
  const controller = new AbortController(), cancel = vi.fn(() => new Promise<void>(() => {}));
  const body = new ReadableStream<Uint8Array>({ cancel });
  const reading = readBoundedGatewayJson(streamingRequest(body, controller.signal), 100);
  controller.abort(new Error('private reason not disclosed'));
  expect(await reading).toEqual({ ok: false, error: 'invalid_json' });
  expect(body.locked).toBe(false);
});

it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5])('rejects invalid body budget %s', async maxBytes => {
  await expect(readBoundedGatewayJson(new Request('https://gateway.test', { method: 'POST', body: '{}' }), maxBytes))
    .rejects.toThrow('positive safe integer');
});
