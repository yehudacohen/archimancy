import { describe, expect, it } from 'vitest';
import { normalizedOryBaseUrl, OryHttpTransport } from '../src/index.js';

describe('Ory HTTP transport', () => {
  it('withholds fetch for an already cancelled caller', async () => {
    const controller = new AbortController();
    let dispatched = false;
    const transport = new OryHttpTransport({ fetch: async () => {
      dispatched = true; return Response.json({});
    } });
    controller.abort(new Error('caller stopped'));
    await expect(transport.request(new URL('http://ory.identity.svc/cancelled'),
      { signal: controller.signal })).rejects.toMatchObject({ code: 'ORY_CANCELLED' });
    expect(dispatched).toBe(false);
  });

  it('refuses a late empty response after caller cancellation', async () => {
    const controller = new AbortController();
    const transport = new OryHttpTransport({ fetch: async () => {
      controller.abort(new Error('caller stopped'));
      return new Response(null, { status: 204 });
    } });
    await expect(transport.request(new URL('http://ory.identity.svc/cancelled'),
      { signal: controller.signal }, [204])).rejects.toMatchObject({ code: 'ORY_CANCELLED' });
  });

  it('accepts both Kubernetes service DNS spellings for in-cluster HTTP', () => {
    expect(
      normalizedOryBaseUrl(
        'http://kratos.identity.svc',
        'Kratos',
      ).href,
    ).toBe('http://kratos.identity.svc/');
    expect(
      normalizedOryBaseUrl(
        'http://kratos.identity.svc.cluster.local:4433',
        'Kratos',
      ).href,
    ).toBe('http://kratos.identity.svc.cluster.local:4433/');
    expect(() =>
      normalizedOryBaseUrl('http://identity.example.test', 'Kratos'),
    ).toThrow('must use HTTPS');
  });

  it('bounds streaming response bodies before buffering them', async () => {
    const transport = new OryHttpTransport({
      maximumResponseBytes: 1024,
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(800));
              controller.enqueue(new Uint8Array(800));
              controller.close();
            },
          }),
          { status: 200 },
        ),
    });

    await expect(
      transport.request(new URL('http://ory.identity.svc/oversized')),
    ).rejects.toMatchObject({
      code: 'ORY_RESPONSE_INVALID',
      status: 200,
    });
  });

  it('keeps the deadline active while consuming the response body', async () => {
    const transport = new OryHttpTransport({
      timeoutMs: 100,
      fetch: async () =>
        new Response(
          new ReadableStream({
            pull() {
              return new Promise(() => undefined);
            },
          }),
          { status: 200 },
        ),
    });

    await expect(
      transport.request(new URL('http://ory.identity.svc/stalled')),
    ).rejects.toMatchObject({ code: 'ORY_TIMEOUT' });
  });

  it('distinguishes caller cancellation from a provider timeout', async () => {
    const cancellation = new AbortController();
    const transport = new OryHttpTransport({
      timeoutMs: 1_000,
      fetch: async () =>
        new Response(
          new ReadableStream({
            pull() {
              return new Promise(() => undefined);
            },
          }),
          { status: 200 },
        ),
    });
    setTimeout(() => cancellation.abort(new Error('caller stopped')), 10);

    await expect(
      transport.request(
        new URL('http://ory.identity.svc/cancelled'),
        { signal: cancellation.signal },
      ),
    ).rejects.toMatchObject({ code: 'ORY_CANCELLED' });
  });

  it('rejects response-like fetch values before status-based provenance', async () => {
    const copied = Object.assign({}, new Response(null, { status: 401 }));
    const fabricated = Object.setPrototypeOf(
      { status: 401, headers: new Headers(), body: null },
      Response.prototype,
    );
    const getter = new Proxy(fabricated, {
      get(target, property) {
        if (property === 'status') throw new Error('forged response getter');
        return Reflect.get(target, property);
      },
    });
    const revoked = Proxy.revocable(new Response(null, { status: 401 }), {});
    revoked.revoke();

    for (const response of [copied, fabricated, getter, revoked.proxy]) {
      const transport = new OryHttpTransport({
        fetch: async () => response,
      });
      await expect(
        transport.request(new URL('http://ory.identity.svc/forged')),
      ).rejects.toMatchObject({ code: 'ORY_UNAVAILABLE' });
    }
  });

  it('accepts a genuinely branded injected Response for explicit status handling', async () => {
    const transport = new OryHttpTransport({
      fetch: async () => new Response(null, { status: 401 }),
    });
    await expect(
      transport.request(new URL('http://ory.identity.svc/missing')),
    ).rejects.toMatchObject({
      code: 'ORY_UNAUTHORIZED',
      status: 401,
    });
  });
});
