/**
 * Records the fetch and XHR exchanges a page makes during a browser session, bounded and redacted, so an
 * application can see which machine-readable endpoints a site's own code calls (method, URL, parameters,
 * response type and a bounded body). It records over any CDP session the application already drives; it
 * never adds headers, never replays a request and never stores credentials: cookies, authorization and any
 * header or query parameter the caller names are replaced before a record leaves the recorder.
 */

/** The two calls a recorder needs from a CDP client attached to one page target. */
export interface BrowserCdpSession {
  send(method: string, params?: Readonly<Record<string, unknown>>): Promise<unknown>;
  /** Subscribes to one CDP event; returns the unsubscribe function. */
  on(event: string, listener: (params: unknown) => void): () => void;
}

export type BrowserNetworkResourceType = 'Fetch' | 'XHR' | 'Document' | 'EventSource' | 'WebSocket' | 'Other';

export interface BrowserNetworkRecordingOptions {
  /** Resource types to keep; defaults to fetch and XHR. */
  readonly resourceTypes?: readonly BrowserNetworkResourceType[];
  /** At most this many exchanges (default 200, at most 2,000); later ones are counted as dropped. */
  readonly maximumExchanges?: number;
  /** Response and request bodies are cut at this many UTF-8 bytes (default 65,536, at most 1 MiB). */
  readonly maximumBodyBytes?: number;
  /** Only these response media types keep a body (default JSON, GraphQL responses and plain text). */
  readonly bodyMediaTypes?: readonly string[];
  /** Further header names to redact, case-insensitive. */
  readonly redactHeaders?: readonly string[];
  /** Query and form parameter names to redact, case-insensitive. */
  readonly redactParameters?: readonly string[];
}

export interface BrowserNetworkExchange {
  readonly method: string;
  readonly url: string;
  readonly resourceType: string;
  readonly requestHeaders: Readonly<Record<string, string>>;
  readonly requestBody?: { readonly text: string; readonly truncated: boolean };
  readonly status?: number;
  readonly mediaType?: string;
  readonly responseHeaders?: Readonly<Record<string, string>>;
  readonly responseBody?: { readonly text: string; readonly truncated: boolean; readonly base64: boolean };
  readonly failed?: string;
}

export interface BrowserNetworkRecording {
  readonly exchanges: readonly BrowserNetworkExchange[];
  readonly dropped: number;
}

/** Always redacted, whatever the caller names. */
export const browserNetworkSensitiveHeaders: readonly string[] = Object.freeze([
  'authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-csrf-token', 'x-xsrf-token',
]);
const redacted = '[redacted]';
const defaultBodyTypes = ['application/json', 'application/graphql-response+json', 'application/ld+json', 'text/plain'];

const record = (value: unknown): Record<string, unknown> =>
  // typecast: CDP event and reply payloads are untyped JSON objects; every member is read as unknown and checked.
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;

function bounded(value: string, limit: number): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength <= limit) return { text: value, truncated: false };
  // Cut on a code point boundary: decode the prefix leniently and drop a trailing partial character.
  return { text: new TextDecoder().decode(bytes.subarray(0, limit)).replace(/�$/u, ''), truncated: true };
}

/** Starts recording on a session; `stop()` waits for pending bodies, unsubscribes and returns the record. */
export async function recordBrowserNetwork(session: BrowserCdpSession, options: BrowserNetworkRecordingOptions = {}) {
  const types = new Set<string>(options.resourceTypes ?? ['Fetch', 'XHR']);
  const maximumExchanges = Math.min(Math.max(1, options.maximumExchanges ?? 200), 2_000);
  const maximumBodyBytes = Math.min(Math.max(0, options.maximumBodyBytes ?? 65_536), 1_048_576);
  const bodyTypes = (options.bodyMediaTypes ?? defaultBodyTypes).map(type => type.toLowerCase());
  const sensitive = new Set([...browserNetworkSensitiveHeaders, ...(options.redactHeaders ?? [])].map(name => name.toLowerCase()));
  const parameters = new Set((options.redactParameters ?? []).map(name => name.toLowerCase()));
  const headers = (value: unknown): Record<string, string> => Object.fromEntries(Object.entries(record(value))
    .filter(([, header]) => typeof header === 'string')
    .map(([name, header]) => [name.toLowerCase(), sensitive.has(name.toLowerCase()) ? redacted : String(header)]));
  const url = (value: string): string => {
    const parsed = URL.parse(value);
    if (!parsed) return value;
    parsed.username = '';
    parsed.password = '';
    for (const name of [...parsed.searchParams.keys()]) if (parameters.has(name.toLowerCase())) parsed.searchParams.set(name, redacted);
    return parsed.href;
  };
  const form = (body: string, mediaType: string | undefined): string => {
    if (!parameters.size || !mediaType?.toLowerCase().startsWith('application/x-www-form-urlencoded')) return body;
    const values = new URLSearchParams(body);
    for (const name of [...values.keys()]) if (parameters.has(name.toLowerCase())) values.set(name, redacted);
    return values.toString();
  };

  const exchanges = new Map<string, BrowserNetworkExchange & { order: number }>();
  const pending = new Set<Promise<void>>();
  let dropped = 0;
  let order = 0;
  let stopped = false;
  const update = (id: string, patch: Partial<BrowserNetworkExchange>) => {
    const current = exchanges.get(id);
    if (current) exchanges.set(id, { ...current, ...patch });
  };
  const track = (work: Promise<void>) => {
    pending.add(work);
    void work.finally(() => pending.delete(work));
  };

  const unsubscribe = [
    session.on('Network.requestWillBeSent', (raw) => {
      if (stopped) return;
      const event = record(raw);
      const id = text(event.requestId);
      const request = record(event.request);
      const type = text(event.type) ?? 'Other';
      if (!id || !types.has(type) || exchanges.has(id)) return;
      if (exchanges.size >= maximumExchanges) { dropped++; return; }
      const requestHeaders = headers(request.headers);
      const postData = text(request.postData);
      exchanges.set(id, {
        order: order++, method: text(request.method) ?? 'GET', url: url(text(request.url) ?? ''), resourceType: type, requestHeaders,
        ...(postData !== undefined ? { requestBody: bounded(form(postData, requestHeaders['content-type']), maximumBodyBytes) } : {}),
      });
    }),
    session.on('Network.responseReceived', (raw) => {
      const event = record(raw);
      const id = text(event.requestId);
      const response = record(event.response);
      if (!id) return;
      const status = response.status;
      const mediaType = text(response.mimeType);
      update(id, {
        ...(typeof status === 'number' ? { status } : {}),
        ...(mediaType ? { mediaType } : {}),
        responseHeaders: headers(response.headers),
      });
    }),
    session.on('Network.loadingFinished', (raw) => {
      const id = text(record(raw).requestId);
      const exchange = id ? exchanges.get(id) : undefined;
      if (!id || !exchange || !maximumBodyBytes) return;
      const mediaType = exchange.mediaType?.toLowerCase() ?? '';
      if (!bodyTypes.some(type => mediaType === type || mediaType.startsWith(`${type};`))) return;
      track((async () => {
        const reply = record(await session.send('Network.getResponseBody', { requestId: id }).catch(() => undefined));
        const body = text(reply.body);
        if (body === undefined) return;
        const base64 = reply.base64Encoded === true;
        update(id, { responseBody: { ...bounded(body, maximumBodyBytes), base64 } });
      })());
    }),
    session.on('Network.loadingFailed', (raw) => {
      const event = record(raw);
      const id = text(event.requestId);
      if (id) update(id, { failed: text(event.errorText) ?? 'failed' });
    }),
  ];
  await session.send('Network.enable', {});

  const current = async (): Promise<BrowserNetworkRecording> => {
    await Promise.allSettled([...pending]);
    return {
      exchanges: [...exchanges.values()].sort((left, right) => left.order - right.order).map(({ order: _, ...exchange }) => exchange),
      dropped,
    };
  };
  return {
    /** What has been recorded so far, with the bodies already being read; recording continues. */
    snapshot: current,
    async stop(): Promise<BrowserNetworkRecording> {
      stopped = true;
      const recording = await current();
      for (const off of unsubscribe) off();
      return recording;
    },
  };
}
