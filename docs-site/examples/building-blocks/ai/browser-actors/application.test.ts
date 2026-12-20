import type { BrowserCdpSession } from '@archimancy/browser';
import { expect, it } from 'vitest';
import { type CdpPage, recordFailedCalls, reproductionGrant } from './application.js';

// A scripted page: navigating replays the CDP network events a real page would send.
function scriptedPage(events: readonly (readonly [string, unknown])[]): CdpPage {
  const listeners = new Map<string, Set<(params: unknown) => void>>();
  const session: BrowserCdpSession = {
    async send(method) {
      return method === 'Network.getResponseBody' ? { body: '{"error":"order not found"}' } : {};
    },
    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => { set.delete(listener); };
    },
  };
  return {
    session,
    async navigate() {
      for (const [event, params] of events) for (const listener of listeners.get(event) ?? []) listener(params);
    },
  };
}

it('keeps the failed call and redacts its credentials', async () => {
  const page = scriptedPage([
    ['Network.requestWillBeSent', { requestId: '1', type: 'Fetch', request: {
      method: 'GET', url: 'https://shop.example.com/api/orders/42?token=abc', headers: { Cookie: 'session=secret' },
    } }],
    ['Network.responseReceived', { requestId: '1', response: { status: 404, mimeType: 'application/json', headers: {} } }],
    ['Network.loadingFinished', { requestId: '1' }],
  ]);
  const { failed, dropped } = await recordFailedCalls(page, 'https://shop.example.com/orders/42');
  expect(dropped).toBe(0);
  expect(failed).toEqual([
    { method: 'GET', url: 'https://shop.example.com/api/orders/42?token=%5Bredacted%5D', status: 404, error: null },
  ]);
});

it('grants only the storefront\'s host and port', async () => {
  const grant = reproductionGrant('https://shop.example.com/orders/42');
  expect(grant.destinations).toEqual([{ hostname: 'shop.example.com', port: 443 }]);
  expect(await grant.authorize({ url: 'https://cdn.example.net/app.js', method: 'GET' })).toBe(false);
  expect(() => reproductionGrant('http://shop.example.com/')).toThrow(/not a page support may reproduce/u);
  expect(() => reproductionGrant('https://attacker.example.net/')).toThrow(/not a page support may reproduce/u);
});
