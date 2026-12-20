// typecast-file-boundary: Node HTTP/TLS sockets and PostgreSQL row decoders are normalized and validated at the transport and journal boundary.

import { createHash, X509Certificate } from 'node:crypto';
import type { IncomingMessage, RequestOptions } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https';
import { isIP } from 'node:net';
import type { DetailedPeerCertificate, PeerCertificate, SecureVersion, TLSSocket } from 'node:tls';
import { applicationPostgresHttpEffectTable } from '@archimancy/deployment-contract';
import { isPublicAddress, pinnedAddressLookup, PublicAddressError, resolvePublicAddresses } from '@archimancy/runtime/network-address';
import { postgresFrameworkTablesPresent } from '@archimancy/runtime/postgres-schema';
import {
  type ApplicationHttpEffectAttemptRecord,
  type ApplicationHttpEffectAttemptStatus,
  ApplicationHttpEffectConflictError,
  type ApplicationHttpEffectFailureRecord,
  type ApplicationHttpEffectHeaderEntry,
  type ApplicationHttpEffectJournalMethod,
  type ApplicationHttpEffectJournalStore,
  type ApplicationHttpEffectMethod,
  type ApplicationHttpEffectPinnedAddress,
  type ApplicationHttpEffectResponseHeaderValidationContext,
  type ApplicationHttpEffectResponseHeaderValidator,
  type ApplicationHttpEffectResponseRecord,
  type ApplicationHttpEffectRuntime,
  type ApplicationHttpEffectTlsPeerEvidence,
  type ApplicationHttpEffectTransport,
  ApplicationHttpEffectTransportError,
  type ApplicationHttpEffectTransportRequest,
  type BeginApplicationCompanionOperationInput,
  type CompleteApplicationCompanionOperationInput,
  type CompleteApplicationHttpEffectAttemptInput,
  type JournalledHttpEffectRuntimeOptions,
  type MarkApplicationHttpEffectAttemptIndeterminateInput,
  type ResolveIndeterminateApplicationHttpEffectAttemptInput,
  createJournalledHttpEffectRuntime,
  sha256BytesDigest,
} from './application-http-effect.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from './postgres-runtime-contract.js';
import { createApplicationPostgresSql } from './postgres-runtime-loader.js';

export * from './application-http-effect.js';

export interface NodeHttpEffectTransportTlsOptions {
  readonly ca?: string | Buffer | readonly (string | Buffer)[];
  readonly rejectUnauthorized?: boolean;
  readonly minVersion?: SecureVersion;
  readonly maxVersion?: SecureVersion;
}

export interface NodeHttpEffectTransportOptions {
  /** Allow plain `http://` URLs. Defaults to `false` (HTTPS required). */
  readonly allowInsecureHttp?: boolean;
  /** Allow private/loopback IP addresses and local hostnames. Defaults to `false` (DNS-pinned public addresses only). */
  readonly allowPrivateAddresses?: boolean;
  /** Optional explicit allowlist of destination ports. */
  readonly allowedPorts?: readonly number[];
  /** Default User-Agent header added when the request omits one. */
  readonly userAgent?: string;
  /** Optional TLS client configuration (for custom roots or test CAs). */
  readonly tls?: NodeHttpEffectTransportTlsOptions;
  /** Optional pre-body response header validator run before any response body bytes are buffered. */
  readonly validateResponseHeaders?: ApplicationHttpEffectResponseHeaderValidator;
  /** Optional default pinned IP address for outbound connections (still subject to public-address policy unless `allowPrivateAddresses` is enabled). */
  readonly pinnedAddress?: ApplicationHttpEffectPinnedAddress;
  /** Optional address resolver used when neither request nor transport supplies an explicit `pinnedAddress`. */
  readonly resolveAddress?: (hostname: string) => Promise<ApplicationHttpEffectPinnedAddress>;
  /** Optional clock for deterministic timing and TLS validation timestamps. */
  readonly clock?: () => Date;
}

export interface PostgresHttpEffectJournalStoreOptions {
  readonly databaseUrl?: string;
  readonly sql?: ApplicationPostgresSql;
}

export interface PostgresHttpEffectTransactionContext {
  readonly sql: ApplicationPostgresTransactionSql;
  readonly attempt: ApplicationHttpEffectAttemptRecord;
}

export type PostgresHttpEffectCompletionGuard<TResult = void> = (
  context: PostgresHttpEffectTransactionContext,
) => TResult | Promise<TResult>;

export interface ExecuteApplicationCompanionOperationInput<TResult = void>
  extends BeginApplicationCompanionOperationInput {
  /** Optional completion timestamp (defaults to `new Date().toISOString()`). */
  readonly completedAt?: string | (() => string);
  /** Optional explicit duration in milliseconds (defaults to `max(0, completedAt - startedAt)`). */
  readonly durationMs?: number;
  /** Optional serialized output derived from the effect result, persisted in `response_body`. */
  readonly output?: string | Uint8Array | ((result: NoInfer<TResult>) => string | Uint8Array | undefined);
  /** Optional completion metadata merged into the journal attempt's metadata. */
  readonly completionMetadata?:
    | Readonly<Record<string, unknown>>
    | ((result: NoInfer<TResult>) => Readonly<Record<string, unknown>> | undefined);
}

export type ExecuteApplicationCompanionOperationOutcome<TResult = void> =
  | { readonly kind: 'replay'; readonly attempt: ApplicationHttpEffectAttemptRecord }
  | { readonly kind: 'completed'; readonly attempt: ApplicationHttpEffectAttemptRecord; readonly result: TResult };

export interface PostgresHttpEffectJournalStore extends ApplicationHttpEffectJournalStore {
  completeAttempt(
    attemptId: string,
    input: CompleteApplicationHttpEffectAttemptInput,
    guard?: (attempt: ApplicationHttpEffectAttemptRecord) => void | Promise<void>,
  ): Promise<ApplicationHttpEffectAttemptRecord>;
  /**
   * Locks the pending attempt row (`FOR UPDATE`), transitions it to `'completed'`, and executes
   * `guard({ sql, attempt })` inside the same PostgreSQL transaction so companion domain tables
   * commit or roll back atomically with the journal attempt.
   */
  completeAttemptInTransaction<TResult = void>(
    attemptId: string,
    input: CompleteApplicationHttpEffectAttemptInput,
    guard: PostgresHttpEffectCompletionGuard<TResult>,
  ): Promise<{ readonly attempt: ApplicationHttpEffectAttemptRecord; readonly result: TResult }>;
  markAttemptIndeterminate(
    attemptId: string,
    input: MarkApplicationHttpEffectAttemptIndeterminateInput,
  ): Promise<ApplicationHttpEffectAttemptRecord>;
  resolveIndeterminateAttempt(
    attemptId: string,
    input: ResolveIndeterminateApplicationHttpEffectAttemptInput,
    guard?: (attempt: ApplicationHttpEffectAttemptRecord) => void | Promise<void>,
  ): Promise<ApplicationHttpEffectAttemptRecord>;
  resolveIndeterminateAttemptInTransaction<TResult = void>(
    attemptId: string,
    input: ResolveIndeterminateApplicationHttpEffectAttemptInput,
    guard: PostgresHttpEffectCompletionGuard<TResult>,
  ): Promise<{ readonly attempt: ApplicationHttpEffectAttemptRecord; readonly result: TResult }>;
  beginOperation(input: BeginApplicationCompanionOperationInput): Promise<import('./application-http-effect.js').BeginApplicationHttpEffectAttemptOutcome>;
  completeOperation(
    attemptId: string,
    input: CompleteApplicationCompanionOperationInput,
    guard?: (attempt: ApplicationHttpEffectAttemptRecord) => void | Promise<void>,
  ): Promise<ApplicationHttpEffectAttemptRecord>;
  completeOperationInTransaction<TResult = void>(
    attemptId: string,
    input: CompleteApplicationCompanionOperationInput,
    guard: PostgresHttpEffectCompletionGuard<TResult>,
  ): Promise<{ readonly attempt: ApplicationHttpEffectAttemptRecord; readonly result: TResult }>;
  /**
   * Executes a companion operation atomically inside ONE PostgreSQL transaction:
   * acquires the per-(scope, idempotencyKey) advisory lock, replays any already-completed
   * attempt without running `effect`, rejects digest conflicts / in-progress / indeterminate
   * attempts, inserts the `'pending'` journal row, runs `effect({ sql, attempt })`, and
   * marks the row `'completed'` in the same transaction. If `effect` throws, PostgreSQL
   * rolls back the entire transaction leaving zero stranded `'pending'` rows.
   */
  executeOperationInTransaction<TResult>(
    input: ExecuteApplicationCompanionOperationInput<TResult>,
    effect: PostgresHttpEffectCompletionGuard<TResult>,
  ): Promise<ExecuteApplicationCompanionOperationOutcome<TResult>>;
}

export interface PostgresJournalledHttpEffectRuntimeOptions
  extends Omit<JournalledHttpEffectRuntimeOptions, 'store' | 'transport'> {
  readonly store: PostgresHttpEffectJournalStoreOptions;
  readonly transport?: NodeHttpEffectTransportOptions | ApplicationHttpEffectTransport;
}

export function createNodeHttpEffectTransport(
  options: NodeHttpEffectTransportOptions = {},
): ApplicationHttpEffectTransport {
  const allowInsecureHttp = options.allowInsecureHttp === true;
  const allowPrivateAddresses = options.allowPrivateAddresses === true;
  const allowedPorts = options.allowedPorts ? new Set(options.allowedPorts) : undefined;
  const defaultUserAgent = options.userAgent ?? 'archimancy-http-effect/0.9';
  const tlsOptions = options.tls;
  const transportValidateHeaders = options.validateResponseHeaders;
  const defaultPinnedAddress = options.pinnedAddress;
  const customResolveAddress = options.resolveAddress;
  const clock = options.clock ?? (() => new Date());

  return {
    async execute(request: ApplicationHttpEffectTransportRequest): Promise<ApplicationHttpEffectResponseRecord> {
      const started = clock();
      const url = new URL(request.url);
      assertTransportUrlPolicy(url, {
        allowInsecureHttp,
        allowPrivateAddresses,
        ...(allowedPorts !== undefined ? { allowedPorts } : {}),
      });

      const explicitPinned = request.pinnedAddress ?? defaultPinnedAddress;
      const pinned = explicitPinned !== undefined
        ? normalizePinnedAddress(explicitPinned, allowPrivateAddresses)
        : customResolveAddress !== undefined
          ? normalizePinnedAddress(await customResolveAddress(url.hostname), allowPrivateAddresses)
          : allowPrivateAddresses
            ? undefined
            : await resolvePublicEndpoint(url.hostname);
      const controller = new AbortController();
      let timedOut = false;
      const onCallerAbort = () => controller.abort(request.signal?.reason ?? new Error('HTTP effect aborted by caller.'));
      if (request.signal) {
        if (request.signal.aborted) {
          throw new ApplicationHttpEffectTransportError({
            code: 'HTTP_EFFECT_ABORTED',
            message: 'HTTP effect aborted before dispatch.',
            retryable: true,
          });
        }
        request.signal.addEventListener('abort', onCallerAbort, { once: true });
      }
      const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error(`HTTP effect exceeded timeout of ${request.timeoutMs}ms.`));
      }, request.timeoutMs);

      try {
        const headers = buildOutboundHeaders(request.headers, defaultUserAgent, request.body);
        const handshakeStartedAt = url.protocol === 'https:' ? started.toISOString() : undefined;
        const response = await dispatchNodeRequest(url, request.method, headers, request.body, pinned, tlsOptions, controller.signal);
        const tlsPeer = url.protocol === 'https:'
          ? extractTlsPeerEvidence(response, url.hostname, handshakeStartedAt, clock().toISOString())
          : undefined;
        const remoteAddress = response.socket?.remoteAddress;
        const remotePort = response.socket?.remotePort;
        const status = response.statusCode ?? 0;
        const statusText = response.statusMessage !== undefined && response.statusMessage.length > 0
          ? response.statusMessage
          : undefined;
        const responseHeaders = extractRawHeaders(response);

        if (request.redirectPolicy === 'error' && status >= 300 && status < 400) {
          response.resume();
          throw new ApplicationHttpEffectTransportError({
            code: 'HTTP_EFFECT_REDIRECT_REJECTED',
            message: `HTTP effect rejected redirect status ${status} from ${url.origin}${url.pathname}.`,
            retryable: false,
            ...(tlsPeer !== undefined ? { tlsPeer } : {}),
          });
        }

        const headerValidationContext: ApplicationHttpEffectResponseHeaderValidationContext = {
          status,
          ...(statusText !== undefined ? { statusText } : {}),
          headers: responseHeaders,
          ...(tlsPeer !== undefined ? { tlsPeer } : {}),
          ...(remoteAddress !== undefined ? { remoteAddress } : {}),
          ...(remotePort !== undefined ? { remotePort } : {}),
        };
        await runResponseHeaderValidators(
          response,
          headerValidationContext,
          transportValidateHeaders,
          request.validateResponseHeaders,
          tlsPeer,
        );

        const declaredLength = Number(response.headers['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength > request.maximumBytes) {
          response.destroy();
          throw new ApplicationHttpEffectTransportError({
            code: 'HTTP_EFFECT_MAX_BYTES_EXCEEDED',
            message: `HTTP effect response declared ${declaredLength} bytes, exceeding maximumBytes ${request.maximumBytes}.`,
            retryable: false,
            ...(tlsPeer !== undefined ? { tlsPeer } : {}),
          });
        }

        const body = await readBoundedResponseBody(response, request.maximumBytes, controller.signal, () => timedOut, tlsPeer);
        const completed = clock();
        return {
          status,
          ...(statusText !== undefined ? { statusText } : {}),
          headers: responseHeaders,
          body,
          bodySha256: sha256BytesDigest(body),
          bodySizeBytes: body.byteLength,
          ...(tlsPeer !== undefined ? { tlsPeer } : {}),
          ...(remoteAddress !== undefined ? { remoteAddress } : {}),
          ...(remotePort !== undefined ? { remotePort } : {}),
          startedAt: started.toISOString(),
          completedAt: completed.toISOString(),
          durationMs: Math.max(0, completed.getTime() - started.getTime()),
        };
      } catch (error) {
        if (error instanceof ApplicationHttpEffectTransportError) {
          throw error;
        }
        if (timedOut) {
          throw new ApplicationHttpEffectTransportError({
            code: 'HTTP_EFFECT_TIMEOUT',
            message: `HTTP effect timed out after ${request.timeoutMs}ms.`,
            retryable: true,
            cause: error,
          });
        }
        if (request.signal?.aborted) {
          throw new ApplicationHttpEffectTransportError({
            code: 'HTTP_EFFECT_ABORTED',
            message: 'HTTP effect aborted by caller.',
            retryable: true,
            cause: error,
          });
        }
        throw new ApplicationHttpEffectTransportError({
          code: 'HTTP_EFFECT_TRANSPORT_ERROR',
          message: error instanceof Error ? error.message : String(error),
          retryable: true,
          cause: error,
        });
      } finally {
        clearTimeout(timeout);
        request.signal?.removeEventListener('abort', onCallerAbort);
      }
    },
  };
}

function assertTransportUrlPolicy(
  url: URL,
  policy: {
    readonly allowInsecureHttp: boolean;
    readonly allowPrivateAddresses: boolean;
    readonly allowedPorts?: ReadonlySet<number>;
  },
): void {
  if (url.username || url.password) {
    throw new ApplicationHttpEffectTransportError({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      message: 'HTTP effect URL must not contain embedded credentials.',
      retryable: false,
    });
  }
  if (url.protocol !== 'https:' && !(policy.allowInsecureHttp && url.protocol === 'http:')) {
    throw new ApplicationHttpEffectTransportError({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      message: 'HTTP effect requires HTTPS unless allowInsecureHttp is enabled.',
      retryable: false,
    });
  }
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (policy.allowedPorts && !policy.allowedPorts.has(port)) {
    throw new ApplicationHttpEffectTransportError({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      message: `HTTP effect port ${port} is not in allowedPorts.`,
      retryable: false,
    });
  }
  if (!policy.allowPrivateAddresses) {
    const hostname = url.hostname.toLowerCase().replace(/\.$/u, '');
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
      throw new ApplicationHttpEffectTransportError({
        code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
        message: `HTTP effect rejects local hostname ${hostname}.`,
        retryable: false,
      });
    }
  }
}

async function runResponseHeaderValidators(
  response: IncomingMessage,
  context: ApplicationHttpEffectResponseHeaderValidationContext,
  transportValidator: ApplicationHttpEffectResponseHeaderValidator | undefined,
  requestValidator: ApplicationHttpEffectResponseHeaderValidator | undefined,
  tlsPeer: ApplicationHttpEffectTlsPeerEvidence | undefined,
): Promise<void> {
  if (!transportValidator && !requestValidator) return;
  try {
    if (transportValidator) await transportValidator(context);
    if (requestValidator) await requestValidator(context);
  } catch (error) {
    response.destroy();
    if (error instanceof ApplicationHttpEffectTransportError) {
      throw error;
    }
    throw new ApplicationHttpEffectTransportError({
      code: 'HTTP_EFFECT_RESPONSE_HEADERS_REJECTED',
      message: error instanceof Error ? error.message : String(error),
      retryable: false,
      ...(tlsPeer !== undefined ? { tlsPeer } : {}),
      cause: error,
    });
  }
}

function normalizePinnedAddress(
  pinned: ApplicationHttpEffectPinnedAddress,
  allowPrivateAddresses: boolean,
): { readonly address: string; readonly family: 4 | 6 } {
  const address = pinned.address.trim();
  const detectedFamily = isIP(address);
  if (detectedFamily !== 4 && detectedFamily !== 6) {
    throw new ApplicationHttpEffectTransportError({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      message: `HTTP effect pinnedAddress ${JSON.stringify(pinned.address)} must be a valid IPv4 or IPv6 literal.`,
      retryable: false,
    });
  }
  if (pinned.family !== undefined && pinned.family !== detectedFamily) {
    throw new ApplicationHttpEffectTransportError({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      message: `HTTP effect pinnedAddress ${address} is IPv${detectedFamily}, not IPv${pinned.family}.`,
      retryable: false,
    });
  }
  if (!allowPrivateAddresses && !isPublicAddress(address)) {
    throw new ApplicationHttpEffectTransportError({
      code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
      message: `HTTP effect rejects non-public pinned address ${address}.`,
      retryable: false,
    });
  }
  return { address, family: detectedFamily };
}

async function resolvePublicEndpoint(hostname: string): Promise<{ readonly address: string; readonly family: 4 | 6 }> {
  try {
    const resolved = await resolvePublicAddresses(hostname);
    const first = resolved[0];
    if (!first) {
      throw new ApplicationHttpEffectTransportError({
        code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
        message: `HTTP effect could not resolve ${hostname}.`,
        retryable: true,
      });
    }
    return first;
  } catch (error) {
    if (error instanceof ApplicationHttpEffectTransportError) throw error;
    if (error instanceof PublicAddressError) {
      throw new ApplicationHttpEffectTransportError({
        code: 'HTTP_EFFECT_NETWORK_POLICY_REJECTED',
        message: error.code === 'unresolved'
          ? `HTTP effect could not resolve ${error.subject}.`
          : `HTTP effect rejects non-public address ${error.subject}.`,
        retryable: error.code === 'unresolved',
        cause: error,
      });
    }
    throw error;
  }
}

function buildOutboundHeaders(
  entries: readonly ApplicationHttpEffectHeaderEntry[],
  defaultUserAgent: string,
  body?: Uint8Array,
): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  let hasUserAgent = false;
  let hasContentLength = false;
  for (const [name, value] of entries) {
    if (name === 'user-agent') hasUserAgent = true;
    if (name === 'content-length') hasContentLength = true;
    const existing = headers[name];
    if (existing === undefined) {
      headers[name] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      headers[name] = [existing, value];
    }
  }
  if (!hasUserAgent) {
    headers['user-agent'] = defaultUserAgent;
  }
  if (body !== undefined && !hasContentLength) {
    headers['content-length'] = String(body.byteLength);
  }
  return headers;
}

function dispatchNodeRequest(
  url: URL,
  method: ApplicationHttpEffectMethod,
  headers: Record<string, string | string[]>,
  body: Uint8Array | undefined,
  pinned: { readonly address: string; readonly family: 4 | 6 } | undefined,
  tls: NodeHttpEffectTransportTlsOptions | undefined,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const isHttps = url.protocol === 'https:';
  return new Promise((resolve, reject) => {
    const baseOptions: RequestOptions = {
      protocol: url.protocol,
      hostname: url.hostname,
      ...(url.port ? { port: Number(url.port) } : {}),
      path: `${url.pathname}${url.search}`,
      method,
      headers,
      signal,
      ...(pinned
        ? {
            agent: false,
            lookup: pinnedAddressLookup(pinned),
          }
        : {}),
    };
    const caValue = tls?.ca === undefined
      ? undefined
      : typeof tls.ca === 'string' || Buffer.isBuffer(tls.ca)
        ? tls.ca
        : [...tls.ca];
    const options: HttpsRequestOptions = isHttps
      ? {
          ...baseOptions,
          ...(isIP(url.hostname) === 0 ? { servername: url.hostname } : {}),
          rejectUnauthorized: tls?.rejectUnauthorized ?? true,
          minVersion: tls?.minVersion ?? 'TLSv1.2',
          ...(tls?.maxVersion !== undefined ? { maxVersion: tls.maxVersion } : {}),
          ...(caValue !== undefined ? { ca: caValue } : {}),
        }
      : baseOptions;
    const req = (isHttps ? httpsRequest : httpRequest)(options, resolve);
    req.on('error', reject);
    if (body !== undefined && body.byteLength > 0) {
      req.end(Buffer.from(body));
    } else {
      req.end();
    }
  });
}

function formatCertificateDistinguishedName(value: PeerCertificate['subject'] | undefined): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const parts: string[] = [];
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' && entry.length > 0) {
      parts.push(`${key}=${entry}`);
    } else if (Array.isArray(entry)) {
      for (const item of entry) {
        if (typeof item === 'string' && item.length > 0) {
          parts.push(`${key}=${item}`);
        }
      }
    }
  }
  return parts.length > 0 ? parts.join(', ') : undefined;
}

function nonRootCertificateChain(leaf: DetailedPeerCertificate | undefined): readonly Buffer[] {
  const chain: Buffer[] = [];
  const seen = new Set<string>();
  let current: DetailedPeerCertificate | undefined = leaf;
  while (current?.raw && current.raw.byteLength > 0) {
    const digest = createHash('sha256').update(current.raw).digest('hex');
    if (seen.has(digest)) break;
    seen.add(digest);
    const issuer: DetailedPeerCertificate | undefined = current.issuerCertificate;
    const selfSigned = Boolean(issuer?.raw && Buffer.compare(current.raw, issuer.raw) === 0);
    if (!selfSigned) {
      chain.push(current.raw);
    }
    if (!issuer?.raw || selfSigned) break;
    current = issuer;
  }
  return chain;
}

function lengthDelimitedSha256Hex(chunks: readonly Buffer[]): string {
  const hash = createHash('sha256');
  for (const chunk of chunks) {
    const lengthPrefix = Buffer.allocUnsafe(4);
    lengthPrefix.writeUInt32BE(chunk.byteLength, 0);
    hash.update(lengthPrefix);
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function computeLeafSpkiSha256Hex(raw: Buffer | undefined): string | undefined {
  if (!raw || raw.byteLength === 0) return undefined;
  const spki = new X509Certificate(raw).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(spki).digest('hex');
}

function extractTlsPeerEvidence(
  response: IncomingMessage,
  fallbackServername: string,
  handshakeStartedAt: string | undefined,
  validatedAt: string,
): ApplicationHttpEffectTlsPeerEvidence | undefined {
  const socket = response.socket as Partial<TLSSocket> | null;
  if (!socket || typeof socket.getPeerCertificate !== 'function') return undefined;
  const protocol = typeof socket.getProtocol === 'function' ? (socket.getProtocol() ?? 'unknown') : 'unknown';
  const cipher = typeof socket.getCipher === 'function' ? socket.getCipher()?.name : undefined;
  const alpnProtocol = typeof socket.alpnProtocol === 'string' && socket.alpnProtocol.length > 0 ? socket.alpnProtocol : undefined;
  const authorized = socket.authorized === true;
  const authError = socket.authorizationError;
  const authorizationError = authError ? (authError instanceof Error ? authError.message : String(authError)) : undefined;
  const servername = typeof socket.servername === 'string' && socket.servername.length > 0 ? socket.servername : fallbackServername;
  const cert = socket.getPeerCertificate(true);
  const peerSubject = formatCertificateDistinguishedName(cert?.subject);
  const peerIssuer = formatCertificateDistinguishedName(cert?.issuer);
  const peerFingerprint256 = typeof cert?.fingerprint256 === 'string' && cert.fingerprint256.length > 0 ? cert.fingerprint256 : undefined;
  const leafCertificateSpkiHash = computeLeafSpkiSha256Hex(cert?.raw);
  const chain = nonRootCertificateChain(cert);
  const certificateChainHash = chain.length > 0 ? lengthDelimitedSha256Hex(chain) : undefined;
  const peerSerialNumber = typeof cert?.serialNumber === 'string' && cert.serialNumber.length > 0 ? cert.serialNumber : undefined;
  const validFrom = typeof cert?.valid_from === 'string' && cert.valid_from.length > 0 ? cert.valid_from : undefined;
  const validTo = typeof cert?.valid_to === 'string' && cert.valid_to.length > 0 ? cert.valid_to : undefined;
  const subjectAltName = typeof cert?.subjectaltname === 'string' && cert.subjectaltname.length > 0 ? cert.subjectaltname : undefined;
  return {
    protocol,
    ...(cipher !== undefined ? { cipher } : {}),
    ...(alpnProtocol !== undefined ? { alpnProtocol } : {}),
    authorized,
    ...(authorizationError !== undefined ? { authorizationError } : {}),
    servername,
    ...(peerSubject !== undefined ? { peerSubject } : {}),
    ...(peerIssuer !== undefined ? { peerIssuer } : {}),
    ...(peerFingerprint256 !== undefined ? { peerFingerprint256 } : {}),
    ...(leafCertificateSpkiHash !== undefined ? { leafCertificateSpkiHash } : {}),
    ...(certificateChainHash !== undefined ? { certificateChainHash } : {}),
    ...(peerSerialNumber !== undefined ? { peerSerialNumber } : {}),
    ...(validFrom !== undefined ? { validFrom } : {}),
    ...(validTo !== undefined ? { validTo } : {}),
    ...(subjectAltName !== undefined ? { subjectAltName } : {}),
    ...(handshakeStartedAt !== undefined ? { handshakeStartedAt } : {}),
    validatedAt,
  };
}

function extractRawHeaders(response: IncomingMessage): readonly ApplicationHttpEffectHeaderEntry[] {
  const entries: ApplicationHttpEffectHeaderEntry[] = [];
  if (Array.isArray(response.rawHeaders) && response.rawHeaders.length >= 2) {
    for (let index = 0; index + 1 < response.rawHeaders.length; index += 2) {
      const name = response.rawHeaders[index];
      const value = response.rawHeaders[index + 1];
      if (typeof name === 'string' && typeof value === 'string') {
        entries.push([name.toLowerCase(), value]);
      }
    }
    return entries;
  }
  for (const [name, value] of Object.entries(response.headers)) {
    if (typeof value === 'string') {
      entries.push([name.toLowerCase(), value]);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        entries.push([name.toLowerCase(), item]);
      }
    }
  }
  return entries;
}

function readBoundedResponseBody(
  response: IncomingMessage,
  maximumBytes: number,
  signal: AbortSignal,
  isTimedOut: () => boolean,
  tlsPeer: ApplicationHttpEffectTlsPeerEvidence | undefined,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => {
      response.destroy();
      finish(() =>
        reject(
          new ApplicationHttpEffectTransportError({
            code: isTimedOut() ? 'HTTP_EFFECT_TIMEOUT' : 'HTTP_EFFECT_ABORTED',
            message: isTimedOut() ? 'HTTP effect timed out while reading response body.' : 'HTTP effect aborted while reading response body.',
            retryable: true,
            ...(tlsPeer !== undefined ? { tlsPeer } : {}),
          }),
        ),
      );
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    response.on('data', (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buffer.byteLength;
      if (total > maximumBytes) {
        response.destroy();
        finish(() =>
          reject(
            new ApplicationHttpEffectTransportError({
              code: 'HTTP_EFFECT_MAX_BYTES_EXCEEDED',
              message: `HTTP effect response body exceeded maximumBytes ${maximumBytes}.`,
              retryable: false,
              ...(tlsPeer !== undefined ? { tlsPeer } : {}),
            }),
          ),
        );
        return;
      }
      chunks.push(buffer);
    });
    response.on('error', (error) => {
      finish(() => reject(error));
    });
    response.on('end', () => {
      finish(() => resolve(new Uint8Array(Buffer.concat(chunks, total))));
    });
  });
}

/**
 * PostgreSQL-backed journal store for external HTTP effects over the framework-migrated
 * `archimancy_http_effect_attempts` table. Never issues DDL; workload roles need no CREATE.
 */
export function createPostgresHttpEffectJournalStore(
  options: PostgresHttpEffectJournalStoreOptions,
): PostgresHttpEffectJournalStore {
  if (!options.sql && !options.databaseUrl) {
    throw new Error('PostgreSQL HTTP effect journal store requires sql or databaseUrl.');
  }
  const ownsClient = !options.sql;
  const sql = options.sql
    ? Promise.resolve(options.sql)
    : createApplicationPostgresSql(options.databaseUrl as string);
  let preparation: Promise<void> | undefined;

  async function prepareStore(): Promise<void> {
    if (!(await postgresFrameworkTablesPresent(await sql, [applicationPostgresHttpEffectTable]))) {
      throw new Error(`HTTP_EFFECT_SCHEMA_MISSING: ${applicationPostgresHttpEffectTable} is not migrated.`);
    }
  }

  return {
    prepare() {
      preparation ??= prepareStore().catch((cause: unknown) => {
        preparation = undefined;
        throw cause;
      });
      return preparation;
    },

    async beginAttempt(input) {
      const client = await sql;
      return client.begin(async (transaction) => {
        await transaction.unsafe(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [JSON.stringify(['archimancy.http-effect/v1', input.scope, input.idempotencyKey])],
        );
        const existingRows = await transaction.unsafe(
          `SELECT * FROM ${applicationPostgresHttpEffectTable}
           WHERE scope = $1 AND idempotency_key = $2
           ORDER BY attempt_number ASC`,
          [input.scope, input.idempotencyKey],
        );
        const existing = existingRows.map((row) => decodeAttemptRow(row));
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
          return { kind: 'replay' as const, record: completed };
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
        const nextAttemptNumber = (existing[existing.length - 1]?.attemptNumber ?? 0) + 1;
        const inserted = await transaction.unsafe(
          `INSERT INTO ${applicationPostgresHttpEffectTable} (
             attempt_id, scope, idempotency_key, attempt_number, request_digest,
             method, url, request_headers, request_body_sha256, request_body_size_bytes,
             status, started_at, metadata
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, 'pending', $11::timestamptz, $12::jsonb)
           RETURNING *`,
          [
            input.attemptId,
            input.scope,
            input.idempotencyKey,
            nextAttemptNumber,
            input.requestDigest,
            input.method,
            input.url,
            JSON.stringify(input.requestHeaders),
            input.requestBodySha256,
            input.requestBodySizeBytes,
            input.startedAt,
            input.metadata !== undefined ? JSON.stringify(input.metadata) : null,
          ],
        );
        const row = inserted[0];
        if (!row) {
          throw new Error(`HTTP_EFFECT_JOURNAL_WRITE_FAILED: attempt ${input.attemptId} was not returned after insert.`);
        }
        return { kind: 'attempt' as const, record: decodeAttemptRow(row) };
      });
    },

    async beginOperation(input) {
      const operation = input.operation.trim();
      if (!operation) throw new Error('Companion operation name must be non-empty.');
      const payloadBytes = input.payload === undefined
        ? new Uint8Array(0)
        : typeof input.payload === 'string'
          ? new TextEncoder().encode(input.payload)
          : new Uint8Array(input.payload);
      const client = await sql;
      return client.begin(async (transaction) => {
        await transaction.unsafe(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [JSON.stringify(['archimancy.http-effect/v1', input.scope, input.idempotencyKey])],
        );
        const existingRows = await transaction.unsafe(
          `SELECT * FROM ${applicationPostgresHttpEffectTable}
           WHERE scope = $1 AND idempotency_key = $2
           ORDER BY attempt_number ASC`,
          [input.scope, input.idempotencyKey],
        );
        const existing = existingRows.map((row) => decodeAttemptRow(row));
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
          return { kind: 'replay' as const, record: completed };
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
        const nextAttemptNumber = (existing[existing.length - 1]?.attemptNumber ?? 0) + 1;
        const metadata = {
          ...(input.metadata ?? {}),
          kind: 'companion-operation',
          operation,
        };
        const inserted = await transaction.unsafe(
          `INSERT INTO ${applicationPostgresHttpEffectTable} (
             attempt_id, scope, idempotency_key, attempt_number, request_digest,
             method, url, request_headers, request_body_sha256, request_body_size_bytes,
             status, started_at, metadata
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, 'pending', $11::timestamptz, $12::jsonb)
           RETURNING *`,
          [
            input.attemptId,
            input.scope,
            input.idempotencyKey,
            nextAttemptNumber,
            input.requestDigest,
            'OPERATION',
            `operation://${encodeURIComponent(operation)}`,
            '[]',
            sha256BytesDigest(payloadBytes),
            payloadBytes.byteLength,
            input.startedAt,
            JSON.stringify(metadata),
          ],
        );
        const row = inserted[0];
        if (!row) {
          throw new Error(`HTTP_EFFECT_JOURNAL_WRITE_FAILED: companion operation ${input.attemptId} was not returned after insert.`);
        }
        return { kind: 'attempt' as const, record: decodeAttemptRow(row) };
      });
    },

    async completeAttempt(attemptId, input, guard) {
      if (guard) {
        const outcome = await completeAttemptInTransactionImpl(await sql, attemptId, input, ({ attempt }) => guard(attempt));
        return outcome.attempt;
      }
      const rows = await (await sql).unsafe(
        `UPDATE ${applicationPostgresHttpEffectTable}
         SET status = 'completed',
             completed_at = $2::timestamptz,
             duration_ms = $3,
             response_status = $4,
             response_status_text = $5,
             response_headers = $6::jsonb,
             response_body = $7,
             response_body_sha256 = $8,
             response_body_size_bytes = $9,
             tls_peer = $10::jsonb,
             remote_address = $11,
             remote_port = $12,
             metadata = COALESCE($13::jsonb, metadata)
         WHERE attempt_id = $1 AND status = 'pending'
         RETURNING *`,
        [
          attemptId,
          input.completedAt,
          input.durationMs,
          input.response.status,
          input.response.statusText ?? null,
          JSON.stringify(input.response.headers),
          Buffer.from(input.response.body),
          input.response.bodySha256,
          input.response.bodySizeBytes,
          input.response.tlsPeer !== undefined ? JSON.stringify(input.response.tlsPeer) : null,
          input.response.remoteAddress ?? null,
          input.response.remotePort ?? null,
          input.metadata !== undefined ? JSON.stringify(input.metadata) : null,
        ],
      );
      const row = rows[0];
      if (!row) {
        throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_PENDING: attempt ${attemptId} does not exist or is already finalized.`);
      }
      return decodeAttemptRow(row);
    },

    async completeAttemptInTransaction<TResult = void>(
      attemptId: string,
      input: CompleteApplicationHttpEffectAttemptInput,
      guard: PostgresHttpEffectCompletionGuard<TResult>,
    ) {
      return completeAttemptInTransactionImpl(await sql, attemptId, input, guard);
    },

    async completeOperation(attemptId, input, guard) {
      const outcome = await completeOperationInTransactionImpl(
        await sql,
        attemptId,
        input,
        guard ? ({ attempt }) => guard(attempt) : undefined,
      );
      return outcome.attempt;
    },

    async completeOperationInTransaction<TResult = void>(
      attemptId: string,
      input: CompleteApplicationCompanionOperationInput,
      guard: PostgresHttpEffectCompletionGuard<TResult>,
    ) {
      return completeOperationInTransactionImpl(await sql, attemptId, input, guard);
    },

    async executeOperationInTransaction<TResult>(
      input: ExecuteApplicationCompanionOperationInput<TResult>,
      effect: PostgresHttpEffectCompletionGuard<TResult>,
    ) {
      return executeOperationInTransactionImpl(await sql, input, effect);
    },

    async failAttempt(attemptId, input) {
      const response = input.response;
      const rows = await (await sql).unsafe(
        `UPDATE ${applicationPostgresHttpEffectTable}
         SET status = 'failed',
             completed_at = $2::timestamptz,
             duration_ms = $3,
             failure = $4::jsonb,
             response_status = $5,
             response_status_text = $6,
             response_headers = $7::jsonb,
             response_body = $8,
             response_body_sha256 = $9,
             response_body_size_bytes = $10,
             tls_peer = $11::jsonb,
             remote_address = $12,
             remote_port = $13,
             metadata = COALESCE($14::jsonb, metadata)
         WHERE attempt_id = $1 AND status = 'pending'
         RETURNING *`,
        [
          attemptId,
          input.completedAt,
          input.durationMs,
          JSON.stringify(input.failure),
          response?.status ?? null,
          response?.statusText ?? null,
          response ? JSON.stringify(response.headers) : null,
          response ? Buffer.from(response.body) : null,
          response?.bodySha256 ?? null,
          response?.bodySizeBytes ?? null,
          response?.tlsPeer !== undefined
            ? JSON.stringify(response.tlsPeer)
            : input.failure.tlsPeer !== undefined
              ? JSON.stringify(input.failure.tlsPeer)
              : null,
          response?.remoteAddress ?? null,
          response?.remotePort ?? null,
          input.metadata !== undefined ? JSON.stringify(input.metadata) : null,
        ],
      );
      const row = rows[0];
      if (!row) {
        throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_PENDING: attempt ${attemptId} does not exist or is already finalized.`);
      }
      return decodeAttemptRow(row);
    },

    async markAttemptIndeterminate(attemptId, input) {
      const response = input.response;
      const failure = { ...input.failure, retryable: false };
      const rows = await (await sql).unsafe(
        `UPDATE ${applicationPostgresHttpEffectTable}
         SET status = 'indeterminate',
             completed_at = $2::timestamptz,
             duration_ms = $3,
             failure = $4::jsonb,
             response_status = $5,
             response_status_text = $6,
             response_headers = $7::jsonb,
             response_body = $8,
             response_body_sha256 = $9,
             response_body_size_bytes = $10,
             tls_peer = $11::jsonb,
             remote_address = $12,
             remote_port = $13,
             metadata = COALESCE($14::jsonb, metadata)
         WHERE attempt_id = $1 AND status = 'pending'
         RETURNING *`,
        [
          attemptId,
          input.completedAt,
          input.durationMs,
          JSON.stringify(failure),
          response?.status ?? null,
          response?.statusText ?? null,
          response ? JSON.stringify(response.headers) : null,
          response ? Buffer.from(response.body) : null,
          response?.bodySha256 ?? null,
          response?.bodySizeBytes ?? null,
          response?.tlsPeer !== undefined
            ? JSON.stringify(response.tlsPeer)
            : failure.tlsPeer !== undefined
              ? JSON.stringify(failure.tlsPeer)
              : null,
          response?.remoteAddress ?? null,
          response?.remotePort ?? null,
          input.metadata !== undefined ? JSON.stringify(input.metadata) : null,
        ],
      );
      const row = rows[0];
      if (!row) {
        throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_PENDING: attempt ${attemptId} does not exist or is already finalized.`);
      }
      return decodeAttemptRow(row);
    },

    async resolveIndeterminateAttempt(attemptId, input, guard) {
      const outcome = await resolveIndeterminateInTransactionImpl(
        await sql,
        attemptId,
        input,
        guard ? ({ attempt }) => guard(attempt) : undefined,
      );
      return outcome.attempt;
    },

    async resolveIndeterminateAttemptInTransaction<TResult = void>(
      attemptId: string,
      input: ResolveIndeterminateApplicationHttpEffectAttemptInput,
      guard: PostgresHttpEffectCompletionGuard<TResult>,
    ) {
      return resolveIndeterminateInTransactionImpl(await sql, attemptId, input, guard);
    },

    async readAttempt(attemptId) {
      const rows = await (await sql).unsafe(
        `SELECT * FROM ${applicationPostgresHttpEffectTable} WHERE attempt_id = $1`,
        [attemptId],
      );
      return rows[0] ? decodeAttemptRow(rows[0]) : undefined;
    },

    async listAttempts(scope, idempotencyKey) {
      const rows = await (await sql).unsafe(
        `SELECT * FROM ${applicationPostgresHttpEffectTable}
         WHERE scope = $1 AND idempotency_key = $2
         ORDER BY attempt_number ASC`,
        [scope, idempotencyKey],
      );
      return rows.map((row) => decodeAttemptRow(row));
    },

    async close() {
      if (ownsClient) await (await sql).end({ timeout: 5 });
    },
  };
}

function isHttpEffectTransport(
  value: NodeHttpEffectTransportOptions | ApplicationHttpEffectTransport | undefined,
): value is ApplicationHttpEffectTransport {
  return value !== undefined && 'execute' in value && typeof value.execute === 'function';
}

export function createPostgresJournalledHttpEffectRuntime(
  options: PostgresJournalledHttpEffectRuntimeOptions,
): ApplicationHttpEffectRuntime {
  const store = createPostgresHttpEffectJournalStore(options.store);
  const transport = isHttpEffectTransport(options.transport)
    ? options.transport
    : createNodeHttpEffectTransport({
        ...options.transport,
        ...(options.transport?.clock === undefined && options.now !== undefined ? { clock: options.now } : {}),
      });
  return createJournalledHttpEffectRuntime({
    ...options,
    store,
    transport,
  });
}

function decodeJsonColumn(value: unknown): unknown {
  if (typeof value === 'string') {
    return JSON.parse(value);
  }
  return value;
}

function decodeHeaderEntries(value: unknown): readonly ApplicationHttpEffectHeaderEntry[] {
  const parsed = decodeJsonColumn(value);
  if (!Array.isArray(parsed)) return [];
  const result: ApplicationHttpEffectHeaderEntry[] = [];
  for (const item of parsed) {
    if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') {
      result.push([item[0], item[1]]);
    }
  }
  return result;
}

function decodeIsoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  throw new Error(`HTTP_EFFECT_CORRUPT_ROW: invalid timestamp ${JSON.stringify(value)}.`);
}

function decodeBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (Buffer.isBuffer(value)) return new Uint8Array(value);
  if (typeof value === 'string' && value.startsWith('\\x')) {
    return new Uint8Array(Buffer.from(value.slice(2), 'hex'));
  }
  return new Uint8Array(0);
}

async function completeAttemptInTransactionImpl<TResult>(
  client: ApplicationPostgresSql,
  attemptId: string,
  input: CompleteApplicationHttpEffectAttemptInput,
  guard: PostgresHttpEffectCompletionGuard<TResult>,
): Promise<{ readonly attempt: ApplicationHttpEffectAttemptRecord; readonly result: TResult }> {
  return client.begin(async (transaction) => {
    const locked = await transaction.unsafe(
      `SELECT * FROM ${applicationPostgresHttpEffectTable} WHERE attempt_id = $1 FOR UPDATE`,
      [attemptId],
    );
    const existingRow = locked[0];
    if (!existingRow || String(existingRow.status) !== 'pending') {
      throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_PENDING: attempt ${attemptId} does not exist or is already finalized.`);
    }
    const rows = await transaction.unsafe(
      `UPDATE ${applicationPostgresHttpEffectTable}
       SET status = 'completed',
           completed_at = $2::timestamptz,
           duration_ms = $3,
           response_status = $4,
           response_status_text = $5,
           response_headers = $6::jsonb,
           response_body = $7,
           response_body_sha256 = $8,
           response_body_size_bytes = $9,
           tls_peer = $10::jsonb,
           remote_address = $11,
           remote_port = $12,
           metadata = COALESCE($13::jsonb, metadata)
       WHERE attempt_id = $1 AND status = 'pending'
       RETURNING *`,
      [
        attemptId,
        input.completedAt,
        input.durationMs,
        input.response.status,
        input.response.statusText ?? null,
        JSON.stringify(input.response.headers),
        Buffer.from(input.response.body),
        input.response.bodySha256,
        input.response.bodySizeBytes,
        input.response.tlsPeer !== undefined ? JSON.stringify(input.response.tlsPeer) : null,
        input.response.remoteAddress ?? null,
        input.response.remotePort ?? null,
        input.metadata !== undefined ? JSON.stringify(input.metadata) : null,
      ],
    );
    const row = rows[0];
    if (!row) {
      throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_PENDING: attempt ${attemptId} does not exist or is already finalized.`);
    }
    const attempt = decodeAttemptRow(row);
    const result = await guard({ sql: transaction, attempt });
    return { attempt, result };
  });
}

async function completeOperationInTransactionImpl<TResult>(
  client: ApplicationPostgresSql,
  attemptId: string,
  input: CompleteApplicationCompanionOperationInput,
  guard?: PostgresHttpEffectCompletionGuard<TResult>,
): Promise<{ readonly attempt: ApplicationHttpEffectAttemptRecord; readonly result: TResult }> {
  const outputBytes = input.output === undefined
    ? undefined
    : typeof input.output === 'string'
      ? new TextEncoder().encode(input.output)
      : new Uint8Array(input.output);
  return client.begin(async (transaction) => {
    const locked = await transaction.unsafe(
      `SELECT * FROM ${applicationPostgresHttpEffectTable} WHERE attempt_id = $1 FOR UPDATE`,
      [attemptId],
    );
    const existingRow = locked[0];
    if (!existingRow || String(existingRow.status) !== 'pending') {
      throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_PENDING: attempt ${attemptId} does not exist or is already finalized.`);
    }
    const existingMeta = existingRow.metadata !== null && existingRow.metadata !== undefined
      ? (decodeJsonColumn(existingRow.metadata) as Readonly<Record<string, unknown>>)
      : undefined;
    const mergedMetadata = input.metadata !== undefined
      ? { ...(existingMeta ?? {}), ...input.metadata }
      : existingMeta;
    const rows = await transaction.unsafe(
      `UPDATE ${applicationPostgresHttpEffectTable}
       SET status = 'completed',
           completed_at = $2::timestamptz,
           duration_ms = $3,
           response_body = $4,
           response_body_sha256 = $5,
           response_body_size_bytes = $6,
           metadata = $7::jsonb
       WHERE attempt_id = $1 AND status = 'pending'
       RETURNING *`,
      [
        attemptId,
        input.completedAt,
        input.durationMs,
        outputBytes !== undefined ? Buffer.from(outputBytes) : null,
        outputBytes !== undefined ? sha256BytesDigest(outputBytes) : null,
        outputBytes !== undefined ? outputBytes.byteLength : null,
        mergedMetadata !== undefined ? JSON.stringify(mergedMetadata) : null,
      ],
    );
    const row = rows[0];
    if (!row) {
      throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_PENDING: attempt ${attemptId} does not exist or is already finalized.`);
    }
    const attempt = decodeAttemptRow(row);
    const result = guard ? await guard({ sql: transaction, attempt }) : (undefined as TResult);
    return { attempt, result };
  });
}

async function executeOperationInTransactionImpl<TResult>(
  client: ApplicationPostgresSql,
  input: ExecuteApplicationCompanionOperationInput<TResult>,
  effect: PostgresHttpEffectCompletionGuard<TResult>,
): Promise<ExecuteApplicationCompanionOperationOutcome<TResult>> {
  const operation = input.operation.trim();
  if (!operation) throw new Error('Companion operation name must be non-empty.');
  const payloadBytes = input.payload === undefined
    ? new Uint8Array(0)
    : typeof input.payload === 'string'
      ? new TextEncoder().encode(input.payload)
      : new Uint8Array(input.payload);
  return client.begin(async (transaction) => {
    await transaction.unsafe(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [JSON.stringify(['archimancy.http-effect/v1', input.scope, input.idempotencyKey])],
    );
    const existingRows = await transaction.unsafe(
      `SELECT * FROM ${applicationPostgresHttpEffectTable}
       WHERE scope = $1 AND idempotency_key = $2
       ORDER BY attempt_number ASC`,
      [input.scope, input.idempotencyKey],
    );
    const existing = existingRows.map((row) => decodeAttemptRow(row));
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
      return { kind: 'replay' as const, attempt: completed };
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
    const nextAttemptNumber = (existing[existing.length - 1]?.attemptNumber ?? 0) + 1;
    const baseMetadata: Readonly<Record<string, unknown>> = {
      ...(input.metadata ?? {}),
      kind: 'companion-operation',
      operation,
    };
    const inserted = await transaction.unsafe(
      `INSERT INTO ${applicationPostgresHttpEffectTable} (
         attempt_id, scope, idempotency_key, attempt_number, request_digest,
         method, url, request_headers, request_body_sha256, request_body_size_bytes,
         status, started_at, metadata
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, 'pending', $11::timestamptz, $12::jsonb)
       RETURNING *`,
      [
        input.attemptId,
        input.scope,
        input.idempotencyKey,
        nextAttemptNumber,
        input.requestDigest,
        'OPERATION',
        `operation://${encodeURIComponent(operation)}`,
        '[]',
        sha256BytesDigest(payloadBytes),
        payloadBytes.byteLength,
        input.startedAt,
        JSON.stringify(baseMetadata),
      ],
    );
    const pendingRow = inserted[0];
    if (!pendingRow) {
      throw new Error(`HTTP_EFFECT_JOURNAL_WRITE_FAILED: companion operation ${input.attemptId} was not returned after insert.`);
    }
    const pendingAttempt = decodeAttemptRow(pendingRow);
    const result = await effect({ sql: transaction, attempt: pendingAttempt });
    const resolvedCompletedAt = typeof input.completedAt === 'function'
      ? input.completedAt()
      : (input.completedAt ?? new Date().toISOString());
    const startedMs = Date.parse(input.startedAt);
    const completedMs = Date.parse(resolvedCompletedAt);
    const resolvedDurationMs = input.durationMs ?? (
      Number.isFinite(startedMs) && Number.isFinite(completedMs)
        ? Math.max(0, completedMs - startedMs)
        : 0
    );
    const rawOutput = typeof input.output === 'function' ? input.output(result) : input.output;
    const outputBytes = rawOutput === undefined
      ? undefined
      : typeof rawOutput === 'string'
        ? new TextEncoder().encode(rawOutput)
        : new Uint8Array(rawOutput);
    const extraMetadata = typeof input.completionMetadata === 'function'
      ? input.completionMetadata(result)
      : input.completionMetadata;
    const mergedMetadata = extraMetadata !== undefined
      ? { ...baseMetadata, ...extraMetadata }
      : baseMetadata;
    const completedRows = await transaction.unsafe(
      `UPDATE ${applicationPostgresHttpEffectTable}
       SET status = 'completed',
           completed_at = $2::timestamptz,
           duration_ms = $3,
           response_body = $4,
           response_body_sha256 = $5,
           response_body_size_bytes = $6,
           metadata = $7::jsonb
       WHERE attempt_id = $1 AND status = 'pending'
       RETURNING *`,
      [
        input.attemptId,
        resolvedCompletedAt,
        resolvedDurationMs,
        outputBytes !== undefined ? Buffer.from(outputBytes) : null,
        outputBytes !== undefined ? sha256BytesDigest(outputBytes) : null,
        outputBytes !== undefined ? outputBytes.byteLength : null,
        JSON.stringify(mergedMetadata),
      ],
    );
    const completedRow = completedRows[0];
    if (!completedRow) {
      throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_PENDING: attempt ${input.attemptId} does not exist or is already finalized.`);
    }
    return { kind: 'completed' as const, attempt: decodeAttemptRow(completedRow), result };
  });
}

async function resolveIndeterminateInTransactionImpl<TResult>(
  client: ApplicationPostgresSql,
  attemptId: string,
  input: ResolveIndeterminateApplicationHttpEffectAttemptInput,
  guard?: PostgresHttpEffectCompletionGuard<TResult>,
): Promise<{ readonly attempt: ApplicationHttpEffectAttemptRecord; readonly result: TResult }> {
  return client.begin(async (transaction) => {
    const locked = await transaction.unsafe(
      `SELECT * FROM ${applicationPostgresHttpEffectTable} WHERE attempt_id = $1 FOR UPDATE`,
      [attemptId],
    );
    const existingRow = locked[0];
    if (!existingRow || String(existingRow.status) !== 'indeterminate') {
      throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_INDETERMINATE: attempt ${attemptId} does not exist or is not indeterminate.`);
    }
    const existingMeta = existingRow.metadata !== null && existingRow.metadata !== undefined
      ? (decodeJsonColumn(existingRow.metadata) as Readonly<Record<string, unknown>>)
      : undefined;
    const mergedMetadata = input.metadata !== undefined
      ? { ...(existingMeta ?? {}), ...input.metadata }
      : existingMeta;
    let rows: readonly Record<string, unknown>[];
    if (input.outcome === 'completed') {
      rows = await transaction.unsafe(
        `UPDATE ${applicationPostgresHttpEffectTable}
         SET status = 'completed',
             completed_at = $2::timestamptz,
             duration_ms = $3,
             response_status = $4,
             response_status_text = $5,
             response_headers = $6::jsonb,
             response_body = $7,
             response_body_sha256 = $8,
             response_body_size_bytes = $9,
             tls_peer = $10::jsonb,
             remote_address = $11,
             remote_port = $12,
             metadata = $13::jsonb
         WHERE attempt_id = $1 AND status = 'indeterminate'
         RETURNING *`,
        [
          attemptId,
          input.completedAt,
          input.durationMs,
          input.response.status,
          input.response.statusText ?? null,
          JSON.stringify(input.response.headers),
          Buffer.from(input.response.body),
          input.response.bodySha256,
          input.response.bodySizeBytes,
          input.response.tlsPeer !== undefined ? JSON.stringify(input.response.tlsPeer) : null,
          input.response.remoteAddress ?? null,
          input.response.remotePort ?? null,
          mergedMetadata !== undefined ? JSON.stringify(mergedMetadata) : null,
        ],
      );
    } else if (input.outcome === 'completed-operation') {
      const outputBytes = input.output === undefined
        ? undefined
        : typeof input.output === 'string'
          ? new TextEncoder().encode(input.output)
          : new Uint8Array(input.output);
      rows = await transaction.unsafe(
        `UPDATE ${applicationPostgresHttpEffectTable}
         SET status = 'completed',
             completed_at = $2::timestamptz,
             duration_ms = $3,
             response_body = $4,
             response_body_sha256 = $5,
             response_body_size_bytes = $6,
             metadata = $7::jsonb
         WHERE attempt_id = $1 AND status = 'indeterminate'
         RETURNING *`,
        [
          attemptId,
          input.completedAt,
          input.durationMs,
          outputBytes !== undefined ? Buffer.from(outputBytes) : null,
          outputBytes !== undefined ? sha256BytesDigest(outputBytes) : null,
          outputBytes !== undefined ? outputBytes.byteLength : null,
          mergedMetadata !== undefined ? JSON.stringify(mergedMetadata) : null,
        ],
      );
    } else {
      const response = input.response;
      rows = await transaction.unsafe(
        `UPDATE ${applicationPostgresHttpEffectTable}
         SET status = 'failed',
             completed_at = $2::timestamptz,
             duration_ms = $3,
             failure = $4::jsonb,
             response_status = $5,
             response_status_text = $6,
             response_headers = $7::jsonb,
             response_body = $8,
             response_body_sha256 = $9,
             response_body_size_bytes = $10,
             tls_peer = $11::jsonb,
             remote_address = $12,
             remote_port = $13,
             metadata = $14::jsonb
         WHERE attempt_id = $1 AND status = 'indeterminate'
         RETURNING *`,
        [
          attemptId,
          input.completedAt,
          input.durationMs,
          JSON.stringify(input.failure),
          response?.status ?? null,
          response?.statusText ?? null,
          response ? JSON.stringify(response.headers) : null,
          response ? Buffer.from(response.body) : null,
          response?.bodySha256 ?? null,
          response?.bodySizeBytes ?? null,
          response?.tlsPeer !== undefined
            ? JSON.stringify(response.tlsPeer)
            : input.failure.tlsPeer !== undefined
              ? JSON.stringify(input.failure.tlsPeer)
              : null,
          response?.remoteAddress ?? null,
          response?.remotePort ?? null,
          mergedMetadata !== undefined ? JSON.stringify(mergedMetadata) : null,
        ],
      );
    }
    const row = rows[0];
    if (!row) {
      throw new Error(`HTTP_EFFECT_ATTEMPT_NOT_INDETERMINATE: attempt ${attemptId} does not exist or is not indeterminate.`);
    }
    const attempt = decodeAttemptRow(row);
    const result = guard ? await guard({ sql: transaction, attempt }) : (undefined as TResult);
    return { attempt, result };
  });
}

function decodeAttemptRow(row: Record<string, unknown>): ApplicationHttpEffectAttemptRecord {
  const status = String(row.status) as ApplicationHttpEffectAttemptStatus;
  const method = String(row.method) as ApplicationHttpEffectJournalMethod;
  const tlsPeerRaw = row.tls_peer !== null && row.tls_peer !== undefined ? (decodeJsonColumn(row.tls_peer) as ApplicationHttpEffectTlsPeerEvidence) : undefined;
  const responseStatus = row.response_status !== null && row.response_status !== undefined ? Number(row.response_status) : undefined;
  const response: ApplicationHttpEffectResponseRecord | undefined =
    responseStatus !== undefined
      ? {
          status: responseStatus,
          ...(typeof row.response_status_text === 'string' ? { statusText: row.response_status_text } : {}),
          headers: decodeHeaderEntries(row.response_headers),
          body: decodeBytes(row.response_body),
          bodySha256: String(row.response_body_sha256 ?? ''),
          bodySizeBytes: Number(row.response_body_size_bytes ?? 0),
          ...(tlsPeerRaw !== undefined ? { tlsPeer: tlsPeerRaw } : {}),
          ...(typeof row.remote_address === 'string' ? { remoteAddress: row.remote_address } : {}),
          ...(row.remote_port !== null && row.remote_port !== undefined ? { remotePort: Number(row.remote_port) } : {}),
        }
      : undefined;
  const hasCompanionOutput = responseStatus === undefined && row.response_body !== null && row.response_body !== undefined;
  const output = hasCompanionOutput ? decodeBytes(row.response_body) : undefined;
  const outputSha256 = hasCompanionOutput && typeof row.response_body_sha256 === 'string' ? row.response_body_sha256 : undefined;
  const outputSizeBytes = hasCompanionOutput && row.response_body_size_bytes !== null && row.response_body_size_bytes !== undefined
    ? Number(row.response_body_size_bytes)
    : undefined;
  const failureRaw = row.failure !== null && row.failure !== undefined ? (decodeJsonColumn(row.failure) as ApplicationHttpEffectFailureRecord) : undefined;
  const metadataRaw = row.metadata !== null && row.metadata !== undefined ? (decodeJsonColumn(row.metadata) as Readonly<Record<string, unknown>>) : undefined;
  return {
    attemptId: String(row.attempt_id),
    attemptNumber: Number(row.attempt_number),
    scope: String(row.scope),
    idempotencyKey: String(row.idempotency_key),
    requestDigest: String(row.request_digest),
    method,
    url: String(row.url),
    requestHeaders: decodeHeaderEntries(row.request_headers),
    requestBodySha256: String(row.request_body_sha256),
    requestBodySizeBytes: Number(row.request_body_size_bytes),
    status,
    startedAt: decodeIsoTimestamp(row.started_at),
    ...(row.completed_at !== null && row.completed_at !== undefined ? { completedAt: decodeIsoTimestamp(row.completed_at) } : {}),
    ...(row.duration_ms !== null && row.duration_ms !== undefined ? { durationMs: Number(row.duration_ms) } : {}),
    ...(response !== undefined ? { response } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(outputSha256 !== undefined ? { outputSha256 } : {}),
    ...(outputSizeBytes !== undefined ? { outputSizeBytes } : {}),
    ...(failureRaw !== undefined ? { failure: failureRaw } : {}),
    ...(metadataRaw !== undefined ? { metadata: metadataRaw } : {}),
  };
}
