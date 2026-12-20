// typecast-file-boundary: Node and Undici expose equivalent Fetch streams through different TypeScript libraries.
import { lookup } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import type { OryFetch } from './transport.js';

type UndiciTransportExports = {
  readonly Agent?: typeof import('undici/index.js').Agent;
  readonly fetch?: typeof import('undici/index.js').fetch;
};

function unwrapUndiciTransport(mod: unknown): {
  readonly Agent: typeof import('undici/index.js').Agent;
  readonly fetch: typeof import('undici/index.js').fetch;
} {
  const top = mod && typeof mod === 'object' ? (mod as UndiciTransportExports & { readonly default?: unknown }) : undefined;
  const topAgent = top && 'Agent' in top ? top.Agent : undefined;
  const topFetch = top && 'fetch' in top ? top.fetch : undefined;
  if (typeof topAgent === 'function' && typeof topFetch === 'function') {
    return { Agent: topAgent, fetch: topFetch };
  }
  const fallback = top && 'default' in top && top.default && typeof top.default === 'object'
    ? (top.default as UndiciTransportExports)
    : undefined;
  const Agent = typeof topAgent === 'function' ? topAgent : fallback?.Agent;
  const fetch = typeof topFetch === 'function' ? topFetch : fallback?.fetch;
  if (typeof Agent !== 'function' || typeof fetch !== 'function') {
    throw new Error('ORY_ISSUER_FETCH_TRANSPORT_INVALID: failed to resolve Undici Agent and fetch exports.');
  }
  return { Agent, fetch };
}

/** Reuses connections to a private Gateway while verifying TLS for the exact issuer origin. */
export function createOryIssuerFetch(options: { readonly issuer: string; readonly connectHost: string }): OryFetch {
  const issuer = new URL(options.issuer);
  const { connectHost } = options;
  if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.pathname !== '/' || issuer.search || issuer.hash
    || (!isIP(connectHost) && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(connectHost))) {
    throw new Error('ORY_ISSUER_FETCH_INVALID: expected an HTTPS origin and a private connection host.');
  }
  const lookupGateway: LookupFunction = (_hostname, hints, callback) => lookup(connectHost, hints, callback);
  const loadTransport = async () => {
    // static-import-exception: Load Undici only for private issuer requests. The explicit entrypoint preserves Bun's dispatcher support.
    const { Agent, fetch } = unwrapUndiciTransport(await import('undici/index.js'));
    return { dispatcher: new Agent({ connect: { lookup: lookupGateway } }), fetch };
  };
  let transport: ReturnType<typeof loadTransport> | undefined;
  return async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== issuer.origin) {
      throw new Error('ORY_ISSUER_FETCH_ORIGIN_DENIED: the request is outside the selected issuer.');
    }
    request.headers.delete('host');
    transport ??= loadTransport();
    const { dispatcher, fetch } = await transport;
    const response = await fetch(request.url, {
      method: request.method, headers: [...request.headers], signal: request.signal,
      ...(request.body ? { body: request.body as never, duplex: 'half' } : {}),
      redirect: 'error', dispatcher,
    });
    // The Ory transport verifies the native Response brand before inspecting status or payload.
    return new Response(response.body as unknown as ReadableStream<Uint8Array> | null, {
      status: response.status, statusText: response.statusText, headers: [...response.headers],
    });
  };
}
