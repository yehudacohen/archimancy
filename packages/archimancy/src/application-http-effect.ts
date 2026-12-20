import { createHash, randomUUID } from 'node:crypto';

export type ApplicationHttpEffectMethod =
  | 'GET'
  | 'HEAD'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'OPTIONS';

export type ApplicationHttpEffectJournalMethod = ApplicationHttpEffectMethod | 'OPERATION';

export type ApplicationHttpEffectHeaderEntry = readonly [name: string, value: string];

export type ApplicationHttpEffectRedirectPolicy = 'manual' | 'error';

export type ApplicationHttpEffectAttemptStatus = 'pending' | 'completed' | 'failed' | 'indeterminate';

export interface ApplicationHttpEffectTlsPeerEvidence {
  readonly protocol: string;
  readonly cipher?: string;
  readonly alpnProtocol?: string;
  readonly authorized: boolean;
  readonly authorizationError?: string;
  readonly servername?: string;
  readonly peerSubject?: string;
  readonly peerIssuer?: string;
  readonly peerFingerprint256?: string;
  readonly leafCertificateSpkiHash?: string;
  readonly certificateChainHash?: string;
  readonly peerSerialNumber?: string;
  readonly validFrom?: string;
  readonly validTo?: string;
  readonly subjectAltName?: string;
  readonly handshakeStartedAt?: string;
  readonly validatedAt?: string;
}

export interface ApplicationHttpEffectPinnedAddress {
  readonly address: string;
  readonly family?: 4 | 6;
}

export interface ApplicationHttpEffectResponseHeaderValidationContext {
  readonly status: number;
  readonly statusText?: string;
  readonly headers: readonly ApplicationHttpEffectHeaderEntry[];
  readonly tlsPeer?: ApplicationHttpEffectTlsPeerEvidence;
  readonly remoteAddress?: string;
  readonly remotePort?: number;
}

export type ApplicationHttpEffectResponseHeaderValidator = (
  response: ApplicationHttpEffectResponseHeaderValidationContext,
) => void | Promise<void>;

export interface ApplicationHttpEffectResponseRecord {
  readonly status: number;
  readonly statusText?: string;
  readonly headers: readonly ApplicationHttpEffectHeaderEntry[];
  readonly body: Uint8Array;
  readonly bodySha256: string;
  readonly bodySizeBytes: number;
  readonly tlsPeer?: ApplicationHttpEffectTlsPeerEvidence;
  readonly remoteAddress?: string;
  readonly remotePort?: number;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly durationMs?: number;
}

export interface ApplicationHttpEffectFailureRecord {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly tlsPeer?: ApplicationHttpEffectTlsPeerEvidence;
}

export interface ApplicationHttpEffectAttemptRecord {
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly requestDigest: string;
  readonly method: ApplicationHttpEffectJournalMethod;
  readonly url: string;
  readonly requestHeaders: readonly ApplicationHttpEffectHeaderEntry[];
  readonly requestBodySha256: string;
  readonly requestBodySizeBytes: number;
  readonly status: ApplicationHttpEffectAttemptStatus;
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly durationMs?: number;
  readonly response?: ApplicationHttpEffectResponseRecord;
  readonly output?: Uint8Array;
  readonly outputSha256?: string;
  readonly outputSizeBytes?: number;
  readonly failure?: ApplicationHttpEffectFailureRecord;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ApplicationHttpEffectRequest {
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly method: ApplicationHttpEffectMethod;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string | readonly string[]>>;
  readonly body?: Uint8Array | string;
  readonly timeoutMs?: number;
  readonly maximumBytes?: number;
  readonly redirectPolicy?: ApplicationHttpEffectRedirectPolicy;
  readonly retryableStatuses?: readonly number[];
  readonly pinnedAddress?: ApplicationHttpEffectPinnedAddress;
  readonly validateResponseHeaders?: ApplicationHttpEffectResponseHeaderValidator;
  /**
   * Optional classifier marking an attempt as terminal `'indeterminate'` (refusing blind retries
   * until explicitly reconciled) instead of retryable `'failed'`.
   */
  readonly classifyIndeterminate?: (
    error: ApplicationHttpEffectTransportError,
    context: { readonly attemptId: string; readonly attemptNumber: number },
  ) => boolean;
  readonly signal?: AbortSignal;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ApplicationHttpEffectResult {
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly replayed: boolean;
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly requestDigest: string;
  readonly method: ApplicationHttpEffectMethod;
  readonly url: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationMs: number;
  readonly status: number;
  readonly statusText?: string;
  readonly headers: readonly ApplicationHttpEffectHeaderEntry[];
  readonly body: Uint8Array;
  readonly bodySha256: string;
  readonly bodySizeBytes: number;
  readonly tlsPeer?: ApplicationHttpEffectTlsPeerEvidence;
  readonly remoteAddress?: string;
  readonly remotePort?: number;
}

export interface ApplicationHttpEffectTransportRequest {
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly method: ApplicationHttpEffectMethod;
  readonly url: string;
  readonly headers: readonly ApplicationHttpEffectHeaderEntry[];
  readonly body?: Uint8Array;
  readonly timeoutMs: number;
  readonly maximumBytes: number;
  readonly redirectPolicy: ApplicationHttpEffectRedirectPolicy;
  readonly pinnedAddress?: ApplicationHttpEffectPinnedAddress;
  readonly validateResponseHeaders?: ApplicationHttpEffectResponseHeaderValidator;
  readonly signal?: AbortSignal;
}

export interface ApplicationHttpEffectTransport {
  execute(request: ApplicationHttpEffectTransportRequest): Promise<ApplicationHttpEffectResponseRecord>;
}

export interface BeginApplicationHttpEffectAttemptInput {
  readonly attemptId: string;
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly requestDigest: string;
  readonly method: ApplicationHttpEffectMethod;
  readonly url: string;
  readonly requestHeaders: readonly ApplicationHttpEffectHeaderEntry[];
  readonly requestBodySha256: string;
  readonly requestBodySizeBytes: number;
  readonly startedAt: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type BeginApplicationHttpEffectAttemptOutcome =
  | { readonly kind: 'replay'; readonly record: ApplicationHttpEffectAttemptRecord }
  | { readonly kind: 'attempt'; readonly record: ApplicationHttpEffectAttemptRecord };

export interface CompleteApplicationHttpEffectAttemptInput {
  readonly completedAt: string;
  readonly durationMs: number;
  readonly response: ApplicationHttpEffectResponseRecord;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface FailApplicationHttpEffectAttemptInput {
  readonly completedAt: string;
  readonly durationMs: number;
  readonly failure: ApplicationHttpEffectFailureRecord;
  readonly response?: ApplicationHttpEffectResponseRecord;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface MarkApplicationHttpEffectAttemptIndeterminateInput {
  readonly completedAt: string;
  readonly durationMs: number;
  readonly failure: ApplicationHttpEffectFailureRecord;
  readonly response?: ApplicationHttpEffectResponseRecord;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type ResolveIndeterminateApplicationHttpEffectAttemptInput =
  | ({ readonly outcome: 'completed' } & CompleteApplicationHttpEffectAttemptInput)
  | ({ readonly outcome: 'completed-operation' } & CompleteApplicationCompanionOperationInput)
  | ({ readonly outcome: 'failed' } & FailApplicationHttpEffectAttemptInput);

export interface BeginApplicationCompanionOperationInput {
  readonly attemptId: string;
  readonly scope: string;
  readonly idempotencyKey: string;
  /** Logical companion operation name (e.g. `'normalize-listing'`, `'authorize-destination'`). */
  readonly operation: string;
  readonly requestDigest: string;
  readonly payload?: Uint8Array | string;
  readonly startedAt: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface CompleteApplicationCompanionOperationInput {
  readonly completedAt: string;
  readonly durationMs: number;
  readonly output?: Uint8Array | string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type ApplicationHttpEffectJournalGuard<TContext = ApplicationHttpEffectAttemptRecord> = (
  context: TContext,
) => void | Promise<void>;

export interface ApplicationHttpEffectJournalStore {
  prepare?(): Promise<void>;
  beginAttempt(input: BeginApplicationHttpEffectAttemptInput): Promise<BeginApplicationHttpEffectAttemptOutcome>;
  completeAttempt(
    attemptId: string,
    input: CompleteApplicationHttpEffectAttemptInput,
    guard?: ApplicationHttpEffectJournalGuard<ApplicationHttpEffectAttemptRecord>,
  ): Promise<ApplicationHttpEffectAttemptRecord>;
  failAttempt(attemptId: string, input: FailApplicationHttpEffectAttemptInput): Promise<ApplicationHttpEffectAttemptRecord>;
  markAttemptIndeterminate?(
    attemptId: string,
    input: MarkApplicationHttpEffectAttemptIndeterminateInput,
  ): Promise<ApplicationHttpEffectAttemptRecord>;
  resolveIndeterminateAttempt?(
    attemptId: string,
    input: ResolveIndeterminateApplicationHttpEffectAttemptInput,
    guard?: ApplicationHttpEffectJournalGuard<ApplicationHttpEffectAttemptRecord>,
  ): Promise<ApplicationHttpEffectAttemptRecord>;
  beginOperation?(input: BeginApplicationCompanionOperationInput): Promise<BeginApplicationHttpEffectAttemptOutcome>;
  completeOperation?(
    attemptId: string,
    input: CompleteApplicationCompanionOperationInput,
    guard?: ApplicationHttpEffectJournalGuard<ApplicationHttpEffectAttemptRecord>,
  ): Promise<ApplicationHttpEffectAttemptRecord>;
  readAttempt(attemptId: string): Promise<ApplicationHttpEffectAttemptRecord | undefined>;
  listAttempts(scope: string, idempotencyKey: string): Promise<readonly ApplicationHttpEffectAttemptRecord[]>;
  close?(): Promise<void>;
}

export interface ApplicationHttpEffectDigestOptions {
  /** Lowercase header names excluded from requestDigest calculation. */
  readonly volatileHeaders?: readonly string[];
  /** Lowercase header names redacted when persisted in requestHeaders. */
  readonly redactHeaders?: readonly string[];
}

export interface JournalledHttpEffectRuntimeOptions {
  readonly store: ApplicationHttpEffectJournalStore;
  readonly transport: ApplicationHttpEffectTransport;
  readonly defaultTimeoutMs?: number;
  readonly defaultMaximumBytes?: number;
  readonly defaultRedirectPolicy?: ApplicationHttpEffectRedirectPolicy;
  readonly volatileHeaders?: readonly string[];
  readonly redactHeaders?: readonly string[];
  readonly generateAttemptId?: () => string;
  readonly now?: () => Date;
}

export interface ApplicationHttpEffectRuntime {
  execute(request: ApplicationHttpEffectRequest): Promise<ApplicationHttpEffectResult>;
  readAttempt(attemptId: string): Promise<ApplicationHttpEffectAttemptRecord | undefined>;
  listAttempts(scope: string, idempotencyKey: string): Promise<readonly ApplicationHttpEffectAttemptRecord[]>;
  close(): Promise<void>;
}

export const defaultApplicationHttpEffectVolatileHeaders: readonly string[] = Object.freeze([
  'date',
  'traceparent',
  'tracestate',
  'x-request-id',
  'x-correlation-id',
  'x-archimancy-attempt-id',
]);

export const defaultApplicationHttpEffectRedactedHeaders: readonly string[] = Object.freeze([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
]);

const validMethods = new Set<ApplicationHttpEffectMethod>([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

export type ApplicationHttpEffectConflictCode =
  | 'HTTP_EFFECT_REQUEST_DIGEST_CONFLICT'
  | 'HTTP_EFFECT_ATTEMPT_IN_PROGRESS'
  | 'HTTP_EFFECT_ATTEMPT_INDETERMINATE';

export class ApplicationHttpEffectConflictError extends Error {
  readonly code: ApplicationHttpEffectConflictCode;
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly existingAttemptId?: string;
  readonly expectedRequestDigest?: string;
  readonly actualRequestDigest?: string;

  constructor(options: {
    readonly code: ApplicationHttpEffectConflictCode;
    readonly message: string;
    readonly scope: string;
    readonly idempotencyKey: string;
    readonly existingAttemptId?: string;
    readonly expectedRequestDigest?: string;
    readonly actualRequestDigest?: string;
  }) {
    super(options.message);
    this.name = 'ApplicationHttpEffectConflictError';
    this.code = options.code;
    this.scope = options.scope;
    this.idempotencyKey = options.idempotencyKey;
    if (options.existingAttemptId !== undefined) this.existingAttemptId = options.existingAttemptId;
    if (options.expectedRequestDigest !== undefined) this.expectedRequestDigest = options.expectedRequestDigest;
    if (options.actualRequestDigest !== undefined) this.actualRequestDigest = options.actualRequestDigest;
  }
}

export class ApplicationHttpEffectTransportError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly indeterminate?: boolean;
  readonly attemptId?: string;
  readonly attemptNumber?: number;
  readonly tlsPeer?: ApplicationHttpEffectTlsPeerEvidence;
  readonly response?: ApplicationHttpEffectResponseRecord;

  constructor(options: {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly indeterminate?: boolean;
    readonly attemptId?: string;
    readonly attemptNumber?: number;
    readonly tlsPeer?: ApplicationHttpEffectTlsPeerEvidence;
    readonly response?: ApplicationHttpEffectResponseRecord;
    readonly cause?: unknown;
  }) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ApplicationHttpEffectTransportError';
    this.code = options.code;
    this.retryable = options.retryable;
    if (options.indeterminate !== undefined) this.indeterminate = options.indeterminate;
    if (options.attemptId !== undefined) this.attemptId = options.attemptId;
    if (options.attemptNumber !== undefined) this.attemptNumber = options.attemptNumber;
    if (options.tlsPeer !== undefined) this.tlsPeer = options.tlsPeer;
    if (options.response !== undefined) this.response = options.response;
  }
}

export function sha256BytesDigest(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export function normalizeApplicationHttpEffectHeaders(
  headers?: Readonly<Record<string, string | readonly string[]>>,
): readonly ApplicationHttpEffectHeaderEntry[] {
  if (!headers) return [];
  const entries: ApplicationHttpEffectHeaderEntry[] = [];
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.trim().toLowerCase();
    if (!name || /[\r\n:]/u.test(name)) {
      throw new Error(`HTTP_EFFECT_INVALID_HEADER: invalid header name ${JSON.stringify(rawName)}.`);
    }
    const values = typeof rawValue === 'string' ? [rawValue] : rawValue;
    for (const value of values) {
      if (/[\r\n]/u.test(value)) {
        throw new Error(`HTTP_EFFECT_INVALID_HEADER: header ${JSON.stringify(name)} contains control characters.`);
      }
      entries.push([name, value]);
    }
  }
  return entries;
}

export function redactApplicationHttpEffectHeaders(
  headers: readonly ApplicationHttpEffectHeaderEntry[],
  redactNames: readonly string[] = defaultApplicationHttpEffectRedactedHeaders,
): readonly ApplicationHttpEffectHeaderEntry[] {
  const redacted = new Set(redactNames.map((entry) => entry.trim().toLowerCase()));
  return headers.map(([name, value]) => [name, redacted.has(name) ? '[REDACTED]' : value]);
}

export function applicationHttpEffectBodyBytes(body?: Uint8Array | string): Uint8Array {
  if (body === undefined) return new Uint8Array(0);
  if (typeof body === 'string') return new TextEncoder().encode(body);
  return new Uint8Array(body);
}

export function canonicalApplicationHttpEffectUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`HTTP_EFFECT_INVALID_URL: ${JSON.stringify(rawUrl)} is not a valid URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`HTTP_EFFECT_INVALID_URL: protocol ${JSON.stringify(parsed.protocol)} is not supported.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('HTTP_EFFECT_INVALID_URL: embedded URL credentials are not allowed.');
  }
  return parsed.toString();
}

export function applicationHttpEffectRequestDigest(
  input: Pick<ApplicationHttpEffectRequest, 'method' | 'url' | 'headers' | 'body'>,
  options: ApplicationHttpEffectDigestOptions = {},
): {
  readonly requestDigest: string;
  readonly canonicalUrl: string;
  readonly bodyBytes: Uint8Array;
  readonly bodySha256: string;
  readonly headers: readonly ApplicationHttpEffectHeaderEntry[];
  readonly persistedHeaders: readonly ApplicationHttpEffectHeaderEntry[];
} {
  if (!validMethods.has(input.method)) {
    throw new Error(`HTTP_EFFECT_INVALID_METHOD: unsupported HTTP method ${JSON.stringify(input.method)}.`);
  }
  const canonicalUrl = canonicalApplicationHttpEffectUrl(input.url);
  const headers = normalizeApplicationHttpEffectHeaders(input.headers);
  const volatile = new Set(
    (options.volatileHeaders ?? defaultApplicationHttpEffectVolatileHeaders).map((name) => name.trim().toLowerCase()),
  );
  const canonicalHeaders = headers
    .filter(([name]) => !volatile.has(name))
    .map(([name, value]) => [name, value.trim()] as const)
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : 0));
  const bodyBytes = applicationHttpEffectBodyBytes(input.body);
  const bodySha256 = sha256BytesDigest(bodyBytes);
  const payload = JSON.stringify({
    v: 1,
    method: input.method,
    url: canonicalUrl,
    headers: canonicalHeaders,
    bodySha256,
    bodySizeBytes: bodyBytes.byteLength,
  });
  const requestDigest = `sha256:${createHash('sha256').update(payload).digest('hex')}`;
  const persistedHeaders = redactApplicationHttpEffectHeaders(headers, options.redactHeaders);
  return {
    requestDigest,
    canonicalUrl,
    bodyBytes,
    bodySha256,
    headers,
    persistedHeaders,
  };
}

function cloneResponse(response: ApplicationHttpEffectResponseRecord): ApplicationHttpEffectResponseRecord {
  return {
    status: response.status,
    ...(response.statusText !== undefined ? { statusText: response.statusText } : {}),
    headers: response.headers.map(([name, value]) => [name, value] as const),
    body: new Uint8Array(response.body),
    bodySha256: response.bodySha256,
    bodySizeBytes: response.bodySizeBytes,
    ...(response.tlsPeer !== undefined ? { tlsPeer: { ...response.tlsPeer } } : {}),
    ...(response.remoteAddress !== undefined ? { remoteAddress: response.remoteAddress } : {}),
    ...(response.remotePort !== undefined ? { remotePort: response.remotePort } : {}),
  };
}

function cloneAttemptRecord(record: ApplicationHttpEffectAttemptRecord): ApplicationHttpEffectAttemptRecord {
  return {
    attemptId: record.attemptId,
    attemptNumber: record.attemptNumber,
    scope: record.scope,
    idempotencyKey: record.idempotencyKey,
    requestDigest: record.requestDigest,
    method: record.method,
    url: record.url,
    requestHeaders: record.requestHeaders.map(([name, value]) => [name, value] as const),
    requestBodySha256: record.requestBodySha256,
    requestBodySizeBytes: record.requestBodySizeBytes,
    status: record.status,
    startedAt: record.startedAt,
    ...(record.completedAt !== undefined ? { completedAt: record.completedAt } : {}),
    ...(record.durationMs !== undefined ? { durationMs: record.durationMs } : {}),
    ...(record.response !== undefined ? { response: cloneResponse(record.response) } : {}),
    ...(record.output !== undefined ? { output: new Uint8Array(record.output) } : {}),
    ...(record.outputSha256 !== undefined ? { outputSha256: record.outputSha256 } : {}),
    ...(record.outputSizeBytes !== undefined ? { outputSizeBytes: record.outputSizeBytes } : {}),
    ...(record.failure !== undefined
      ? {
          failure: {
            code: record.failure.code,
            message: record.failure.message,
            retryable: record.failure.retryable,
            ...(record.failure.tlsPeer !== undefined ? { tlsPeer: { ...record.failure.tlsPeer } } : {}),
          },
        }
      : {}),
    ...(record.metadata !== undefined ? { metadata: structuredClone(record.metadata) } : {}),
  };
}

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} must be non-empty.`);
  return trimmed;
}

function requirePositiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return value;
}

function toResult(record: ApplicationHttpEffectAttemptRecord, replayed: boolean): ApplicationHttpEffectResult {
  if (
    record.status !== 'completed'
    || record.method === 'OPERATION'
    || !record.response
    || record.completedAt === undefined
    || record.durationMs === undefined
  ) {
    throw new Error(`HTTP_EFFECT_CORRUPT_RECORD: completed HTTP attempt ${record.attemptId} is missing response data.`);
  }
  const response = cloneResponse(record.response);
  return {
    attemptId: record.attemptId,
    attemptNumber: record.attemptNumber,
    replayed,
    scope: record.scope,
    idempotencyKey: record.idempotencyKey,
    requestDigest: record.requestDigest,
    method: record.method,
    url: record.url,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    durationMs: record.durationMs,
    status: response.status,
    ...(response.statusText !== undefined ? { statusText: response.statusText } : {}),
    headers: response.headers,
    body: response.body,
    bodySha256: response.bodySha256,
    bodySizeBytes: response.bodySizeBytes,
    ...(response.tlsPeer !== undefined ? { tlsPeer: response.tlsPeer } : {}),
    ...(response.remoteAddress !== undefined ? { remoteAddress: response.remoteAddress } : {}),
    ...(response.remotePort !== undefined ? { remotePort: response.remotePort } : {}),
  };
}

export function createJournalledHttpEffectRuntime(
  options: JournalledHttpEffectRuntimeOptions,
): ApplicationHttpEffectRuntime {
  const defaultTimeoutMs = requirePositiveInteger(options.defaultTimeoutMs ?? 30_000, 'defaultTimeoutMs');
  const defaultMaximumBytes = requirePositiveInteger(options.defaultMaximumBytes ?? 16 * 1024 * 1024, 'defaultMaximumBytes');
  const defaultRedirectPolicy = options.defaultRedirectPolicy ?? 'manual';
  const generateAttemptId = options.generateAttemptId ?? (() => randomUUID());
  const now = options.now ?? (() => new Date());
  let prepared: Promise<void> | undefined;

  async function ensurePrepared(): Promise<void> {
    if (!options.store.prepare) return;
    prepared ??= options.store.prepare().catch((cause: unknown) => {
      prepared = undefined;
      throw cause;
    });
    await prepared;
  }

  return {
    async execute(request) {
      await ensurePrepared();
      const scope = requireNonEmpty(request.scope, 'HTTP effect scope');
      const idempotencyKey = requireNonEmpty(request.idempotencyKey, 'HTTP effect idempotencyKey');
      const timeoutMs = requirePositiveInteger(request.timeoutMs ?? defaultTimeoutMs, 'HTTP effect timeoutMs');
      const maximumBytes = requirePositiveInteger(request.maximumBytes ?? defaultMaximumBytes, 'HTTP effect maximumBytes');
      const redirectPolicy = request.redirectPolicy ?? defaultRedirectPolicy;
      const digest = applicationHttpEffectRequestDigest(request, {
        ...(options.volatileHeaders !== undefined ? { volatileHeaders: options.volatileHeaders } : {}),
        ...(options.redactHeaders !== undefined ? { redactHeaders: options.redactHeaders } : {}),
      });
      const attemptId = requireNonEmpty(generateAttemptId(), 'HTTP effect attemptId');
      const started = now();
      const startedAt = started.toISOString();

      const begun = await options.store.beginAttempt({
        attemptId,
        scope,
        idempotencyKey,
        requestDigest: digest.requestDigest,
        method: request.method,
        url: digest.canonicalUrl,
        requestHeaders: digest.persistedHeaders,
        requestBodySha256: digest.bodySha256,
        requestBodySizeBytes: digest.bodyBytes.byteLength,
        startedAt,
        ...(request.metadata !== undefined ? { metadata: request.metadata } : {}),
      });

      if (begun.kind === 'replay') {
        return toResult(begun.record, true);
      }

      const attempt = begun.record;
      const retryableStatuses = new Set(request.retryableStatuses ?? []);

      try {
        const rawResponse = await options.transport.execute({
          attemptId: attempt.attemptId,
          attemptNumber: attempt.attemptNumber,
          method: request.method,
          url: digest.canonicalUrl,
          headers: digest.headers,
          ...(request.body !== undefined ? { body: digest.bodyBytes } : {}),
          timeoutMs,
          maximumBytes,
          redirectPolicy,
          ...(request.pinnedAddress !== undefined ? { pinnedAddress: request.pinnedAddress } : {}),
          ...(request.validateResponseHeaders !== undefined ? { validateResponseHeaders: request.validateResponseHeaders } : {}),
          ...(request.signal !== undefined ? { signal: request.signal } : {}),
        });

        const bodyBytes = new Uint8Array(rawResponse.body);
        const bodySha256 = sha256BytesDigest(bodyBytes);
        const verifiedResponse: ApplicationHttpEffectResponseRecord = {
          status: rawResponse.status,
          ...(rawResponse.statusText !== undefined ? { statusText: rawResponse.statusText } : {}),
          headers: rawResponse.headers.map(([name, value]) => [name.toLowerCase(), value] as const),
          body: bodyBytes,
          bodySha256,
          bodySizeBytes: bodyBytes.byteLength,
          ...(rawResponse.tlsPeer !== undefined ? { tlsPeer: { ...rawResponse.tlsPeer } } : {}),
          ...(rawResponse.remoteAddress !== undefined ? { remoteAddress: rawResponse.remoteAddress } : {}),
          ...(rawResponse.remotePort !== undefined ? { remotePort: rawResponse.remotePort } : {}),
          ...(rawResponse.startedAt !== undefined ? { startedAt: rawResponse.startedAt } : {}),
          ...(rawResponse.completedAt !== undefined ? { completedAt: rawResponse.completedAt } : {}),
          ...(rawResponse.durationMs !== undefined ? { durationMs: rawResponse.durationMs } : {}),
        };

        const finished = now();
        const durationMs = Math.max(0, finished.getTime() - started.getTime());

        if (retryableStatuses.has(verifiedResponse.status)) {
          const failure: ApplicationHttpEffectFailureRecord = {
            code: 'HTTP_EFFECT_RETRYABLE_STATUS',
            message: `HTTP effect received retryable status ${verifiedResponse.status}.`,
            retryable: true,
            ...(verifiedResponse.tlsPeer !== undefined ? { tlsPeer: verifiedResponse.tlsPeer } : {}),
          };
          await options.store.failAttempt(attempt.attemptId, {
            completedAt: finished.toISOString(),
            durationMs,
            failure,
            response: verifiedResponse,
          });
          throw new ApplicationHttpEffectTransportError({
            code: failure.code,
            message: failure.message,
            retryable: true,
            attemptId: attempt.attemptId,
            attemptNumber: attempt.attemptNumber,
            ...(verifiedResponse.tlsPeer !== undefined ? { tlsPeer: verifiedResponse.tlsPeer } : {}),
            response: verifiedResponse,
          });
        }

        const completed = await options.store.completeAttempt(attempt.attemptId, {
          completedAt: finished.toISOString(),
          durationMs,
          response: verifiedResponse,
        });
        return toResult(completed, false);
      } catch (error) {
        if (error instanceof ApplicationHttpEffectTransportError && error.attemptId === attempt.attemptId) {
          throw error;
        }
        const finished = now();
        const durationMs = Math.max(0, finished.getTime() - started.getTime());
        const normalized = error instanceof ApplicationHttpEffectTransportError
          ? {
              code: error.code,
              message: error.message,
              retryable: error.retryable,
              ...(error.tlsPeer !== undefined ? { tlsPeer: error.tlsPeer } : {}),
            }
          : {
              code: 'HTTP_EFFECT_TRANSPORT_ERROR',
              message: error instanceof Error ? error.message : String(error),
              retryable: true,
            };
        const transportError = new ApplicationHttpEffectTransportError({
          code: normalized.code,
          message: normalized.message,
          retryable: normalized.retryable,
          attemptId: attempt.attemptId,
          attemptNumber: attempt.attemptNumber,
          ...(normalized.tlsPeer !== undefined ? { tlsPeer: normalized.tlsPeer } : {}),
          cause: error,
        });
        const isIndeterminate = (error instanceof ApplicationHttpEffectTransportError && error.indeterminate === true)
          || request.classifyIndeterminate?.(transportError, {
            attemptId: attempt.attemptId,
            attemptNumber: attempt.attemptNumber,
          }) === true;
        if (isIndeterminate && options.store.markAttemptIndeterminate) {
          await options.store.markAttemptIndeterminate(attempt.attemptId, {
            completedAt: finished.toISOString(),
            durationMs,
            failure: { ...normalized, retryable: false },
          });
          throw new ApplicationHttpEffectTransportError({
            code: normalized.code,
            message: normalized.message,
            retryable: false,
            indeterminate: true,
            attemptId: attempt.attemptId,
            attemptNumber: attempt.attemptNumber,
            ...(normalized.tlsPeer !== undefined ? { tlsPeer: normalized.tlsPeer } : {}),
            cause: error,
          });
        }
        await options.store.failAttempt(attempt.attemptId, {
          completedAt: finished.toISOString(),
          durationMs,
          failure: normalized,
        });
        throw transportError;
      }
    },

    async readAttempt(attemptId) {
      await ensurePrepared();
      return options.store.readAttempt(requireNonEmpty(attemptId, 'HTTP effect attemptId'));
    },

    async listAttempts(scope, idempotencyKey) {
      await ensurePrepared();
      return options.store.listAttempts(
        requireNonEmpty(scope, 'HTTP effect scope'),
        requireNonEmpty(idempotencyKey, 'HTTP effect idempotencyKey'),
      );
    },

    async close() {
      await options.store.close?.();
    },
  };
}

export function createDeterministicHttpEffectJournalStore(): ApplicationHttpEffectJournalStore {
  const byAttemptId = new Map<string, ApplicationHttpEffectAttemptRecord>();
  const byKey = new Map<string, string[]>();

  const compositeKey = (scope: string, idempotencyKey: string) => `${scope}\0${idempotencyKey}`;

  return {
    async beginAttempt(input) {
      if (byAttemptId.has(input.attemptId)) {
        throw new Error(`HTTP_EFFECT_DUPLICATE_ATTEMPT_ID: attempt ${input.attemptId} already exists.`);
      }
      const key = compositeKey(input.scope, input.idempotencyKey);
      const ids = byKey.get(key) ?? [];
      const existing = ids
        .map((id) => byAttemptId.get(id))
        .filter((record): record is ApplicationHttpEffectAttemptRecord => record !== undefined);

      for (const prior of existing) {
        if (prior.requestDigest !== input.requestDigest) {
          throw new ApplicationHttpEffectConflictError({
            code: 'HTTP_EFFECT_REQUEST_DIGEST_CONFLICT',
            message: `HTTP effect (${input.scope}, ${input.idempotencyKey}) already recorded requestDigest ${prior.requestDigest}, refusing conflicting digest ${input.requestDigest}.`,
            scope: input.scope,
            idempotencyKey: input.idempotencyKey,
            existingAttemptId: prior.attemptId,
            expectedRequestDigest: prior.requestDigest,
            actualRequestDigest: input.requestDigest,
          });
        }
      }

      const completed = existing.find((record) => record.status === 'completed');
      if (completed) {
        return { kind: 'replay', record: cloneAttemptRecord(completed) };
      }

      const indeterminate = existing.find((record) => record.status === 'indeterminate');
      if (indeterminate) {
        throw new ApplicationHttpEffectConflictError({
          code: 'HTTP_EFFECT_ATTEMPT_INDETERMINATE',
          message: `HTTP effect (${input.scope}, ${input.idempotencyKey}) ended in indeterminate attempt ${indeterminate.attemptId} and requires explicit reconciliation before retry.`,
          scope: input.scope,
          idempotencyKey: input.idempotencyKey,
          existingAttemptId: indeterminate.attemptId,
          expectedRequestDigest: indeterminate.requestDigest,
          actualRequestDigest: input.requestDigest,
        });
      }

      const pending = existing.find((record) => record.status === 'pending');
      if (pending) {
        throw new ApplicationHttpEffectConflictError({
          code: 'HTTP_EFFECT_ATTEMPT_IN_PROGRESS',
          message: `HTTP effect (${input.scope}, ${input.idempotencyKey}) already has pending attempt ${pending.attemptId}.`,
          scope: input.scope,
          idempotencyKey: input.idempotencyKey,
          existingAttemptId: pending.attemptId,
          expectedRequestDigest: pending.requestDigest,
          actualRequestDigest: input.requestDigest,
        });
      }

      const record: ApplicationHttpEffectAttemptRecord = {
        attemptId: input.attemptId,
        attemptNumber: existing.length + 1,
        scope: input.scope,
        idempotencyKey: input.idempotencyKey,
        requestDigest: input.requestDigest,
        method: input.method,
        url: input.url,
        requestHeaders: input.requestHeaders.map(([name, value]) => [name, value] as const),
        requestBodySha256: input.requestBodySha256,
        requestBodySizeBytes: input.requestBodySizeBytes,
        status: 'pending',
        startedAt: input.startedAt,
        ...(input.metadata !== undefined ? { metadata: structuredClone(input.metadata) } : {}),
      };
      byAttemptId.set(record.attemptId, record);
      byKey.set(key, [...ids, record.attemptId]);
      return { kind: 'attempt', record: cloneAttemptRecord(record) };
    },

    async beginOperation(input) {
      const operation = requireNonEmpty(input.operation, 'Companion operation name');
      const payloadBytes = input.payload === undefined
        ? new Uint8Array(0)
        : typeof input.payload === 'string'
          ? new TextEncoder().encode(input.payload)
          : new Uint8Array(input.payload);
      if (byAttemptId.has(input.attemptId)) {
        throw new Error(`HTTP_EFFECT_DUPLICATE_ATTEMPT_ID: attempt ${input.attemptId} already exists.`);
      }
      const key = compositeKey(input.scope, input.idempotencyKey);
      const ids = byKey.get(key) ?? [];
      const existing = ids
        .map((id) => byAttemptId.get(id))
        .filter((record): record is ApplicationHttpEffectAttemptRecord => record !== undefined);

      for (const prior of existing) {
        if (prior.requestDigest !== input.requestDigest) {
          throw new ApplicationHttpEffectConflictError({
            code: 'HTTP_EFFECT_REQUEST_DIGEST_CONFLICT',
            message: `HTTP effect (${input.scope}, ${input.idempotencyKey}) already recorded requestDigest ${prior.requestDigest}, refusing conflicting digest ${input.requestDigest}.`,
            scope: input.scope,
            idempotencyKey: input.idempotencyKey,
            existingAttemptId: prior.attemptId,
            expectedRequestDigest: prior.requestDigest,
            actualRequestDigest: input.requestDigest,
          });
        }
      }
      const completed = existing.find((record) => record.status === 'completed');
      if (completed) return { kind: 'replay', record: cloneAttemptRecord(completed) };
      const indeterminate = existing.find((record) => record.status === 'indeterminate');
      if (indeterminate) {
        throw new ApplicationHttpEffectConflictError({
          code: 'HTTP_EFFECT_ATTEMPT_INDETERMINATE',
          message: `HTTP effect (${input.scope}, ${input.idempotencyKey}) ended in indeterminate attempt ${indeterminate.attemptId} and requires explicit reconciliation before retry.`,
          scope: input.scope,
          idempotencyKey: input.idempotencyKey,
          existingAttemptId: indeterminate.attemptId,
          expectedRequestDigest: indeterminate.requestDigest,
          actualRequestDigest: input.requestDigest,
        });
      }
      const pending = existing.find((record) => record.status === 'pending');
      if (pending) {
        throw new ApplicationHttpEffectConflictError({
          code: 'HTTP_EFFECT_ATTEMPT_IN_PROGRESS',
          message: `HTTP effect (${input.scope}, ${input.idempotencyKey}) already has pending attempt ${pending.attemptId}.`,
          scope: input.scope,
          idempotencyKey: input.idempotencyKey,
          existingAttemptId: pending.attemptId,
          expectedRequestDigest: pending.requestDigest,
          actualRequestDigest: input.requestDigest,
        });
      }
      const record: ApplicationHttpEffectAttemptRecord = {
        attemptId: input.attemptId,
        attemptNumber: existing.length + 1,
        scope: input.scope,
        idempotencyKey: input.idempotencyKey,
        requestDigest: input.requestDigest,
        method: 'OPERATION',
        url: `operation://${encodeURIComponent(operation)}`,
        requestHeaders: [],
        requestBodySha256: sha256BytesDigest(payloadBytes),
        requestBodySizeBytes: payloadBytes.byteLength,
        status: 'pending',
        startedAt: input.startedAt,
        metadata: structuredClone({
          ...(input.metadata ?? {}),
          kind: 'companion-operation',
          operation,
        }),
      };
      byAttemptId.set(record.attemptId, record);
      byKey.set(key, [...ids, record.attemptId]);
      return { kind: 'attempt', record: cloneAttemptRecord(record) };
    },

    async completeAttempt(attemptId, input, guard) {
      const existing = byAttemptId.get(attemptId);
      if (!existing) throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_FOUND: attempt ${attemptId} does not exist.`);
      if (existing.status !== 'pending') {
        throw new Error(`HTTP_EFFECT_ATTEMPT_ALREADY_FINALIZED: attempt ${attemptId} is ${existing.status}.`);
      }
      const next: ApplicationHttpEffectAttemptRecord = {
        ...existing,
        status: 'completed',
        completedAt: input.completedAt,
        durationMs: input.durationMs,
        response: cloneResponse(input.response),
        ...(input.metadata !== undefined ? { metadata: structuredClone(input.metadata) } : {}),
      };
      if (guard) await guard(cloneAttemptRecord(next));
      byAttemptId.set(attemptId, next);
      return cloneAttemptRecord(next);
    },

    async completeOperation(attemptId, input, guard) {
      const existing = byAttemptId.get(attemptId);
      if (!existing) throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_FOUND: attempt ${attemptId} does not exist.`);
      if (existing.status !== 'pending') {
        throw new Error(`HTTP_EFFECT_ATTEMPT_ALREADY_FINALIZED: attempt ${attemptId} is ${existing.status}.`);
      }
      const outputBytes = input.output === undefined
        ? undefined
        : typeof input.output === 'string'
          ? new TextEncoder().encode(input.output)
          : new Uint8Array(input.output);
      const next: ApplicationHttpEffectAttemptRecord = {
        ...existing,
        status: 'completed',
        completedAt: input.completedAt,
        durationMs: input.durationMs,
        ...(outputBytes !== undefined
          ? {
              output: outputBytes,
              outputSha256: sha256BytesDigest(outputBytes),
              outputSizeBytes: outputBytes.byteLength,
            }
          : {}),
        ...(input.metadata !== undefined
          ? { metadata: structuredClone({ ...(existing.metadata ?? {}), ...input.metadata }) }
          : {}),
      };
      if (guard) await guard(cloneAttemptRecord(next));
      byAttemptId.set(attemptId, next);
      return cloneAttemptRecord(next);
    },

    async failAttempt(attemptId, input) {
      const existing = byAttemptId.get(attemptId);
      if (!existing) throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_FOUND: attempt ${attemptId} does not exist.`);
      if (existing.status !== 'pending') {
        throw new Error(`HTTP_EFFECT_ATTEMPT_ALREADY_FINALIZED: attempt ${attemptId} is ${existing.status}.`);
      }
      const next: ApplicationHttpEffectAttemptRecord = {
        ...existing,
        status: 'failed',
        completedAt: input.completedAt,
        durationMs: input.durationMs,
        failure: {
          code: input.failure.code,
          message: input.failure.message,
          retryable: input.failure.retryable,
          ...(input.failure.tlsPeer !== undefined ? { tlsPeer: { ...input.failure.tlsPeer } } : {}),
        },
        ...(input.response !== undefined ? { response: cloneResponse(input.response) } : {}),
        ...(input.metadata !== undefined ? { metadata: structuredClone(input.metadata) } : {}),
      };
      byAttemptId.set(attemptId, next);
      return cloneAttemptRecord(next);
    },

    async markAttemptIndeterminate(attemptId, input) {
      const existing = byAttemptId.get(attemptId);
      if (!existing) throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_FOUND: attempt ${attemptId} does not exist.`);
      if (existing.status !== 'pending') {
        throw new Error(`HTTP_EFFECT_ATTEMPT_ALREADY_FINALIZED: attempt ${attemptId} is ${existing.status}.`);
      }
      const next: ApplicationHttpEffectAttemptRecord = {
        ...existing,
        status: 'indeterminate',
        completedAt: input.completedAt,
        durationMs: input.durationMs,
        failure: {
          code: input.failure.code,
          message: input.failure.message,
          retryable: false,
          ...(input.failure.tlsPeer !== undefined ? { tlsPeer: { ...input.failure.tlsPeer } } : {}),
        },
        ...(input.response !== undefined ? { response: cloneResponse(input.response) } : {}),
        ...(input.metadata !== undefined ? { metadata: structuredClone({ ...(existing.metadata ?? {}), ...input.metadata }) } : {}),
      };
      byAttemptId.set(attemptId, next);
      return cloneAttemptRecord(next);
    },

    async resolveIndeterminateAttempt(attemptId, input, guard) {
      const existing = byAttemptId.get(attemptId);
      if (!existing) throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_FOUND: attempt ${attemptId} does not exist.`);
      if (existing.status !== 'indeterminate') {
        throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_INDETERMINATE: attempt ${attemptId} is ${existing.status}.`);
      }
      let next: ApplicationHttpEffectAttemptRecord;
      if (input.outcome === 'completed') {
        next = {
          ...existing,
          status: 'completed',
          completedAt: input.completedAt,
          durationMs: input.durationMs,
          response: cloneResponse(input.response),
          ...(input.metadata !== undefined ? { metadata: structuredClone({ ...(existing.metadata ?? {}), ...input.metadata }) } : {}),
        };
      } else if (input.outcome === 'completed-operation') {
        const outputBytes = input.output === undefined
          ? undefined
          : typeof input.output === 'string'
            ? new TextEncoder().encode(input.output)
            : new Uint8Array(input.output);
        next = {
          ...existing,
          status: 'completed',
          completedAt: input.completedAt,
          durationMs: input.durationMs,
          ...(outputBytes !== undefined
            ? {
                output: outputBytes,
                outputSha256: sha256BytesDigest(outputBytes),
                outputSizeBytes: outputBytes.byteLength,
              }
            : {}),
          ...(input.metadata !== undefined ? { metadata: structuredClone({ ...(existing.metadata ?? {}), ...input.metadata }) } : {}),
        };
      } else {
        next = {
          ...existing,
          status: 'failed',
          completedAt: input.completedAt,
          durationMs: input.durationMs,
          failure: {
            code: input.failure.code,
            message: input.failure.message,
            retryable: input.failure.retryable,
            ...(input.failure.tlsPeer !== undefined ? { tlsPeer: { ...input.failure.tlsPeer } } : {}),
          },
          ...(input.response !== undefined ? { response: cloneResponse(input.response) } : {}),
          ...(input.metadata !== undefined ? { metadata: structuredClone({ ...(existing.metadata ?? {}), ...input.metadata }) } : {}),
        };
      }
      if (guard) await guard(cloneAttemptRecord(next));
      byAttemptId.set(attemptId, next);
      return cloneAttemptRecord(next);
    },

    async readAttempt(attemptId) {
      const existing = byAttemptId.get(attemptId);
      return existing ? cloneAttemptRecord(existing) : undefined;
    },

    async listAttempts(scope, idempotencyKey) {
      const ids = byKey.get(compositeKey(scope, idempotencyKey)) ?? [];
      return ids
        .map((id) => byAttemptId.get(id))
        .filter((record): record is ApplicationHttpEffectAttemptRecord => record !== undefined)
        .map((record) => cloneAttemptRecord(record));
    },
  };
}

export interface ApplicationHttpEffectConformanceReport {
  readonly passed: readonly string[];
}

/** Neutral conformance suite verifying attempt identity, request digest, replay, conflict refusal, retries, exact bytes, and TLS evidence custody. */
export async function runApplicationHttpEffectConformance(
  createStore: () => Promise<ApplicationHttpEffectJournalStore> | ApplicationHttpEffectJournalStore,
): Promise<ApplicationHttpEffectConformanceReport> {
  const passed: string[] = [];
  const store = await createStore();
  let transportCalls = 0;
  let shouldFailOnce = true;
  let gateInFlight: (() => void) | undefined;
  let inFlightStarted: (() => void) | undefined;
  const binaryPayload = new Uint8Array([0x00, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]);
  const tlsEvidence: ApplicationHttpEffectTlsPeerEvidence = {
    protocol: 'TLSv1.3',
    cipher: 'TLS_AES_256_GCM_SHA384',
    authorized: true,
    servername: 'api.example.test',
    peerSubject: 'CN=api.example.test',
    peerIssuer: 'CN=Example Root CA',
    peerFingerprint256: 'AA:BB:CC:DD',
    validFrom: '2026-01-01T00:00:00.000Z',
    validTo: '2027-01-01T00:00:00.000Z',
  };

  let attemptSequence = 0;
  const runtime = createJournalledHttpEffectRuntime({
    store,
    generateAttemptId: () => `attempt-${++attemptSequence}`,
    transport: {
      async execute(request) {
        transportCalls += 1;
        if (request.url.endsWith('/in-flight')) {
          inFlightStarted?.();
          await new Promise<void>((resolve) => {
            gateInFlight = resolve;
          });
        }
        if (request.url.endsWith('/flaky') && shouldFailOnce) {
          shouldFailOnce = false;
          throw new ApplicationHttpEffectTransportError({
            code: 'HTTP_EFFECT_TIMEOUT',
            message: 'Simulated upstream timeout.',
            retryable: true,
            tlsPeer: tlsEvidence,
          });
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: [
            ['content-type', 'application/octet-stream'],
            ['set-cookie', 'a=1'],
            ['set-cookie', 'b=2'],
          ],
          body: binaryPayload,
          bodySha256: sha256BytesDigest(binaryPayload),
          bodySizeBytes: binaryPayload.byteLength,
          tlsPeer: tlsEvidence,
          remoteAddress: '203.0.113.10',
          remotePort: 443,
        };
      },
    },
  });

  try {
    // 1. Exact bytes, headers, TLS peer evidence, and header redaction.
    const first = await runtime.execute({
      scope: 'conformance-fetch',
      idempotencyKey: 'item-1',
      method: 'POST',
      url: 'https://api.example.test/v1/items',
      headers: {
        Authorization: 'Bearer secret-token',
        'X-Custom': 'alpha',
        'X-Request-Id': 'volatile-1',
      },
      body: 'payload-1',
    });
    if (first.replayed || first.attemptId !== 'attempt-1' || first.attemptNumber !== 1) {
      throw new Error('Conformance failed: initial attempt identity mismatch.');
    }
    if (Buffer.compare(Buffer.from(first.body), Buffer.from(binaryPayload)) !== 0) {
      throw new Error('Conformance failed: exact response bytes altered.');
    }
    if (first.tlsPeer?.peerFingerprint256 !== tlsEvidence.peerFingerprint256 || first.headers.length !== 3) {
      throw new Error('Conformance failed: response headers or TLS peer evidence missing.');
    }
    const storedFirst = await runtime.readAttempt(first.attemptId);
    if (!storedFirst || !storedFirst.requestHeaders.some(([name, value]) => name === 'authorization' && value === '[REDACTED]')) {
      throw new Error('Conformance failed: sensitive request header was not redacted in journal.');
    }
    passed.push('initial-attempt-bytes-tls-and-redaction');

    // 2. Idempotent replay (order/case-insensitive headers & volatile header ignored) performs zero extra transport calls.
    const callsBeforeReplay = transportCalls;
    const replayed = await runtime.execute({
      scope: 'conformance-fetch',
      idempotencyKey: 'item-1',
      method: 'POST',
      url: 'https://api.example.test/v1/items',
      headers: {
        'x-custom': 'alpha',
        authorization: 'Bearer secret-token',
        'x-request-id': 'volatile-2',
      },
      body: 'payload-1',
    });
    if (!replayed.replayed || replayed.attemptId !== first.attemptId || transportCalls !== callsBeforeReplay) {
      throw new Error('Conformance failed: idempotent replay did not return journalled attempt without re-executing.');
    }
    if (Buffer.compare(Buffer.from(replayed.body), Buffer.from(binaryPayload)) !== 0) {
      throw new Error('Conformance failed: replayed response bytes mismatch.');
    }
    passed.push('idempotent-replay-without-reexecution');

    // 3. Request digest conflict refusal.
    let conflictThrown = false;
    try {
      await runtime.execute({
        scope: 'conformance-fetch',
        idempotencyKey: 'item-1',
        method: 'POST',
        url: 'https://api.example.test/v1/items',
        headers: { Authorization: 'Bearer secret-token', 'X-Custom': 'alpha' },
        body: 'payload-mutated',
      });
    } catch (error) {
      conflictThrown = error instanceof ApplicationHttpEffectConflictError && error.code === 'HTTP_EFFECT_REQUEST_DIGEST_CONFLICT';
    }
    if (!conflictThrown) {
      throw new Error('Conformance failed: mutated request for same idempotencyKey was not refused.');
    }
    passed.push('request-digest-conflict-refusal');

    // 4. Failed attempt journalling + retry allocates a new attemptId while keeping prior failure record.
    let failureCaught = false;
    try {
      await runtime.execute({
        scope: 'conformance-fetch',
        idempotencyKey: 'flaky-1',
        method: 'GET',
        url: 'https://api.example.test/flaky',
      });
    } catch (error) {
      failureCaught = error instanceof ApplicationHttpEffectTransportError && error.code === 'HTTP_EFFECT_TIMEOUT' && error.attemptNumber === 1;
    }
    if (!failureCaught) {
      throw new Error('Conformance failed: transient failure did not throw typed ApplicationHttpEffectTransportError.');
    }
    const retried = await runtime.execute({
      scope: 'conformance-fetch',
      idempotencyKey: 'flaky-1',
      method: 'GET',
      url: 'https://api.example.test/flaky',
    });
    const history = await runtime.listAttempts('conformance-fetch', 'flaky-1');
    if (retried.replayed || retried.attemptNumber !== 2 || history.length !== 2) {
      throw new Error('Conformance failed: retry did not allocate a second distinct attempt.');
    }
    if (history[0]?.attemptId === history[1]?.attemptId || history[0]?.status !== 'failed' || history[1]?.status !== 'completed') {
      throw new Error('Conformance failed: attempt history did not preserve distinct failed and completed attempts.');
    }
    passed.push('failed-attempt-and-retry-distinct-attempt-id');

    // 5. Concurrent in-flight duplicate refusal.
    const startedPromise = new Promise<void>((resolve) => {
      inFlightStarted = resolve;
    });
    const pendingCall = runtime.execute({
      scope: 'conformance-fetch',
      idempotencyKey: 'in-flight-1',
      method: 'GET',
      url: 'https://api.example.test/in-flight',
    });
    await startedPromise;
    let inProgressRefused = false;
    try {
      await runtime.execute({
        scope: 'conformance-fetch',
        idempotencyKey: 'in-flight-1',
        method: 'GET',
        url: 'https://api.example.test/in-flight',
      });
    } catch (error) {
      inProgressRefused = error instanceof ApplicationHttpEffectConflictError && error.code === 'HTTP_EFFECT_ATTEMPT_IN_PROGRESS';
    } finally {
      gateInFlight?.();
    }
    await pendingCall;
    if (!inProgressRefused) {
      throw new Error('Conformance failed: concurrent in-flight duplicate was not refused.');
    }
    passed.push('concurrent-in-flight-refusal');

    return { passed };
  } finally {
    await runtime.close();
  }
}
