// typecast-file-boundary: Ory response payloads are validated by endpoint-specific decoders before typed transport use.
import { isTrustedOryAdapterError, trustOryAdapterError } from './provenance.js';

/**
 * An injected fetch must return the platform's branded Response object. The
 * transport accepts this seam for deterministic tests and local adapters, but
 * response-like objects are rejected before status, headers, or body data can
 * affect Ory error provenance.
 */
export type OryFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface OryHttpTransportOptions {
  readonly fetch?: OryFetch;
  readonly timeoutMs?: number;
  readonly maximumResponseBytes?: number;
}

export class OryAdapterError extends Error {
  readonly code:
    | 'ORY_UNAVAILABLE'
    | 'ORY_UNAUTHORIZED'
    | 'ORY_RESPONSE_INVALID'
    | 'ORY_REQUEST_REJECTED'
    | 'ORY_CANCELLED'
    | 'ORY_TIMEOUT';
  readonly status: number | undefined;
  /** Optional sanitized machine-readable provider error identifier (e.g. `self_service_flow_disabled`). */
  readonly providerErrorId: string | undefined;

  constructor(
    code: OryAdapterError['code'],
    message: string,
    status?: number,
    providerErrorId?: string,
  ) {
    super(message);
    this.name = 'OryAdapterError';
    this.code = code;
    this.status = status;
    this.providerErrorId = providerErrorId;
  }
}

export class OryHttpTransport {
  readonly #fetch: OryFetch;
  readonly #timeoutMs: number;
  readonly #maximumResponseBytes: number;

  constructor(options: OryHttpTransportOptions = {}) {
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeoutMs = boundedInteger(
      options.timeoutMs ?? 10_000,
      'Ory timeoutMs',
      100,
      120_000,
    );
    this.#maximumResponseBytes = boundedInteger(
      options.maximumResponseBytes ?? 2 * 1024 * 1024,
      'Ory maximumResponseBytes',
      1024,
      20 * 1024 * 1024,
    );
  }

  async request(
    url: URL,
    init: RequestInit = {},
    expected: readonly number[] = [200],
  ): Promise<{
    readonly response: Response;
    readonly json?: Readonly<Record<string, unknown>>;
    /** Set instead of `json` when the provider answered with a JSON array. */
    readonly list?: readonly unknown[];
  }> {
    if (init.signal?.aborted) {
      throw transportError('ORY_CANCELLED', 'Ory request was cancelled.');
    }
    const controller = new AbortController();
    const abort = () => controller.abort(init.signal?.reason);
    init.signal?.addEventListener('abort', abort, { once: true });
    if (init.signal?.aborted) abort();
    const timeout = setTimeout(
      () => controller.abort(new Error(`Ory request exceeded ${this.#timeoutMs}ms.`)),
      this.#timeoutMs,
    );
    let response: Response;
    let bytes: Uint8Array;
    let inspected: BrandedResponseSnapshot | undefined;
    try {
      controller.signal.throwIfAborted();
      response = await this.#fetch(url, {
        ...init,
        signal: controller.signal,
        redirect: init.redirect ?? 'manual',
      });
      controller.signal.throwIfAborted();
      inspected = inspectBrandedResponse(response);
      if (!inspected) {
        throw transportError(
          'ORY_UNAVAILABLE',
          'Ory fetch returned a non-platform response.',
        );
      }
      bytes = await readBoundedBody(
        inspected.body,
        this.#maximumResponseBytes,
        controller.signal,
        inspected.status,
      );
      controller.signal.throwIfAborted();
    } catch (error) {
      if (controller.signal.aborted) {
        if (init.signal?.aborted) {
          throw transportError(
            'ORY_CANCELLED',
            'Ory request was cancelled.',
          );
        }
        throw transportError(
          'ORY_TIMEOUT',
          `Ory request exceeded ${this.#timeoutMs}ms.`,
        );
      }
      if (isTrustedOryAdapterError(error)) throw error;
      throw transportError(
        'ORY_UNAVAILABLE',
        error instanceof Error ? error.message : 'Ory request failed.',
      );
    } finally {
      clearTimeout(timeout);
      init.signal?.removeEventListener('abort', abort);
    }
    if (!inspected) {
      throw transportError(
        'ORY_UNAVAILABLE',
        'Ory response inspection did not produce a platform snapshot.',
      );
    }
    let json: Readonly<Record<string, unknown>> | undefined;
    let list: readonly unknown[] | undefined;
    if (bytes.byteLength > 0) {
      const contentType = inspectedResponseHeader(inspected.headers, 'content-type');
      if (contentType.includes('application/json')) {
        try {
          const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
          if (Array.isArray(parsed)) list = parsed;
          else if (!parsed || typeof parsed !== 'object') throw new Error('expected object');
          else json = parsed as Readonly<Record<string, unknown>>;
        } catch {
          throw transportError(
            'ORY_RESPONSE_INVALID',
            'Ory returned malformed JSON.',
            inspected.status,
          );
        }
      }
    }
    if (!expected.includes(inspected.status)) {
      const rawError = json?.error;
      const rawErrorId = rawError && typeof rawError === 'object' && !Array.isArray(rawError)
        ? Reflect.get(rawError, 'id')
        : undefined;
      const providerErrorId = typeof rawErrorId === 'string' && /^[a-z0-9_.-]{1,64}$/iu.test(rawErrorId)
        ? rawErrorId
        : undefined;
      throw transportError(
        inspected.status === 401 || inspected.status === 403
          ? 'ORY_UNAUTHORIZED'
          : inspected.status >= 500
            ? 'ORY_UNAVAILABLE'
            : 'ORY_REQUEST_REJECTED',
        publicOryError(inspected.status),
        inspected.status,
        providerErrorId,
      );
    }
    const permitsBody =
      inspected.status !== 204
      && inspected.status !== 205
      && inspected.status !== 304;
    return {
      response: new Response(
          permitsBody ? Uint8Array.from(bytes).buffer : null,
          {
        status: inspected.status,
        statusText: inspected.statusText,
        headers: inspected.headers,
        },
      ),
      ...(json ? { json } : {}),
      ...(list ? { list } : {}),
    };
  }
}

const responseStatusGetter = Object.getOwnPropertyDescriptor(Response.prototype, 'status')?.get;
const responseStatusTextGetter = Object.getOwnPropertyDescriptor(Response.prototype, 'statusText')?.get;
const responseHeadersGetter = Object.getOwnPropertyDescriptor(Response.prototype, 'headers')?.get;
const responseBodyGetter = Object.getOwnPropertyDescriptor(Response.prototype, 'body')?.get;
const headersGetMethod = Object.getOwnPropertyDescriptor(Headers.prototype, 'get')?.value;

type BrandedResponseSnapshot = {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Headers;
  readonly body: ReadableStream<Uint8Array> | null;
};

function inspectBrandedResponse(value: unknown): BrandedResponseSnapshot | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  try {
    if (!responseStatusGetter || !responseStatusTextGetter || !responseHeadersGetter || !responseBodyGetter) return undefined;
    const status: unknown = responseStatusGetter.call(value);
    const statusText: unknown = responseStatusTextGetter.call(value);
    const headers = responseHeadersGetter.call(value);
    const body = responseBodyGetter.call(value);
    if (!headersGetMethod) return undefined;
    headersGetMethod.call(headers, 'content-type');
    if (typeof status !== 'number' || typeof statusText !== 'string') return undefined;
    if (body !== null && typeof body !== 'object') return undefined;
    return {
      status,
      statusText,
      headers: headers as Headers,
      body: body as ReadableStream<Uint8Array> | null,
    };
  } catch {
    return undefined;
  }
}

function inspectedResponseHeader(headers: Headers, name: string): string {
  if (!headersGetMethod) return '';
  const value = headersGetMethod.call(headers, name);
  return typeof value === 'string' ? value : '';
}

async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  maximumResponseBytes: number,
  signal: AbortSignal,
  status: number,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) throw signal.reason;
      const { done, value } = await readWithAbort(reader, signal);
      if (done) break;
      total += value.byteLength;
      if (total > maximumResponseBytes) {
        await reader.cancel('Ory response exceeded the configured byte limit.');
        throw transportError(
          'ORY_RESPONSE_INVALID',
          `Ory response exceeded ${maximumResponseBytes} bytes.`,
          status,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function readWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<
  | { readonly done: true; readonly value?: undefined }
  | { readonly done: false; readonly value: Uint8Array }
> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => {
      void reader.cancel(signal.reason).then(
        () => reject(signal.reason),
        () => reject(signal.reason),
      );
    };
    signal.addEventListener('abort', abort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) reject(signal.reason);
        else if (result.done) resolve({ done: true });
        else resolve({ done: false, value: result.value });
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

export function normalizedOryBaseUrl(value: string, field: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== 'https:'
    && !(url.protocol === 'http:'
      && (url.hostname === 'localhost'
        || url.hostname === '127.0.0.1'
        || url.hostname.endsWith('.svc')
        || url.hostname.endsWith('.svc.cluster.local')))
  ) {
    throw new Error(`${field} must use HTTPS outside loopback or cluster-local service DNS.`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${field} must not contain credentials, query, or fragment.`);
  }
  url.pathname = `${url.pathname.replace(/\/+$/u, '')}/`;
  return url;
}

export function requiredOryString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw transportError(
      'ORY_RESPONSE_INVALID',
      `Ory response is missing ${field}.`,
    );
  }
  return value;
}

export function optionalOryString(
  value: unknown,
  field: string,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredOryString(value, field);
}

export function oryStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw transportError(
      'ORY_RESPONSE_INVALID',
      `Ory response ${field} must be a string array.`,
    );
  }
  return [...value] as string[];
}

function boundedInteger(
  value: number,
  field: string,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${field} must be an integer between ${minimum} and ${maximum}.`);
  }
  return value;
}

function transportError(
  code: OryAdapterError['code'],
  message: string,
  status?: number,
  providerErrorId?: string,
): OryAdapterError {
  return trustOryAdapterError(new OryAdapterError(code, message, status, providerErrorId));
}

function publicOryError(status: number): string {
  if (status === 401 || status === 403) return 'Ory rejected the supplied credential.';
  if (status === 404 || status === 410) return 'Ory flow or session is unavailable.';
  if (status === 429) return 'Ory rate limit was exceeded.';
  if (status >= 500) return 'Ory is unavailable.';
  return 'Ory rejected the request.';
}
