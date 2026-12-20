// typecast-file-boundary: signed admission and query schemas are validated before generic snapshot conversion.
import { createHttpApplicationQueryTransport, queryInputKey, type ApplicationQuerySnapshot } from '@archimancy/client';
import { type ApplicationAdmissionContextV1, type ApplicationRequestAdmission, type JsonObject, applicationRequestErrorFromResponse, applicationRequestErrorHeaderName, canonicalJsonV1String, canonicalJsonV1Value, validateApplicationAdmissionContextV1 } from '@archimancy/core';
import { nodeKeyedDigestBase64Url } from '@archimancy/runtime/node-integrity';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime/signed-envelope';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';

interface HttpQueryContract {
  readonly id: string;
  readonly audience: string;
  readonly endpoint: string;
  readonly inputSchema: JsonObject;
  readonly outputSchema: JsonObject;
  readonly timeoutMs: number;
  readonly maxResultBytes: number;
}
interface HttpQueryAdmission {
  readonly protocol: 'archimancy.http-query/v1';
  readonly audience: string;
  readonly query: string;
  readonly inputBinding?: string;
  /** Legacy unhashed input key accepted on verify during rolling upgrades. */
  readonly inputKey?: string;
  /** Exactly one of these: an admitted requester, or the internal operation that vouches for an anonymous one. */
  readonly admission?: ApplicationAdmissionContextV1;
  readonly anonymous?: { readonly operationId: string };
}
/** What a verified signed token means when no principal stands behind it: a workload read of a public query. */
export interface ApplicationHttpAnonymousQueryAdmission {
  readonly kind: 'anonymous-http-query';
  readonly operationId: string;
}
const header = 'x-archimancy-http-query';
const maximumLifetimeMs = 60_000;
const maximumDeclaredErrorBytes = 4 * 1024;

export class ApplicationHttpQueryRejectedError extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Native query gateway rejected the request.');
    this.name = 'ApplicationHttpQueryRejectedError';
    this.status = [401, 403, 429, 503].includes(status) ? status : 502;
  }
}

/** Compiler-owned bridge: preserve the authenticated HTTP principal and the gateway's actual snapshot. */
export function createApplicationHttpQueryRuntime(options: {
  readonly queries: readonly HttpQueryContract[];
  readonly admissionSecret: string;
  readonly fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  readonly now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const request = options.fetch ?? globalThis.fetch;
  const queries = new Map(options.queries.map(query => {
    const endpoint = new URL(query.endpoint);
    if (!query.id || !query.audience || !['http:', 'https:'].includes(endpoint.protocol)
      || endpoint.username || endpoint.password || endpoint.hash
      || !Number.isSafeInteger(query.timeoutMs) || query.timeoutMs < 1 || query.timeoutMs > maximumLifetimeMs
      || !Number.isSafeInteger(query.maxResultBytes) || query.maxResultBytes < 1 || !Number.isSafeInteger(query.maxResultBytes + 64 * 1024)) {
      throw new Error('archimancy-http-query-contract-invalid');
    }
    return [query.id, {
      ...query,
      input: normalizeSchema<object>({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: query.id + '.input' }, schema: query.inputSchema }, query.id + '.input'),
      output: normalizeSchema<object>({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: query.id + '.output' }, schema: query.outputSchema }, query.id + '.output'),
    }] as const;
  }));
  if (queries.size !== options.queries.length) throw new Error('archimancy-http-query-contract-duplicate');
  return {
    async snapshot<TInput, TValue>(queryId: string, input: TInput, source: ApplicationAdmissionContextV1, signal?: AbortSignal): Promise<ApplicationQuerySnapshot<TValue>> {
      const query = queries.get(queryId);
      if (!query) throw new Error('archimancy-http-query-undeclared: ' + queryId);
      const issuedAt = now().getTime();
      const admission = validateApplicationAdmissionContextV1(source, { now: issuedAt });
      if (admission.operation.transport !== 'http') throw new Error('archimancy-http-query-source-invalid');
      const normalized = query.input.validate(canonicalJsonV1Value(input));
      if (!normalized.ok) throw new Error('archimancy-http-query-input-invalid');
      const expiresAt = applicationHttpQueryAdmissionExpiry(admission, issuedAt, query.timeoutMs);
      if (expiresAt <= issuedAt) throw new Error('archimancy-http-query-source-expired');
      const expectedInputKey = queryInputKey(normalized.value);
      const inputKeyBytes = new TextEncoder().encode(expectedInputKey).byteLength;
      const admissionHeaders = await signApplicationHttpQueryAdmission({
        admissionSecret: options.admissionSecret, audience: query.audience, query: queryId,
        input: normalized.value, admission, issuedAt, expiresAt,
      });
      const timeout = AbortSignal.timeout(expiresAt - issuedAt);
      const transport = createHttpApplicationQueryTransport({
        maxSnapshotBytes: query.maxResultBytes + inputKeyBytes + 64 * 1024,
        fetch: (async (_url, init) => {
          const response = await request(query.endpoint, { ...init, redirect: 'error' });
          if (!response.ok) {
            const declared = await declaredGatewayError(response);
            if (declared) throw declared;
            throw new ApplicationHttpQueryRejectedError(response.status);
          }
          return response;
        }) as typeof globalThis.fetch,
        headers: admissionHeaders,
      });
      const snapshot = await transport.snapshot<unknown, unknown>(queryId, normalized.value, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const output = query.output.validate(canonicalJsonV1Value(snapshot.value));
      if (!output.ok || snapshot.inputKey !== expectedInputKey
        || new TextEncoder().encode(canonicalJsonV1String(output.ok ? output.value : null)).byteLength > query.maxResultBytes) {
        throw new Error('archimancy-http-query-response-invalid');
      }
      return { ...snapshot, value: output.value as TValue };
    },
  };
}

/** A signed admission never outlives the principal, the operation deadline or the call budget. */
export function applicationHttpQueryAdmissionExpiry(admission: ApplicationAdmissionContextV1, issuedAt: number, lifetimeMs: number): number {
  return Math.min(issuedAt + lifetimeMs,
    admission.principal.expiresAt ? Date.parse(admission.principal.expiresAt) : Infinity,
    admission.deadline ? Date.parse(admission.deadline) : Infinity);
}

/** Signs the workload admission an internal query gateway requires for one exact query and input.
 * Callers outside the runtime (for example an object gateway resolving a publication) use this
 * instead of forwarding the end user's credentials to an internal gateway. */
export async function signApplicationHttpQueryAdmission(options: {
  readonly admissionSecret: string;
  readonly audience: string;
  readonly query: string;
  readonly input: unknown;
  /** The admitted requester, or `{ anonymous }` naming the internal operation that reads a public query for an unauthenticated one. */
  readonly admission: ApplicationAdmissionContextV1 | { readonly anonymous: { readonly operationId: string } };
  readonly issuedAt: number;
  readonly expiresAt: number;
}): Promise<Readonly<Record<string, string>>> {
  const token = await codec(options.admissionSecret, options.issuedAt).sign({
    protocol: 'archimancy.http-query/v1', audience: options.audience, query: options.query,
    inputBinding: httpQueryInputBinding(options.admissionSecret, queryInputKey(options.input)),
    ...('anonymous' in options.admission ? { anonymous: options.admission.anonymous } : { admission: options.admission }),
  }, { issuedAt: options.issuedAt, expiresAt: options.expiresAt });
  return { [header]: token };
}

/** The gateway's declared client error keeps its status and code across
 * this internal hop. Any other response is cancelled unread. */
async function declaredGatewayError(response: Response) {
  if (response.headers.get(applicationRequestErrorHeaderName) !== 'declared' || response.status < 400 || response.status > 499) {
    await response.body?.cancel();
    return undefined;
  }
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      size += next.value.byteLength;
      if (size > maximumDeclaredErrorBytes) return undefined;
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return applicationRequestErrorFromResponse(response.status, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch {
    return undefined;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Invalid internal credentials fail closed; they must never fall back to public authentication. */
export async function verifyApplicationHttpQueryAdmission(options: {
  readonly request: Request;
  readonly admissionSecret: string;
  readonly audience: string;
  readonly query: string;
  readonly input: unknown;
  readonly allowedOperations: readonly string[];
  readonly now?: Date;
}): Promise<ApplicationRequestAdmission | ApplicationHttpAnonymousQueryAdmission | undefined> {
  const encoded = options.request.headers.get(header);
  if (encoded === null) return undefined;
  const now = (options.now ?? new Date()).getTime();
  const token = (await codec(options.admissionSecret, now).verify(encoded)).payload;
  const admission = token.admission ? validateApplicationAdmissionContextV1(token.admission, { now }) : undefined;
  const operationId = admission?.operation.id ?? token.anonymous?.operationId;
  const expectedInputKey = queryInputKey(options.input);
  const expectedInputBinding = httpQueryInputBinding(options.admissionSecret, expectedInputKey);
  const inputMatches = (token.inputBinding !== undefined || token.inputKey !== undefined)
    && (token.inputBinding === undefined || token.inputBinding === expectedInputBinding)
    && (token.inputKey === undefined || token.inputKey === expectedInputKey);
  if (options.request.method !== 'POST' || !new URL(options.request.url).pathname.endsWith('/snapshot')
    || token.audience !== options.audience || token.query !== options.query
    || !inputMatches
    || (admission && admission.operation.transport !== 'http')
    || operationId === undefined || !options.allowedOperations.includes(operationId)) {
    throw new Error('archimancy-http-query-admission-invalid');
  }
  if (!admission) return { kind: 'anonymous-http-query', operationId };
  return { principal: admission.principal, trustedContext: admission.trustedContext.values };
}

function codec(secret: string, now: number) {
  return createSignedEnvelopeCodec<HttpQueryAdmission>({
    purpose: 'archimancy.http-query-admission/v1',
    keys: staticSignedEnvelopeKeyProvider({ current: { id: 'http-query-current', key: signedEnvelopeUtf8Key(secret) } }),
    now: () => now, maximumLifetimeMs, maximumEncodedBytes: 64 * 1024,
    validatePayload(value) {
      if (!value || typeof value !== 'object' || Reflect.get(value, 'protocol') !== 'archimancy.http-query/v1'
        || typeof Reflect.get(value, 'audience') !== 'string' || typeof Reflect.get(value, 'query') !== 'string') {
        throw new Error('archimancy-http-query-token-invalid');
      }
      const inputBinding = Reflect.get(value, 'inputBinding');
      const legacyInputKey = Reflect.get(value, 'inputKey');
      if ((inputBinding === undefined && legacyInputKey === undefined)
        || (inputBinding !== undefined && !isOpaqueInputBinding(inputBinding))
        || (legacyInputKey !== undefined && typeof legacyInputKey !== 'string')) {
        throw new Error('archimancy-http-query-token-invalid');
      }
      const admitted = Reflect.get(value, 'admission');
      const anonymous = Reflect.get(value, 'anonymous');
      if ((admitted === undefined) === (anonymous === undefined)
        || (anonymous !== undefined && (!anonymous || typeof anonymous !== 'object' || typeof Reflect.get(anonymous, 'operationId') !== 'string'))) {
        throw new Error('archimancy-http-query-token-invalid');
      }
      if (admitted !== undefined) validateApplicationAdmissionContextV1(admitted, { now });
      return value as unknown as HttpQueryAdmission;
    },
  });
}

function httpQueryInputBinding(secret: string, inputKey: string): string {
  return nodeKeyedDigestBase64Url({
    key: secret,
    purpose: 'archimancy.http-query-admission.input/v1',
    value: inputKey,
  });
}

function isOpaqueInputBinding(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
}
