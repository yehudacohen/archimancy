// typecast-file-boundary: signed envelope test fixtures emulate relational contexts and generic query bindings across the test boundary.
import { createHash } from 'node:crypto';
import { queryInputKey } from '@archimancy/client';
import {
  type ApplicationAdmissionContextV1,
  type ApplicationAdmittedPrincipal,
  canonicalJsonV1String,
  createApplicationAdmissionContextV1,
} from '@archimancy/core';
import {
  createSignedEnvelopeCodec,
  signedEnvelopeUtf8Key,
  staticSignedEnvelopeKeyProvider,
} from '@archimancy/runtime/signed-envelope';
import { describe, expect, it } from 'vitest';
import { type } from '../src/dsl.js';
import {
  createApplicationHttpQueryRuntime,
  signApplicationHttpQueryAdmission,
  verifyApplicationHttpQueryAdmission,
} from '../src/http-query-runtime.js';
import type { ApplicationQueryBinding } from '../src/application-queries.js';
import { createApplicationQueryGateway } from '../src/query-gateway.js';
import type { ApplicationRelationalContext } from '../src/relational-runtime.js';
import {
  createApplicationTaskQueryRuntime,
  verifyApplicationTaskQueryAdmission,
} from '../src/task-query-runtime.js';

const testSecret = 'large-query-envelope-test-secret-with-at-least-32-bytes';
const fixedNow = new Date('2026-12-09T09:00:00.000Z');
const largePayloadA = 'a'.repeat(128 * 1024);
const largePayloadB = 'b'.repeat(128 * 1024);

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function testHttpAdmission(nowMs: number): ApplicationAdmissionContextV1 {
  const trustedContext = { tenantId: 'tenant-1' };
  const principal: ApplicationAdmittedPrincipal = {
    id: 'principal:reader-1',
    identity: {
      id: 'identity:reader-1',
      kind: 'human',
      issuer: 'archimancy://test-identity',
      subject: 'reader-1',
    },
    kind: 'human',
    authenticationMethod: 'session',
    audience: ['gateway.catalog'],
    trustedContextDigest: `sha256:${sha256Hex(canonicalJsonV1String(trustedContext))}`,
    catalogRevision: 'catalog-v1',
    authorityRevision: 'auth-v1',
    admittedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + 60_000).toISOString(),
  };
  return createApplicationAdmissionContextV1({
    admission: { principal, trustedContext },
    operation: { id: 'archimancy://test/op.page.read', transport: 'http' },
    correlationId: 'corr-large-input-1',
  });
}

function fakeRelationalContext(): ApplicationRelationalContext {
  return {
    admittedContext: { values: { tenantId: 'tenant-1' }, digestSecret: 'query-gateway-test-context-secret' },
    trustedContext: { tenantId: 'tenant-1' },
    database() { throw new Error('not used'); },
    snapshot: async (_database: unknown, run: () => Promise<unknown>) => ({
      value: await run(),
      sequence: 7,
    }),
    read: async () => [],
    changes: async () => ({
      items: [],
      sequence: 7,
      retentionFloor: 0,
    }),
  } as unknown as ApplicationRelationalContext;
}

describe('large (>100 KiB) query input signed envelopes', () => {
  it('binds query-gateway cursors with a fixed-size digest while preserving snapshot.inputKey and rejecting mismatched inputs', async () => {
    const queryBinding: ApplicationQueryBinding<{ readonly payload: string }, { readonly length: number }> = {
      kind: 'applicationQuery',
      id: 'Page.hydrate.v1',
      name: 'Page.hydrate',
      version: 'v1',
      database: { id: 'primary', name: 'primary' } as unknown as NonNullable<ApplicationQueryBinding['database']>,
      input: type({ payload: 'string' }),
      output: type({ length: 'number' }),
      reads: [],
      trustedContext: [],
      budgets: { timeoutMs: 5_000, maxResultBytes: 64 * 1024, maxRows: 1 },
      authorize: async () => true,
      run: async (_ctx, _principal, input) => ({ length: input.payload.length }),
    };

    const trustedContext = { tenantId: 'tenant-1' };
    let clockMs = fixedNow.getTime();
    const gateway = createApplicationQueryGateway<Request>({
      cursorSecret: testSecret,
      queries: [queryBinding as unknown as ApplicationQueryBinding],
      authenticate: () => ({
        principal: {
          id: 'principal:reader-1',
          kind: 'human',
          identity: { id: 'identity:reader-1', kind: 'human', issuer: 'archimancy://test', subject: 'reader-1' },
          authenticationMethod: 'session',
          audience: ['gateway.catalog'],
          trustedContextDigest: `sha256:${sha256Hex(canonicalJsonV1String(trustedContext))}`,
          catalogRevision: 'catalog-v1',
          authorityRevision: 'auth-v1',
          admittedAt: fixedNow.toISOString(),
          expiresAt: new Date(fixedNow.getTime() + 60_000).toISOString(),
        },
        admittedContext: { values: trustedContext, digestSecret: 'query-gateway-test-context-secret' },
      }),
      context: () => fakeRelationalContext(),
      now: () => new Date(clockMs),
      sleep: async (ms) => {
        clockMs += ms;
      },
      pollIntervalMs: 10,
      heartbeatMs: 10,
      maxSessionMs: 50,
    });

    const request = new Request('http://gateway.local/queries/Page.hydrate.v1/snapshot', { method: 'POST' });
    const inputA = { payload: largePayloadA };
    const inputB = { payload: largePayloadB };

    const snapshot = await gateway.snapshot<{ readonly length: number }>(request, 'Page.hydrate.v1', inputA);
    expect(snapshot.value).toEqual({ length: largePayloadA.length });
    // Client wire contract snapshot.inputKey stays unchanged.
    expect(snapshot.inputKey).toBe(queryInputKey(inputA));
    // Signed cursor stays compact (well below 64 KiB cap) despite >128 KiB input.
    expect(snapshot.cursor.length).toBeLessThan(2_048);

    // Resuming with the SAME >128 KiB input verifies cleanly (no cursorInvalid reset).
    const validEvents: unknown[] = [];
    const controller = new AbortController();
    for await (const event of gateway.subscribe(request, 'Page.hydrate.v1', inputA, snapshot.cursor, { signal: controller.signal })) {
      validEvents.push(event);
      controller.abort();
    }
    expect(validEvents.some((event) => Reflect.get(event as object, 'kind') === 'reset')).toBe(false);

    // Resuming with a DIFFERENT >128 KiB input is rejected with cursorInvalid reset.
    const invalidEvents: Array<{ readonly kind: string; readonly reason?: string }> = [];
    for await (const event of gateway.subscribe(request, 'Page.hydrate.v1', inputB, snapshot.cursor)) {
      invalidEvents.push(event as { readonly kind: string; readonly reason?: string });
    }
    expect(invalidEvents).toEqual([
      expect.objectContaining({ kind: 'reset', reason: 'cursorInvalid' }),
    ]);
  });

  it('signs and verifies >128 KiB inputs in http-query-runtime and accepts legacy inputKey tokens during rolling upgrades', async () => {
    const nowMs = fixedNow.getTime();
    const admission = testHttpAdmission(nowMs);
    const inputA = { payload: largePayloadA };
    const inputB = { payload: largePayloadB };

    const headers = await signApplicationHttpQueryAdmission({
      admissionSecret: testSecret,
      audience: 'gateway.catalog',
      query: 'Page.hydrate.v1',
      input: inputA,
      admission,
      issuedAt: nowMs,
      expiresAt: nowMs + 30_000,
    });
    const token = headers['x-archimancy-http-query'] ?? '';
    expect(token.length).toBeGreaterThan(0);
    expect(token.length).toBeLessThan(4_096);

    const request = new Request('http://gateway.local/__archimancy/v1/queries/Page.hydrate.v1/snapshot', {
      method: 'POST',
      headers,
    });
    const verified = await verifyApplicationHttpQueryAdmission({
      request,
      admissionSecret: testSecret,
      audience: 'gateway.catalog',
      query: 'Page.hydrate.v1',
      input: inputA,
      allowedOperations: ['archimancy://test/op.page.read'],
      now: fixedNow,
    });
    expect(verified).toMatchObject({
      principal: { id: 'principal:reader-1' },
      trustedContext: { tenantId: 'tenant-1' },
    });

    await expect(
      verifyApplicationHttpQueryAdmission({
        request,
        admissionSecret: testSecret,
        audience: 'gateway.catalog',
        query: 'Page.hydrate.v1',
        input: inputB,
        allowedOperations: ['archimancy://test/op.page.read'],
        now: fixedNow,
      }),
    ).rejects.toThrow('archimancy-http-query-admission-invalid');

    // End-to-end HTTP query runtime round-trip with >128 KiB input and echoed snapshot.inputKey.
    const runtime = createApplicationHttpQueryRuntime({
      admissionSecret: testSecret,
      now: () => fixedNow,
      queries: [{
        id: 'Page.hydrate.v1',
        audience: 'gateway.catalog',
        endpoint: 'http://gateway.local/__archimancy/v1/queries/Page.hydrate.v1/snapshot',
        inputSchema: { type: 'object', properties: { payload: { type: 'string' } }, required: ['payload'], additionalProperties: false },
        outputSchema: { type: 'object', properties: { length: { type: 'number' } }, required: ['length'], additionalProperties: false },
        timeoutMs: 5_000,
        maxResultBytes: 16 * 1024,
      }],
      fetch: async (_url, init) => {
        const incoming = new Request('http://gateway.local/__archimancy/v1/queries/Page.hydrate.v1/snapshot', init);
        const body = JSON.parse(await incoming.text()) as { readonly input: { readonly payload: string } };
        await verifyApplicationHttpQueryAdmission({
          request: incoming,
          admissionSecret: testSecret,
          audience: 'gateway.catalog',
          query: 'Page.hydrate.v1',
          input: body.input,
          allowedOperations: ['archimancy://test/op.page.read'],
          now: fixedNow,
        });
        return new Response(JSON.stringify({
          kind: 'snapshot',
          protocol: 'archimancy.query/v1alpha1',
          query: 'Page.hydrate.v1',
          inputKey: queryInputKey(body.input),
          cursor: 'opaque-cursor',
          capability: 'resumableInvalidation',
          generatedAt: fixedNow.toISOString(),
          value: { length: body.input.payload.length },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const snapshot = await runtime.snapshot<{ readonly payload: string }, { readonly length: number }>(
      'Page.hydrate.v1',
      inputA,
      admission,
    );
    expect(snapshot.value).toEqual({ length: largePayloadA.length });
    expect(snapshot.inputKey).toBe(queryInputKey(inputA));

    // Rolling-upgrade compatibility: a legacy small token carrying raw inputKey still verifies.
    const legacyCodec = createSignedEnvelopeCodec<Record<string, unknown>>({
      purpose: 'archimancy.http-query-admission/v1',
      keys: staticSignedEnvelopeKeyProvider({ current: { id: 'http-query-current', key: signedEnvelopeUtf8Key(testSecret) } }),
      now: () => nowMs,
      maximumLifetimeMs: 60_000,
      maximumEncodedBytes: 64 * 1024,
      validatePayload: (value) => value as Record<string, unknown>,
    });
    const smallInput = { payload: 'legacy-small' };
    const legacyToken = await legacyCodec.sign({
      protocol: 'archimancy.http-query/v1',
      audience: 'gateway.catalog',
      query: 'Page.hydrate.v1',
      inputKey: queryInputKey(smallInput),
      admission,
    }, { issuedAt: nowMs, expiresAt: nowMs + 30_000 });
    const legacyRequest = new Request('http://gateway.local/__archimancy/v1/queries/Page.hydrate.v1/snapshot', {
      method: 'POST',
      headers: { 'x-archimancy-http-query': legacyToken },
    });
    await expect(verifyApplicationHttpQueryAdmission({
      request: legacyRequest,
      admissionSecret: testSecret,
      audience: 'gateway.catalog',
      query: 'Page.hydrate.v1',
      input: smallInput,
      allowedOperations: ['archimancy://test/op.page.read'],
      now: fixedNow,
    })).resolves.toMatchObject({ principal: { id: 'principal:reader-1' } });
  });

  it('signs and verifies >128 KiB inputs in task-query-runtime and rejects mismatched inputs', async () => {
    const inputA = { payload: largePayloadA };
    const inputB = { payload: largePayloadB };
    let capturedToken = '';
    let verifiedMatched: unknown;
    let verifiedMismatched: unknown = 'sentinel';

    const runtime = createApplicationTaskQueryRuntime({
      cursorSecret: testSecret,
      now: () => fixedNow,
      queries: [{
        id: 'Page.hydrate.v1', model: 'Neutral', name: 'read', version: 'v1',
        audience: 'gateway.catalog',
        endpoint: 'http://gateway.local/__archimancy/v1/queries/Page.hydrate.v1/snapshot',
        inputSchema: { type: 'object', properties: { payload: { type: 'string' } }, required: ['payload'], additionalProperties: false },
        outputSchema: { type: 'object', properties: { length: { type: 'number' } }, required: ['length'], additionalProperties: false },
        timeoutMs: 5_000,
        maxResultBytes: 16 * 1024,
      }],
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const incoming = new Request('http://gateway.local/__archimancy/v1/queries/Page.hydrate.v1/snapshot', init);
        capturedToken = incoming.headers.get('x-archimancy-task-query') ?? '';
        const body = JSON.parse(await incoming.text()) as { readonly input: { readonly payload: string } };
        verifiedMatched = await verifyApplicationTaskQueryAdmission({
          request: incoming,
          cursorSecret: testSecret,
          audience: 'gateway.catalog',
          query: 'Page.hydrate.v1',
          input: body.input,
          now: fixedNow,
        });
        verifiedMismatched = await verifyApplicationTaskQueryAdmission({
          request: incoming,
          cursorSecret: testSecret,
          audience: 'gateway.catalog',
          query: 'Page.hydrate.v1',
          input: inputB,
          now: fixedNow,
        });
        return new Response(JSON.stringify({
          kind: 'snapshot',
          protocol: 'archimancy.query/v1alpha1',
          query: 'Page.hydrate.v1',
          inputKey: queryInputKey(body.input),
          cursor: 'opaque-cursor',
          capability: 'resumableInvalidation',
          generatedAt: fixedNow.toISOString(),
          value: { length: body.input.payload.length },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    });

    const bound = runtime.bind(
      { hydrate: 'Page.hydrate.v1' },
      {
        id: 'worker-service',
        roles: ['worker'],
        authorizationVersion: 'policy-v1',
        trustedContext: { tenantId: 'tenant-1' },
      },
    );

    const result = await bound.hydrate?.(inputA);
    expect(result).toEqual({ length: largePayloadA.length });
    expect(capturedToken.length).toBeGreaterThan(0);
    expect(capturedToken.length).toBeLessThan(4_096);
    expect(verifiedMatched).toMatchObject({
      principal: { id: 'worker-service' },
      trustedContext: { tenantId: 'tenant-1' },
    });
    expect(verifiedMismatched).toBeUndefined();
  });
});
