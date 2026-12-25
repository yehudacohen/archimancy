import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  compressArchimancySsrResponse,
  handleArchimancySsrResponse,
} from '../src/server.js';

function sampleHtml(repeatCount: number): string {
  const items = Array.from(
    { length: repeatCount },
    (_, index) => `<article data-id="${index}"><h2>Catalog entry ${index}</h2><p>Neutral server-rendered markup block.</p></article>`,
  ).join('');
  return `<!doctype html><html><head><title>SSR</title></head><body><main>${items}</main></body></html>`;
}

describe('TanStack Start dynamic SSR compression and Server-Timing', () => {
  it('compresses buffered text/html >= 1 KiB with br/gzip, preserves Vary/Set-Cookie/ETag, and emits Server-Timing', async () => {
    const html = sampleHtml(40);
    const request = new Request('https://example.test/directory', {
      headers: { 'accept-encoding': 'gzip, deflate, br' },
    });
    const brResponse = await handleArchimancySsrResponse(request, async () => {
      const headers = new Headers({
        'content-type': 'text/html; charset=utf-8',
        'server-timing': 'upstream;dur=4.2',
        vary: 'Cookie',
        etag: '"html-v1"',
      });
      headers.append('set-cookie', 'a=1; Path=/');
      headers.append('set-cookie', 'b=2; Path=/');
      return new Response(html, { status: 200, headers });
    });

    expect(brResponse).toBeInstanceOf(Response);
    if (!(brResponse instanceof Response)) throw new Error('Expected Response');
    expect(brResponse.headers.get('content-encoding')).toBe('br');
    expect(brResponse.headers.get('vary')).toBe('Cookie, Accept-Encoding');
    expect(brResponse.headers.get('etag')).toBe('W/"html-v1"');
    expect(brResponse.headers.get('server-timing')).toMatch(/^upstream;dur=4\.2, ssr;dur=\d+\.\d+$/u);
    expect(brResponse.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    const brBytes = Buffer.from(await brResponse.arrayBuffer());
    expect(brBytes.byteLength).toBeLessThan(Buffer.byteLength(html) / 3);
    expect(brotliDecompressSync(brBytes).toString('utf8')).toBe(html);

    const gzipRequest = new Request('https://example.test/directory', {
      headers: { 'accept-encoding': 'br;q=0, gzip;q=0.8' },
    });
    const gzipResponse = await handleArchimancySsrResponse(
      gzipRequest,
      async () => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    );
    expect(gzipResponse).toBeInstanceOf(Response);
    if (!(gzipResponse instanceof Response)) throw new Error('Expected Response');
    expect(gzipResponse.headers.get('content-encoding')).toBe('gzip');
    expect(gzipResponse.headers.get('vary')).toBe('Accept-Encoding');
    expect(gunzipSync(Buffer.from(await gzipResponse.arrayBuffer())).toString('utf8')).toBe(html);
  });

  it('streams compressed chunks as soon as the initial SSR shell exceeds 1 KiB without buffering behind late Suspense chunks', async () => {
    const shell = sampleHtml(20);
    const tail = '<script>window.__deferred__ = "ready";</script>';
    let releaseTail: (() => void) | undefined;
    const tailGate = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(shell));
        await tailGate;
        controller.enqueue(encoder.encode(tail));
        controller.close();
      },
    });

    const response = await handleArchimancySsrResponse(
      new Request('https://example.test/', { headers: { 'accept-encoding': 'br, gzip' } }),
      async () => new Response(stream, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    );
    expect(response).toBeInstanceOf(Response);
    if (!(response instanceof Response)) throw new Error('Expected Response');
    expect(response.headers.get('content-encoding')).toBe('br');
    expect(response.headers.get('content-length')).toBeNull();
    expect(response.headers.get('server-timing')).toMatch(/^ssr;dur=\d+\.\d+$/u);

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    if (!reader) throw new Error('Expected compressed stream');
    // The first compressed chunk arrives BEFORE the deferred Suspense tail is released.
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(first.value?.byteLength ?? 0).toBeGreaterThan(0);

    releaseTail?.();
    const parts: Uint8Array[] = first.value ? [first.value] : [];
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      parts.push(next.value);
    }
    expect(brotliDecompressSync(Buffer.concat(parts)).toString('utf8')).toBe(shell + tail);
  });

  it('skips tiny HTML, already-encoded responses, HEAD requests, non-HTML responses, and respects opt-out flags', async () => {
    const tinyHtml = '<!doctype html><html><body>ok</body></html>';
    const tiny = await handleArchimancySsrResponse(
      new Request('https://example.test/tiny', { headers: { 'accept-encoding': 'br, gzip' } }),
      async () => new Response(tinyHtml, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    );
    expect(tiny).toBeInstanceOf(Response);
    if (!(tiny instanceof Response)) throw new Error('Expected Response');
    expect(tiny.headers.get('content-encoding')).toBeNull();
    expect(tiny.headers.get('vary')).toBe('Accept-Encoding');
    expect(tiny.headers.get('server-timing')).toMatch(/^ssr;dur=\d+\.\d+$/u);
    expect(await tiny.text()).toBe(tinyHtml);

    const preCompressed = new Response(Buffer.from('already-encoded'), {
      headers: { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' },
    });
    const untouchedEncoding = await compressArchimancySsrResponse(
      new Request('https://example.test/pre', { headers: { 'accept-encoding': 'br, gzip' } }),
      preCompressed,
      { startedAt: performance.now() },
    );
    expect(untouchedEncoding.headers.get('content-encoding')).toBe('gzip');
    expect(await untouchedEncoding.text()).toBe('already-encoded');

    const json = new Response(JSON.stringify({ ok: true }), {
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
    expect(await handleArchimancySsrResponse(
      new Request('https://example.test/api', { headers: { 'accept-encoding': 'br, gzip' } }),
      async () => json,
    )).toBe(json);

    const sse = new Response('data: ping\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
    expect(await handleArchimancySsrResponse(
      new Request('https://example.test/events', { headers: { 'accept-encoding': 'br, gzip' } }),
      async () => sse,
    )).toBe(sse);

    const optedOut = await handleArchimancySsrResponse(
      new Request('https://example.test/raw', { headers: { 'accept-encoding': 'br, gzip' } }),
      async () => new Response(sampleHtml(30), { headers: { 'content-type': 'text/html; charset=utf-8' } }),
      { compress: false, serverTiming: false },
    );
    expect(optedOut).toBeInstanceOf(Response);
    if (!(optedOut instanceof Response)) throw new Error('Expected Response');
    expect(optedOut.headers.get('content-encoding')).toBeNull();
    expect(optedOut.headers.get('server-timing')).toBeNull();
  });

  it('does not duplicate the ssr Server-Timing metric when wrapped repeatedly while preserving custom metrics', async () => {
    const html = sampleHtml(20);
    const request = new Request('https://example.test/double', {
      headers: { 'accept-encoding': 'br, gzip' },
    });
    const innerTiming = 'db;dur=12';
    const response = await handleArchimancySsrResponse(request, () =>
      handleArchimancySsrResponse(
        request,
        async () => new Response(html, {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'server-timing': innerTiming,
          },
        }),
      ));
    expect(response).toBeInstanceOf(Response);
    if (!(response instanceof Response)) throw new Error('Expected Response');
    const serverTiming = response.headers.get('server-timing') ?? '';
    expect(serverTiming).toMatch(/^db;dur=12, ssr;dur=\d+\.\d+$/u);
    expect(serverTiming.match(/(?:^|,\s*)ssr(?:;|$|,)/giu)).toHaveLength(1);

    // Distinct metric prefixes like ssr-shell must not suppress appending ssr;dur=...
    const prefixed = await handleArchimancySsrResponse(
      new Request('https://example.test/prefixed'),
      async () => new Response('<!doctype html><html><body>ok</body></html>', {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'server-timing': 'ssr-shell;dur=2.1, db;dur=12',
        },
      }),
    );
    expect(prefixed).toBeInstanceOf(Response);
    if (!(prefixed instanceof Response)) throw new Error('Expected Response');
    expect(prefixed.headers.get('server-timing')).toMatch(/^ssr-shell;dur=2\.1, db;dur=12, ssr;dur=\d+\.\d+$/u);

    // Pre-existing ssr metric (case-insensitive or bare) is preserved without cloning when no compression applies.
    const existingSsr = new Response('<!doctype html><html><body>ok</body></html>', {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'server-timing': 'db;dur=12, SSR;dur=7.5',
      },
    });
    const untouched = await compressArchimancySsrResponse(
      new Request('https://example.test/existing', { method: 'HEAD' }),
      existingSsr,
      { startedAt: performance.now() },
    );
    expect(untouched).toBe(existingSsr);
    expect(untouched.headers.get('server-timing')).toBe('db;dur=12, SSR;dur=7.5');
  });
});
