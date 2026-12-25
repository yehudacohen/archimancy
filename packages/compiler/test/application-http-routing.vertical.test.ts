import { describe, expect, it } from 'vitest';
import { generatedApplicationHttpRoutingModule } from '../src/application-http-routing.js';

// typecast: Preserve route tuples in the routing generator's readonly input format.
const routes = [
  ['read:/entries', 'http://query.test', 'QUERY_ENDPOINT'],
  ['http:POST:/entries', 'http://http.test', 'HTTP_ENDPOINT'],
  ['http:POST:/entries/:id/archive', 'http://http.test', 'HTTP_ENDPOINT'],
  ['webhook:/provider/events', 'http://http.test', 'HTTP_ENDPOINT'],
] as const;

async function routing() {
  const source = generatedApplicationHttpRoutingModule(routes);
  // static-import-exception: Execute this test's freshly generated router module; no static source module exists.
  return import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

describe('generated authored HTTP routing', () => {
  it('dispatches GET and POST sharing a path without changing request or response authority', async () => {
    const router = await routing();
    const endpoints = new Map(routes.map(([key, endpoint]) => [key, endpoint]));
    const forwarded: { method: string; endpoint: string; body: string; cookie: string | null; preservePath: boolean }[] = [];
    const response = new Response('upstream response', { status: 201, headers: { 'x-upstream': 'preserved' } });
    const forward = async (request: Request, endpoint: string, preservePath: boolean) => {
      forwarded.push({ method: request.method, endpoint, body: await request.text(), cookie: request.headers.get('cookie'), preservePath });
      return response;
    };
    for (const method of ['GET', 'POST']) {
      const request = new Request('http://application.test/entries?input=%7B%7D', {
        method, headers: { cookie: 'test-session', 'idempotency-key': 'test-intent' },
        ...(method === 'POST' ? { body: '{"id":"test-intent"}' } : {}),
      });
      expect(await router.forwardAuthoredHttpRequest(request, endpoints, forward)).toBe(response);
    }
    expect(forwarded).toEqual([
      { method: 'GET', endpoint: 'http://query.test', body: '', cookie: 'test-session', preservePath: true },
      { method: 'POST', endpoint: 'http://http.test', body: '{"id":"test-intent"}', cookie: 'test-session', preservePath: true },
    ]);
  });

  it('preserves parameter encoding, query, headers and upstream denial', async () => {
    const router = await routing();
    const request = new Request('http://application.test/entries/a%2Fb/archive?reason=owner', {
      method: 'POST', headers: { 'idempotency-key': 'archive-test' }, body: '{}',
    });
    const denied = new Response('denied', { status: 403 });
    const forward = async (forwarded: Request, endpoint: string, preservePath: boolean) => {
      expect(forwarded).toBe(request);
      expect(forwarded.url).toContain('/entries/a%2Fb/archive?reason=owner');
      expect(forwarded.headers.get('idempotency-key')).toBe('archive-test');
      expect(endpoint).toBe('http://http.test');
      expect(preservePath).toBe(true);
      return denied;
    };
    expect(await router.forwardAuthoredHttpRequest(request, new Map(routes.map(([key, endpoint]) => [key, endpoint])), forward)).toBe(denied);
  });

  it('retains query method rejection and leaves unknown routes unclaimed', async () => {
    const router = await routing();
    const rejection = new Response(null, { status: 405, headers: { allow: 'GET' } });
    const endpoints = new Map(routes.map(([key, endpoint]) => [key, endpoint]));
    const forward = (_request: Request, endpoint: string) => {
      expect(endpoint).toBe('http://query.test');
      return rejection;
    };
    expect(await router.forwardAuthoredHttpRequest(new Request('http://application.test/entries', { method: 'DELETE' }), endpoints, forward)).toBe(rejection);
    expect(router.forwardAuthoredHttpRequest(new Request('http://application.test/unknown'), endpoints, forward)).toBeUndefined();
    expect(router.hasApplicationHttpRoute('/entries')).toBe(true);
    expect(router.hasApplicationHttpRoute('/entries/value/archive')).toBe(true);
    expect(router.hasApplicationHttpRoute('/provider/events')).toBe(true);
    expect(router.hasApplicationHttpRoute('/unknown')).toBe(false);
  });

  it('protects framework paths even against a matching parameterized route', async () => {
    const source = generatedApplicationHttpRoutingModule([['http:POST:/:one/:two/:three', 'http://http.test', 'HTTP_ENDPOINT']]);
    // static-import-exception: Evaluate the router emitted for this test's parameterized reserved-path case.
    const router = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    expect(router.hasApplicationHttpRoute('/__archimancy/v1/identity')).toBe(false);
    expect(router.forwardAuthoredHttpRequest(new Request('http://application.test/__archimancy/v1/identity', { method: 'POST' }), new Map(), () => { throw new Error('Must not forward'); })).toBeUndefined();
    expect(() => generatedApplicationHttpRoutingModule([['http:POST:/-/healthz', 'http://http.test', 'HTTP_ENDPOINT']])).toThrow('reserved route');
    // A route under a framework page a person opens would hide it; the refusal names the option that moves the page.
    const pagePaths = [{ path: '/account', option: 'publicRoutes.accountPath' }];
    expect(() => generatedApplicationHttpRoutingModule([['http:GET:/account/login', 'http://http.test', 'HTTP_ENDPOINT']], { pagePaths }))
      .toThrow('conflicts with the framework pages at /account. Move the route, or set publicRoutes.accountPath to another path.');
    expect(() => generatedApplicationHttpRoutingModule([['http:GET:/accounts', 'http://http.test', 'HTTP_ENDPOINT']], { pagePaths })).not.toThrow();
  });

  it('rejects conflicting GET aliases and ambiguous worker ownership', () => {
    expect(() => generatedApplicationHttpRoutingModule([...routes, ['http:GET:/entries', 'http://http.test', 'HTTP_ENDPOINT']])).toThrow('native query GET alias');
    expect(() => generatedApplicationHttpRoutingModule([
      ['http:POST:/entries/:id', 'http://first.test', 'FIRST'],
      ['http:POST:/entries/new', 'http://second.test', 'SECOND'],
    ])).toThrow('ambiguous application worker ownership');
  });

  it.each(['POST', 'GET', 'PUT'])('rejects %s ownership that overlaps a webhook, including parameter paths', (method) => {
    for (const path of ['/provider/events', '/provider/:name']) {
      expect(() => generatedApplicationHttpRoutingModule([
        ...routes, [`http:${method}:${path}`, 'http://different.test', 'DIFFERENT_ENDPOINT'],
      ])).toThrow('exclusive webhook path');
    }
    expect(() => generatedApplicationHttpRoutingModule([
      ...routes, ['read:/provider/events', 'http://query.test', 'QUERY_ENDPOINT'],
    ])).toThrow('exclusive webhook path');
  });

  it('leaves a nonconflicting webhook to its existing authenticated dispatch', async () => {
    const router = await routing();
    expect(router.forwardAuthoredHttpRequest(
      new Request('http://application.test/provider/events', { method: 'POST', body: 'signed-body' }),
      new Map(routes.map(([key, endpoint]) => [key, endpoint])),
      () => { throw new Error('Authored routes must not intercept webhook authentication'); },
    )).toBeUndefined();
  });

  it('recognizes declared webhooks under the framework prefix while keeping undeclared framework paths reserved', async () => {
    const source = generatedApplicationHttpRoutingModule([
      ['webhook:/__archimancy/analytics/events', 'http://analytics.test', 'ANALYTICS_ENDPOINT'],
      ['webhook:/webhooks/provider/billing', 'http://http.test', 'HTTP_ENDPOINT'],
    ]);
    // static-import-exception: Execute the router emitted for this test's reserved-prefix webhook case.
    const router = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    expect(router.hasApplicationHttpRoute('/__archimancy/analytics/events')).toBe(true);
    expect(router.hasApplicationHttpRoute('/webhooks/provider/billing')).toBe(true);
    expect(router.hasApplicationHttpRoute('/__archimancy/something-else')).toBe(false);
    expect(router.hasApplicationHttpRoute('/__archimancy/v1/identity')).toBe(false);
    expect(router.forwardAuthoredHttpRequest(
      new Request('http://application.test/__archimancy/analytics/events', { method: 'POST', body: '{"events":[]}' }),
      new Map([['webhook:/__archimancy/analytics/events', 'http://analytics.test']]),
      () => { throw new Error('Declared webhooks continue through gateway webhook dispatch'); },
    )).toBeUndefined();
  });
});

it('keeps read-only POST ownership distinct from GET, mutation POST and webhook paths', async () => {
  const definitions: readonly (readonly [string, string, string])[] = [['read:/entries', 'http://query.test', 'QUERY'], ['read-post:/entries', 'http://query.test', 'QUERY']];
  // static-import-exception: Execute the real freshly emitted neutral route table.
  const router = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(generatedApplicationHttpRoutingModule(definitions)).toString('base64')}`);
  const table = new Map(definitions.map(([key, endpoint]) => [key, endpoint]));
  const request = new Request('http://app.test/entries', { method: 'POST', body: '{"id":"one"}' });
  const response = Response.json({ found: true });
  expect(await router.forwardAuthoredHttpRequest(request, table, (original: Request, endpoint: string) => {
    expect(original).toBe(request); expect(endpoint).toBe('http://query.test'); expect(original.headers.has('idempotency-key')).toBe(false); return response;
  })).toBe(response);
  expect(() => generatedApplicationHttpRoutingModule([...definitions, ['http:POST:/entries', 'http://mutation.test', 'MUTATION']])).toThrow(/native query POST alias/);
  expect(() => generatedApplicationHttpRoutingModule([...definitions, ['webhook:/entries', 'http://hook.test', 'HOOK']])).toThrow(/exclusive webhook/);
});
