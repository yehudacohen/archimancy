import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type AnalyticsBrowser, type AnalyticsConsent,
  applicationAnalyticsPath,
  createApplicationAnalyticsClient,
  defineAnalytics,
} from '../src/analytics.js';

const definition = defineAnalytics({
  name: 'neutral',
  consentVersion: 'policy-v1',
  events: {
    item_selected: { source: 'browser', properties: { quantity: 'integer' } },
    item_confirmed: { source: 'server', properties: {} },
  },
});

function fixture(state: AnalyticsConsent = 'unknown') {
  let sequence = 0;
  const values = new Map<string, string>();
  const inputs: object[] = [];
  const getItem = vi.fn((key: string) => values.get(key) ?? null);
  const setItem = vi.fn((key: string, value: string) => { values.set(key, value); });
  const removeItem = vi.fn((key: string) => { values.delete(key); });
  const send = vi.fn(async (input: object) => { inputs.push(input); return true; });
  let privacy: Pick<AnalyticsBrowser, 'doNotTrack' | 'globalPrivacyControl'> = {};
  const client = createApplicationAnalyticsClient(definition, {
    consent: () => state,
    browser: () => ({
      ...privacy,
      storage: () => ({ getItem, setItem, removeItem }),
      identifier: () => `generated-${++sequence}`,
      send,
    }),
  });
  return { client, inputs, getItem, setItem, removeItem, send,
    changeConsent: (next: AnalyticsConsent) => { state = next; },
    privacy: (next: typeof privacy) => { privacy = next; },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('first-party analytics client', () => {
  it('tracks routes with no storage before consent, without a persistent identifier', async () => {
    const { client, inputs, getItem, setItem } = fixture();
    await client.syncConsent();
    await expect(client.page({ route: '/items/$itemId' })).resolves.toBe(true);
    await expect(client.page({ route: '/collections' })).resolves.toBe(true);
    await expect(client.track('item_selected', { quantity: 2 })).resolves.toBe(false);
    await expect(client.consentReference()).resolves.toBeUndefined();
    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(inputs).toEqual([
      { action: 'track', id: 'generated-2', visit: 'generated-1', event: 'page_view', properties: { route: '/items/$itemId' } },
      { action: 'track', id: 'generated-3', visit: 'generated-1', event: 'page_view', properties: { route: '/collections' } },
    ]);
  });

  it('keeps the grant and resets the anonymous visit on upgrade, then withdraws it', async () => {
    const fixtureState = fixture();
    const { client, inputs, setItem, removeItem, changeConsent } = fixtureState;
    await client.page({ route: '/start' });
    changeConsent('granted');
    await client.syncConsent();
    await expect(client.consentReference()).resolves.toBe('generated-3');
    await client.track('item_selected', { quantity: 1 });
    changeConsent('denied');
    await expect(client.page({ route: '/denied' })).resolves.toBe(false);
    expect(inputs).toEqual([
      expect.objectContaining({ visit: 'generated-1', action: 'track' }),
      { action: 'grant', id: 'generated-4', token: 'generated-3', version: 'policy-v1' },
      expect.objectContaining({ visit: 'generated-5', action: 'track', token: 'generated-3',
        event: 'item_selected', properties: { quantity: 1 } }),
      { action: 'revoke', token: 'generated-3' },
    ]);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(removeItem).toHaveBeenCalledTimes(1);
  });

  it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])(
    'honors $doNotTrack$globalPrivacyControl even when consent is granted',
    async signal => {
      const { client, privacy, inputs, setItem } = fixture('granted');
      privacy(signal);
      await client.syncConsent();
      await expect(client.page({ route: '/' })).resolves.toBe(false);
      await expect(client.track('item_selected', { quantity: 1 })).resolves.toBe(false);
      expect(inputs).toEqual([]);
      expect(setItem).not.toHaveBeenCalled();
    },
  );

  it('clears saved consent immediately when a withdrawal request fails', async () => {
    const { client, changeConsent, removeItem, send } = fixture('granted');
    const token = await client.consentReference();
    changeConsent('denied');
    send.mockResolvedValueOnce(false);
    await client.syncConsent();
    expect(removeItem).toHaveBeenCalledTimes(1);
    await client.syncConsent();
    expect(send).toHaveBeenLastCalledWith({ action: 'revoke', token });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('uses same-origin fetch with same-origin credentials by default, honors explicit override, and never follows a redirect', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('window', { navigator: {}, crypto: globalThis.crypto, fetch });
    await createApplicationAnalyticsClient(definition).page({ route: '/' });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(applicationAnalyticsPath, expect.objectContaining({
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', keepalive: true,
    }));

    fetch.mockClear();
    await createApplicationAnalyticsClient(definition, { credentials: 'omit' }).page({ route: '/omit' });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(applicationAnalyticsPath, expect.objectContaining({
      method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error', keepalive: true,
    }));
  });
});
