// typecast-file-boundary: HTTP and object-store payloads are validated before conversion at this protocol adapter boundary.
import { createHash, randomUUID } from 'node:crypto';
import { type ApplicationAdmissionContextV1, canonicalJsonV1Value, createApplicationRequestAdmissionContextV1, type JsonValue } from '@archimancy/core';
import {
  type ApplicationAdmissionObserverV1,
  applicationAdmissionRejectionCodeV1,
  deliverApplicationAdmissionObservationV1,
} from '@archimancy/core/admission';
import { nodeKeyedDigestHex } from '@archimancy/runtime/node-integrity';
import { createRollingSignedEnvelopeCodec, type RollingSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime/signed-envelope';
import type { ApplicationObjectStorageRuntime, ApplicationSignedObjectIntent, ApplicationVerifiedObjectCompletion } from './application-object-storage.js';
import type { ApplicationObjectPublicationGrant } from './application-object-storage-runtime-contract.js';
import type { ApplicationIdentityProvider, ApplicationRequestAdmission } from './application-providers.js';
import { observeApplicationRuntimeIntegrityEnvelope } from './application-telemetry-runtime.js';

export interface ApplicationObjectStoreGatewayBinding {
  readonly name: string;
  readonly enabled?: boolean;
  readonly mode: 'immutable' | 'mutable';
  readonly maxObjectBytes: number;
  readonly contentTypes: readonly string[];
  readonly browser: {
    readonly upload: 'none' | 'signed';
    readonly download: 'none' | 'signed';
    readonly downloadAccess: 'owner' | 'authenticated';
    readonly ttlSeconds: number;
  };
  readonly runtime: ApplicationObjectStorageRuntime;
  /** Public publication cache posture: 'revocable' (bounded max-age + SWR, default) or 'immutable' (1-year immutable). */
  readonly publicCacheControl?: 'revocable' | 'immutable';
  /** Optional app-chosen public mount prefix for published objects (for example `'/images'`). */
  readonly publicationPath?: string;
  /** Resolve current application rights on each call. Missing grants are hidden.
   * `admission` is the requester's admitted context, absent for an unauthenticated request. */
  readonly publication?: (request: Request, publicationId: string, admission?: ApplicationAdmissionContextV1) => Promise<unknown>;
}

export interface ApplicationObjectStorageGatewayOptions {
  readonly identity: ApplicationIdentityProvider;
  readonly cursorSecret: string;
  readonly stores: readonly ApplicationObjectStoreGatewayBinding[];
  readonly basePath?: string;
  /** When true, stores declaring a custom `publicationPath` refuse legacy `/__archimancy/v1/objects/<store>/publications/<id>` requests. */
  readonly hideFrameworkRoutes?: boolean;
  readonly now?: () => Date;
  readonly id?: () => string;
  /**
   * When true, publication requests carrying no standard credential header
   * (`cookie`, `authorization`, or `x-session-token`) resolve anonymously in
   * 0ms without calling `identity.authenticate(request)`.
   */
  readonly requireCredentialHeader?: boolean;
  /** Framework-owned bounded evidence sink; failures never alter object operations. */
  readonly observeAdmission?: ApplicationAdmissionObserverV1;
}

export interface ApplicationObjectStorageGateway {
  handle(request: Request): Promise<Response | undefined>;
}

interface ObjectIntentToken {
  readonly protocol: 'archimancy.object-intent/v1alpha1';
  readonly action: 'upload' | 'complete' | 'download';
  readonly store: string;
  readonly key: string;
  readonly principalScope: string;
  readonly admissionScope: string;
  readonly expiresAt: number;
  readonly contentType?: string;
  readonly size?: number;
  readonly sha256?: string;
}

export interface ApplicationObjectCompletionReceiptVerification {
  readonly receipt: string;
  readonly secret: string;
  readonly principalId: string;
  readonly authorizationVersion: string;
  readonly store: string;
  readonly objectId: string;
  readonly key: string;
  readonly contentType: string;
  readonly size: number;
  readonly sha256: string;
  readonly now?: Date;
}

/**
 * Verifies that a durable mutation describes the exact provider-authoritative
 * object completed by the same admitted principal. The proof is deliberately
 * short-lived and is not an object-store credential.
 */
export async function verifyApplicationObjectCompletionReceipt(options: ApplicationObjectCompletionReceiptVerification): Promise<boolean> {
  if (options.secret.length < 32 || !options.principalId || !options.authorizationVersion) return false;
  const currentTime = (options.now ?? new Date()).getTime();
  const token = await decodeObjectIntentToken(
    objectIntentCodec(options.secret, () => currentTime, 24 * 60 * 60),
    options.receipt,
  );
  if (token?.action !== 'complete' || token.expiresAt <= currentTime) return false;
  const contentType = options.contentType.trim().toLowerCase();
  const sha256 = options.sha256.trim().replace(/^sha256:/i, '').toLowerCase();
  return token.store === options.store
    && token.key === options.key
    && objectIdForKey(token.key) === options.objectId
    && token.principalScope === principalObjectScope(options.secret, options.principalId)
    && token.admissionScope === admittedObjectScope(options.secret, options.principalId, options.authorizationVersion)
    && token.contentType === contentType
    && token.size === options.size
    && token.sha256 === sha256;
}

/** Bounded same-origin bridge for browser object intents and authorized publications. */
export function createApplicationObjectStorageGateway(options: ApplicationObjectStorageGatewayOptions): ApplicationObjectStorageGateway {
  if (options.cursorSecret.length < 32) throw new Error('Application object gateway cursorSecret must contain at least 32 characters.');
  const basePath = normalizeBasePath(options.basePath ?? '/__archimancy/v1');
  const hideFrameworkRoutes = options.hideFrameworkRoutes === true;
  const now = options.now ?? (() => new Date());
  const id = options.id ?? randomUUID;
  const publicationPathMounts: Array<{ readonly prefix: string; readonly storeName: string }> = [];
  const seenPublicationPaths = new Set<string>();
  const stores = new Map(options.stores.map((store) => {
    if (!/^[a-z][a-z0-9-]*$/.test(store.name)) throw new Error(`Application object gateway store ${JSON.stringify(store.name)} must be a lowercase DNS-style identifier.`);
    if (!Number.isSafeInteger(store.maxObjectBytes) || store.maxObjectBytes < 1) throw new Error(`Application object gateway store ${store.name} has an invalid object-size bound.`);
    if (!Number.isSafeInteger(store.browser.ttlSeconds) || store.browser.ttlSeconds < 30 || store.browser.ttlSeconds > 24 * 60 * 60) {
      throw new Error(`Application object gateway store ${store.name} browser intent lifetime must be between 30 seconds and 24 hours.`);
    }
    if (store.publication && (store.mode !== 'immutable' || store.browser.download !== 'none')) {
      throw new Error(`Application object gateway store ${store.name} publications require immutable objects without signed downloads.`);
    }
    if (store.publicationPath !== undefined) {
      if (!store.publication) {
        throw new Error(`Application object gateway store ${store.name} publicationPath requires a publication resolver.`);
      }
      const normalizedMount = normalizeBasePath(store.publicationPath);
      if (seenPublicationPaths.has(normalizedMount)) {
        throw new Error(`Application object gateway publicationPath ${normalizedMount} is declared by multiple stores.`);
      }
      seenPublicationPaths.add(normalizedMount);
      publicationPathMounts.push({ prefix: `${normalizedMount}/`, storeName: store.name });
    }
    return [store.name, store] as const;
  }));
  publicationPathMounts.sort((left, right) => right.prefix.length - left.prefix.length);
  if (stores.size !== options.stores.length) throw new Error('Application object gateway store names must be unique.');
  const intentCodec = objectIntentCodec(
    options.cursorSecret,
    () => now().getTime(),
    Math.max(...options.stores.map((store) => store.browser.ttlSeconds), 30),
  );
  const inflightResolutions = new Map<
    string,
    { readonly promise: Promise<ApplicationObjectPublicationGrant | undefined>; readonly signal: AbortSignal }
  >();

  return {
    async handle(request) {
      const url = new URL(request.url);
      for (const mount of publicationPathMounts) {
        if (!url.pathname.startsWith(mount.prefix)) continue;
        const tail = url.pathname.slice(mount.prefix.length);
        if (!tail || tail.includes('/')) return publicationStatus(404);
        let publicationId: string;
        try { publicationId = decodeURIComponent(tail); } catch { return publicationStatus(404); }
        return publication(request, mount.storeName, publicationId);
      }
      if (!url.pathname.startsWith(`${basePath}/`)) return undefined;
      let path: string[];
      try { path = url.pathname.slice(basePath.length).split('/').filter(Boolean).map(decodeURIComponent); }
      catch { return undefined; }
      if (path[0] === 'objects' && path.length === 4 && path[2] === 'publications') {
        const storeName = path[1] ?? '';
        const store = stores.get(storeName);
        if (hideFrameworkRoutes && store?.publicationPath && basePath.startsWith('/__archimancy')) {
          return publicationStatus(404);
        }
        return publication(request, storeName, path[3] ?? '');
      }
      if (path[0] === 'runtime' && path.length === 2) return runtimeOperation(request, path[1] ?? '');
      if (path[0] === 'runtime' && path.length === 1 && url.searchParams.has('operation')) {
        return runtimeOperation(request, url.searchParams.get('operation') ?? '');
      }
      if (path[0] === 'objects' && path.length === 3 && (path[2] === 'upload' || path[2] === 'download')) {
        return transfer(request, path[1] ?? '', path[2], url.searchParams.get('token') ?? '');
      }
      return undefined;
    },
  };

  async function resolvePublicationGrant(
    store: ApplicationObjectStoreGatewayBinding,
    resolve: NonNullable<ApplicationObjectStoreGatewayBinding['publication']>,
    request: Request,
    publicationId: string,
    requester: ResolvedPublicationRequester,
    coalesce: boolean,
  ): Promise<ApplicationObjectPublicationGrant | undefined> {
    if (!coalesce) {
      return validatePublication(await resolve(request, publicationId, requester.context), store, publicationId);
    }
    const principalCacheKey = requester.admission ? admittedScope(requester.admission) : 'anonymous';
    const key = `${store.name}\0${publicationId}\0${principalCacheKey}`;
    const existing = inflightResolutions.get(key);
    if (existing) {
      try {
        const shared = await existing.promise;
        request.signal.throwIfAborted();
        return shared;
      } catch (error) {
        if (request.signal.aborted || !existing.signal.aborted) throw error;
        // The coalesced leader aborted while this waiter is still active; fall
        // through to an independent lookup for this request.
      }
    }
    const entry: { promise: Promise<ApplicationObjectPublicationGrant | undefined>; signal: AbortSignal } = {
      signal: request.signal,
      promise: Promise.resolve(resolve(request, publicationId, requester.context))
        .then((raw) => validatePublication(raw, store, publicationId)),
    };
    inflightResolutions.set(key, entry);
    try {
      return await entry.promise;
    } finally {
      if (inflightResolutions.get(key) === entry) inflightResolutions.delete(key);
    }
  }

  async function publication(request: Request, storeName: string, publicationId: string): Promise<Response> {
    const store = stores.get(storeName);
    const resolve = store?.publication;
    if (!store || !resolve || !/^[A-Za-z0-9_-]{1,160}$/u.test(publicationId)) return publicationStatus(404);
    if (request.method !== 'GET' && request.method !== 'HEAD') return publicationStatus(405, { allow: 'GET, HEAD' });
    if (store.enabled === false || !store.runtime.readVerified) return publicationStatus(503);

    const startedAt = performance.now();
    try {
      const operation = `archimancy://objects/${store.name}/publication`;
      const requester = await resolveRequester(request, operation);
      const selected = await resolvePublicationGrant(store, resolve, request, publicationId, requester, true);
      if (!selected) return publicationStatus(404);
      let admission: ApplicationRequestAdmission | undefined;
      if (selected.audience === 'private') {
        if (!requester.admission || !requester.context) {
          await deliverApplicationAdmissionObservationV1(options.observeAdmission, {
            state: 'rejected',
            boundary: 'request',
            transport: 'http',
            rejectionCode: 'ARCHIMANCY_AUTHENTICATION_REJECTED',
          });
          return publicationStatus(404);
        }
        await deliverApplicationAdmissionObservationV1(options.observeAdmission, {
          state: 'admitted',
          boundary: 'request',
          admission: requester.context,
        });
        admission = requester.admission;
      }
      request.signal.throwIfAborted();

      const etag = `"sha256-${selected.sha256}"`;
      const cacheControl = selected.audience === 'public'
        ? ((selected.immutable === true || store.publicCacheControl === 'immutable')
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=300, stale-while-revalidate=3600')
        : 'private, no-store';
      const headers = {
        'cache-control': cacheControl,
        'content-security-policy': "sandbox; default-src 'none'",
        'x-content-type-options': 'nosniff',
        etag,
      };
      const contentDisposition = /^(image\/(avif|gif|jpeg|png|webp))$/u.test(selected.contentType)
        ? {}
        : { 'content-disposition': 'attachment' };

      // For an already-verified active public grant, conditional 304 and HEAD can
      // answer from the current publication record without downloading and hashing
      // the full object body from storage. Revoked grants returned 404 above.
      if (selected.audience === 'public') {
        const conditional = request.headers.get('if-none-match');
        if (conditional === '*' || conditional?.split(',').some(tag => tag.trim().replace(/^W\//u, '') === etag)) {
          return new Response(null, {
            status: 304,
            headers: { ...headers, 'server-timing': formatObjectServerTiming(startedAt) },
          });
        }
        if (request.method === 'HEAD') {
          return new Response(null, {
            headers: {
              ...headers,
              'content-type': selected.contentType,
              'content-length': String(selected.size),
              'server-timing': formatObjectServerTiming(startedAt),
              ...contentDisposition,
            },
          });
        }
      }

      const stored = await store.runtime.readVerified(selected, request.signal);
      if (stored === undefined) return publicationStatus(404);
      if (stored.byteLength !== selected.size) return publicationStatus(503);
      const body = new Uint8Array(stored);
      if (createHash('sha256').update(body).digest('hex') !== selected.sha256) return publicationStatus(503);

      // Private grants are non-cacheable (`private, no-store`) and may be revoked
      // or have their principal authority revised while storage is reading; re-verify
      // grant and admission before releasing private bytes. Public grants are already
      // verified active pre-read, content-addressed by sha256, and publicly cached.
      if (admission) {
        const afterRequester = await resolveRequester(request, operation);
        if (!afterRequester.admission || !afterRequester.context || admittedScope(afterRequester.admission) !== admittedScope(admission)) {
          await deliverApplicationAdmissionObservationV1(options.observeAdmission, {
            state: 'rejected',
            boundary: 'request',
            transport: 'http',
            rejectionCode: 'ARCHIMANCY_AUTHENTICATION_REJECTED',
          });
          return publicationStatus(404);
        }
        const current = await resolvePublicationGrant(store, resolve, request, publicationId, afterRequester, false);
        if (!current || !samePublication(current, selected)) return publicationStatus(404);
      }
      request.signal.throwIfAborted();

      return new Response(request.method === 'HEAD' ? null : body as BodyInit, {
        headers: {
          ...headers,
          'content-type': selected.contentType,
          'content-length': String(selected.size),
          'server-timing': formatObjectServerTiming(startedAt),
          ...contentDisposition,
        },
      });
    } catch {
      return publicationStatus(503);
    }
  }

  async function runtimeOperation(request: Request, operation: string): Promise<Response | undefined> {
    const parsed = /^objectStore\.([a-z][a-z0-9-]*)\.(createUpload|completeUpload|createDownload)$/.exec(operation);
    if (!parsed?.[1] || !parsed[2]) return undefined;
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
    const store = stores.get(parsed[1]);
    if (!store) return json({ error: 'not_found' }, 404);
    if (store.enabled === false) return json({ error: 'object_store_not_configured', store: store.name }, 503);
    const admission = await authenticate(request, `archimancy://objects/${store.name}/${parsed[2]}`);
    if (admission instanceof Response) return admission;
    const body = await readJsonObject(request, 64 * 1024).catch((error) => error instanceof Error ? error : new Error(String(error)));
    if (body instanceof Error) return json({ error: 'invalid_request', message: body.message }, 400);
    const input = objectValue(body.input);
    try {
      if (parsed[2] === 'createUpload') {
        if (store.browser.upload !== 'signed') return json({ error: 'upload_not_allowed', store: store.name }, 403);
        const contentType = allowedContentType(store, input.contentType);
        const size = boundedSize(store, input.size);
        const sha256 = requiredSha256(input.sha256);
        const principalScope = scopeForPrincipal(admission.principal.id);
        const key = `${principalScope}/${id()}`;
        const expiresAt = now().getTime() + store.browser.ttlSeconds * 1_000;
        const token = await signToken({
          protocol: 'archimancy.object-intent/v1alpha1', action: 'upload', store: store.name, key,
          principalScope, admissionScope: admittedScope(admission), expiresAt, contentType, size, sha256,
        });
        const intent: ApplicationSignedObjectIntent = {
          method: 'PUT',
          url: new URL(`${basePath}/objects/${encodeURIComponent(store.name)}/upload?token=${encodeURIComponent(token)}`, request.url).href,
          expiresAt: new Date(expiresAt).toISOString(),
          headers: { 'content-type': contentType, 'x-archimancy-content-sha256': sha256 },
          object: { store: store.name, key },
        };
        return runtimeResult(operation, intent);
      }
      if (parsed[2] === 'completeUpload') {
        const key = ownedKey(admission, input.key);
        const expected = {
          contentType: allowedContentType(store, input.contentType),
          size: boundedSize(store, input.size),
          sha256: requiredSha256(input.sha256),
        };
        const metadata = await store.runtime.head(key);
        if (!metadata) return json({ error: 'object_not_found', store: store.name, key }, 404);
        if (metadata.contentType.toLowerCase() !== expected.contentType || metadata.size !== expected.size || metadata.sha256.toLowerCase() !== expected.sha256) {
          await store.runtime.delete(key, metadata.version ? { ifVersion: metadata.version } : undefined).catch(() => undefined);
          return json({ error: 'object_integrity_mismatch', store: store.name, key }, 409);
        }
        const expiresAt = now().getTime() + store.browser.ttlSeconds * 1_000;
        const receipt = await signToken({
          protocol: 'archimancy.object-intent/v1alpha1', action: 'complete', store: store.name, key,
          principalScope: scopeForPrincipal(admission.principal.id),
          admissionScope: admittedScope(admission), expiresAt,
          contentType: metadata.contentType.toLowerCase(), size: metadata.size, sha256: metadata.sha256.toLowerCase(),
        });
        return runtimeResult(operation, {
          ...metadata,
          objectId: objectIdForKey(metadata.key),
          receipt,
        } satisfies ApplicationVerifiedObjectCompletion);
      }
      if (store.browser.download !== 'signed') return json({ error: 'download_not_allowed', store: store.name }, 403);
      const key = store.browser.downloadAccess === 'owner'
        ? ownedKey(admission, input.key)
        : safeKey(input.key);
      const metadata = await store.runtime.head(key);
      if (!metadata) return json({ error: 'object_not_found', store: store.name, key }, 404);
      const principalScope = scopeForPrincipal(admission.principal.id);
      const expiresAt = now().getTime() + store.browser.ttlSeconds * 1_000;
      const token = await signToken({
        protocol: 'archimancy.object-intent/v1alpha1', action: 'download', store: store.name, key,
        principalScope, admissionScope: admittedScope(admission), expiresAt,
      });
      return runtimeResult(operation, {
        method: 'GET',
        url: new URL(`${basePath}/objects/${encodeURIComponent(store.name)}/download?token=${encodeURIComponent(token)}`, request.url).href,
        expiresAt: new Date(expiresAt).toISOString(),
        headers: {},
        object: { store: store.name, key },
      } satisfies ApplicationSignedObjectIntent);
    } catch (error) {
      return objectFailure(store.name, error);
    }
  }

  async function transfer(request: Request, storeName: string, action: 'upload' | 'download', tokenValue: string): Promise<Response> {
    const store = stores.get(storeName);
    if (!store) return json({ error: 'not_found' }, 404);
    if (store.enabled === false) return json({ error: 'object_store_not_configured', store: store.name }, 503);
    if ((action === 'upload' && request.method !== 'PUT') || (action === 'download' && request.method !== 'GET')) {
      return json({ error: 'method_not_allowed' }, 405, { allow: action === 'upload' ? 'PUT' : 'GET' });
    }
    const admission = await authenticate(request, `archimancy://objects/${store.name}/${action}`);
    if (admission instanceof Response) return admission;
    const token = await verifyToken(tokenValue);
    if (!token || token.action !== action || token.store !== store.name || token.expiresAt <= now().getTime()
      || token.principalScope !== scopeForPrincipal(admission.principal.id) || token.admissionScope !== admittedScope(admission)) {
      return json({ error: 'object_intent_invalid' }, 401);
    }
    try {
      if (action === 'upload') {
        if (!token.contentType || token.size === undefined || !token.sha256) return json({ error: 'object_intent_invalid' }, 401);
        const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
        if (contentType !== token.contentType || request.headers.get('x-archimancy-content-sha256')?.trim().toLowerCase() !== token.sha256) {
          return json({ error: 'object_intent_headers_mismatch' }, 409);
        }
        const declaredLength = request.headers.get('content-length');
        if (declaredLength !== null && Number(declaredLength) !== token.size) return json({ error: 'object_size_mismatch' }, 409);
        const body = await readBoundedBody(request, Math.min(store.maxObjectBytes, token.size));
        if (body.byteLength !== token.size || createHash('sha256').update(body).digest('hex') !== token.sha256) {
          return json({ error: 'object_integrity_mismatch' }, 409);
        }
        const reference = await store.runtime.put({
          key: token.key, body, contentType: token.contentType, sha256: token.sha256,
          ...(store.mode === 'immutable' ? { ifAbsent: true } : {}),
        });
        return json(reference, 201);
      }
      const metadata = await store.runtime.head(token.key);
      if (!metadata) return json({ error: 'object_not_found' }, 404);
      const body = await store.runtime.get(token.key);
      if (!body) return json({ error: 'object_not_found' }, 404);
      return new Response(body as BodyInit, {
        status: 200,
        headers: {
          'content-type': metadata.contentType,
          'content-length': String(body.byteLength),
          'cache-control': store.mode === 'immutable' ? 'private, max-age=31536000, immutable' : 'private, no-cache',
          ...(metadata.etag ? { etag: `"${metadata.etag}"` } : {}),
        },
      });
    } catch (error) {
      return objectFailure(store.name, error);
    }
  }

  /** The lookup runs in an internal workload, so the requester's credentials are never forwarded to it.
   * The identity this gateway already trusts is handed over instead, to be signed for that one call. */
  async function resolveRequester(request: Request, operationId: string): Promise<ResolvedPublicationRequester> {
    if (options.requireCredentialHeader === true && !hasCredentialHeader(request)) {
      return {};
    }
    const admission = await options.identity.authenticate(request);
    if (admission === undefined) return {};
    if (!admission?.principal?.id || !admission.principal.authorityRevision || !admission.trustedContext || typeof admission.trustedContext !== 'object') {
      throw new Error('Application object gateway identity admission is incomplete.');
    }
    const traceparent = request.headers.get('traceparent') ?? undefined;
    const tracestate = request.headers.get('tracestate') ?? undefined;
    const context = createApplicationRequestAdmissionContextV1({
      admission,
      operation: { id: operationId, transport: 'http' },
      correlationId: request.headers.get('x-request-id')?.trim() || id(),
      ...(traceparent ? { trace: { traceparent, ...(tracestate ? { tracestate } : {}) } } : {}),
    });
    return {
      admission: {
        principal: context.principal,
        trustedContext: context.trustedContext.values,
      },
      context,
    };
  }

  async function authenticate(request: Request, operationId: string): Promise<ApplicationRequestAdmission | Response> {
    try {
      const admission = await options.identity.authenticate(request);
      if (admission === undefined) {
        await deliverApplicationAdmissionObservationV1(options.observeAdmission, {
          state: 'rejected',
          boundary: 'request',
          transport: 'http',
          rejectionCode: 'ARCHIMANCY_AUTHENTICATION_REJECTED',
        });
        return json({ error: 'unauthorized' }, 401);
      }
      if (!admission?.principal?.id || !admission.principal.authorityRevision || !admission.trustedContext || typeof admission.trustedContext !== 'object') {
        throw new Error('Application object gateway identity admission is incomplete.');
      }
      const traceparent = request.headers.get('traceparent') ?? undefined;
      const tracestate = request.headers.get('tracestate') ?? undefined;
      const context = createApplicationRequestAdmissionContextV1({
        admission,
        operation: { id: operationId, transport: 'http' },
        correlationId: request.headers.get('x-request-id')?.trim() || id(),
        ...(traceparent ? { trace: { traceparent, ...(tracestate ? { tracestate } : {}) } } : {}),
      });
      await deliverApplicationAdmissionObservationV1(options.observeAdmission, {
        state: 'admitted',
        boundary: 'request',
        admission: context,
      });
      return {
        principal: context.principal,
        trustedContext: context.trustedContext.values,
      };
    } catch (error) {
      await deliverApplicationAdmissionObservationV1(options.observeAdmission, {
        state: 'rejected',
        boundary: 'request',
        transport: 'http',
        rejectionCode: applicationAdmissionRejectionCodeV1(error),
      });
      return json({ error: 'internal_error' }, 500);
    }
  }

  function ownedKey(admission: ApplicationRequestAdmission, value: unknown): string {
    const key = safeKey(value);
    if (!key.startsWith(`${scopeForPrincipal(admission.principal.id)}/`)) {
      throw new ObjectRequestError('Object key is outside the authenticated principal scope.');
    }
    return key;
  }

  function safeKey(value: unknown): string {
    if (typeof value !== 'string' || !value || value.startsWith('/') || value.includes('..') || value.length > 1_024) {
      throw new ObjectRequestError('Object key is unsafe.');
    }
    return value;
  }

  function scopeForPrincipal(principalId: string): string {
    return principalObjectScope(options.cursorSecret, principalId);
  }

  function admittedScope(admission: ApplicationRequestAdmission): string {
    return admittedObjectScope(options.cursorSecret, admission.principal.id, admission.principal.authorityRevision);
  }

  function signToken(token: ObjectIntentToken): Promise<string> {
    return intentCodec.sign(token, { expiresAt: token.expiresAt });
  }

  function verifyToken(value: string): Promise<ObjectIntentToken | undefined> {
    return decodeObjectIntentToken(intentCodec, value);
  }
}

interface ResolvedPublicationRequester {
  readonly admission?: ApplicationRequestAdmission;
  readonly context?: ApplicationAdmissionContextV1;
}

function hasCredentialHeader(request: Request): boolean {
  return request.headers.get('cookie') !== null
    || request.headers.get('authorization') !== null
    || request.headers.get('x-session-token') !== null;
}

function formatObjectServerTiming(startedAt: number): string {
  const durationMs = Math.max(0, performance.now() - startedAt).toFixed(1);
  return `object;dur=${durationMs}`;
}

function publicationStatus(status: number, headers: Readonly<Record<string, string>> = {}): Response {
  return new Response(null, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

function validatePublication(raw: unknown, store: ApplicationObjectStoreGatewayBinding, id: string): ApplicationObjectPublicationGrant | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { publicationId, revision, audience, key, size, contentType, sha256, immutable } = raw as Record<string, unknown>;
  if (publicationId !== id || typeof revision !== 'string' || revision.length < 1 || revision.length > 256
    || (audience !== 'public' && audience !== 'private') || typeof key !== 'string' || key.length > 1_024
    || !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/u.test(key) || key.split('/').some(part => part === '.' || part === '..')
    || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > store.maxObjectBytes
    || typeof contentType !== 'string' || !store.contentTypes.includes(contentType)
    || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256)
    || (immutable !== undefined && typeof immutable !== 'boolean')) return undefined;
  return { publicationId, revision, audience, key, size, contentType, sha256, ...(immutable === true ? { immutable: true } : {}) };
}

function samePublication(left: ApplicationObjectPublicationGrant, right: ApplicationObjectPublicationGrant): boolean {
  return left.revision === right.revision && left.audience === right.audience && left.key === right.key
    && left.size === right.size && left.contentType === right.contentType && left.sha256 === right.sha256
    && Boolean(left.immutable) === Boolean(right.immutable);
}

function principalObjectScope(secret: string, principalId: string): string {
  return nodeKeyedDigestHex({ key: secret, purpose: 'object-principal', value: principalId }).slice(0, 32);
}

function admittedObjectScope(secret: string, principalId: string, authorizationVersion: string): string {
  return nodeKeyedDigestHex({
    key: secret,
    purpose: 'object-admission',
    value: `${principalId}\0${authorizationVersion}`,
  });
}

function objectIdForKey(key: string): string {
  const objectId = key.split('/').at(-1);
  if (!objectId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(objectId)) throw new ObjectRequestError('Object key has no safe logical identity.');
  return objectId;
}

function objectIntentCodec(
  secret: string,
  now: () => number,
  maximumLifetimeSeconds: number,
): RollingSignedEnvelopeCodec<ObjectIntentToken> {
  const key = signedEnvelopeUtf8Key(secret);
  return createRollingSignedEnvelopeCodec<ObjectIntentToken, ObjectIntentToken>({
    purpose: 'archimancy.object-intent/v1',
    keys: staticSignedEnvelopeKeyProvider({
      current: { id: 'object-intent-current', key },
    }),
    now,
    maximumLifetimeMs: maximumLifetimeSeconds * 1_000,
    maximumEncodedBytes: 64 * 1_024,
    validatePayload: validateObjectIntentToken,
    observe: observeApplicationRuntimeIntegrityEnvelope,
    writer: 'legacy',
    legacy: {
      key,
      validatePayload: validateObjectIntentToken,
      toCurrent: (payload) => payload,
      fromCurrent: (payload) => canonicalJsonV1Value(payload),
    },
  });
}

async function decodeObjectIntentToken(codec: RollingSignedEnvelopeCodec<ObjectIntentToken>, value: string): Promise<ObjectIntentToken | undefined> {
  try {
    return await codec.verify(value);
  } catch {
    return undefined;
  }
}

function validateObjectIntentToken(value: JsonValue): ObjectIntentToken {
  if (!isJsonObject(value)) throw new TypeError('Application object intent is invalid.');
  const action = value.action;
  if (!(value.protocol === 'archimancy.object-intent/v1alpha1'
    && (action === 'upload' || action === 'complete' || action === 'download')
    && typeof value.store === 'string'
    && typeof value.key === 'string'
    && typeof value.principalScope === 'string'
    && typeof value.admissionScope === 'string'
    && Number.isSafeInteger(value.expiresAt)
    && Number(value.expiresAt) >= 0
    && (value.contentType === undefined || typeof value.contentType === 'string')
    && (value.size === undefined || (Number.isSafeInteger(value.size) && Number(value.size) >= 0))
    && (value.sha256 === undefined || typeof value.sha256 === 'string'))) {
    throw new TypeError('Application object intent contract is invalid.');
  }
  return value as unknown as ObjectIntentToken;
}

function isJsonObject(value: JsonValue): value is Readonly<Record<string, JsonValue>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

class ObjectRequestError extends Error {}

function allowedContentType(store: ApplicationObjectStoreGatewayBinding, value: unknown): string {
  if (typeof value !== 'string') throw new ObjectRequestError('Object contentType must be a string.');
  const normalized = value.trim().toLowerCase();
  if (!store.contentTypes.includes(normalized)) throw new ObjectRequestError(`Object store ${store.name} does not allow content type ${JSON.stringify(value)}.`);
  return normalized;
}

function boundedSize(store: ApplicationObjectStoreGatewayBinding, value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > store.maxObjectBytes) {
    throw new ObjectRequestError(`Object store ${store.name} size must be between 1 and ${store.maxObjectBytes} bytes.`);
  }
  return value;
}

function requiredSha256(value: unknown): string {
  if (typeof value !== 'string') throw new ObjectRequestError('Object upload requires a SHA-256 checksum.');
  const normalized = value.trim().replace(/^sha256:/i, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw new ObjectRequestError('Object upload requires a SHA-256 checksum.');
  return normalized;
}

async function readJsonObject(request: Request, maxBytes: number): Promise<Readonly<Record<string, unknown>>> {
  const bytes = await readBoundedBody(request, maxBytes);
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Request body must be a JSON object.');
  return parsed as Readonly<Record<string, unknown>>;
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw new ObjectRequestError(`Request body exceeds the ${maxBytes}-byte limit.`);
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ObjectRequestError(`Request body exceeds the ${maxBytes}-byte limit.`);
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function normalizeBasePath(value: string): string {
  const normalized = `/${value.split('/').filter(Boolean).join('/')}`;
  if (normalized === '/') throw new Error('Application object gateway basePath must not be the root path.');
  return normalized;
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

function runtimeResult(operation: string, result: unknown): Response {
  return json({ protocol: 'archimancy.runtime/v1alpha1', operation, result }, 200);
}

function objectFailure(store: string, error: unknown): Response {
  if (error instanceof ObjectRequestError) return json({ error: 'invalid_request', message: error.message }, 400);
  return json({ error: 'object_storage_unavailable', store }, 503);
}

function json(value: unknown, status: number, headers: Readonly<Record<string, string>> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}
