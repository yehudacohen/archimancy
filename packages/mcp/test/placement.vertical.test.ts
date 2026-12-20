// typecast-file-boundary: Placement tests inspect normalized graph fixtures after validating their node discriminants.
import type {
  ApplicationAuthorizationReceipt,
  ApplicationOperationDescriptor,
  ApplicationRequestAdmission,
} from '@archimancy/core';
import {
  applicationInternalOperationInputDigest,
  decodeApplicationInternalAnonymousQueryInvocation,
  decodeApplicationInternalOperationInvocation,
} from '@archimancy/operations';
import { describe, expect, it, vi } from 'vitest';
import { ApplicationApprovalRefusedError, ApplicationApprovalRequiredError } from '@archimancy/core';
import { createApplicationMcpPlacementExecutor, readApplicationMcpPlacementResponse } from '../src/placement.js';

const secret = 'mcp-placement-secret-with-at-least-32-bytes';
const now = new Date('2026-07-30T00:00:00.000Z');

describe('MCP placement executor', () => {
  it('authorizes MCP and dispatches a signed placement envelope', async () => {
    const operation = descriptor('query');
    const admission = admitted();
    const args = { query: 'evidence' };
    const inputDigest = applicationInternalOperationInputDigest(args);
    const authorize = vi.fn(async () => ({
      allowed: true as const,
      receipt: receipt(operation, admission, inputDigest),
    }));
    const dispatch = vi.fn(async (input) => {
      const invocation = decodeApplicationInternalOperationInvocation(
        secret,
        input.invocation.token,
        {
          operationId: operation.id,
          operationVersion: operation.version,
          inputDigest,
          audience: 'https://research.example.test/mcp',
          now,
        },
      );
      expect(invocation.admission).toEqual(admission);
      expect(input.invocation.kind).toBe('admitted');
      expect(invocation.source).toEqual({
        transport: 'mcp',
        workloadId: 'mcpServer.research',
      });
      expect(invocation.context.correlationId).toBe('request-1');
      return { items: ['source-1'] };
    });
    const executor = createApplicationMcpPlacementExecutor({
      // typecast: the executor deliberately consumes only the canonical
      // authority runtime's authorize method.
      authority: { authorize } as never,
      transportSecret: secret,
      dispatch: { dispatch },
      clock: () => now,
      identifier: () => 'invocation-1',
    });

    await expect(
      executor.execute({
        operation,
        arguments: args,
        caller: admission,
        audience: 'https://research.example.test/mcp',
        transport: 'mcp',
        serverId: 'mcpServer.research',
        correlationId: 'request-1',
      }),
    ).resolves.toEqual({ items: ['source-1'] });
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: operation.id,
        transport: 'mcp',
        inputDigest,
      }),
    );
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it('sends anonymous callers to placement admission without authorizing a principal', async () => {
    const operation = descriptor('query');
    const args = { query: 'evidence' };
    const inputDigest = applicationInternalOperationInputDigest(args);
    const authorize = vi.fn();
    const dispatch = vi.fn(async (input) => {
      expect(input.invocation.kind).toBe('anonymous');
      const invocation = decodeApplicationInternalAnonymousQueryInvocation(
        secret,
        input.invocation.token,
        {
          operationId: operation.id,
          operationVersion: operation.version,
          inputDigest,
          audience: 'https://research.example.test/mcp',
          now,
        },
      );
      expect(invocation).toEqual({
        apiVersion: 'archimancy.internalAnonymousQuery/v1alpha1',
        id: 'internal_invocation-1',
        operationId: operation.id,
        operationVersion: operation.version,
        inputDigest,
        audience: 'https://research.example.test/mcp',
        source: { transport: 'mcp', workloadId: 'mcpServer.research' },
        issuedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 30_000).toISOString(),
      });
      expect(() => decodeApplicationInternalOperationInvocation(
        secret,
        input.invocation.token,
        { operationId: operation.id, inputDigest, audience: 'https://research.example.test/mcp', now },
      )).toThrow();
      return { items: [] };
    });
    const executor = createApplicationMcpPlacementExecutor({
      authority: { authorize } as never,
      transportSecret: secret,
      dispatch: { dispatch },
      clock: () => now,
      identifier: () => 'invocation-1',
    });
    await expect(executor.execute({
      operation,
      arguments: args,
      caller: { kind: 'anonymous' },
      audience: 'https://research.example.test/mcp',
      transport: 'mcp',
      serverId: 'mcpServer.research',
      correlationId: 'request-1',
    })).resolves.toEqual({ items: [] });
    expect(authorize).not.toHaveBeenCalled();
  });

  it('requires idempotency for effectful operations before authorization', async () => {
    const authorize = vi.fn();
    const dispatch = vi.fn();
    const executor = createApplicationMcpPlacementExecutor({
      authority: { authorize } as never,
      transportSecret: secret,
      dispatch: { dispatch },
      clock: () => now,
    });

    await expect(
      executor.execute({
        operation: descriptor('model.create'),
        arguments: { title: 'new' },
        caller: admitted(),
        audience: 'https://research.example.test/mcp',
        transport: 'mcp',
        serverId: 'mcpServer.research',
        correlationId: 'request-1',
      }),
    ).rejects.toMatchObject({ code: 'MCP_INPUT_INVALID' });
    expect(authorize).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not dispatch denied or inconsistent authority results', async () => {
    const operation = descriptor('query');
    const admission = admitted();
    const dispatch = vi.fn();
    const denied = createApplicationMcpPlacementExecutor({
      authority: {
        authorize: async () => ({
          allowed: false,
          code: 'AUTHORIZATION_DENIED',
          message: 'denied',
        }),
      } as never,
      transportSecret: secret,
      dispatch: { dispatch },
      clock: () => now,
    });
    await expect(
      denied.execute({
        operation,
        arguments: {},
        caller: admission,
        audience: 'https://research.example.test/mcp',
        transport: 'mcp',
        serverId: 'mcpServer.research',
        correlationId: 'request-1',
      }),
    ).rejects.toMatchObject({ code: 'MCP_AUTHORIZATION_DENIED' });

    const inconsistent = createApplicationMcpPlacementExecutor({
      authority: {
        authorize: async () => ({
          allowed: true,
          receipt: {
            ...receipt(
              operation,
              admission,
              applicationInternalOperationInputDigest({}),
            ),
            transport: 'http',
          },
        }),
      } as never,
      transportSecret: secret,
      dispatch: { dispatch },
      clock: () => now,
    });
    await expect(
      inconsistent.execute({
        operation,
        arguments: {},
        caller: admission,
        audience: 'https://research.example.test/mcp',
        transport: 'mcp',
        serverId: 'mcpServer.research',
        correlationId: 'request-1',
      }),
    ).rejects.toMatchObject({ code: 'MCP_AUTHORIZATION_DENIED' });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

function descriptor(
  kind: ApplicationOperationDescriptor['kind'],
): ApplicationOperationDescriptor {
  return {
    apiVersion: 'archimancy.operation/v1alpha1',
    id: 'archimancy://queries/Evidence/operations/search',
    version: 'v1',
    name: 'search',
    kind,
    input: {
      digest: 'sha256:input-schema',
      schema: { type: 'object' },
    },
    output: {
      digest: 'sha256:output-schema',
      schema: { type: 'object' },
    },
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
      clientId: 'client-1',
    },
    trustedContext: { tenant: 'tenant-1' },
  };
}

function receipt(
  operation: ApplicationOperationDescriptor,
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

describe('placement response', () => {
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

  it('advertises an exact approval page on the selected browser origin', async () => {
    const state = 'review-0123456789abcdef';
    const path = `/approvals/${state}`;
    const headers = { 'x-archimancy-approval-required': '1' };
    const options = { maximumResponseBytes: 4096, approvalBrowserOrigin: 'http://127.0.0.1:4100' };
    const response = (path: string) => json({
      error: 'approval_required',
      approval: { url: 'http://127.0.0.1:4600' + path, message: 'Archive it?', requestState: state },
    }, 403, headers);
    await expect(readApplicationMcpPlacementResponse(response(path), options)).rejects.toMatchObject({
      url: options.approvalBrowserOrigin + path, requestState: state, constructor: ApplicationApprovalRequiredError,
    });
    await expect(readApplicationMcpPlacementResponse(response(path + '?token=synthetic'), options))
      .rejects.toThrow(/without exposing internal details/u);
    await expect(readApplicationMcpPlacementResponse(response(path + '-other'), options))
      .rejects.toThrow(/without exposing internal details/u);
  });

  it('turns approval-required and refused responses back into errors, and hands on approval evidence', async () => {
    const approval = { url: 'https://app.example.test/approvals/review-0123456789abcdef', message: 'Archive it?', requestState: 'review-0123456789abcdef' };
    await expect(readApplicationMcpPlacementResponse(json({ error: 'approval_required', approval }, 403, { 'x-archimancy-approval-required': '1' }), { maximumResponseBytes: 4096 }))
      .rejects.toBeInstanceOf(ApplicationApprovalRequiredError);
    // Without the header, the same body is an ordinary failure.
    await expect(readApplicationMcpPlacementResponse(json({ error: 'approval_required', approval }, 403), { maximumResponseBytes: 4096 }))
      .rejects.toThrow(/without exposing internal details/u);
    await expect(readApplicationMcpPlacementResponse(json({ error: 'approval_refused', reason: 'expired' }, 403), { maximumResponseBytes: 4096 }))
      .rejects.toMatchObject({ reason: 'expired', constructor: ApplicationApprovalRefusedError });
    const evidence = { path: 'user-confirmed', reviewId: approval.requestState, decidedAt: now.toISOString(), consumedAt: now.toISOString() };
    const approved = vi.fn();
    await expect(readApplicationMcpPlacementResponse(json({ value: { archived: true }, invocationId: 'i', approval: evidence }), { maximumResponseBytes: 4096, approved }))
      .resolves.toEqual({ archived: true });
    expect(approved).toHaveBeenCalledWith(evidence);
  });
});
