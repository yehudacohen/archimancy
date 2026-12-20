// typecast-file-boundary: Protocol boundary test inspects decoded JSON payloads as their expected response shapes.
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { type ApplicationQueryGateway, createApplicationQueryGatewayHttpHandler } from '@archimancy/archimancy/query-runtime';
import { createApplicationIdentitySessionHandler } from '@archimancy/identity/server';
import { OryKratosIdentityAdapter } from '@archimancy/identity-ory';
import { describe, expect, it, vi } from 'vitest';

describe('Snappy web & query gateway optimizations', () => {
  it('emits Server-Timing and compresses large JSON snapshots with br/gzip while leaving small payloads raw', async () => {
    const largeRows = Array.from({ length: 60 }, (_, index) => ({
      id: `item-${index}`,
      title: `Neutral catalog entry number ${index} with repeatable metadata payload`,
      tags: ['alpha', 'beta', 'gamma', 'delta'],
    }));
    const gateway: ApplicationQueryGateway<Request> = {
      async snapshot<TValue = unknown>(_request: Request, query: string) {
        return {
          kind: 'snapshot',
          protocol: 'archimancy.query/v1alpha1',
          query,
          inputKey: '{}',
          cursor: 'cursor-1',
          generatedAt: '2026-12-04T00:00:00.000Z',
          capability: 'resetOnly',
          value: (query === 'items.large.v1' ? largeRows : { ok: true }) as TValue,
        };
      },
      async *subscribe() {},
      async invoke() {
        throw new Error('The HTTP handler does not invoke internal transports.');
      },
      async invokeAnonymous() {
        throw new Error('The HTTP handler does not invoke other transports.');
      },
    };
    const handle = createApplicationQueryGatewayHttpHandler(gateway);

    const brResponse = await handle(new Request('https://example.test/queries/items.large.v1/snapshot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip, deflate, br' },
      body: JSON.stringify({ input: {} }),
    }));
    expect(brResponse.status).toBe(200);
    expect(brResponse.headers.get('content-encoding')).toBe('br');
    expect(brResponse.headers.get('vary')).toBe('Accept-Encoding');
    expect(brResponse.headers.get('server-timing')).toMatch(/^query;dur=\d+\.\d+$/u);
    const brBytes = Buffer.from(await brResponse.arrayBuffer());
    const brDecoded = JSON.parse(brotliDecompressSync(brBytes).toString('utf8')) as { readonly value: unknown };
    expect(brDecoded.value).toEqual(largeRows);
    expect(brBytes.byteLength).toBeLessThan(JSON.stringify(brDecoded).length / 3);

    const gzipResponse = await handle(new Request('https://example.test/queries/items.large.v1/snapshot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip' },
      body: JSON.stringify({ input: {} }),
    }));
    expect(gzipResponse.status).toBe(200);
    expect(gzipResponse.headers.get('content-encoding')).toBe('gzip');
    expect(gzipResponse.headers.get('vary')).toBe('Accept-Encoding');
    const gzipBytes = Buffer.from(await gzipResponse.arrayBuffer());
    const gzipDecoded = JSON.parse(gunzipSync(gzipBytes).toString('utf8')) as { readonly value: unknown };
    expect(gzipDecoded.value).toEqual(largeRows);

    const tinyResponse = await handle(new Request('https://example.test/queries/items.tiny.v1/snapshot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-encoding': 'br, gzip' },
      body: JSON.stringify({ input: {} }),
    }));
    expect(tinyResponse.status).toBe(200);
    expect(tinyResponse.headers.get('content-encoding')).toBeNull();
    expect(tinyResponse.headers.get('server-timing')).toMatch(/^query;dur=\d+\.\d+$/u);
    const tinyBody = (await tinyResponse.json()) as { readonly value: unknown };
    expect(tinyBody.value).toEqual({ ok: true });
  });

  it('fast-paths anonymous identity session requests when no credential header is present', async () => {
    const authenticate = vi.fn(async () => undefined);
    const handle = createApplicationIdentitySessionHandler({
      authenticate,
      requireCredentialHeader: true,
    });
    const response = await handle(new Request('https://example.test/__archimancy/v1/identity/session'));
    expect(response.status).toBe(200);
    expect(response.headers.get('server-timing')).toContain('archimancy-identity;dur=');
    expect(response.headers.get('server-timing')).toContain('anonymous-fast-path');
    expect(await response.json()).toMatchObject({ authenticated: false });
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('skips Kratos sessions/whoami when a browser only sends unrelated non-session cookies', async () => {
    const fetchSpy = vi.fn(async () => Response.json({ active: true }));
    const adapter = new OryKratosIdentityAdapter({
      publicUrl: 'http://127.0.0.1:4433',
      adminUrl: 'http://127.0.0.1:4434',
      issuer: 'https://identity.example.test',
      fetch: fetchSpy,
    });
    await expect(adapter.session(new Request('https://example.test/', {
      headers: { cookie: 'theme=dark; workspace_selector=ws-1; csrf_token=abc' },
    }))).rejects.toMatchObject({ code: 'ORY_UNAUTHORIZED', status: 401 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
