import { describe, expect, it } from 'vitest';
import { type BrowserCdpSession, recordBrowserNetwork } from '../src/network-recording.js';

/** A scripted CDP session: replays events in order and answers body reads from a table. */
function scriptedSession(bodies: Record<string, { body: string; base64Encoded?: boolean }>) {
  const listeners = new Map<string, Set<(params: unknown) => void>>();
  const sent: string[] = [];
  const session: BrowserCdpSession = {
    async send(method, params) {
      sent.push(method);
      if (method === 'Network.getResponseBody') return bodies[String(params?.requestId)] ?? {};
      return {};
    },
    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
  };
  const emit = (event: string, params: unknown) => { for (const listener of listeners.get(event) ?? []) listener(params); };
  return { session, emit, sent, listeners };
}

const request = (requestId: string, type: string, url: string, extra: Record<string, unknown> = {}) => ({
  requestId, type, request: { method: 'GET', url, headers: { Accept: 'application/json', Cookie: 'session=secret' }, ...extra },
});

describe('browser network recording', () => {
  it('keeps the page\'s fetch and XHR exchanges with bounded bodies and never keeps credentials', async () => {
    const { session, emit, sent, listeners } = scriptedSession({
      r1: { body: JSON.stringify({ items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], next: 'page=2' }) },
      r3: { body: 'x'.repeat(100) },
    });
    const recorder = await recordBrowserNetwork(session, { maximumBodyBytes: 40, redactParameters: ['token'], redactHeaders: ['x-api-key'] });
    emit('Network.requestWillBeSent', request('r1', 'Fetch', 'https://user:pass@shop.example/api/items?page=1&token=abc', {
      headers: { Accept: 'application/json', Authorization: 'Bearer secret', 'X-Api-Key': 'k', 'X-App-Version': '7' },
    }));
    emit('Network.requestWillBeSent', request('r2', 'Image', 'https://shop.example/a.png'));
    emit('Network.requestWillBeSent', request('r3', 'XHR', 'https://shop.example/graphql', {
      method: 'POST', postData: 'query=items&token=abc', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    }));
    emit('Network.responseReceived', { requestId: 'r1', response: { status: 200, mimeType: 'application/json', headers: { 'Set-Cookie': 'a=b', 'Content-Type': 'application/json' } } });
    emit('Network.responseReceived', { requestId: 'r3', response: { status: 200, mimeType: 'text/plain', headers: {} } });
    emit('Network.loadingFinished', { requestId: 'r1' });
    emit('Network.loadingFinished', { requestId: 'r3' });
    expect((await recorder.snapshot()).exchanges).toHaveLength(2);
    const { exchanges, dropped } = await recorder.stop();
    expect(dropped).toBe(0);
    expect(exchanges.map(exchange => exchange.url)).toEqual([
      'https://shop.example/api/items?page=1&token=%5Bredacted%5D', 'https://shop.example/graphql',
    ]);
    expect(exchanges[0]).toMatchObject({
      method: 'GET', resourceType: 'Fetch', status: 200, mediaType: 'application/json',
      requestHeaders: { accept: 'application/json', authorization: '[redacted]', 'x-api-key': '[redacted]', 'x-app-version': '7' },
      responseHeaders: { 'set-cookie': '[redacted]', 'content-type': 'application/json' },
      responseBody: { truncated: true, base64: false },
    });
    expect(new TextEncoder().encode(exchanges[0]?.responseBody?.text).byteLength).toBeLessThanOrEqual(40);
    expect(exchanges[1]?.requestBody).toEqual({ text: 'query=items&token=%5Bredacted%5D', truncated: false });
    expect(JSON.stringify(exchanges)).not.toMatch(/secret|user:pass|abc/u);
    expect(sent).toEqual(['Network.enable', 'Network.getResponseBody', 'Network.getResponseBody']);
    emit('Network.requestWillBeSent', request('r4', 'Fetch', 'https://shop.example/after-stop'));
    expect([...listeners.values()].every(set => set.size === 0)).toBe(true);
  });

  it('counts exchanges past its bound and records failures without a body read', async () => {
    const { session, emit, sent } = scriptedSession({});
    const recorder = await recordBrowserNetwork(session, { maximumExchanges: 1 });
    emit('Network.requestWillBeSent', request('a', 'Fetch', 'https://shop.example/one'));
    emit('Network.requestWillBeSent', request('b', 'Fetch', 'https://shop.example/two'));
    emit('Network.loadingFailed', { requestId: 'a', errorText: 'net::ERR_BLOCKED_BY_CLIENT' });
    const recording = await recorder.stop();
    expect(recording).toEqual({ dropped: 1, exchanges: [expect.objectContaining({ url: 'https://shop.example/one', failed: 'net::ERR_BLOCKED_BY_CLIENT' })] });
    expect(sent).toEqual(['Network.enable']);
  });
});
