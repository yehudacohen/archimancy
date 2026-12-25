// typecast-file-boundary: TanStack request context is validated and adapted once into the framework-neutral server runtime contract.
import {
  brotliCompressSync,
  constants as zlibConstants,
  createBrotliCompress,
  createGzip,
  gzipSync,
} from 'node:zlib';
import {
  ApplicationCommandClient,
  ApplicationQueryClient,
  createHttpApplicationCommandTransport,
  createHttpApplicationQueryTransport,
  createHttpApplicationRuntimeTransport,
} from '@archimancy/client';
import {
  type ApplicationIdentitySessionView,
  createApplicationIdentityClient,
} from '@archimancy/identity/client';
import {
  type ArchimancyServerRequestRuntime,
  currentArchimancyServerRequest,
  installArchimancyServerRequestRuntimeResolver,
} from '@archimancy/server';
import { useRequest } from 'nitro/context';
import { archimancyDevelopmentApplicationOrigin } from './development-origin.js';

export { archimancyDevelopmentApplicationOrigin };

export interface ArchimancyNitroGateway {
  handle(request: Request): Promise<Response> | Response;
}

export interface ArchimancyNitroRequestRuntimeOptions {
  readonly gateway: ArchimancyNitroGateway;
  /** Public base path where application client routes are mounted (defaults to `'/__archimancy/v1'`). */
  readonly basePath?: string;
}

const nitroRequestRuntimesKey = Symbol.for('@archimancy/tanstack-start/nitro-request-runtimes');
const nitroRequestBasePathsKey = Symbol.for('@archimancy/tanstack-start/nitro-request-base-paths');
const resolverDisposerKey = Symbol.for('@archimancy/tanstack-start/nitro-request-runtime-disposer');
// typecast: symbol-keyed global slots are private to the Nitro adapter and survive bundle chunk splits between _libs/ and _ssr/.
const nitroGlobalState = globalThis as typeof globalThis & {
  [nitroRequestRuntimesKey]?: WeakMap<Request, ArchimancyServerRequestRuntime>;
  [nitroRequestBasePathsKey]?: WeakMap<Request, string>;
  [resolverDisposerKey]?: () => void;
};
function sharedNitroWeakMap<TValue>(
  key: typeof nitroRequestRuntimesKey | typeof nitroRequestBasePathsKey,
): WeakMap<Request, TValue> {
  // typecast: each symbol-keyed global slot stores one WeakMap value type shared across Nitro bundle chunks.
  const existing = nitroGlobalState[key] as WeakMap<Request, TValue> | undefined;
  if (existing) return existing;
  const created = new WeakMap<Request, TValue>();
  // typecast: stores the newly initialized WeakMap in its matching private global symbol slot.
  (nitroGlobalState as Record<symbol, unknown>)[key] = created;
  return created;
}
const nitroRequestRuntimes = sharedNitroWeakMap<ArchimancyServerRequestRuntime>(nitroRequestRuntimesKey);
const nitroRequestBasePaths = sharedNitroWeakMap<string>(nitroRequestBasePathsKey);
const hopByHopHeaders = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Connects Nitro's native async request context to the framework-neutral Archimancy server runtime. */
export function installArchimancyNitroRequestRuntime(options: ArchimancyNitroRequestRuntimeOptions): () => void {
  // typecast: the symbol-keyed global slot is private to the adapter and contains only the prior resolver disposer.
  const globalState = globalThis as typeof globalThis & { [resolverDisposerKey]?: () => void };
  globalState[resolverDisposerKey]?.();
  const dispose = installArchimancyServerRequestRuntimeResolver(() => {
    let request: Request;
    try {
      // biome-ignore lint/correctness/useHookAtTopLevel: Nitro's useRequest reads async request context; it is not a React hook.
      request = useRequest();
    } catch {
      return undefined;
    }
    const existing = nitroRequestRuntimes.get(request);
    if (existing) return existing;
    const basePath = (options.basePath ?? '/__archimancy/v1').replace(/\/+$/u, '');
    const fetch = gatewayFetch(options.gateway, request);
    const runtime: ArchimancyServerRequestRuntime = {
      request,
      fetch,
      queryClient: new ApplicationQueryClient(createHttpApplicationQueryTransport({
        baseUrl: new URL(basePath, request.url).href,
        fetch,
      })),
      commandClient: new ApplicationCommandClient(createHttpApplicationCommandTransport({
        baseUrl: new URL(basePath, request.url).href,
        fetch,
      })),
      runtimeClient: createHttpApplicationRuntimeTransport({
        baseUrl: new URL(basePath, request.url).href,
        fetch,
      }),
    };
    nitroRequestRuntimes.set(request, runtime);
    nitroRequestBasePaths.set(request, basePath);
    return runtime;
  });
  globalState[resolverDisposerKey] = dispose;
  return () => {
    if (globalState[resolverDisposerKey] === dispose) delete globalState[resolverDisposerKey];
    dispose();
  };
}

/**
 * Loads the provider-neutral identity session through the active request's
 * in-process gateway. The browser never sees provider cookies or native
 * identity payloads, and SSR does not need to loop through the public ingress.
 */
export async function loadApplicationIdentitySession(): Promise<ApplicationIdentitySessionView> {
  const runtime = currentArchimancyServerRequest();
  const basePath = nitroRequestBasePaths.get(runtime.request) ?? '/__archimancy/v1';
  const client = createApplicationIdentityClient({
    baseUrl: new URL(`${basePath}/identity`, runtime.request.url).href,
    ...(runtime.fetch ? { fetch: runtime.fetch } : {}),
  });
  return client.session();
}

export interface ArchimancyForwardingGatewayOptions {
  /** Loopback origin of an already running Archimancy application, e.g. `http://127.0.0.1:4100`. */
  readonly origin: string;
  /** Test seam; defaults to the global fetch. */
  readonly fetch?: typeof globalThis.fetch;
}

/**
 * Development gateway that forwards Archimancy requests to an already running
 * application, so the Vite server serves only the UI with HMR while the
 * application's runtime, data and providers stay in that application. Request
 * and redirect origins are rewritten between the two loopback origins.
 */
export function createArchimancyForwardingGateway(options: ArchimancyForwardingGatewayOptions): ArchimancyNitroGateway {
  const upstream = archimancyDevelopmentApplicationOrigin(options.origin);
  const send = options.fetch ?? globalThis.fetch;
  return {
    async handle(request: Request): Promise<Response> {
      const source = new URL(request.url);
      const target = new URL(source.pathname + source.search, upstream);
      const headers = new Headers();
      for (const [name, value] of request.headers.entries()) {
        const key = name.toLowerCase();
        if (hopByHopHeaders.has(key)) continue;
        if (key === 'origin' && value === source.origin) headers.set(name, upstream);
        else if (key === 'referer' && value.startsWith(`${source.origin}/`)) headers.set(name, upstream + value.slice(source.origin.length));
        else headers.append(name, value);
      }
      headers.set('x-forwarded-host', source.host);
      headers.set('x-forwarded-proto', source.protocol.replace(':', ''));
      // Archimancy requests are small and bounded; a buffered body is sent with its length, because a
      // chunked (streamed) request body is refused by the application host's request reader.
      const body = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null
        ? await request.arrayBuffer() : undefined;
      const response = await send(target, {
        method: request.method,
        headers,
        redirect: 'manual',
        signal: request.signal,
        ...(body ? { body } : {}),
      });
      const responseHeaders = new Headers();
      for (const [name, value] of response.headers.entries()) {
        const key = name.toLowerCase();
        // fetch already decoded the body; the length and encoding no longer describe it.
        if (hopByHopHeaders.has(key) || key === 'content-encoding' || key === 'set-cookie') continue;
        if (key === 'location' && value.startsWith(upstream)) responseHeaders.set(name, source.origin + value.slice(upstream.length));
        else responseHeaders.append(name, value);
      }
      for (const cookie of response.headers.getSetCookie()) responseHeaders.append('set-cookie', cookie);
      return new Response(request.method === 'HEAD' ? null : response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
      });
    },
  };
}

function gatewayFetch(gateway: ArchimancyNitroGateway, sourceRequest: Request): typeof globalThis.fetch {
  const request = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const outbound = new Request(input, init);
    const headers = new Headers();
    for (const [name, value] of sourceRequest.headers.entries()) {
      if (!hopByHopHeaders.has(name.toLowerCase())) headers.append(name, value);
    }
    for (const [name, value] of outbound.headers.entries()) {
      if (!hopByHopHeaders.has(name.toLowerCase())) headers.set(name, value);
    }
    return gateway.handle(new Request(outbound, { headers }));
  };
  // Node 22's fetch implementation does not expose the optional preconnect
  // helper present in newer DOM typings. Do not let that optimization prevent
  // SSR from constructing its authenticated request-scoped transport.
  const preconnect = Reflect.get(globalThis.fetch, 'preconnect');
  return Object.assign(request, typeof preconnect === 'function'
    ? { preconnect: preconnect.bind(globalThis.fetch) }
    : {}) as typeof globalThis.fetch;
}

const DEFAULT_SSR_MIN_COMPRESS_BYTES = 1_024;
const SSR_HTML_CONTENT_TYPE = /^text\/html(?:\s*;|$)/iu;

export interface ArchimancySsrResponseOptions {
  /** Compress uncompressed `text/html` SSR responses >= `minCompressBytes` using `br`/`gzip`. Defaults to `true`. */
  readonly compress?: boolean;
  /** Append `ssr;dur=<ms>` to `Server-Timing` on `text/html` SSR responses. Defaults to `true`. */
  readonly serverTiming?: boolean;
  /** Minimum uncompressed byte threshold before applying `br`/`gzip`. Defaults to `1024` (1 KiB). */
  readonly minCompressBytes?: number;
}

/**
 * Onion middleware helper for Nitro/TanStack Start that adds `Server-Timing`
 * and streaming-safe `br`/`gzip` compression to dynamic `text/html` SSR
 * responses while leaving static assets, API/query JSON, SSE streams, and
 * already-encoded responses untouched.
 */
export async function handleArchimancySsrResponse<TResult>(
  request: Request,
  next: () => TResult | Promise<TResult>,
  options: ArchimancySsrResponseOptions = {},
): Promise<TResult | Response> {
  const startedAt = performance.now();
  const result = await next();
  if (!(result instanceof Response)) return result;
  return compressArchimancySsrResponse(request, result, { ...options, startedAt });
}

/**
 * Applies `Server-Timing` and optional streaming-safe `br`/`gzip` compression
 * to an uncompressed dynamic `text/html` `Response`. Non-HTML responses are
 * returned untouched; already-encoded responses are never double-compressed.
 */
export async function compressArchimancySsrResponse(
  request: Request,
  response: Response,
  options: ArchimancySsrResponseOptions & { readonly startedAt?: number } = {},
): Promise<Response> {
  const contentType = response.headers.get('content-type');
  if (!contentType || !SSR_HTML_CONTENT_TYPE.test(contentType)) return response;

  const shouldCompress = options.compress !== false;
  const shouldTime = options.serverTiming !== false;
  if (!shouldCompress && !shouldTime) return response;

  const minCompressBytes = normalizeMinCompressBytes(options.minCompressBytes);
  const headers = new Headers(response.headers);
  const ssrStartedAt = shouldTime && !hasServerTimingMetric(headers.get('server-timing'), 'ssr')
    ? options.startedAt
    : undefined;
  if (ssrStartedAt !== undefined) {
    appendServerTiming(headers, `ssr;dur=${Math.max(0, performance.now() - ssrStartedAt).toFixed(1)}`);
  }

  const alreadyEncoded = headers.has('content-encoding');
  const noBodyStatus = response.status === 204 || response.status === 304 || (response.status >= 100 && response.status < 200);
  if (!shouldCompress || alreadyEncoded || request.method === 'HEAD' || noBodyStatus || response.body === null) {
    if (ssrStartedAt === undefined) return response;
    return cloneSsrResponse(response.body, response, headers);
  }

  appendVary(headers, 'Accept-Encoding');

  const encoding = selectSsrEncoding(request.headers.get('accept-encoding'));
  if (!encoding) {
    return cloneSsrResponse(response.body, response, headers);
  }

  const declaredLengthHeader = headers.get('content-length');
  if (declaredLengthHeader !== null && /^\d+$/u.test(declaredLengthHeader.trim())) {
    const declaredLength = Number(declaredLengthHeader.trim());
    if (declaredLength < minCompressBytes) {
      return cloneSsrResponse(response.body, response, headers);
    }
  }

  // Probe only until the threshold is crossed (or EOF) so streaming SSR shells
  // (> 1 KiB) begin streaming compressed chunks immediately without buffering
  // the entire document behind slow Suspense boundaries.
  const reader = response.body.getReader();
  const bufferedChunks: Uint8Array[] = [];
  let bufferedBytes = 0;
  let streamEnded = false;
  try {
    while (bufferedBytes < minCompressBytes) {
      const next = await reader.read();
      if (next.done) {
        streamEnded = true;
        break;
      }
      if (next.value.byteLength > 0) {
        bufferedChunks.push(next.value);
        bufferedBytes += next.value.byteLength;
      }
    }
  } catch (error) {
    reader.releaseLock();
    throw error;
  }

  if (streamEnded) {
    reader.releaseLock();
    const raw = concatChunks(bufferedChunks, bufferedBytes);
    if (raw.byteLength < minCompressBytes) {
      return cloneSsrResponse(raw as BodyInit, response, headers);
    }
    const compressed = encoding === 'br'
      ? brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
      : gzipSync(raw, { level: 6 });
    if (compressed.byteLength >= raw.byteLength) {
      return cloneSsrResponse(raw as BodyInit, response, headers);
    }
    headers.set('content-encoding', encoding);
    headers.set('content-length', String(compressed.byteLength));
    weakenStrongEtag(headers);
    return cloneSsrResponse(compressed as BodyInit, response, headers);
  }

  headers.set('content-encoding', encoding);
  headers.delete('content-length');
  weakenStrongEtag(headers);
  const compressedStream = createStreamingCompressedBody(bufferedChunks, reader, encoding);
  return cloneSsrResponse(compressedStream, response, headers);
}

function cloneSsrResponse(body: BodyInit | null, source: Response, headers: Headers): Response {
  return new Response(body, {
    status: source.status,
    statusText: source.statusText,
    headers,
  });
}

function normalizeMinCompressBytes(value: number | undefined): number {
  if (value === undefined) return DEFAULT_SSR_MIN_COMPRESS_BYTES;
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_SSR_MIN_COMPRESS_BYTES;
}

function selectSsrEncoding(acceptEncoding: string | null): 'br' | 'gzip' | undefined {
  if (acceptsSsrEncoding(acceptEncoding, 'br')) return 'br';
  if (acceptsSsrEncoding(acceptEncoding, 'gzip')) return 'gzip';
  return undefined;
}

function acceptsSsrEncoding(header: string | null, token: 'br' | 'gzip'): boolean {
  if (!header) return false;
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';');
    if (rawName?.trim() !== token) continue;
    const qParam = params.map((item) => item.trim()).find((item) => item.startsWith('q='));
    if (qParam) {
      const quality = Number(qParam.slice(2));
      if (!Number.isFinite(quality) || quality <= 0) return false;
    }
    return true;
  }
  return false;
}

function hasServerTimingMetric(header: string | null, metricName: string): boolean {
  if (!header) return false;
  const target = metricName.toLowerCase();
  for (const part of header.split(',')) {
    const token = part.split(';', 1)[0]?.trim().toLowerCase();
    if (token === target) return true;
  }
  return false;
}

function appendServerTiming(headers: Headers, entry: string): void {
  const existing = headers.get('server-timing');
  headers.set('server-timing', existing ? `${existing}, ${entry}` : entry);
}

function appendVary(headers: Headers, token: string): void {
  const existing = headers.get('vary');
  if (!existing) {
    headers.set('vary', token);
    return;
  }
  const values = existing.split(',').map((item) => item.trim()).filter(Boolean);
  if (values.includes('*') || values.some((item) => item.toLowerCase() === token.toLowerCase())) return;
  headers.set('vary', [...values, token].join(', '));
}

function weakenStrongEtag(headers: Headers): void {
  const etag = headers.get('etag');
  if (etag && !etag.startsWith('W/')) {
    headers.set('etag', `W/${etag}`);
  }
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1 && chunks[0]) return chunks[0];
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function createStreamingCompressedBody(
  initialChunks: readonly Uint8Array[],
  reader: ReadableStreamDefaultReader<Uint8Array>,
  encoding: 'br' | 'gzip',
): ReadableStream<Uint8Array> {
  const compressor = encoding === 'br'
    ? createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
    : createGzip({ level: 6 });
  const flushMode = encoding === 'br'
    ? zlibConstants.BROTLI_OPERATION_FLUSH
    : zlibConstants.Z_SYNC_FLUSH;
  let closed = false;
  let pumping = false;

  const writeChunk = async (chunk: Uint8Array): Promise<void> => {
    if (chunk.byteLength === 0 || closed) return;
    if (!compressor.write(chunk)) {
      await new Promise<void>((resolve) => {
        const onReady = () => {
          compressor.off('drain', onReady);
          compressor.off('close', onReady);
          compressor.off('error', onReady);
          resolve();
        };
        compressor.once('drain', onReady);
        compressor.once('close', onReady);
        compressor.once('error', onReady);
      });
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      compressor.on('data', (chunk: Buffer) => {
        if (!closed) controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      });
      compressor.on('end', () => {
        if (!closed) {
          closed = true;
          controller.close();
        }
      });
      compressor.on('error', (error: Error) => {
        if (!closed) {
          closed = true;
          controller.error(error);
        }
      });

      const pump = async () => {
        if (pumping) return;
        pumping = true;
        try {
          for (const chunk of initialChunks) {
            if (closed) return;
            await writeChunk(chunk);
          }
          if (!closed) compressor.flush(flushMode);
          while (!closed) {
            const next = await reader.read();
            if (next.done) break;
            if (closed) return;
            if (next.value.byteLength > 0) {
              await writeChunk(next.value);
              if (!closed) compressor.flush(flushMode);
            }
          }
          if (!closed) compressor.end();
        } catch (error) {
          if (!closed) {
            closed = true;
            compressor.destroy();
            controller.error(error);
          }
        } finally {
          reader.releaseLock();
        }
      };
      void pump();
    },
    cancel(reason) {
      closed = true;
      compressor.destroy();
      return reader.cancel(reason).catch(() => undefined);
    },
  });
}
