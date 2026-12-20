// Neutral in-memory Request streams and signal storage only. No HTTP listener,
// provider, database, generated application or native child is started.
import { expect, it } from 'vitest';
import { type } from '@archimancy/archimancy/dsl';
import { createApplicationSignalGateway } from '../src/signal-gateway.js';
import { createMemoryApplicationSignalStore } from '../src/signal-runtime.js';
import type { ApplicationSignalDefinition } from '../src/application-signals.js';

const definition: ApplicationSignalDefinition = {
  kind: 'applicationSignalDefinition', id: 'neutral-budget.v1', name: 'neutral-budget', version: 'v1',
  input: type({}), actions: { approve: type({ 'comment?': 'string' }) },
};
const encoder = new TextEncoder();

async function fixture(maxRequestBytes: number) {
  const store = createMemoryApplicationSignalStore(); let actions = 0;
  const issued = await store.issue({ occurrenceKey: 'neutral-budget', definition, input: {}, target: {},
    issuedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z',
    access: { mode: 'authorize', selectors: [] }, issueReceipt: { id: 'neutral-issued' } });
  const gateway = createApplicationSignalGateway({ store, definitions: [definition], maxRequestBytes,
    authenticate: () => ({ actor: { id: 'neutral' }, principal: { id: 'neutral' } }),
    authorizeRead: () => ({ id: 'neutral-read' }),
    authorizeAction: () => { actions++; return { id: 'neutral-action' }; } });
  const url = `https://neutral.test/__archimancy/v1/signals/${definition.id}/${issued.instance.id}/actions/approve`;
  return { gateway, url, actions: () => actions, current: () => store.read(issued.instance.id) };
}

function streamedRequest(url: string, body: ReadableStream<Uint8Array>, options: { signal?: AbortSignal; headers?: HeadersInit } = {}) {
  const init = { method: 'POST', body, duplex: 'half', ...options };
  return new Request(url, init);
}

it.each([0, -1, 0.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid signal body budget %s at construction', async budget => {
  await expect(fixture(budget)).rejects.toThrow('Gateway maxRequestBytes must be a positive safe integer.');
});

it('stops on the crossing chunk without reading the tail or awaiting source cancellation', async () => {
  const f = await fixture(32); let pulls = 0, cancellations = 0;
  const chunks = [encoder.encode('{"input":'), new Uint8Array(33), encoder.encode('must not be pulled')];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[pulls++];
      if (!chunk) throw new Error('Unexpected read beyond the neutral body chunks.');
      controller.enqueue(chunk);
    },
    cancel() { cancellations++; return new Promise<void>(() => {}); },
  }, { highWaterMark: 0 });
  const response = await f.gateway.handle(streamedRequest(f.url, body));
  expect(response?.status).toBe(413); expect(await response?.json()).toEqual({ error: 'payload_too_large' });
  expect(pulls).toBe(2); expect(cancellations).toBe(1); expect(f.actions()).toBe(0);
  expect((await f.current())?.terminal).toBeUndefined();
});

it('refuses an oversized declared length without reading a body chunk', async () => {
  const f = await fixture(32); let pulls = 0;
  const body = new ReadableStream<Uint8Array>({ pull(controller) { pulls++; controller.enqueue(encoder.encode('{"input":{}}')); } }, { highWaterMark: 0 });
  const request = streamedRequest(f.url, body, { headers: { 'content-length': '33' } });
  const response = await f.gateway.handle(request);
  expect(response?.status).toBe(413); expect(pulls).toBe(0); expect(f.actions()).toBe(0);
  await request.body?.cancel();
});

it('accepts an exact byte budget with a split multi-byte UTF-8 character', async () => {
  const bytes = encoder.encode('{"input":{"comment":"é"}}'), f = await fixture(bytes.byteLength);
  const split = bytes.indexOf(0xc3) + 1; let pull = 0;
  const body = new ReadableStream<Uint8Array>({ pull(controller) {
    if (pull === 0) controller.enqueue(bytes.slice(0, split));
    else if (pull === 1) controller.enqueue(bytes.slice(split));
    else controller.close();
    pull++;
  } }, { highWaterMark: 0 });
  const response = await f.gateway.handle(streamedRequest(f.url, body));
  expect(response?.status).toBe(200); expect(f.actions()).toBe(1);
  expect((await f.current())?.terminal).toMatchObject({ action: 'approve', input: { comment: 'é' } });
});

it.each([encoder.encode('{"input":{},"input":{}}'), new Uint8Array([0xff])])('rejects ambiguous JSON or invalid UTF-8 before action authorization', async bytes => {
  const f = await fixture(64);
  const response = await f.gateway.handle(new Request(f.url, { method: 'POST', body: bytes }));
  expect(response?.status).toBe(400); expect(await response?.json()).toEqual({ error: 'invalid_json' });
  expect(f.actions()).toBe(0); expect((await f.current())?.terminal).toBeUndefined();
});

it('preserves invalid_request for a syntactically valid nonobject envelope', async () => {
  const f = await fixture(32);
  const response = await f.gateway.handle(new Request(f.url, { method: 'POST', body: '[]' }));
  expect(response?.status).toBe(400); expect(await response?.json()).toEqual({ error: 'invalid_request' });
  expect(f.actions()).toBe(0);
});

it('settles an aborted pending read without invoking action authority', async () => {
  const f = await fixture(32), controller = new AbortController(); let started: () => void = () => {};
  const reading = new Promise<void>(resolve => { started = resolve; });
  const body = new ReadableStream<Uint8Array>({ pull() { started(); return new Promise<void>(() => {}); } }, { highWaterMark: 0 });
  const response = f.gateway.handle(streamedRequest(f.url, body, { signal: controller.signal }));
  await reading; controller.abort();
  const result = await response; expect(result?.status).toBe(400); expect(await result?.json()).toEqual({ error: 'invalid_json' });
  expect(f.actions()).toBe(0); expect((await f.current())?.terminal).toBeUndefined();
});
