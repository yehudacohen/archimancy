// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { proxyApplicationQueryMultiplex } from '@archimancy/archimancy';
import { describe, expect, it, vi } from 'vitest';

describe('application-host query multiplex proxy', () => {
  it('coalesces subscriptions by owning gateway and merges their SSE frames', async () => {
    const socialBodies: unknown[] = [];
    const social = vi.fn(async (request: Request) => {
      socialBodies.push(await request.clone().json());
      return upstreamResponse(request);
    });
    const system = vi.fn(async (request: Request) => upstreamResponse(request));
    const response = await proxyApplicationQueryMultiplex(new Request('https://chirp.test/__archimancy/v1/queries/multiplex', {
      method: 'POST',
      headers: { 'content-length': '9999' },
      body: JSON.stringify({ subscriptions: [
        { id: 'home', query: 'Post.homeTimeline', input: {}, cursor: 'home-cursor' },
        { id: 'profile', query: 'Post.byAuthor', input: { authorId: 'viewer' }, cursor: 'profile-cursor' },
        { id: 'health', query: 'System.health', input: {}, cursor: 'health-cursor' },
      ] }),
    }), {
      resolve(query) {
        if (query.startsWith('Post.')) return { id: 'social', handle: social };
        if (query.startsWith('System.')) return { id: 'system', handle: system };
        return undefined;
      },
    });

    expect(response?.status).toBe(200);
    const body = await response?.text();
    expect(social).toHaveBeenCalledTimes(1);
    expect(system).toHaveBeenCalledTimes(1);
    const socialRequest = socialBodies[0];
    expect(socialRequest).toMatchObject({ subscriptions: expect.any(Array) });
    expect(Array.isArray(Reflect.get(Object(socialRequest), 'subscriptions')) ? Reflect.get(Object(socialRequest), 'subscriptions') : []).toHaveLength(2);
    expect(social.mock.calls[0]?.[0].headers.has('content-length')).toBe(false);
    expect(body).toContain('"subscriptionId":"home"');
    expect(body).toContain('"subscriptionId":"profile"');
    expect(body).toContain('"subscriptionId":"health"');
  });

  it('fails closed before opening upstream streams for unknown or excessive subscriptions', async () => {
    const target = vi.fn(async (request: Request) => upstreamResponse(request));
    const unknown = await proxyApplicationQueryMultiplex(requestFor([{ id: 'missing', query: 'Missing.query', input: {}, cursor: 'cursor' }]), {
      resolve: () => undefined,
    });
    expect(unknown?.status).toBe(404);
    expect(target).not.toHaveBeenCalled();

    const excessive = await proxyApplicationQueryMultiplex(requestFor([
      { id: 'one', query: 'Post.one', input: {}, cursor: 'one' },
      { id: 'two', query: 'Post.two', input: {}, cursor: 'two' },
    ]), { maxSubscriptions: 1, resolve: () => ({ id: 'social', handle: target }) });
    expect(excessive?.status).toBe(400);
    expect(target).not.toHaveBeenCalled();
  });

  it('treats browser disconnect cancellation as ordinary lifecycle, not an upstream failure', async () => {
    const requestAbort = new AbortController();
    const upstreamAbort = new Error('browser disconnected');
    upstreamAbort.name = 'AbortError';
    const onUpstreamError = vi.fn();
    const response = await proxyApplicationQueryMultiplex(
      new Request('https://chirp.test/__archimancy/v1/queries/multiplex', {
        method: 'POST',
        body: JSON.stringify({ subscriptions: [
          { id: 'notes', query: 'Note.list', input: {}, cursor: 'cursor' },
        ] }),
        signal: requestAbort.signal,
      }),
      {
        resolve: () => ({
          id: 'notes',
          async handle(request) {
            return new Response(new ReadableStream({
              start(controller) {
                request.signal.addEventListener(
                  'abort',
                  () => controller.error(upstreamAbort),
                  { once: true },
                );
              },
            }), { headers: { 'content-type': 'text/event-stream' } });
          },
        }),
        onUpstreamError,
      },
    );
    const read = response?.body?.getReader().read();
    requestAbort.abort();
    await expect(read).resolves.toMatchObject({ done: true });
    expect(onUpstreamError).not.toHaveBeenCalled();
  });

  it('treats cancellation while establishing upstream subscriptions as ordinary lifecycle', async () => {
    const requestAbort = new AbortController();
    const onUpstreamError = vi.fn();
    let beginUpstream: (() => void) | undefined;
    const upstreamStarted = new Promise<void>((resolve) => { beginUpstream = resolve; });
    const responsePromise = proxyApplicationQueryMultiplex(
      new Request('https://chirp.test/__archimancy/v1/queries/multiplex', {
        method: 'POST',
        body: JSON.stringify({ subscriptions: [
          { id: 'notes', query: 'Note.list', input: {}, cursor: 'cursor' },
        ] }),
        signal: requestAbort.signal,
      }),
      {
        resolve: () => ({
          id: 'notes',
          async handle(request) {
            beginUpstream?.();
            return new Promise<Response>((_resolve, reject) => {
              request.signal.addEventListener('abort', () => {
                const wrapped = new Error('upstream request cancelled', {
                  cause: new DOMException('browser disconnected', 'AbortError'),
                });
                reject(wrapped);
              }, { once: true });
            });
          },
        }),
        onUpstreamError,
      },
    );
    await upstreamStarted;
    requestAbort.abort();

    const response = await responsePromise;
    expect(response?.status).toBe(502);
    expect(onUpstreamError).not.toHaveBeenCalled();
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['false', false],
    ['zero', 0],
    ['empty string', ''],
    ['symbol', Symbol('upstream failure')],
    ['plain object', { code: 'UPSTREAM_FAILURE' }],
    ['Error', arbitraryError],
    ['hostile proxy', new Proxy({}, {
      get() { throw new Error('hostile getter'); },
      getPrototypeOf() { throw new Error('hostile prototype trap'); },
    })],
  ])('normalizes arbitrary upstream reader failures at the public SSE boundary (%s)', async (_label, failure) => {
    const onUpstreamError = vi.fn();
    const response = await proxyApplicationQueryMultiplex(requestFor([
      { id: 'notes', query: 'Note.list', input: {}, cursor: 'cursor' },
    ]), {
      resolve: () => ({
        id: 'notes',
        async handle() {
          return new Response(new ReadableStream({
            start(controller) {
              queueMicrotask(() => controller.error(failure));
            },
          }), { headers: { 'content-type': 'text/event-stream' } });
        },
      }),
      onUpstreamError,
    });

    expect(response?.status).toBe(200);
    const result = await response?.body?.getReader().read().then(
      () => ({ fulfilled: true as const }),
      (reason: unknown) => ({ fulfilled: false as const, reason }),
    );
    expect(result?.fulfilled).toBe(false);
    if (result?.fulfilled === false) {
      if (failure === arbitraryError) expect(result.reason).toBe(failure);
      else {
        expect(result.reason).toBeInstanceOf(Error);
        expect((result.reason as Error).cause).toBe(failure);
      }
    }
    expect(onUpstreamError).toHaveBeenCalledTimes(1);
    expect(onUpstreamError.mock.calls[0]?.[0]).toBe(failure);
    expect(onUpstreamError.mock.calls[0]?.[1]).toEqual(['notes']);
  });

  it('bounds cyclic abort classification and still exposes the upstream failure', async () => {
    const cyclic: { name: string; cause?: unknown } = { name: 'UpstreamFailure' };
    cyclic.cause = cyclic;
    const response = await proxyApplicationQueryMultiplex(requestFor([
      { id: 'notes', query: 'Note.list', input: {}, cursor: 'cursor' },
    ]), {
      resolve: () => ({
        id: 'notes',
        async handle() {
          return new Response(new ReadableStream({
            start(controller) {
              queueMicrotask(() => controller.error(cyclic));
            },
          }), { headers: { 'content-type': 'text/event-stream' } });
        },
      }),
    });

    const result = await response?.body?.getReader().read().then(
      () => ({ fulfilled: true as const }),
      (reason: unknown) => ({ fulfilled: false as const, reason }),
    );
    expect(result?.fulfilled).toBe(false);
    if (result?.fulfilled === false) {
      expect(result.reason).toBeInstanceOf(Error);
      expect((result.reason as Error).cause).toBe(cyclic);
    }
  });

  it('cancels each upstream reader once when the downstream reader is cancelled', async () => {
    const upstreamCancels = vi.fn();
    const response = await proxyApplicationQueryMultiplex(requestFor([
      { id: 'notes', query: 'Note.list', input: {}, cursor: 'cursor' },
    ]), {
      resolve: () => ({
        id: 'notes',
        async handle() {
          return new Response(new ReadableStream({
            cancel() {
              upstreamCancels();
            },
          }), { headers: { 'content-type': 'text/event-stream' } });
        },
      }),
    });

    await response?.body?.getReader().cancel();
    expect(upstreamCancels).toHaveBeenCalledTimes(1);
  });

  it('keeps the primary upstream read failure when sibling reader cleanup rejects', async () => {
    const primary = new Error('primary upstream read failure');
    const cleanup = new Error('sibling cleanup failure');
    const response = await proxyApplicationQueryMultiplex(requestFor([
      { id: 'primary', query: 'Note.primary', input: {}, cursor: 'cursor' },
      { id: 'sibling', query: 'Note.sibling', input: {}, cursor: 'cursor' },
    ]), {
      resolve: (query) => ({
        id: query.endsWith('primary') ? 'primary' : 'sibling',
        async handle() {
          if (query.endsWith('primary')) {
            return new Response(new ReadableStream({
              start(controller) {
                queueMicrotask(() => controller.error(primary));
              },
            }), { headers: { 'content-type': 'text/event-stream' } });
          }
          return new Response(new ReadableStream({
            cancel() {
              throw cleanup;
            },
          }), { headers: { 'content-type': 'text/event-stream' } });
        },
      }),
    });

    const result = await response?.body?.getReader().read().then(
      () => ({ fulfilled: true as const }),
      (reason: unknown) => ({ fulfilled: false as const, reason }),
    );
    expect(result?.fulfilled).toBe(false);
    if (result?.fulfilled === false) expect(result.reason).toBe(primary);
  });
});

const arbitraryError = new Error('upstream failure');

function requestFor(subscriptions: readonly unknown[]): Request {
  return new Request('https://chirp.test/__archimancy/v1/queries/multiplex', { method: 'POST', body: JSON.stringify({ subscriptions }) });
}

async function upstreamResponse(request: Request): Promise<Response> {
  const body: unknown = JSON.parse(await request.text());
  const subscriptions = body && typeof body === 'object' && !Array.isArray(body) ? Reflect.get(body, 'subscriptions') : undefined;
  if (!Array.isArray(subscriptions) || !subscriptions.every(isSubscription)) throw new Error('Upstream test request did not contain valid subscriptions.');
  const frames = subscriptions.map((subscription) => `data: ${JSON.stringify({
    protocol: 'archimancy.query-multiplex/v1alpha1',
    kind: 'event',
    subscriptionId: subscription.id,
    event: { kind: 'keepalive', protocol: 'archimancy.query/v1alpha1', id: `${subscription.query}:1`, sequence: 1, query: subscription.query, cursor: 'next' },
  })}\n\n`).join('');
  return new Response(frames, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function isSubscription(value: unknown): value is { readonly id: string; readonly query: string } {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && typeof Reflect.get(value, 'id') === 'string'
    && typeof Reflect.get(value, 'query') === 'string');
}
