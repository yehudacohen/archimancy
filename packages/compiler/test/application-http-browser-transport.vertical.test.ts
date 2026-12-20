import { describe, expect, it } from 'vitest';
import {
  applicationHttpBrowserMutationTransportSource,
  applicationHttpOriginMetadataSource,
} from '../src/application-http/browser-transport-source.js';

class HttpFailure extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
const origin = 'https://public.example.test';
type TransportRequest = Pick<Request, 'method' | 'headers' | 'signal'>;
function guard(selectedOrigin = origin, allowLoopbackHttp = false): (request: TransportRequest) => void {
  // Fixed supplier source and neutral native Headers only. No app, SDK,
  // module loader, network, identity or authority is executed or constructed.
  return new Function('HttpFailure', `${applicationHttpBrowserMutationTransportSource(selectedOrigin, allowLoopbackHttp)}; return assertPublicBrowserMutationTransport;`)(HttpFailure);
}
function request(overrides: Readonly<Record<string, string | undefined>> = {}, method = 'POST'): TransportRequest {
  const headers = new Headers({ origin, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
    'x-archimancy-browser-mutation': '1', 'content-type': 'application/json' });
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) headers.delete(key); else headers.set(key, value);
  }
  return { method, headers, signal: new AbortController().signal };
}

describe('private public-browser transport building block, not mutation admission', () => {
  it.each(['application/json', 'application/json; charset=utf-8', 'APPLICATION/JSON; CHARSET=UTF-8'])(
    'accepts exact browser evidence with JSON type %s without issuing a value', contentType => {
      expect(guard()(request({ 'content-type': contentType }))).toBeUndefined();
    });
  it('accepts the explicit same-origin fetch mode', () => {
    expect(guard()(request({ 'sec-fetch-mode': 'same-origin' }))).toBeUndefined();
  });
  it.each([undefined, 'null', 'https://foreign.example.test', 'https://public.example.test:444',
    'https://public.example.test/', 'https://public.example.test.evil.test', `${origin}, ${origin}`])(
    'refuses missing, opaque or non-exact origin %s', value => {
      expect(() => guard()(request({ origin: value }))).toThrowError(expect.objectContaining({ status: 403, code: 'browser_mutation_origin' }));
    });
  it.each([
    ['sec-fetch-site', undefined], ['sec-fetch-site', 'same-site'], ['sec-fetch-site', 'cross-site'], ['sec-fetch-site', 'none'],
    ['sec-fetch-mode', undefined], ['sec-fetch-mode', 'navigate'], ['sec-fetch-mode', 'no-cors'],
    ['sec-fetch-dest', undefined], ['sec-fetch-dest', 'document'],
  ])('refuses missing or incompatible fetch metadata %s=%s', (key, value) => {
    expect(() => guard()(request({ [key]: value }))).toThrowError(expect.objectContaining({ status: 403, code: 'browser_mutation_fetch_metadata' }));
  });
  it.each([undefined, '', '0', '1, 1'])('refuses invalid fixed request header %s', value => {
    expect(() => guard()(request({ 'x-archimancy-browser-mutation': value }))).toThrowError(expect.objectContaining({ status: 403, code: 'browser_mutation_header' }));
  });
  it.each([undefined, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x',
    'application/json; charset=latin1', 'application/json; charset=utf-8; charset=utf-8', 'application/json, text/plain'])('refuses incompatible content type %s', value => {
    expect(() => guard()(request({ 'content-type': value }))).toThrowError(expect.objectContaining({ status: 415, code: 'browser_mutation_content_type' }));
  });
  it.each(['GET', 'OPTIONS', 'PUT', 'post'])('never treats method %s as a mutation or preflight admission', method => {
    expect(() => guard()(request({}, method))).toThrowError(expect.objectContaining({ status: 405, code: 'browser_mutation_method' }));
  });
  it('refuses cancellation before accessing headers', () => {
    const signal = AbortSignal.abort();
    expect(() => guard()({ method: 'POST', signal, get headers(): Headers { throw new Error('HEADERS_MUST_NOT_BE_READ'); } }))
      .toThrowError(expect.objectContaining({ status: 400, code: 'browser_mutation_aborted' }));
  });
  it('does not consult credentials, body, host or forwarded identity', () => {
    const selected = request({ host: 'foreign.example.test', 'x-forwarded-host': 'foreign.example.test',
      authorization: 'Bearer neutral-untrusted', cookie: 'neutral=untrusted' });
    const originalGet = selected.headers.get.bind(selected.headers);
    const calls: string[] = [];
    selected.headers.get = name => { calls.push(name); return originalGet(name); };
    expect(guard()(selected)).toBeUndefined();
    expect(calls).toEqual(['origin', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'x-archimancy-browser-mutation', 'content-type']);
    // This positive is deliberate: credentials MUST still reach the separate
    // real identity boundary; transport success never authenticates them.
  });
  it.each(['https://public.example.test/', 'https://user:password@public.example.test', 'https://public.example.test/path',
    'https://public.example.test?x=1', 'https://public.example.test#x', 'https://PUBLIC.example.test',
    'https://public.example.test:443', 'null', 'file:///tmp/neutral', 'http://public.example.test', 'http://localhost:1234'])(
    'refuses noncanonical or insecure host policy %s by default', selected => {
      expect(() => applicationHttpBrowserMutationTransportSource(selected)).toThrow('HTTP_BROWSER_ORIGIN_POLICY_INVALID');
    });
  it.each(['http://localhost:1234', 'http://127.0.0.1:1234', 'http://[::1]:1234'])(
    'permits exact loopback HTTP only with explicit host policy %s', selected => {
      expect(guard(selected, true)(request({ origin: selected }))).toBeUndefined();
    });
  it.each(['http://localhost.evil.test:1234', 'http://127.0.0.2:1234', 'http://public.example.test:1234'])(
    'does not broaden loopback exception to %s', selected => {
      expect(() => applicationHttpBrowserMutationTransportSource(selected, true)).toThrow('HTTP_BROWSER_ORIGIN_POLICY_INVALID');
    });
  it('binds the origin literal rather than interpolating executable source', () => {
    expect(() => applicationHttpBrowserMutationTransportSource('https://example.test/\nthrow Error(1)')).toThrow('HTTP_BROWSER_ORIGIN_POLICY_INVALID');
    expect(() => applicationHttpBrowserMutationTransportSource('x'.repeat(2049))).toThrow('HTTP_BROWSER_ORIGIN_POLICY_INVALID');
    // @ts-expect-error Deliberately malformed host-side opt-in.
    expect(() => applicationHttpBrowserMutationTransportSource(origin, 'yes')).toThrow('HTTP_BROWSER_ORIGIN_POLICY_INVALID');
  });
});

describe('existing optional Origin metadata remains distinct', () => {
  const normalize: (request: Pick<Request, 'headers'>) => string | undefined = new Function(
    `${applicationHttpOriginMetadataSource()}; return normalizedRequestOrigin;`)();
  it.each([undefined, '', 'null', 'file:///tmp/neutral', 'https://user:password@example.test',
    'https://example.test/path', 'https://example.test?x=1', 'https://example.test#x'])(
    'continues withholding absent or invalid metadata %s', value => {
      expect(normalize(request({ origin: value }))).toBeUndefined();
    });
  it('continues optional normalization without granting browser-mutation protection', () => {
    const selected = request({ origin: 'http://EXAMPLE.test:80/' });
    expect(normalize(selected)).toBe('http://example.test');
    expect(() => guard()(selected)).toThrowError(expect.objectContaining({ code: 'browser_mutation_origin' }));
  });
});
