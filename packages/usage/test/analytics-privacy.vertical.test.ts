import { defineAnalytics } from '@archimancy/client/analytics';
import { describe, expect, it } from 'vitest';
import { analyticsIntakeEvent, parseAnalyticsIntake, readRumMeasurement, truncatedAnalyticsIp } from '../src/analytics/request.js';

const definition = defineAnalytics({
  name: 'neutral',
  consentVersion: 'policy-v1',
  events: {
    item_selected: { source: 'browser', properties: { quantity: 'integer' } },
    item_confirmed: { source: 'server', properties: {} },
  },
});
const identifier = '6bbd04e2-3b00-467d-ba60-8fabee21521b';
const visit = 'c437481c-02c3-4a2f-8d99-e4b39a284991';
const token = '4d479795-cedb-4dad-99a3-418b58688039';

function request(body: object, headers: Readonly<Record<string, string>> = {}) {
  return {
    body: new TextEncoder().encode(JSON.stringify(body)),
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    signal: new AbortController().signal,
  };
}

const track = { action: 'track', id: identifier, visit };
const page = { ...track, event: 'page_view', properties: {
  route: '/items/$itemId', referrer: 'https://search.example.test/path?token=private',
  utm: { source: 'catalog', term: 'owner@example.test' },
} };

describe('first-party analytics admission', () => {
  it('strips personal fields, preserves the route template, and omits IP by default', () => {
    const input = parseAnalyticsIntake(definition, {}, request(page, {
      'x-country': 'US', 'x-client-ip': '192.0.2.45', 'user-agent': 'ipad',
    }));
    expect(input).not.toBeInstanceOf(Error);
    expect(analyticsIntakeEvent(input)).toEqual({
      action: 'track', event: 'page_view', id: expect.stringMatching(/^[0-9a-f]{64}$/u),
      visit: expect.stringMatching(/^[0-9a-f]{64}$/u),
      properties: { utm_source: 'catalog' }, route: '/items/$itemId',
      referrer: 'https://search.example.test', device: 'tablet',
    });
    expect(input.id).not.toBe(identifier);
    expect(JSON.stringify(input)).not.toContain('private');
  });

  it.each<Readonly<Record<string, string>>>([{ dnt: '1' }, { 'sec-gpc': '1' }])('honors the header and still accepts withdrawal', headers => {
    expect(parseAnalyticsIntake(definition, {}, request(page, headers))).toMatchObject({ action: 'ignore' });
    expect(parseAnalyticsIntake(definition, {}, request({ action: 'grant', id: identifier, token, version: 'policy-v1' }, headers)))
      .toMatchObject({ action: 'ignore' });
    expect(parseAnalyticsIntake(definition, {}, request({ action: 'revoke', token }, headers)))
      .toMatchObject({ action: 'revoke', consent: expect.stringMatching(/^[0-9a-f]{64}$/u) });
  });

  it('enforces the event source, shape, consent and cross-site admission', () => {
    const selected = { ...track, event: 'item_selected', properties: { quantity: 2 } };
    expect(() => parseAnalyticsIntake(definition, {}, request(selected))).toThrow('analytics.consent_required');
    expect(() => parseAnalyticsIntake(definition, {}, request({
      ...selected, token, properties: { quantity: 2, token: 'private' },
    }))).toThrow('analytics.invalid_event');
    expect(() => parseAnalyticsIntake(definition, {}, request({
      ...selected, token, event: 'item_confirmed', properties: {},
    }))).toThrow('analytics.invalid_event');
    expect(() => parseAnalyticsIntake(definition, {}, request(page, { 'sec-fetch-site': 'cross-site' })))
      .toThrow('analytics.same_origin_required');
    expect(parseAnalyticsIntake(definition, {}, request({ ...selected, token })))
      .toMatchObject({ action: 'track', event: 'item_selected', properties: { quantity: 2 } });
  });

  it('only collects coarse geo and prefixes from selected, explicitly trusted ingress headers', () => {
    const input = parseAnalyticsIntake(definition, {
      ip: 'truncate', trustedHeaders: { country: 'x-country', clientIp: 'x-client-ip' },
    }, request(page, { 'x-country': 'us', 'x-client-ip': '2001:DB8:1234:beef::ff' }));
    expect(input).toMatchObject({ country: 'US', ipPrefix: '2001:db8:1234::/48' });
    expect(truncatedAnalyticsIp('::ffff:192.0.2.45')).toBe('192.0.2.0/24');
    expect(truncatedAnalyticsIp('192.0.2.45, 192.0.2.46')).toBeUndefined();
  });

  it('projects only bounded measurements for the optional RUM sink', () => {
    expect(readRumMeasurement('web_vital', { metric: 'LCP', value: 1234, url: 'private' }))
      .toEqual({ kind: 'vital', metric: 'LCP', value: 1234 });
    expect(readRumMeasurement('browser_error', { category: 'error', message: 'private' }))
      .toEqual({ kind: 'error', category: 'error' });
    expect(readRumMeasurement('web_vital', { metric: 'CLS', value: 999 })).toBeUndefined();
    expect(readRumMeasurement('item_selected', { metric: 'LCP', value: 1 })).toBeUndefined();
  });
});
