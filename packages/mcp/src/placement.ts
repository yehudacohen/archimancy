// typecast-file-boundary: placement responses are decoded from JSON and read field by field before typed use.
import { randomUUID } from 'node:crypto';
import type {
  ApplicationApprovalEvidence,
  ApplicationAuthorizationReceipt,
  ApplicationOperationDescriptor,
  ApplicationRequestAdmission,
  JsonValue,
} from '@archimancy/core';
import {
  ApplicationApprovalRefusedError,
  ApplicationApprovalRequiredError,
  applicationApprovalsPath,
  applicationApprovalRequiredFromResponse,
  applicationApprovalRequiredHeaderName,
  applicationRequestErrorFromResponse,
  applicationRequestErrorHeaderName,
  createApplicationAdmissionContextV1,
  withApplicationAdmissionExecutionV1,
} from '@archimancy/core';
import {
  type ApplicationOperationAuthorityRuntime,
  applicationInternalOperationInputDigest,
  encodeApplicationInternalAnonymousQueryInvocation,
  encodeApplicationInternalOperationInvocation,
} from '@archimancy/operations';
import {
  ApplicationMcpError,
  type ApplicationMcpOperationExecutor,
  isApplicationMcpAnonymousCaller,
} from './contracts.js';

export interface ApplicationMcpPlacementDispatch {
  dispatch(input: {
    readonly operation: ApplicationOperationDescriptor;
    readonly arguments: JsonValue;
    /**
     * `admitted` carries an authorized receipt; `anonymous` asks the owning
     * placement to perform its own canonical anonymous query admission.
     */
    readonly invocation: {
      readonly kind: 'admitted' | 'anonymous';
      readonly token: string;
    };
    readonly invocationId: string;
    /** Retry state of an approval-gated call, forwarded to the owning placement. */
    readonly approvalState?: string;
    /** The placement's approval evidence, when its approval policy was satisfied. */
    readonly approved?: (evidence: ApplicationApprovalEvidence) => void;
    readonly signal?: AbortSignal;
  }): Promise<JsonValue>;
}

export interface ApplicationMcpPlacementExecutorOptions {
  readonly authority: Pick<ApplicationOperationAuthorityRuntime, 'authorize'>;
  readonly transportSecret: string;
  readonly dispatch: ApplicationMcpPlacementDispatch;
  readonly invocationLifetimeMs?: number;
  readonly clock?: () => Date;
  readonly identifier?: () => string;
}

/**
 * Canonical MCP-to-placement bridge.
 *
 * Authorization happens once with transport=mcp. The owning workload receives
 * a signed receipt-bearing invocation, never the inbound OAuth credential and
 * never a copied operation implementation. Anonymous callers carry no
 * principal: the placement receives a signed request for anonymous query
 * admission and applies the operation's own `.public({ anonymous: true })`
 * opt-in, so the MCP server cannot widen anonymous reach.
 */
export function createApplicationMcpPlacementExecutor(
  options: ApplicationMcpPlacementExecutorOptions,
): ApplicationMcpOperationExecutor {
  const lifetime = options.invocationLifetimeMs ?? 30_000;
  if (
    !Number.isSafeInteger(lifetime)
    || lifetime < 1_000
    || lifetime > 60_000
  ) {
    throw new Error(
      'MCP placement invocationLifetimeMs must be between one and 60 seconds.',
    );
  }
  const clock = options.clock ?? (() => new Date());
  const identifier = options.identifier ?? randomUUID;
  return {
    async execute(input) {
      const issuedAt = clock();
      const invocationId = `internal_${identifier()}`;
      const expiresAt = new Date(issuedAt.getTime() + lifetime).toISOString();
      if (isApplicationMcpAnonymousCaller(input.caller)) {
        const token = encodeApplicationInternalAnonymousQueryInvocation(
          options.transportSecret,
          {
            apiVersion: 'archimancy.internalAnonymousQuery/v1alpha1',
            id: invocationId,
            operationId: input.operation.id,
            operationVersion: input.operation.version,
            inputDigest: applicationInternalOperationInputDigest(input.arguments),
            audience: input.audience,
            source: { transport: 'mcp', workloadId: input.serverId },
            issuedAt: issuedAt.toISOString(),
            expiresAt,
          },
        );
        return options.dispatch.dispatch({
          operation: input.operation,
          arguments: input.arguments,
          invocation: { kind: 'anonymous', token },
          invocationId,
          ...(input.signal ? { signal: input.signal } : {}),
        });
      }
      const admission = input.caller;
      if (effectful(input.operation) && !input.idempotencyKey?.trim()) {
        throw new ApplicationMcpError(
          'MCP_INPUT_INVALID',
          `MCP operation ${input.operation.id} requires a retry key in _meta["archimancy/retry-key"] (or an Idempotency-Key header).`,
          400,
        );
      }
      const inputDigest = applicationInternalOperationInputDigest(
        input.arguments,
      );
      const authorization = await options.authority.authorize({
        principal: admission.principal,
        operationId: input.operation.id,
        target: input.operation.authority.defaultScope,
        audience: input.audience,
        transport: 'mcp',
        inputDigest,
        trustedContextDigest:
          admission.principal.trustedContextDigest,
        ...(input.idempotencyKey
          ? { idempotencyKey: input.idempotencyKey }
          : {}),
        applicationPolicyAllowed: true,
      });
      if (!authorization.allowed) {
        throw new ApplicationMcpError(
          'MCP_AUTHORIZATION_DENIED',
          authorization.message,
          403,
          { authorityCode: authorization.code },
        );
      }
      assertMcpReceipt(
        authorization.receipt,
        input.operation,
        admission,
        inputDigest,
        input.audience,
      );
      const context = withApplicationAdmissionExecutionV1(
        createApplicationAdmissionContextV1({
          admission,
          operation: { id: input.operation.id, transport: 'mcp' },
          correlationId: input.correlationId,
        }),
        {
          causationId: invocationId,
          deadline: expiresAt,
          authorizationReceipt: authorization.receipt,
          delivery: {
            id: invocationId,
            source: `archimancy://internal-operation/${input.serverId}`,
          },
        },
      );
      const invocationToken =
        encodeApplicationInternalOperationInvocation(
          options.transportSecret,
          {
            apiVersion: 'archimancy.internalOperation/v1alpha1',
            id: invocationId,
            operationId: input.operation.id,
            operationVersion: input.operation.version,
            inputDigest,
            audience: input.audience,
            source: {
              transport: 'mcp',
              workloadId: input.serverId,
            },
            context,
            admission,
            authorizationReceipt: authorization.receipt,
            ...(input.idempotencyKey
              ? { idempotencyKey: input.idempotencyKey }
              : {}),
            issuedAt: issuedAt.toISOString(),
            expiresAt,
          },
        );
      return options.dispatch.dispatch({
        operation: input.operation,
        arguments: input.arguments,
        invocation: { kind: 'admitted', token: invocationToken },
        invocationId,
        ...(input.approvalState ? { approvalState: input.approvalState } : {}),
        ...(input.approved ? { approved: input.approved } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      });
    },
  };
}

function assertMcpReceipt(
  receipt: ApplicationAuthorizationReceipt,
  operation: ApplicationOperationDescriptor,
  admission: ApplicationRequestAdmission,
  inputDigest: string,
  audience: string,
): void {
  if (
    receipt.operationId !== operation.id
    || receipt.operationVersion !== operation.version
    || receipt.transport !== 'mcp'
    || receipt.inputDigest !== inputDigest
    || receipt.audience !== audience
    || receipt.principal.id !== admission.principal.id
    || receipt.principal.identity.id !== admission.principal.identity.id
    || receipt.catalogRevision !== admission.principal.catalogRevision
    || receipt.authorityRevision !== admission.principal.authorityRevision
    || receipt.trustedContextDigest
      !== admission.principal.trustedContextDigest
  ) {
    throw new ApplicationMcpError(
      'MCP_AUTHORIZATION_DENIED',
      `MCP authorization receipt for ${operation.id} is inconsistent.`,
      403,
    );
  }
}

function effectful(operation: ApplicationOperationDescriptor): boolean {
  return operation.kind === 'model.create'
    || operation.kind === 'model.update'
    || operation.kind === 'model.delete'
    || operation.kind === 'model.operation'
    || operation.kind === 'resource.create'
    || operation.kind === 'resource.update'
    || operation.kind === 'resource.delete'
    || operation.kind === 'resource.status'
    || operation.kind === 'resource.operation'
    || operation.kind === 'task'
    || operation.kind === 'workflow.start'
    || operation.kind === 'workflow.signal'
    || operation.kind === 'workflow.cancel';
}

/**
 * Reads an owning placement's response to an internal operation invocation.
 * An approval-required response becomes `ApplicationApprovalRequiredError`
 * again, a refused approval becomes `ApplicationApprovalRefusedError`, and the
 * approval evidence of a satisfied call is handed to `approved`. Any other
 * failure is reported without internal details.
 */
export async function readApplicationMcpPlacementResponse(
  response: Response,
  options: {
    readonly maximumResponseBytes: number;
    readonly approvalBrowserOrigin?: string;
    /** The application's public approval page base; defaults to `applicationApprovalsPath`. */
    readonly approvalsPath?: string;
    readonly approved?: (evidence: ApplicationApprovalEvidence) => void;
  },
): Promise<JsonValue> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > options.maximumResponseBytes) {
    throw new Error('MCP placement response exceeded its configured bound.');
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    value = undefined;
  }
  const body = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  if (response.status === 403 && response.headers.get(applicationApprovalRequiredHeaderName) === '1') {
    const required = applicationApprovalRequiredFromResponse(body);
    if (required) {
      if (!options.approvalBrowserOrigin) throw required;
      const path = `${options.approvalsPath ?? applicationApprovalsPath}/${required.requestState}`;
      const placement = new URL(required.url);
      if (placement.pathname === path && !placement.search && !placement.hash) {
        throw new ApplicationApprovalRequiredError({
          message: required.message,
          requestState: required.requestState,
          url: new URL(path, options.approvalBrowserOrigin).href,
        });
      }
    }
  }
  if (response.status === 403 && body?.error === 'approval_refused') {
    const reason = body.reason;
    if (reason === 'denied' || reason === 'expired' || reason === 'used' || reason === 'not-found') {
      throw new ApplicationApprovalRefusedError(reason);
    }
  }
  if (response.headers.get(applicationRequestErrorHeaderName) === 'declared') {
    // The operation's declared refusal: its status, code and notice, never an internal message.
    const declared = applicationRequestErrorFromResponse(response.status, body);
    if (declared) throw declared;
  }
  if (!response.ok || !body || !('value' in body)) {
    throw new Error('MCP placement invocation failed without exposing internal details.');
  }
  const approval = body.approval;
  if (approval && typeof approval === 'object' && !Array.isArray(approval)) {
    const read = (key: string) => Object.getOwnPropertyDescriptor(approval, key)?.value;
    const path = read('path'), reviewId = read('reviewId'), policyId = read('policyId');
    const decidedAt = read('decidedAt'), consumedAt = read('consumedAt');
    if (typeof decidedAt === 'string' && typeof consumedAt === 'string') {
      if (path === 'user-confirmed' && typeof reviewId === 'string') options.approved?.({ path, reviewId, decidedAt, consumedAt });
      if (path === 'standing-policy' && typeof policyId === 'string') options.approved?.({ path, policyId, decidedAt, consumedAt });
    }
  }
  return body.value as JsonValue;
}
