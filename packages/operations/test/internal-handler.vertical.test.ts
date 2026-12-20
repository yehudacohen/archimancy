import type {
  ApplicationAuthorizationReceipt,
  ApplicationOperationDescriptor,
  ApplicationRequestAdmission,
  JsonValue,
} from '@archimancy/core';
import {
  ApplicationApprovalRefusedError,
  ApplicationApprovalRequiredError,
  ApplicationRequestError,
  applicationRequestErrorHeaderName,
  type ApplicationOperationApprovalGate,
  createApplicationAdmissionContextV1,
  withApplicationAdmissionExecutionV1,
} from '@archimancy/core';
import { describe, expect, it, vi } from 'vitest';
import {
  type ApplicationInternalOperationBinding,
  type ApplicationInternalOperationHandlerOptions,
  createApplicationInternalOperationHandler,
} from '../src/internal-handler.js';
import {
  applicationInternalOperationInputDigest,
  encodeApplicationInternalAnonymousQueryInvocation,
  encodeApplicationInternalOperationInvocation,
} from '../src/internal-transport.js';

const secret = 'internal-handler-secret-at-least-32-bytes';
const now = new Date('2026-07-30T00:00:00.000Z');
const operation = descriptor();
type Revalidate = ApplicationInternalOperationHandlerOptions['revalidate'];
type Invoke = ApplicationInternalOperationBinding['invoke'];

describe('internal operation placement handler', () => {
  it('verifies, revalidates, and invokes the existing operation binding', async () => {
    const revalidate = vi.fn<Revalidate>(async () => true);
    const invoke = vi.fn<Invoke>(async (input: JsonValue) => ({
      echoed: input,
    }));
    const handle = createApplicationInternalOperationHandler({
      secret,
      bindings: [{
        operation,
        audiences: ['https://research.example.test/mcp'],
        validateInput: (value) => value,
        validateOutput: (value) => value,
        invoke,
      }],
      revalidate,
      clock: () => now,
    });
    const input = { query: 'evidence' };
    const response = await handle(request(input));

    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual({
      value: { echoed: input },
      invocationId: 'invocation-1',
    });
    expect(revalidate).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith(
      input,
      expect.objectContaining({
        invocation: expect.objectContaining({ id: 'invocation-1' }),
      }),
    );
  });

  it('answers an operation\'s declared client error with its status, code and notice, never its message', async () => {
    const invoke = vi.fn<Invoke>(async () => {
      throw new ApplicationRequestError(422, 'sample.refused', 'internal detail', { notice: 'The sample was refused.' });
    });
    const response = await handler(vi.fn<Revalidate>(async () => true), invoke)(request({ query: 'evidence' }));
    expect(response?.status).toBe(422);
    expect(response?.headers.get(applicationRequestErrorHeaderName)).toBe('declared');
    const body = await response?.text();
    expect(JSON.parse(body ?? '')).toEqual({ error: 'sample.refused', notice: 'The sample was refused.' });
    expect(body).not.toContain('internal detail');
    // Any other failure stays this handler's opaque refusal, without the declared marker.
    const failed = await handler(vi.fn<Revalidate>(async () => true), vi.fn<Invoke>(async () => { throw new Error('internal detail'); }))(request({ query: 'evidence' }));
    expect(failed?.status).toBe(400);
    expect(failed?.headers.get(applicationRequestErrorHeaderName)).toBeNull();
  });

  it('rejects public credential passthrough before placement invocation', async () => {
    const revalidate = vi.fn<Revalidate>();
    const invoke = vi.fn<Invoke>();
    const handle = handler(revalidate, invoke);
    const withCredential = request({}, {
      authorization: 'Bearer inbound-oauth-token',
    });
    const response = await handle(withCredential);

    expect(response?.status).toBe(400);
    await expect(response?.json()).resolves.toEqual({
      error: 'credential_passthrough_forbidden',
    });
    expect(revalidate).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects input tampering and stale authority without invoking', async () => {
    const invoke = vi.fn<Invoke>();
    const validInput = { query: 'evidence' };
    const tampered = request(
      { query: 'different' },
      {},
      invocationToken(validInput),
    );
    const tamperedResponse = await handler(vi.fn<Revalidate>(async () => true), invoke)(
      tampered,
    );
    expect(tamperedResponse?.status).toBe(400);

    const staleResponse = await handler(vi.fn<Revalidate>(async () => false), invoke)(
      request(validInput),
    );
    expect(staleResponse?.status).toBe(403);
    await expect(staleResponse?.json()).resolves.toEqual({
      error: 'authorization_stale',
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('admits anonymous requests only for bindings that opted in, without revalidating a principal', async () => {
    const revalidate = vi.fn<Revalidate>(async () => true);
    const invokeAnonymous = vi.fn(async (input: JsonValue) => ({ anonymous: input }));
    const input = { query: 'evidence' };
    const anonymousToken = encodeApplicationInternalAnonymousQueryInvocation(secret, {
      apiVersion: 'archimancy.internalAnonymousQuery/v1alpha1',
      id: 'anonymous-1',
      operationId: operation.id,
      operationVersion: operation.version,
      inputDigest: applicationInternalOperationInputDigest(input),
      audience: 'https://research.example.test/mcp',
      source: { transport: 'mcp', workloadId: 'mcpServer.research' },
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 30_000).toISOString(),
    });
    const anonymousRequest = (body: Record<string, JsonValue>) => new Request(
      'https://internal.example.test/__archimancy/internal/v1/operations',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ operationId: operation.id, ...body }),
      },
    );
    const optedIn = createApplicationInternalOperationHandler({
      secret,
      bindings: [{
        operation,
        audiences: ['https://research.example.test/mcp'],
        validateInput: (value) => value,
        validateOutput: (value) => value,
        invoke: vi.fn<Invoke>(),
        invokeAnonymous,
      }],
      revalidate,
      clock: () => now,
    });
    const accepted = await optedIn(anonymousRequest({ input, anonymousInvocation: anonymousToken }));
    expect(accepted?.status).toBe(200);
    await expect(accepted?.json()).resolves.toEqual({ value: { anonymous: input }, invocationId: 'anonymous-1' });
    expect(revalidate).not.toHaveBeenCalled();

    const tampered = await optedIn(anonymousRequest({ input: { query: 'other' }, anonymousInvocation: anonymousToken }));
    expect(tampered?.status).toBe(400);
    const admittedTokenAsAnonymous = await optedIn(anonymousRequest({
      input, anonymousInvocation: invocationToken(input),
    }));
    expect(admittedTokenAsAnonymous?.status).toBe(400);

    const notOptedIn = await handler(revalidate, vi.fn<Invoke>())(
      anonymousRequest({ input, anonymousInvocation: anonymousToken }),
    );
    expect(notOptedIn?.status).toBe(403);
    await expect(notOptedIn?.json()).resolves.toEqual({ error: 'anonymous_unavailable' });
    expect(invokeAnonymous).toHaveBeenCalledOnce();
  });

  it('runs an approval-gated operation only with a consumed approval of this call', async () => {
    const gated = { ...operation, kind: 'model.operation' as const, authority: { ...operation.authority, approval: { expiresIn: '10m', message: 'Archive it?' } } };
    const binding = (invoke: Invoke) => ({
      operation: gated,
      audiences: ['https://research.example.test/mcp'],
      validateInput: (value: JsonValue) => value,
      validateOutput: (value: JsonValue) => value,
      invoke,
    });
    expect(() => createApplicationInternalOperationHandler({ secret, bindings: [binding(vi.fn<Invoke>())], revalidate: async () => true }))
      .toThrow(/no approval gate is configured/u);

    const requestState = 'review-0123456789abcdef';
    const evidence = { path: 'user-confirmed' as const, reviewId: requestState, decidedAt: now.toISOString(), consumedAt: now.toISOString() };
    const require = vi.fn<ApplicationOperationApprovalGate['require']>(async (call) => {
      if (call.approvalState === undefined) throw new ApplicationApprovalRequiredError({ url: `https://app.example.test/approvals/${requestState}`, message: 'Archive it?', requestState });
      if (call.approvalState === 'denied-0123456789abcdef') throw new ApplicationApprovalRefusedError('denied');
      return evidence;
    });
    const invoke = vi.fn<Invoke>(async () => ({ archived: true }));
    const handle = createApplicationInternalOperationHandler({
      secret, bindings: [binding(invoke)], revalidate: async () => true, approval: { require }, clock: () => now,
    });
    const input = { list: 'list-1' };
    const call = (approvalState?: unknown) => handle(new Request('https://internal.example.test/__archimancy/internal/v1/operations', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operationId: gated.id, input, invocation: invocationToken(input), ...(approvalState === undefined ? {} : { approvalState }) }),
    }));

    const first = await call();
    expect(first?.status).toBe(403);
    expect(first?.headers.get('x-archimancy-approval-required')).toBe('1');
    await expect(first?.json()).resolves.toEqual({
      error: 'approval_required',
      approval: { url: `https://app.example.test/approvals/${requestState}`, message: 'Archive it?', requestState },
    });
    expect(require).toHaveBeenLastCalledWith({
      operation: { id: gated.id, name: gated.name, approval: { expiresIn: '10m', message: 'Archive it?' } },
      requester: { principalId: 'principal-1', identityId: 'identity-1', subject: 'user-1' },
      inputDigest: applicationInternalOperationInputDigest(input),
      invocationId: 'invocation-1',
      // The page of a path-only approvals base is on the origin this call reached.
      origin: 'https://internal.example.test',
    });

    const refused = await call('denied-0123456789abcdef');
    expect(refused?.status).toBe(403);
    await expect(refused?.json()).resolves.toEqual({ error: 'approval_refused', reason: 'denied' });
    expect((await call('not a state'))?.status).toBe(400);
    expect(invoke).not.toHaveBeenCalled();

    const approved = await call(requestState);
    expect(approved?.status).toBe(200);
    await expect(approved?.json()).resolves.toEqual({ value: { archived: true }, invocationId: 'invocation-1', approval: evidence });
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith(input, expect.objectContaining({ approval: evidence }));
  });

  it('does not claim unrelated routes', async () => {
    const handle = handler(vi.fn<Revalidate>(async () => true), vi.fn<Invoke>());
    await expect(
      handle(new Request('https://internal.example.test/healthz')),
    ).resolves.toBeUndefined();
  });
});

function handler(revalidate: Revalidate, invoke: Invoke) {
  return createApplicationInternalOperationHandler({
    secret,
    bindings: [{
      operation,
      audiences: ['https://research.example.test/mcp'],
      validateInput: (value) => value,
      validateOutput: (value) => value,
      invoke,
    }],
    revalidate,
    clock: () => now,
  });
}

function request(
  input: JsonValue,
  headers: Readonly<Record<string, string>> = {},
  token = invocationToken(input),
): Request {
  return new Request(
    'https://internal.example.test/__archimancy/internal/v1/operations',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify({ operationId: operation.id, input, invocation: token }),
    },
  );
}

function invocationToken(input: JsonValue): string {
  const inputDigest = applicationInternalOperationInputDigest(input);
  const admission = admitted();
  const authorizationReceipt = receipt(admission, inputDigest);
  return encodeApplicationInternalOperationInvocation(secret, {
    apiVersion: 'archimancy.internalOperation/v1alpha1',
    id: 'invocation-1',
    operationId: operation.id,
    operationVersion: operation.version,
    inputDigest,
    audience: 'https://research.example.test/mcp',
    source: {
      transport: 'mcp',
      workloadId: 'mcpServer.research',
      sessionId: 'session-1',
    },
    context: withApplicationAdmissionExecutionV1(
      createApplicationAdmissionContextV1({
        admission,
        operation: { id: operation.id, transport: 'mcp' },
        correlationId: 'session-1',
      }),
      {
        causationId: 'invocation-1',
        deadline: '2026-07-30T00:00:30.000Z',
        authorizationReceipt,
        delivery: {
          id: 'invocation-1',
          source: 'archimancy://internal-operation/mcpServer.research',
        },
      },
    ),
    admission,
    authorizationReceipt,
    issuedAt: now.toISOString(),
    expiresAt: '2026-07-30T00:00:30.000Z',
  });
}

function descriptor(): ApplicationOperationDescriptor {
  return {
    apiVersion: 'archimancy.operation/v1alpha1',
    id: 'archimancy://queries/Evidence/operations/search',
    version: 'v1',
    name: 'search',
    kind: 'query',
    input: { digest: 'sha256:input-schema', schema: { type: 'object' } },
    output: { digest: 'sha256:output-schema', schema: { type: 'object' } },
    errors: {},
    authority: {
      classification: 'assigned',
      grantable: false,
      delegable: false,
      checks: ['admission'],
      defaultScope: { kind: 'all' },
      transports: ['mcp'],
    },
    transports: [],
    placement: { nodeId: 'query.search', runtime: 'server' },
  };
}

function admitted(): ApplicationRequestAdmission {
  return {
    principal: {
      id: 'principal-1',
      identity: {
        id: 'identity-1',
        kind: 'human',
        issuer: 'https://identity.example.test',
        subject: 'user-1',
      },
      kind: 'human',
      authenticationMethod: 'oauth-bearer',
      audience: ['https://research.example.test/mcp'],
      trustedContextDigest: 'context-1',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
      admittedAt: now.toISOString(),
      expiresAt: '2026-07-30T00:05:00.000Z',
    },
    trustedContext: { tenant: 'tenant-1' },
  };
}

function receipt(
  admission: ApplicationRequestAdmission,
  inputDigest: string,
): ApplicationAuthorizationReceipt {
  return {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1',
    id: 'receipt-1',
    application: 'research',
    operationId: operation.id,
    operationVersion: operation.version,
    catalogRevision: admission.principal.catalogRevision,
    authorityRevision: admission.principal.authorityRevision,
    principal: admission.principal,
    trustedContextDigest: admission.principal.trustedContextDigest,
    matchedPermissionIds: ['permission-search'],
    matchedGrantIds: ['grant-search'],
    inputDigest,
    target: { kind: 'all' },
    scopeEvidence: [{ kind: 'all' }],
    audience: 'https://research.example.test/mcp',
    transport: 'mcp',
    admittedAt: now.toISOString(),
    expiresAt: '2026-07-30T00:00:30.000Z',
  };
}
