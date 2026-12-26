// typecast-file-boundary: Gateway tests construct protocol-boundary fakes and inspect validated response bodies as their expected contracts.
import { createHash, createHmac } from 'node:crypto';
import { type ApplicationObjectMetadata, type ApplicationObjectPublicationGrant, type ApplicationObjectStorageRuntime, createApplicationFetchGateway, verifyApplicationObjectCompletionReceipt } from '@archimancy/archimancy';
import { canonicalJsonV1Value } from '@archimancy/core';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime/signed-envelope';
import { describe, expect, it, vi } from 'vitest';
import { testApplicationAdmission } from '../../../test-support/application-principal.js';

describe('object publications on the application origin', () => {
  it('revalidates anonymous GET, HEAD and conditional reads after a grant is revoked without re-reading storage on HEAD/304', async () => {
    const fixture = publicationFixture();
    const response = await fixture.read();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=300, stale-while-revalidate=3600');
    expect(response.headers.get('content-type')).toBe('text/plain');
    expect(response.headers.get('content-length')).toBe('5');
    expect(response.headers.get('content-disposition')).toBe('attachment');
    expect(await response.text()).toBe('hello');
    const head = await fixture.read('HEAD');
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('5');
    expect(await head.text()).toBe('');
    const etag = response.headers.get('etag') ?? '';
    const notModified = await fixture.read('GET', { 'if-none-match': `W/${etag}` });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get('cache-control')).toBe('public, max-age=300, stale-while-revalidate=3600');
    // Only the initial GET downloaded bytes from object storage; HEAD and 304 answered from the active grant.
    expect(fixture.readVerified).toHaveBeenCalledTimes(1);
    fixture.setGrant({ ...fixture.grant, immutable: true });
    const immutableResponse = await fixture.read('HEAD');
    expect(immutableResponse.status).toBe(200);
    expect(immutableResponse.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    fixture.setGrant(null);
    const revoked = await fixture.read('GET', { 'if-none-match': etag });
    expect(revoked.status).toBe(404);
    expect(revoked.headers.get('cache-control')).toBe('no-store');
    expect(revoked.headers.get('etag')).toBeNull();
    expect((await fixture.read('HEAD')).status).toBe(404);
    expect(fixture.readVerified).toHaveBeenCalledTimes(1);
  });

  it('withholds bytes when a private grant changes during storage I/O or stored bytes fail verification', async () => {
    const fixture = publicationFixture();
    fixture.setGrant({ ...fixture.grant, audience: 'private' });
    fixture.readVerified.mockImplementationOnce(async () => {
      fixture.setGrant({ ...fixture.grant, audience: 'private', revision: '2' });
      return new TextEncoder().encode('hello');
    });
    expect((await fixture.read('GET', { 'x-user': 'alice' })).status).toBe(404);
    fixture.setGrant(fixture.grant);
    fixture.readVerified.mockResolvedValueOnce(new TextEncoder().encode('other'));
    const mismatch = await fixture.read();
    expect(mismatch.status).toBe(503);
    expect(await mismatch.text()).toBe('');
    fixture.setGrant({ ...fixture.grant, size: 33 });
    expect((await fixture.read()).status).toBe(404);
    expect(fixture.readVerified).toHaveBeenCalledTimes(2);
  });

  it('resolves public publications once per cache-miss GET, coalesces concurrent in-flight lookups, and fast-paths anonymous requests without credentials', async () => {
    const bytes = new TextEncoder().encode('tile-image-bytes');
    const grant: ApplicationObjectPublicationGrant = {
      publicationId: 'tile-1',
      revision: '1',
      audience: 'public',
      key: 'versions/tile-1',
      size: bytes.byteLength,
      contentType: 'image/webp',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    let live: ApplicationObjectPublicationGrant | null = grant;
    let releaseLookup: (() => void) | undefined;
    const lookupStarted = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    let gate = Promise.resolve();
    const resolvePublication = vi.fn(async () => {
      await gate;
      return live;
    });
    const authenticate = vi.fn((request: Request) => {
      const user = request.headers.get('authorization')?.replace(/^Bearer /u, '');
      return user ? testApplicationAdmission(user) : undefined;
    });
    const readVerified = vi.fn(async () => bytes);
    const gateway = createApplicationFetchGateway({
      identity: { kind: 'identity-provider', authenticate },
      requireCredentialHeader: true,
      cursorSecret: 'object-publications-burst-key-at-least-thirty-two-bytes',
      objects: [{
        name: 'media',
        mode: 'immutable',
        maxObjectBytes: 64,
        contentTypes: ['image/webp'],
        browser: { upload: 'none', download: 'none', downloadAccess: 'owner', ttlSeconds: 60 },
        publication: resolvePublication,
        runtime: { readVerified, get: vi.fn(), head: vi.fn(), put: vi.fn(), delete: vi.fn(), signDownload: vi.fn(), signUpload: vi.fn() },
      }],
    });

    // 1. Single cache-miss public GET calls resolve() once (never post-S3) and skips authenticate() with no credential header.
    const single = await gateway.handle(new Request('https://example.test/__archimancy/v1/objects/media/publications/tile-1'));
    expect(single.status).toBe(200);
    expect(single.headers.get('server-timing')).toMatch(/^object;dur=\d+\.\d+$/u);
    expect(await single.text()).toBe('tile-image-bytes');
    expect(resolvePublication).toHaveBeenCalledTimes(1);
    expect(authenticate).toHaveBeenCalledTimes(0);

    // 2. 16 concurrent anonymous GETs coalesce into a single in-flight resolve() lookup.
    resolvePublication.mockClear();
    gate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const concurrent = Array.from({ length: 16 }, () =>
      gateway.handle(new Request('https://example.test/__archimancy/v1/objects/media/publications/tile-1')),
    );
    await Promise.resolve();
    releaseLookup?.();
    const responses = await Promise.all(concurrent);
    expect(responses.every((res) => res.status === 200)).toBe(true);
    expect(resolvePublication).toHaveBeenCalledTimes(1);
    expect(authenticate).toHaveBeenCalledTimes(0);

    // 3. Separate authenticated principals never share coalesced lookups; each authenticates once pre-read.
    resolvePublication.mockClear();
    authenticate.mockClear();
    gate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const authRequests = [
      gateway.handle(new Request('https://example.test/__archimancy/v1/objects/media/publications/tile-1', { headers: { authorization: 'Bearer alice' } })),
      gateway.handle(new Request('https://example.test/__archimancy/v1/objects/media/publications/tile-1', { headers: { authorization: 'Bearer bob' } })),
    ];
    await Promise.resolve();
    releaseLookup?.();
    const authResponses = await Promise.all(authRequests);
    expect(authResponses.every((res) => res.status === 200)).toBe(true);
    expect(authenticate).toHaveBeenCalledTimes(2);
    expect(resolvePublication).toHaveBeenCalledTimes(2);

    // 4. Revocation takes effect immediately on the very next request (0ms staleness, fail-closed 404).
    live = null;
    const revoked = await gateway.handle(new Request('https://example.test/__archimancy/v1/objects/media/publications/tile-1'));
    expect(revoked.status).toBe(404);
    expect(revoked.headers.get('cache-control')).toBe('no-store');
    void lookupStarted;
    await gateway.close();
  });

  it('requires live admission for private grants and disables their cache', async () => {
    const fixture = publicationFixture();
    fixture.setGrant({ ...fixture.grant, audience: 'private' });
    expect((await fixture.read()).status).toBe(404);
    expect(fixture.readVerified).not.toHaveBeenCalled();
    const privateRead = await fixture.read('GET', { 'x-user': 'alice', 'if-none-match': '*' });
    expect(privateRead.status).toBe(200);
    expect(privateRead.headers.get('cache-control')).toBe('private, no-store');
    expect((await fixture.read('POST')).status).toBe(405);
    expect(fixture.readVerified).toHaveBeenCalledTimes(1);
  });
});

function publicationFixture() {
  const bytes = new TextEncoder().encode('hello');
  const grant: ApplicationObjectPublicationGrant = {
    publicationId: 'representation-1', revision: '1', audience: 'public', key: 'versions/1',
    size: bytes.byteLength, contentType: 'text/plain', sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  let live: ApplicationObjectPublicationGrant | null = grant;
  const readVerified = vi.fn(async () => bytes);
  const gateway = createApplicationFetchGateway({
    identity: { kind: 'identity-provider', authenticate: (request) => request.headers.has('x-user') ? testApplicationAdmission('alice') : undefined },
    cursorSecret: 'object-publications-test-key-at-least-thirty-two-bytes',
    objects: [{
      name: 'artifacts', mode: 'immutable', maxObjectBytes: 32, contentTypes: ['text/plain'],
      browser: { upload: 'none', download: 'none', downloadAccess: 'owner', ttlSeconds: 60 },
      publication: async () => live,
      runtime: { readVerified, get: vi.fn(), head: vi.fn(), put: vi.fn(), delete: vi.fn(), signDownload: vi.fn(), signUpload: vi.fn() },
    }],
  });
  return {
    readVerified, grant, setGrant(value: typeof live) { live = value; },
    read(method = 'GET', headers?: HeadersInit) {
      return gateway.handle(new Request('https://example.test/__archimancy/v1/objects/artifacts/publications/representation-1', { method, ...(headers ? { headers } : {}) }));
    },
  };
}

describe('authenticated application object-storage gateway', () => {
  it('issues principal-scoped intents and verifies the complete upload/download path', async () => {
    const objects = new Map<string, ApplicationObjectMetadata & { readonly body: Uint8Array }>();
    const observations: unknown[] = [];
    const signUpload = vi.fn();
    const runtime: ApplicationObjectStorageRuntime = {
      async put(request) {
        const body = typeof request.body === 'string' ? new TextEncoder().encode(request.body) : request.body;
        const sha256 = createHash('sha256').update(body).digest('hex');
        const value = { store: 'attachments', key: request.key, size: body.byteLength, contentType: request.contentType, sha256, body };
        objects.set(request.key, value);
        return value;
      },
      async get(key) { return objects.get(key)?.body; },
      async head(key) { return objects.get(key); },
      async delete(key) { objects.delete(key); },
      signUpload,
      async signDownload() { throw new Error('native presigning must not be used by the same-origin gateway'); },
    };
    const gateway = createApplicationFetchGateway({
      identity: {
        kind: 'identity-provider',
        authenticate: (request) => {
          const id = request.headers.get('x-user');
          if (!id) throw new Error('missing identity');
          return testApplicationAdmission(id, { authorityRevision: 'policy-v1' });
        },
      },
      cursorSecret: 'object-intent-secret-that-is-at-least-thirty-two-bytes',
      observeAdmission: (observation) => { observations.push(observation); },
      objects: [{
        name: 'attachments', enabled: true, mode: 'immutable', maxObjectBytes: 32,
        contentTypes: ['text/plain'], browser: { upload: 'signed', download: 'signed', downloadAccess: 'owner', ttlSeconds: 600 }, runtime,
      }],
    });
    const body = new TextEncoder().encode('hello');
    const sha256 = createHash('sha256').update(body).digest('hex');
    const intentResponse = await gateway.handle(jsonRequest('/__archimancy/v1/runtime/objectStore.attachments.createUpload', {
      input: { contentType: 'text/plain', size: body.byteLength, sha256 },
    }, 'alice'));
    expect(intentResponse.status).toBe(200);
    expect(observations).toContainEqual({
      apiVersion: 'archimancy.admission-observation/v1',
      state: 'admitted',
      boundary: 'request',
      admissionVersion: 'archimancy.admission/v1',
      transport: 'http',
      compatibilityPath: 'canonical',
    });
    const intent = runtimeResult(await intentResponse.json());
    expect(intent).toMatchObject({ method: 'PUT', object: { store: 'attachments' } });
    expect(String(intent.object.key)).toMatch(/^[a-f0-9]{32}\/[0-9a-f-]+$/);
    expect(signUpload).not.toHaveBeenCalled();

    const legacyToken = new URL(String(intent.url)).searchParams.get('token') ?? '';
    const [legacyBody, legacySignature] = legacyToken.split('.');
    expect(legacySignature).toBe(
      createHmac('sha256', 'object-intent-secret-that-is-at-least-thirty-two-bytes')
        .update(legacyBody ?? '')
        .digest('base64url'),
    );
    const legacyPayload = JSON.parse(
      Buffer.from(legacyBody ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    const expiresAt = Number(legacyPayload.expiresAt);
    const currentTime = expiresAt - 10 * 60_000;
    const v1Codec = createSignedEnvelopeCodec({
      purpose: 'archimancy.object-intent/v1',
      keys: staticSignedEnvelopeKeyProvider({
        current: {
          id: 'object-intent-current',
          key: signedEnvelopeUtf8Key('object-intent-secret-that-is-at-least-thirty-two-bytes'),
        },
      }),
      now: () => currentTime,
      maximumLifetimeMs: 10 * 60_000,
      validatePayload(value) { return value; },
    });
    const v1UploadToken = await v1Codec.sign(canonicalJsonV1Value(legacyPayload), {
      issuedAt: currentTime,
      expiresAt,
    });
    const v1UploadUrl = new URL(String(intent.url));
    v1UploadUrl.searchParams.set('token', v1UploadToken);

    const rejectedPrincipal = await gateway.handle(new Request(String(intent.url), { method: 'PUT', headers: { ...record(intent.headers), 'x-user': 'bob' }, body }));
    expect(rejectedPrincipal.status).toBe(401);
    const upload = await gateway.handle(new Request(v1UploadUrl, { method: 'PUT', headers: { ...record(intent.headers), 'x-user': 'alice' }, body }));
    expect(upload.status).toBe(201);

    const completion = await gateway.handle(jsonRequest('/__archimancy/v1/runtime/objectStore.attachments.completeUpload', {
      input: { key: intent.object.key, contentType: 'text/plain', size: body.byteLength, sha256 },
    }, 'alice'));
    expect(completion.status).toBe(200);
    const completed = runtimeResult(await completion.json());
    expect(completed).toMatchObject({ key: intent.object.key, objectId: String(intent.object.key).split('/').at(-1), size: 5, contentType: 'text/plain', sha256 });
    await expect(verifyApplicationObjectCompletionReceipt({
      receipt: String(completed.receipt),
      secret: 'object-intent-secret-that-is-at-least-thirty-two-bytes',
      principalId: 'alice',
      authorizationVersion: 'policy-v1',
      store: 'attachments',
      objectId: String(completed.objectId),
      key: String(completed.key),
      contentType: String(completed.contentType),
      size: Number(completed.size),
      sha256: String(completed.sha256),
    })).resolves.toBe(true);
    await expect(verifyApplicationObjectCompletionReceipt({
      receipt: String(completed.receipt),
      secret: 'object-intent-secret-that-is-at-least-thirty-two-bytes',
      principalId: 'bob',
      authorizationVersion: 'policy-v1',
      store: 'attachments',
      objectId: String(completed.objectId),
      key: String(completed.key),
      contentType: String(completed.contentType),
      size: Number(completed.size),
      sha256: String(completed.sha256),
    })).resolves.toBe(false);

    const completionPayload = JSON.parse(
      Buffer.from(String(completed.receipt).split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    const completionExpiresAt = Number(completionPayload.expiresAt);
    const v1Receipt = await v1Codec.sign(canonicalJsonV1Value(completionPayload), {
      issuedAt: completionExpiresAt - 10 * 60_000,
      expiresAt: completionExpiresAt,
    });
    await expect(verifyApplicationObjectCompletionReceipt({
      receipt: v1Receipt,
      secret: 'object-intent-secret-that-is-at-least-thirty-two-bytes',
      principalId: 'alice',
      authorizationVersion: 'policy-v1',
      store: 'attachments',
      objectId: String(completed.objectId),
      key: String(completed.key),
      contentType: String(completed.contentType),
      size: Number(completed.size),
      sha256: String(completed.sha256),
    })).resolves.toBe(true);

    const downloadIntentResponse = await gateway.handle(jsonRequest('/__archimancy/v1/runtime/objectStore.attachments.createDownload', {
      input: { key: intent.object.key },
    }, 'alice'));
    const downloadIntent = runtimeResult(await downloadIntentResponse.json());
    const download = await gateway.handle(new Request(String(downloadIntent.url), { headers: { 'x-user': 'alice' } }));
    expect(download.status).toBe(200);
    expect(await download.text()).toBe('hello');

    const publicGateway = createApplicationFetchGateway({
      identity: {
        kind: 'identity-provider',
        authenticate: (request) => {
          const id = request.headers.get('x-user');
          if (!id) throw new Error('missing identity');
          return testApplicationAdmission(id, { authorityRevision: 'policy-v1' });
        },
      },
      cursorSecret: 'object-intent-secret-that-is-at-least-thirty-two-bytes',
      objects: [{
        name: 'attachments', enabled: true, mode: 'immutable', maxObjectBytes: 32,
        contentTypes: ['text/plain'], browser: { upload: 'signed', download: 'signed', downloadAccess: 'authenticated', ttlSeconds: 600 }, runtime,
      }],
    });
    const readerIntentResponse = await publicGateway.handle(jsonRequest('/__archimancy/v1/runtime/objectStore.attachments.createDownload', {
      input: { key: intent.object.key },
    }, 'bob'));
    expect(readerIntentResponse.status).toBe(200);
    const readerIntent = runtimeResult(await readerIntentResponse.json());
    expect((await publicGateway.handle(new Request(String(readerIntent.url), { headers: { 'x-user': 'alice' } }))).status).toBe(401);
    const readerDownload = await publicGateway.handle(new Request(String(readerIntent.url), { headers: { 'x-user': 'bob' } }));
    expect(readerDownload.status).toBe(200);
    expect(await readerDownload.text()).toBe('hello');
    await publicGateway.close();
    await gateway.close();
  });

  it('rejects tampering, unbounded declarations, and content that does not match the signed digest', async () => {
    const put = vi.fn();
    const runtime: ApplicationObjectStorageRuntime = {
      put,
      async get() { return undefined; }, async head() { return undefined; }, async delete() {},
      async signUpload() { throw new Error('unused'); }, async signDownload() { throw new Error('unused'); },
    };
    const gateway = createApplicationFetchGateway({
      identity: { kind: 'identity-provider', authenticate: () => testApplicationAdmission('alice', { authorityRevision: 'v1' }) },
      cursorSecret: 'another-object-intent-secret-with-sufficient-entropy',
      objects: [{ name: 'attachments', mode: 'immutable', maxObjectBytes: 5, contentTypes: ['text/plain'], browser: { upload: 'signed', download: 'none', downloadAccess: 'owner', ttlSeconds: 60 }, runtime }],
    });
    const oversized = await gateway.handle(jsonRequest('/__archimancy/v1/runtime/objectStore.attachments.createUpload', {
      input: { contentType: 'text/plain', size: 6, sha256: 'a'.repeat(64) },
    }, 'alice'));
    expect(oversized.status).toBe(400);

    const intentResponse = await gateway.handle(jsonRequest('/__archimancy/v1/runtime/objectStore.attachments.createUpload', {
      input: { contentType: 'text/plain', size: 5, sha256: createHash('sha256').update('hello').digest('hex') },
    }, 'alice'));
    const intent = runtimeResult(await intentResponse.json());
    const tampered = new URL(String(intent.url));
    tampered.searchParams.set('token', `${tampered.searchParams.get('token')}x`);
    expect((await gateway.handle(new Request(tampered, { method: 'PUT', headers: record(intent.headers), body: 'hello' }))).status).toBe(401);
    expect((await gateway.handle(new Request(String(intent.url), { method: 'PUT', headers: record(intent.headers), body: 'wrong' }))).status).toBe(409);
    expect(put).not.toHaveBeenCalled();
    await gateway.close();
  });

  it('accepts Envoy-safe query-parameter runtime operations alongside legacy path-encoded operations', async () => {
    const runtime: ApplicationObjectStorageRuntime = {
      async put() { throw new Error('unused'); },
      async get() { return undefined; },
      async head() { return undefined; },
      async delete() {},
      async signUpload() { throw new Error('unused'); },
      async signDownload() { throw new Error('unused'); },
    };
    const gateway = createApplicationFetchGateway({
      identity: { kind: 'identity-provider', authenticate: () => testApplicationAdmission('alice', { authorityRevision: 'v1' }) },
      cursorSecret: 'envoy-safe-object-intent-secret-with-sufficient-entropy',
      objects: [{ name: 'attachments', mode: 'immutable', maxObjectBytes: 64, contentTypes: ['text/plain'], browser: { upload: 'signed', download: 'none', downloadAccess: 'owner', ttlSeconds: 60 }, runtime }],
    });
    const sha256 = createHash('sha256').update('hello').digest('hex');
    const queryResponse = await gateway.handle(jsonRequest(
      `/__archimancy/v1/runtime?operation=${encodeURIComponent('objectStore.attachments.createUpload')}`,
      { input: { contentType: 'text/plain', size: 5, sha256 } },
      'alice',
    ));
    expect(queryResponse.status).toBe(200);
    const queryEnvelope = await queryResponse.json();
    expect(queryEnvelope).toMatchObject({
      protocol: 'archimancy.runtime/v1alpha1',
      operation: 'objectStore.attachments.createUpload',
    });

    const legacyResponse = await gateway.handle(jsonRequest(
      '/__archimancy/v1/runtime/objectStore.attachments.createUpload',
      { input: { contentType: 'text/plain', size: 5, sha256 } },
      'alice',
    ));
    expect(legacyResponse.status).toBe(200);
    const legacyEnvelope = await legacyResponse.json();
    expect(legacyEnvelope).toMatchObject({
      protocol: 'archimancy.runtime/v1alpha1',
      operation: 'objectStore.attachments.createUpload',
    });
    await gateway.close();
  });

  it('returns 404 (no-store) when readVerified reports a missing object and preserves 503 for corruption or storage errors', async () => {
    const bytes = new TextEncoder().encode('sample-media-bytes');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const publicGrant: ApplicationObjectPublicationGrant = {
      publicationId: 'pub-missing',
      revision: 'rev-1',
      audience: 'public',
      key: 'media/missing.webp',
      size: bytes.byteLength,
      contentType: 'image/webp',
      sha256,
    };
    const privateGrant: ApplicationObjectPublicationGrant = {
      ...publicGrant,
      publicationId: 'pub-private-missing',
      audience: 'private',
    };
    let outcome: () => Promise<Uint8Array | undefined> = async () => undefined;
    const readVerified = vi.fn(() => outcome());
    const createGateway = (publicationPath?: string) => createApplicationFetchGateway({
      identity: {
        kind: 'identity-provider',
        authenticate: (request) => testApplicationAdmission(request.headers.get('x-user') ?? 'alice'),
      },
      requireCredentialHeader: true,
      cursorSecret: 'object-missing-status-key-at-least-thirty-two-bytes',
      objects: [{
        name: 'media',
        mode: 'immutable',
        maxObjectBytes: 64,
        contentTypes: ['image/webp'],
        ...(publicationPath ? { publicationPath } : {}),
        browser: { upload: 'none', download: 'none', downloadAccess: 'owner', ttlSeconds: 60 },
        publication: async (_request, publicationId) => (publicationId === privateGrant.publicationId ? privateGrant : publicGrant),
        runtime: { readVerified, get: vi.fn(), head: vi.fn(), put: vi.fn(), delete: vi.fn(), signDownload: vi.fn(), signUpload: vi.fn() },
      }],
    });

    const defaultGateway = createGateway();
    const customGateway = createGateway('/media-assets');
    try {
      // Missing object returns 404 with cache-control: no-store on default route, custom publicationPath, and private HEAD.
      const defaultMissing = await defaultGateway.handle(new Request('https://example.test/__archimancy/v1/objects/media/publications/pub-missing'));
      expect(defaultMissing.status).toBe(404);
      expect(defaultMissing.headers.get('cache-control')).toBe('no-store');

      const customMissing = await customGateway.handle(new Request('https://example.test/media-assets/pub-missing'));
      expect(customMissing.status).toBe(404);
      expect(customMissing.headers.get('cache-control')).toBe('no-store');

      const privateHeadMissing = await customGateway.handle(new Request('https://example.test/media-assets/pub-private-missing', {
        method: 'HEAD',
        headers: { 'x-user': 'alice' },
      }));
      expect(privateHeadMissing.status).toBe(404);
      expect(privateHeadMissing.headers.get('cache-control')).toBe('no-store');

      // Byte-length mismatch stays 503.
      outcome = async () => bytes.slice(0, bytes.byteLength - 1);
      const wrongLength = await customGateway.handle(new Request('https://example.test/media-assets/pub-missing'));
      expect(wrongLength.status).toBe(503);
      expect(wrongLength.headers.get('cache-control')).toBe('no-store');

      // SHA-256 mismatch stays 503.
      const corrupted = new Uint8Array(bytes);
      corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
      outcome = async () => corrupted;
      const wrongHash = await customGateway.handle(new Request('https://example.test/media-assets/pub-missing'));
      expect(wrongHash.status).toBe(503);
      expect(wrongHash.headers.get('cache-control')).toBe('no-store');

      // Thrown transient storage error stays 503.
      outcome = async () => { throw new Error('ServiceUnavailable'); };
      const transientError = await customGateway.handle(new Request('https://example.test/media-assets/pub-missing'));
      expect(transientError.status).toBe(503);
      expect(transientError.headers.get('cache-control')).toBe('no-store');
    } finally {
      await defaultGateway.close();
      await customGateway.close();
    }
  });
});

function jsonRequest(path: string, body: unknown, user: string): Request {
  return new Request(`https://chirp.example${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-user': user }, body: JSON.stringify(body),
  });
}

function runtimeResult(value: unknown): { readonly method?: string; readonly url: string; readonly headers: unknown; readonly object: { readonly key: string }; readonly key?: string; readonly objectId?: string; readonly size?: number; readonly contentType?: string; readonly sha256?: string; readonly receipt?: string } {
  if (!value || typeof value !== 'object' || !Reflect.get(value, 'result') || typeof Reflect.get(value, 'result') !== 'object') throw new Error('missing runtime result');
  return Reflect.get(value, 'result') as ReturnType<typeof runtimeResult>;
}

function record(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}
