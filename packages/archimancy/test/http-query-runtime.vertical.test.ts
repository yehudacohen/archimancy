import { queryInputKey } from '@archimancy/client';
import { ApplicationRequestError, applicationRequestErrorResponse, createApplicationAdmissionContextV1, type ApplicationAuthorizationReceipt } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { createApplicationHttpQueryRuntime, verifyApplicationHttpQueryAdmission } from '../src/http-query-runtime.js';

const secret = 'http-query-admission-test-secret-32-bytes';
const now = new Date('2026-09-06T13:00:00Z');
const operation = 'archimancy://http/public/operations/read';
function admission(subject = 'alice') {
  const principal = testApplicationPrincipal(subject, { trustedContext: { tenant: subject } });
  const receipt: ApplicationAuthorizationReceipt = {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1', application: 'test', id: 'receipt:' + subject,
    operationId: operation, operationVersion: 'v1', principal,
    catalogRevision: principal.catalogRevision, authorityRevision: principal.authorityRevision,
    trustedContextDigest: principal.trustedContextDigest, matchedPermissionIds: [], matchedGrantIds: [],
    inputDigest: 'input-digest', target: { kind: 'all' }, scopeEvidence: [{ kind: 'all' }],
    audience: 'test', transport: 'http', admittedAt: now.toISOString(),
  };
  return { ...createApplicationAdmissionContextV1({
    admission: { principal, trustedContext: { tenant: subject } },
    operation: { id: operation, transport: 'http' }, correlationId: 'read:' + subject,
  }), authorizationReceipt: receipt };
}
const query = {
  id: 'Entry.mine', audience: 'gateway.public', endpoint: 'http://query.local/queries/Entry.mine/snapshot',
  inputSchema: { $id: 'https://schemas.example.test/entry-input.v1.json', type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
  outputSchema: { $id: 'https://schemas.example.test/entry-output.v1.json', type: 'object', properties: { owner: { type: 'string' } }, required: ['owner'], additionalProperties: false },
  timeoutMs: 1000, maxResultBytes: 1024,
};

describe('HTTP native query admission bridge', () => {
  it('preserves concurrent human identities and returns exact gateway snapshots without forwarding raw credentials', async () => {
    const runtime = createApplicationHttpQueryRuntime({ queries: [query], admissionSecret: secret, now: () => now,
      fetch: async (url, init) => {
        const request = new Request(url, init);
        expect(request.headers.has('authorization')).toBe(false);
        expect(request.headers.has('cookie')).toBe(false);
        expect(init?.redirect).toBe('error');
        const { input } = await request.json();
        const actual = await verifyApplicationHttpQueryAdmission({ request, admissionSecret: secret,
          audience: query.audience, query: query.id, input, allowedOperations: [operation], now });
        if (!actual || !('principal' in actual)) throw new Error('expected a principal-admitted request');
        expect(actual.principal.kind).toBe('human');
        expect(actual.trustedContext).toEqual({ tenant: actual.principal.id });
        return Response.json({ kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: query.id,
          inputKey: queryInputKey(input), cursor: 'gateway-cursor:' + actual.principal.id,
          capability: 'atomicSnapshotResume', generatedAt: now.toISOString(), value: { owner: actual.principal.id } });
      },
    });
    const snapshots = await Promise.all(['alice', 'bob'].map(owner => runtime.snapshot(query.id, { id: 'same' }, admission(owner))));
    expect(snapshots.map(snapshot => snapshot.cursor)).toEqual(['gateway-cursor:alice', 'gateway-cursor:bob']);
    expect(snapshots.map(snapshot => snapshot.value)).toEqual([{ owner: 'alice' }, { owner: 'bob' }]);
    await expect(runtime.snapshot('Entry.foreign', {}, admission())).rejects.toThrow(/undeclared/);
    await expect(runtime.snapshot(query.id, { unexpected: true }, admission())).rejects.toThrow(/input-invalid/);
  });

  // typecast: preserve the closed negative-case labels used to construct invalid gateway snapshots.
  it.each(['wrong-input', 'wrong-output', 'oversized-output'] as const)(
    'rejects a gateway snapshot with %s', async failure => {
      const runtime = createApplicationHttpQueryRuntime({ queries: [query], admissionSecret: secret, now: () => now,
        fetch: async () => Response.json({
          kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: query.id,
          inputKey: queryInputKey({ id: failure === 'wrong-input' ? 'other' : 'one' }),
          cursor: 'gateway-cursor', capability: 'atomicSnapshotResume', generatedAt: now.toISOString(),
          value: { owner: failure === 'wrong-output' ? 42 : failure === 'oversized-output' ? 'x'.repeat(2048) : 'alice' },
        }),
      });
      await expect(runtime.snapshot(query.id, { id: 'one' }, admission())).rejects.toThrow(/response-invalid/);
    },
  );

  it('carries a declared gateway error status and code across the internal hop', async () => {
    const declared = (status: number, body: string, header = 'declared') => createApplicationHttpQueryRuntime({
      queries: [query], admissionSecret: secret, now: () => now,
      fetch: async () => new Response(body, { status, headers: { 'content-type': 'application/json', 'x-archimancy-request-error': header } }),
    }).snapshot(query.id, { id: 'one' }, admission()).then(() => undefined, (error: unknown) => error);
    const carried = await declared(410, JSON.stringify({ error: 'neutral.cursor_restart_required' }));
    expect(carried).toBeInstanceOf(ApplicationRequestError);
    expect(applicationRequestErrorResponse(carried)).toEqual({ status: 410, code: 'neutral.cursor_restart_required' });
    for (const failure of [
      await declared(410, JSON.stringify({ error: 'neutral.cursor_restart_required' }), 'other'),
      await declared(500, JSON.stringify({ error: 'neutral.failure' })),
      await declared(410, JSON.stringify({ error: 'Not a code' })),
      await declared(410, JSON.stringify({ error: 'neutral.' + 'x'.repeat(5000) })),
      await declared(410, 'not json'),
    ]) {
      expect(applicationRequestErrorResponse(failure)).toBeUndefined();
      expect(failure).toMatchObject({ status: 502, message: 'Native query gateway rejected the request.' });
    }
  });

  it('preserves query denial without retrying or exposing private gateway diagnostics', async () => {
    let calls = 0;
    const runtime = createApplicationHttpQueryRuntime({ queries: [query], admissionSecret: secret, now: () => now,
      fetch: async () => { calls++; return new Response('private diagnostic', { status: 403 }); },
    });
    await expect(runtime.snapshot(query.id, { id: 'one' }, admission())).rejects.toMatchObject({
      status: 403, message: 'Native query gateway rejected the request.',
    });
    expect(calls).toBe(1);
  });

  it('rejects tampering, expiry, wrong query/input/audience/route and never falls back for an invalid internal token', async () => {
    let captured: Request | undefined;
    const runtime = createApplicationHttpQueryRuntime({ queries: [query], admissionSecret: secret, now: () => now,
      fetch: async (url, init) => {
        captured = new Request(url, init);
        return Response.json({ kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: query.id,
          inputKey: queryInputKey({ id: 'one' }), cursor: 'exact', capability: 'resetOnly', generatedAt: now.toISOString(), value: { owner: 'alice' } });
      },
    });
    await runtime.snapshot(query.id, { id: 'one' }, admission());
    if (!captured) throw new Error('No internal query request captured');
    const base = { request: captured, admissionSecret: secret, audience: query.audience, query: query.id,
      input: { id: 'one' }, allowedOperations: [operation], now };
    for (const override of [
      { query: 'Entry.other' }, { audience: 'gateway.other' }, { input: { id: 'two' } },
      { allowedOperations: [] }, { now: new Date(now.getTime() + 1001) },
      { request: new Request(captured.url, { method: 'POST', headers: { 'x-archimancy-http-query': 'tampered' } }) },
    ]) await expect(verifyApplicationHttpQueryAdmission({ ...base, ...override })).rejects.toThrow();
    expect(await verifyApplicationHttpQueryAdmission({ ...base, request: new Request(captured.url) })).toBeUndefined();
  });
});
