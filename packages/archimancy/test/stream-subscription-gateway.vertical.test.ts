// typecast-file-boundary: subscription gateway fixtures decode deliberately erased transport events through the validated public protocol boundary.
import { createHmac } from 'node:crypto';
import { type ApplicationReplayPage, createApplicationAuthorizedReplayableStream, createApplicationStreamSubscriptionGateway, type ApplicationSubscriptionLimiter } from '@archimancy/archimancy';
import { type ApplicationAuthorizationReceipt, canonicalJsonV1Value } from '@archimancy/core';
import { ApplicationAuthenticationRejectedError } from '@archimancy/core/admission';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime/signed-envelope';
import { describe, expect, test, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';

const cursorSecret = 'stream-subscription-test-secret-with-32-characters';
const arbitraryThrownValues: readonly unknown[] = [
  undefined,
  null,
  false,
  0,
  '',
  Symbol('stream-failure'),
  { kind: 'plain-failure' },
  new Error('stream-failure'),
  new Proxy({}, { get() { throw new Error('hostile getter'); } }),
];

function expectStreamFailure(actual: unknown, expected: unknown): void {
  if (expected instanceof Error) {
    expect(actual).toBe(expected);
    return;
  }
  expect(actual).toBeInstanceOf(Error);
  expect((actual as Error & { readonly cause?: unknown }).cause).toBe(expected);
}

describe('authenticated public stream subscriptions', () => {
  test.each(['replay', 'subscribe'])('returns401 for missing authentication before opening %s', async operation => {
    const read = vi.fn(async () => ({ items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }));
    const observeAdmission = vi.fn();
    const gateway = fixture({ read }, { authenticationMissing: true, observeAdmission });
    const response = await gateway.handle(request(`/streams/card-events/${operation}`, {}));
    expect(response?.status).toBe(401);
    expect(await response?.json()).toEqual({ error: 'authentication_failed' });
    expect(read).not.toHaveBeenCalled();
    expect(observeAdmission).toHaveBeenCalledWith(expect.objectContaining({ state: 'rejected', rejectionCode: 'ARCHIMANCY_AUTHENTICATION_REJECTED' }));
    const outage = fixture({ read }, { authenticationError: new Error('provider offline') });
    const unavailable = await outage.handle(request(`/streams/card-events/${operation}`, {}));
    expect(unavailable?.status).toBe(500);
    expect(await unavailable?.json()).toEqual({ error: 'internal_error' });
  });

  test('keeps public authentication constructors and prototypes at 500', async () => {
    const read = vi.fn(async () => ({ items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }));
    const errors = [
      new ApplicationAuthenticationRejectedError(),
      Object.create(ApplicationAuthenticationRejectedError.prototype),
      Object.setPrototypeOf(new Error('forged authentication'), ApplicationAuthenticationRejectedError.prototype),
      Object.assign(new Error('copied authentication'), { name: 'ApplicationAuthenticationRejectedError', code: 'ARCHIMANCY_AUTHENTICATION_REJECTED', status: 401 }),
      Object.assign(new Error('wrapped authentication'), { cause: new ApplicationAuthenticationRejectedError() }),
    ];
    for (const error of errors) {
      const gateway = fixture({ read }, { authenticationError: error });
      const response = await gateway.handle(request('/streams/card-events/replay', {}));
      expect(response?.status).toBe(500);
      expect(await response?.json()).toEqual({ error: 'internal_error' });
      expect(read).not.toHaveBeenCalled();
    }
  });

  test('advances across hidden exact-instance events without leaking or stalling', async () => {
    const pages = [
      {
        items: [
          event(1, 'hidden-1'),
          event(2, 'visible-1'),
        ],
        nextSequence: 2,
        exhausted: false,
        retentionFloor: 0,
      },
      {
        items: [
          event(3, 'hidden-2'),
          event(4, 'visible-2'),
        ],
        nextSequence: 4,
        exhausted: true,
        retentionFloor: 0,
      },
    ];
    let page = 0;
    const filtered = createApplicationAuthorizedReplayableStream({
      source: {
        async read() {
          return pages[page++]!;
        },
      },
      authorize: async (candidate) =>
        String(Reflect.get(candidate.payload, 'id')).startsWith('visible'),
    });

    await expect(filtered.read(0, 2)).resolves.toMatchObject({
      items: [
        expect.objectContaining({ sequence: 2, payload: { id: 'visible-1' } }),
        expect.objectContaining({ sequence: 4, payload: { id: 'visible-2' } }),
      ],
      nextSequence: 4,
      exhausted: true,
    });
  });

  test('replays through an opaque identity/context-scoped cursor and closes its source', async () => {
    const close = vi.fn(async () => undefined);
    const read = vi.fn(async (): Promise<ApplicationReplayPage<object>> => ({
      items: [{ id: 'event-1', stream: { name: 'cards.changed', version: 'v1' }, sequence: 1, partitionKey: 'card-1', recordedAt: '2026-07-15T00:00:00.000Z', payload: { cardId: 'card-1' } }],
      nextSequence: 1,
      exhausted: true,
      retentionFloor: 0,
    }));
    let admittedIdentity: Parameters<Parameters<typeof createApplicationStreamSubscriptionGateway>[0]['subscriptions'][number]['open']>[0] | undefined;
    const observations: unknown[] = [];
    const gateway = fixture({ read, close }, {
      observeIdentity: (identity) => { admittedIdentity = identity; },
      observeAdmission: (observation) => { observations.push(observation); },
    });

    const response = await gateway.handle(request('/streams/card-events/replay', {}, {
      'x-request-id': 'stream-request-1',
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    }));
    expect(response?.status).toBe(200);
    // typecast: the test decodes only the public replay fields asserted below.
    const replay = await response?.json() as { readonly cursor: string; readonly items: readonly unknown[] };
    expect(replay.items).toHaveLength(1);
    expect(replay.cursor).not.toContain('context-private');
    const cursorBody = JSON.parse(
      Buffer.from(replay.cursor.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    const [encodedBody, encodedSignature] = replay.cursor.split('.');
    expect(encodedSignature).toBe(
      createHmac('sha256', cursorSecret)
        .update(encodedBody ?? '')
        .digest('base64url'),
    );
    expect(cursorBody).toMatchObject({ version: 2, subscription: 'card-events' });
    expect(cursorBody).not.toHaveProperty('principalId');
    expect(cursorBody).not.toHaveProperty('authorizationVersion');
    expect(cursorBody).not.toHaveProperty('contextDigest');
    expect(JSON.stringify(cursorBody)).not.toContain('user-1');
    expect(JSON.stringify(cursorBody)).not.toContain('membership-1');
    expect(JSON.stringify(cursorBody)).not.toContain('context-private');
    expect(read).toHaveBeenCalledWith(0, 100);
    expect(close).toHaveBeenCalledOnce();
    expect(admittedIdentity?.admission).toMatchObject({
      correlationId: 'stream-request-1',
      operation: { id: 'archimancy://streams/card-events/replay', transport: 'http' },
      trace: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' },
    });
    expect(observations).toContainEqual({
      apiVersion: 'archimancy.admission-observation/v1',
      state: 'admitted',
      boundary: 'request',
      admissionVersion: 'archimancy.admission/v1',
      transport: 'http',
      compatibilityPath: 'canonical',
    });

    const resumed = await gateway.handle(request('/streams/card-events/replay', { cursor: replay.cursor }));
    expect(resumed?.status).toBe(200);
    expect(read).toHaveBeenLastCalledWith(1, 100);

    const currentTime = Date.now();
    const v1Codec = createSignedEnvelopeCodec({
      purpose: 'archimancy.stream-cursor/v1',
      keys: staticSignedEnvelopeKeyProvider({
        current: {
          id: 'stream-cursor-current',
          key: signedEnvelopeUtf8Key(cursorSecret),
        },
      }),
      now: () => currentTime,
      maximumLifetimeMs: 15 * 60_000,
      validatePayload(value) { return value; },
    });
    const v1Cursor = await v1Codec.sign(canonicalJsonV1Value(cursorBody), {
      issuedAt: currentTime,
      expiresAt: Number(cursorBody.expiresAt),
    });
    const v1Resumed = await gateway.handle(request('/streams/card-events/replay', { cursor: v1Cursor }));
    expect(v1Resumed?.status).toBe(200);
    expect(read).toHaveBeenLastCalledWith(1, 100);
  });

  test('bounds stream cursor lifetime at the framework boundary', () => {
    expect(() => fixture({
      async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
    }, { cursorTtlSeconds: 24 * 60 * 60 + 1 })).toThrow(/cursor, session, or page bounds/);
  });

  test('releases a stream lease when the opened audit callback throws', async () => {
    const close = vi.fn(async () => undefined);
    let acquisitions = 0;
    let releases = 0;
    const baseLimiter = {
      acquire() {
        acquisitions += 1;
        return true;
      },
      release() {
        releases += 1;
      },
    } satisfies ApplicationSubscriptionLimiter;
    const gateway = fixture({
      async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
      close,
    }, {
      audit(record) {
        if (record.event === 'opened') throw new Error('audit sink unavailable');
      },
      subscriptionLimiter: baseLimiter,
      pollIntervalMs: 10,
      heartbeatMs: 10,
      maxSessionMs: 10,
    });
    const response = await gateway.handle(request('/streams/card-events/subscribe', {}));
    expect(response?.status).toBe(200);
    await expect(response?.arrayBuffer()).resolves.toBeInstanceOf(ArrayBuffer);
    expect(acquisitions).toBe(1);
    expect(releases).toBe(1);
    expect(close).toHaveBeenCalledOnce();
  });

  test('contains a rejecting stream audit callback without changing the response lifecycle', async () => {
    const close = vi.fn(async () => undefined);
    let calls = 0;
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const gateway = fixture({
        async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
        close,
      }, {
        audit(record) {
          if (record.event === 'opened') {
            calls += 1;
            return Promise.reject(new Error('audit observer failure'));
          }
          return undefined;
        },
        pollIntervalMs: 10,
        heartbeatMs: 10,
        maxSessionMs: 10,
      });
      const response = await gateway.handle(request('/streams/card-events/subscribe', {}));
      expect(response?.status).toBe(200);
      await expect(response?.arrayBuffer()).resolves.toBeInstanceOf(ArrayBuffer);
      expect(calls).toBe(1);
      expect(unhandled).toEqual([]);
      expect(close).toHaveBeenCalledOnce();
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  test('releases a stream lease and detaches abort handling when source close rejects', async () => {
    const close = vi.fn(async () => { throw new Error('source close unavailable'); });
    let acquisitions = 0;
    let releases = 0;
    const abort = new AbortController();
    const removeEventListener = vi.spyOn(abort.signal, 'removeEventListener');
    const gateway = fixture({
      async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
      close,
    }, {
      subscriptionLimiter: {
        acquire() {
          acquisitions += 1;
          return true;
        },
        release() {
          releases += 1;
        },
      },
    });
    const response = await gateway.handle(new Request('https://catalog.test/streams/card-events/subscribe', {
      method: 'POST',
      body: '{}',
      signal: abort.signal,
    }));
    expect(response?.status).toBe(200);
    abort.abort();
    await expect(response?.arrayBuffer()).rejects.toThrow('source close unavailable');
    expect(acquisitions).toBe(1);
    expect(releases).toBe(1);
    expect(close).toHaveBeenCalledOnce();
    expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  test.each(arbitraryThrownValues)('preserves arbitrary source close failure %#', async thrown => {
    const close = vi.fn(async () => { throw thrown; });
    let releases = 0;
    const abort = new AbortController();
    const gateway = fixture({
      async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
      close,
    }, {
      subscriptionLimiter: {
        acquire: () => true,
        release: () => { releases += 1; },
      },
    });
    const response = await gateway.handle(new Request('https://catalog.test/streams/card-events/subscribe', {
      method: 'POST', body: '{}', signal: abort.signal,
    }));
    abort.abort();
    const failure = await response?.arrayBuffer().then(() => undefined, error => error);
    expectStreamFailure(failure, thrown);
    expect(releases).toBe(1);
    expect(close).toHaveBeenCalledOnce();
  });

  test.each(arbitraryThrownValues)('preserves arbitrary source read failure over cleanup failure %#', async thrown => {
    const cleanupFailure = new Error('cleanup failure');
    const close = vi.fn(async () => { throw cleanupFailure; });
    let releases = 0;
    const gateway = fixture({
      async read() { throw thrown; },
      close,
    }, {
      subscriptionLimiter: {
        acquire: () => true,
        release: () => { releases += 1; },
      },
    });
    const response = await gateway.handle(request('/streams/card-events/subscribe', {}));
    const failure = await response?.arrayBuffer().then(() => undefined, error => error);
    expectStreamFailure(failure, thrown);
    expect(releases).toBe(1);
    expect(close).toHaveBeenCalledOnce();
  });

  test.each(arbitraryThrownValues)('releases after arbitrary source open failure %#', async thrown => {
    let releases = 0;
    const gateway = fixture({
      async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
    }, {
      openFailure: { value: thrown },
      subscriptionLimiter: {
        acquire: () => true,
        release: () => { releases += 1; },
      },
    });
    const response = await gateway.handle(request('/streams/card-events/subscribe', {}));
    const failure = await response?.arrayBuffer().then(() => undefined, error => error);
    expectStreamFailure(failure, thrown);
    expect(releases).toBe(1);
  });

  test('normalizes hostile replay setup failures before HTTP classification', async () => {
    const hostile = new Proxy({}, { getPrototypeOf() { throw new Error('hostile prototype trap'); } });
    const gateway = fixture({
      async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
    }, { openFailure: { value: hostile } });
    const response = await gateway.handle(request('/streams/card-events/replay', {}));
    expect(response?.status).toBe(500);
    expect(await response?.json()).toEqual({ error: 'internal_error' });
  });

  test.each(arbitraryThrownValues)('contains arbitrary opened audit failure %#', async thrown => {
    let releases = 0;
    const gateway = fixture({
      async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
    }, {
      audit(record) {
        if (record.event === 'opened') throw thrown;
      },
      subscriptionLimiter: {
        acquire: () => true,
        release: () => { releases += 1; },
      },
      pollIntervalMs: 10,
      heartbeatMs: 10,
      maxSessionMs: 10,
    });
    const response = await gateway.handle(request('/streams/card-events/subscribe', {}));
    expect(response?.status).toBe(200);
    await expect(response?.arrayBuffer()).resolves.toBeInstanceOf(ArrayBuffer);
    expect(releases).toBe(1);
  });

  test.each(arbitraryThrownValues)('preserves arbitrary limiter release failure %#', async thrown => {
    const close = vi.fn(async () => undefined);
    let releases = 0;
    const abort = new AbortController();
    const gateway = fixture({
      async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
      close,
    }, {
      subscriptionLimiter: {
        acquire: () => true,
        release: () => { releases += 1; throw thrown; },
      },
    });
    const response = await gateway.handle(new Request('https://catalog.test/streams/card-events/subscribe', {
      method: 'POST', body: '{}', signal: abort.signal,
    }));
    abort.abort();
    const failure = await response?.arrayBuffer().then(() => undefined, error => error);
    expectStreamFailure(failure, thrown);
    expect(releases).toBe(1);
    expect(close).toHaveBeenCalledOnce();
  });

  test.each(arbitraryThrownValues)('preserves arbitrary listener cleanup failure %#', async thrown => {
    const close = vi.fn(async () => undefined);
    let releases = 0;
    const input = new Request('https://catalog.test/streams/card-events/subscribe', { method: 'POST', body: '{}' });
    const removeEventListener = vi.spyOn(input.signal, 'removeEventListener');
    const gateway = fixture({
      async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; },
      close,
    }, {
      subscriptionLimiter: {
        acquire: () => true,
        release: () => { releases += 1; },
      },
      heartbeatMs: 10,
      maxSessionMs: 10,
      pollIntervalMs: 10,
      sleep: async () => undefined,
    });
    const response = await gateway.handle(input);
    removeEventListener.mockImplementation(() => { throw thrown; });
    const failure = await response?.arrayBuffer().then(() => undefined, error => error);
    expectStreamFailure(failure, thrown);
    expect(releases).toBe(1);
    expect(close).toHaveBeenCalledOnce();
  });

  test('preserves the primary source failure over every cleanup failure', async () => {
    const primaryFailure = { kind: 'primary-source-failure' };
    const closeFailure = { kind: 'close-failure' };
    const releaseFailure = { kind: 'release-failure' };
    const listenerFailure = { kind: 'listener-failure' };
    const auditFailure = { kind: 'audit-failure' };
    const close = vi.fn(async () => { throw closeFailure; });
    let releases = 0;
    const abort = new AbortController();
    const removeEventListener = vi.spyOn(abort.signal, 'removeEventListener');
    const gateway = fixture({
      async read() { throw primaryFailure; },
      close,
    }, {
      audit(record) {
        if (record.event === 'closed') throw auditFailure;
      },
      subscriptionLimiter: {
        acquire: () => true,
        release: () => { releases += 1; throw releaseFailure; },
      },
    });
    const response = await gateway.handle(new Request('https://catalog.test/streams/card-events/subscribe', {
      method: 'POST', body: '{}', signal: abort.signal,
    }));
    removeEventListener.mockImplementation(() => { throw listenerFailure; });
    const failure = await response?.arrayBuffer().then(() => undefined, error => error);
    expectStreamFailure(failure, primaryFailure);
    expect(releases).toBe(1);
    expect(close).toHaveBeenCalledOnce();
  });

  test('fails closed on retention gaps, cursor transfer, and changed authorization', async () => {
    const page = { items: [], nextSequence: 4, exhausted: true, retentionFloor: 8 } satisfies ApplicationReplayPage<object>;
    const first = fixture({ async read() { return { ...page, nextSequence: 4, retentionFloor: 0 }; } });
    const response = await first.handle(request('/streams/card-events/replay', {}));
    // typecast: the response is the versioned public stream replay envelope.
    const cursor = (await response?.json() as { readonly cursor: string }).cursor;

    const gap = fixture({ async read() { return page; } });
    await expect(gap.handle(request('/streams/card-events/replay', { cursor }))).resolves.toMatchObject({ status: 409 });

    const transferred = fixture({ async read() { return page; } }, { principalId: 'another-user' });
    await expect(transferred.handle(request('/streams/card-events/replay', { cursor }))).resolves.toMatchObject({ status: 400 });

    const denied = fixture({ async read() { return page; } }, { authorize: false });
    await expect(denied.handle(request('/streams/card-events/replay', {}))).resolves.toMatchObject({ status: 403 });
  });

  test('pins canonical operation authority and resumes after unrelated global authority advancement', async () => {
    const source = { async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; } };
    const first = fixture(source, { authorityRevision: 'authority-1' });
    const response = await first.handle(request('/streams/card-events/replay', {}));
    const cursor = (await response?.json() as { readonly cursor: string }).cursor;
    const cursorBody = JSON.parse(
      Buffer.from(cursor.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    expect(cursorBody).toMatchObject({
      version: 2,
      operationId: 'archimancy://stream-fixture/queries/cards.changed/operations/subscribe',
      operationVersion: 'v1',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
    });
    expect(cursorBody.applicationBinding).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const changed = fixture(source, { authorityRevision: 'authority-2' });
    await expect(changed.handle(request('/streams/card-events/replay', { cursor }))).resolves.toMatchObject({ status: 200 });
  });

  test('keeps receipt-less cursors fail-closed across principal authority changes', async () => {
    const source = { async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; } };
    const first = fixture(source, { principalAuthorityRevision: 'membership-1' });
    const response = await first.handle(request('/streams/card-events/replay', {}));
    const cursor = (await response?.json() as { readonly cursor: string }).cursor;

    const changed = fixture(source, { principalAuthorityRevision: 'membership-2' });
    await expect(changed.handle(request('/streams/card-events/replay', { cursor }))).resolves.toMatchObject({ status: 400 });
  });
});

function event(sequence: number, id: string) {
  return {
    id: `event-${sequence}`,
    stream: { name: 'signals', version: 'v1' },
    sequence,
    partitionKey: id,
    recordedAt: '2026-07-15T00:00:00.000Z',
    payload: { id },
  };
}

function fixture(source: { read(after: number, limit: number): Promise<ApplicationReplayPage<object>>; close?(): Promise<void> }, options: { readonly authenticationError?: Error; readonly authenticationMissing?: boolean; readonly principalId?: string; readonly authorize?: boolean; readonly authorityRevision?: string; readonly principalAuthorityRevision?: string; readonly cursorTtlSeconds?: number; readonly observeIdentity?: (identity: Parameters<Parameters<typeof createApplicationStreamSubscriptionGateway>[0]['subscriptions'][number]['open']>[0]) => void; readonly observeAdmission?: Parameters<typeof createApplicationStreamSubscriptionGateway>[0]['observeAdmission']; readonly audit?: NonNullable<Parameters<typeof createApplicationStreamSubscriptionGateway>[0]['audit']>; readonly subscriptionLimiter?: ApplicationSubscriptionLimiter; readonly openFailure?: { readonly value: unknown }; readonly heartbeatMs?: number; readonly maxSessionMs?: number; readonly pollIntervalMs?: number; readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void> } = {}) {
  return createApplicationStreamSubscriptionGateway({
    subscriptions: [{
      name: 'card-events',
      stream: {
        kind: 'applicationStream',
        // typecast: payload validation belongs to stream registration; this gateway test injects already-authorized replay envelopes.
        definition: { kind: 'archimancyStream', id: 'cards.changed.v1', name: 'cards.changed', version: 'v1', payload: (() => undefined) as never },
        retention: { maxAgeSeconds: 3600 },
        authority: 'postgres-outbox',
        replay: 'supported',
        // typecast: this runtime test does not execute database authoring behavior; the gateway receives an injected replay source.
        database: {} as never,
        partition: () => 'unused',
        authorize: async () => true,
        project: () => { throw new Error('not used by replay fixture'); },
        subscribe: () => { throw new Error('not used by replay fixture'); },
        onEvent: () => { throw new Error('not used by replay fixture'); },
        onBatch: () => { throw new Error('not used by replay fixture'); },
        process: () => { throw new Error('not used by replay fixture'); },
      },
      authorize: async () => options.authorize ?? true,
      open: (identity) => {
        options.observeIdentity?.(identity);
        if (options.openFailure) throw options.openFailure.value;
        return source;
      },
    }],
    authenticate: async () => {
      if (options.authenticationError) throw options.authenticationError;
      if (options.authenticationMissing) return undefined;
      return { principal: testApplicationPrincipal(options.principalId ?? 'user-1', { authorityRevision: options.principalAuthorityRevision ?? 'membership-1' }), trustedContext: {}, contextDigest: 'context-private' };
    },
    ...(options.authorityRevision ? {
      authorizeOperation: async ({ identity, inputDigest, trustedContextDigest }) => streamReceipt(
        identity.principal.id,
        options.authorityRevision ?? 'authority-1',
        inputDigest,
        trustedContextDigest,
      ),
    } : {}),
    cursorSecret,
    ...(options.observeAdmission ? { observeAdmission: options.observeAdmission } : {}),
    ...(options.cursorTtlSeconds === undefined ? {} : { cursorTtlSeconds: options.cursorTtlSeconds }),
    ...(options.audit ? { audit: options.audit } : {}),
    ...(options.subscriptionLimiter ? { subscriptionLimiter: options.subscriptionLimiter } : {}),
    ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }),
    ...(options.maxSessionMs === undefined ? {} : { maxSessionMs: options.maxSessionMs }),
    ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs }),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
}

function request(path: string, body: object, headers?: HeadersInit): Request { return new Request(`https://catalog.test${path}`, { method: 'POST', ...(headers ? { headers } : {}), body: JSON.stringify(body) }); }

function streamReceipt(
  principalId: string,
  authorityRevision: string,
  inputDigest: string,
  trustedContextDigest: string,
): ApplicationAuthorizationReceipt {
  return {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1',
    application: 'stream-fixture',
    id: `receipt-${authorityRevision}`,
    operationId: 'archimancy://stream-fixture/queries/cards.changed/operations/subscribe',
    operationVersion: 'v1',
    catalogRevision: 'catalog-1',
    authorityRevision,
    principal: {
      id: principalId,
      identity: { id: `identity-${principalId}`, kind: 'human', issuer: 'fixture', subject: principalId },
      kind: 'human',
      authenticationMethod: 'fixture',
      audience: ['stream-gateway'],
      trustedContextDigest,
      catalogRevision: 'catalog-1',
      authorityRevision,
      admittedAt: '2026-07-15T12:00:00.000Z',
    },
    trustedContextDigest,
    matchedPermissionIds: [],
    matchedGrantIds: [],
    inputDigest,
    target: { kind: 'all' },
    scopeEvidence: [{ kind: 'all' }],
    audience: 'stream-gateway',
    transport: 'http',
    admittedAt: '2026-07-15T12:00:00.000Z',
  };
}
