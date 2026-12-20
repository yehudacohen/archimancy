// typecast-file-boundary: the handler restores JSON values only after bounded
// decoding, signed invocation verification, and binding-owned schema checks.
import {
  type ApplicationApprovalEvidence,
  type ApplicationApprovalPreviewField,
  type ApplicationAuthorizationReceipt,
  type ApplicationOperationApprovalGate,
  type ApplicationOperationApprovalPolicy,
  type ApplicationOperationDescriptor,
  applicationApprovalRefusal,
  applicationApprovalRequiredHeaderName,
  applicationApprovalRequirement,
  applicationRequestErrorBody,
  applicationRequestErrorHeaderName,
  applicationRequestErrorResponse,
  isApplicationApprovalState,
  type JsonValue,
} from '@archimancy/core';
import {
  type ApplicationInternalAnonymousQueryInvocation,
  ApplicationInternalOperationTransportError,
  type ApplicationInternalOperationInvocation,
  applicationInternalOperationInputDigest,
  decodeApplicationInternalAnonymousQueryInvocation,
  decodeApplicationInternalOperationInvocation,
} from './internal-transport.js';

export interface ApplicationInternalOperationBinding {
  readonly operation: ApplicationOperationDescriptor;
  /**
   * Compiler-proven audiences that may invoke this placement-owned operation.
   * A binding is shared by every admitted caller; the signed receipt still
   * pins each invocation to exactly one member.
   */
  readonly audiences: readonly string[];
  readonly validateInput: (value: JsonValue) => JsonValue;
  readonly validateOutput: (value: JsonValue) => JsonValue;
  readonly invoke: (
    input: JsonValue,
    context: {
      readonly invocation: ApplicationInternalOperationInvocation;
      readonly signal: AbortSignal;
      /** Present when the operation's approval policy was satisfied for this call. */
      readonly approval?: ApplicationApprovalEvidence;
    },
  ) => JsonValue | Promise<JsonValue>;
  /**
   * Present only for public queries that opted into anonymous access. The
   * placement performs canonical anonymous admission itself; the caller's
   * signed request names the operation and transport but no principal.
   */
  readonly invokeAnonymous?: (
    input: JsonValue,
    context: {
      readonly invocation: ApplicationInternalAnonymousQueryInvocation;
      readonly signal: AbortSignal;
    },
  ) => JsonValue | Promise<JsonValue>;
}

export interface ApplicationInternalOperationHandlerOptions {
  readonly secret: string;
  readonly bindings: readonly ApplicationInternalOperationBinding[];
  readonly revalidate: (input: {
    readonly operation: ApplicationOperationDescriptor;
    readonly invocation: ApplicationInternalOperationInvocation;
    readonly receipt: ApplicationAuthorizationReceipt;
  }) => boolean | Promise<boolean>;
  /**
   * Enforces operations that declare an approval policy. Required when any
   * binding declares one; such an operation never runs without it.
   */
  readonly approval?: ApplicationOperationApprovalGate;
  readonly path?: string;
  readonly maximumRequestBytes?: number;
  readonly maximumResponseBytes?: number;
  readonly maximumInvocationLifetimeMs?: number;
  readonly clock?: () => Date;
}

/**
 * Receiving side of the internal placement hop.
 *
 * It rejects public credentials, verifies the signed authority envelope,
 * revalidates current authorization, and invokes the existing placement-owned
 * binding. No MCP-specific domain handler exists here.
 */
export function createApplicationInternalOperationHandler(
  options: ApplicationInternalOperationHandlerOptions,
): (request: Request) => Promise<Response | undefined> {
  const path = normalizePath(
    options.path ?? '/__archimancy/internal/v1/operations',
  );
  const maximumRequestBytes = boundedBytes(
    options.maximumRequestBytes ?? 1024 * 1024,
    'maximumRequestBytes',
  );
  const maximumResponseBytes = boundedBytes(
    options.maximumResponseBytes ?? 10 * 1024 * 1024,
    'maximumResponseBytes',
  );
  const bindings = new Map(
    options.bindings.map((binding) => [binding.operation.id, binding]),
  );
  if (bindings.size !== options.bindings.length) {
    throw new Error(
      'Internal operation bindings must have unique operation identities.',
    );
  }
  const ungated = options.approval
    ? undefined
    : options.bindings.find((binding) => binding.operation.authority.approval);
  if (ungated) {
    throw new Error(
      `Internal operation ${ungated.operation.id} declares an approval policy, but no approval gate is configured.`,
    );
  }
  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== path) return undefined;
    if (request.method !== 'POST') {
      return json({ error: 'method_not_allowed' }, 405, maximumResponseBytes, {
        allow: 'POST',
      });
    }
    if (
      request.headers.has('authorization')
      || request.headers.has('cookie')
    ) {
      return json(
        { error: 'credential_passthrough_forbidden' },
        400,
        maximumResponseBytes,
      );
    }
    let operationId = 'unknown';
    try {
      const body = await boundedBody(request, maximumRequestBytes);
      operationId = typeof body.operationId === 'string'
        ? body.operationId
        : 'unknown';
      if (
        typeof operationId !== 'string'
        || !operationId.startsWith('archimancy://')
      ) {
        throw new ApplicationInternalOperationRequestError(
          'operation_invalid',
          'The internal operation identity is invalid.',
          400,
        );
      }
      const binding = bindings.get(
        operationId as ApplicationOperationDescriptor['id'],
      );
      if (!binding) {
        throw new ApplicationInternalOperationRequestError(
          'operation_unavailable',
          'The internal operation is unavailable at this placement.',
          404,
        );
      }
      const rawInput = jsonValue(body.input);
      const input = binding.validateInput(rawInput);
      const inputDigest = applicationInternalOperationInputDigest(input);
      if (typeof body.anonymousInvocation === 'string') {
        if (!binding.invokeAnonymous || body.invocation !== undefined) {
          throw new ApplicationInternalOperationRequestError(
            'anonymous_unavailable',
            'The internal operation does not admit anonymous callers.',
            403,
          );
        }
        const anonymous = decodeApplicationInternalAnonymousQueryInvocation(
          options.secret,
          body.anonymousInvocation,
          {
            operationId: binding.operation.id,
            operationVersion: binding.operation.version,
            inputDigest,
            audience: binding.audiences,
            now: options.clock?.() ?? new Date(),
            ...(options.maximumInvocationLifetimeMs
              ? { maximumLifetimeMs: options.maximumInvocationLifetimeMs }
              : {}),
          },
        );
        const output = binding.validateOutput(
          await binding.invokeAnonymous(input, {
            invocation: anonymous,
            signal: request.signal,
          }),
        );
        return json(
          { value: output, invocationId: anonymous.id },
          200,
          maximumResponseBytes,
        );
      }
      const token = typeof body.invocation === 'string'
        ? body.invocation
        : request.headers.get('x-archimancy-internal-invocation');
      if (!token) {
        throw new ApplicationInternalOperationRequestError(
          'invocation_required',
          'A signed internal invocation is required.',
          401,
        );
      }
      const invocation = decodeApplicationInternalOperationInvocation(
        options.secret,
        token,
        {
          operationId: binding.operation.id,
          operationVersion: binding.operation.version,
          inputDigest,
          audience: binding.audiences,
          now: options.clock?.() ?? new Date(),
          ...(options.maximumInvocationLifetimeMs
            ? {
              maximumLifetimeMs:
                options.maximumInvocationLifetimeMs,
            }
            : {}),
          maximumTokenBytes: maximumRequestBytes,
        },
      );
      if (
        !(await options.revalidate({
          operation: binding.operation,
          invocation,
          receipt: invocation.authorizationReceipt,
        }))
      ) {
        throw new ApplicationInternalOperationRequestError(
          'authorization_stale',
          'The internal operation authorization is no longer current.',
          403,
        );
      }
      const policy = binding.operation.authority.approval;
      let approval: ApplicationApprovalEvidence | undefined;
      if (policy) {
        if (body.approvalState !== undefined && !isApplicationApprovalState(body.approvalState)) {
          throw new ApplicationInternalOperationRequestError(
            'approval_state_invalid',
            'The approval state is not recognized.',
            400,
          );
        }
        const principal = invocation.authorizationReceipt.principal;
        const gate = options.approval;
        // Construction refuses a declared policy without a gate; this keeps the refusal local too.
        if (!gate) throw new Error(`Operation ${binding.operation.id} has no approval gate.`);
        const preview = approvalPreview(input, policy.preview);
        const standingScope = invocation.source.transport === 'mcp' && principal.clientId && input && typeof input === 'object' && !Array.isArray(input)
          ? matchStandingScope(input, policy.standing)
          : undefined;
        try {
          approval = await gate.require({
            operation: { id: binding.operation.id, name: binding.operation.name, approval: policy },
            requester: { principalId: principal.id, identityId: principal.identity.id, subject: principal.identity.subject,
              ...(principal.clientId ? { clientId: principal.clientId } : {}) },
            inputDigest,
            ...(preview ? { preview } : {}),
            ...(standingScope ? { standingScope, correlationId: invocation.context.correlationId } : {}),
            ...(typeof body.approvalState === 'string' ? { approvalState: body.approvalState } : {}),
            invocationId: invocation.id,
            origin: url.origin,
          });
        } catch (error) {
          const required = applicationApprovalRequirement(error);
          if (required) {
            return json(
              { error: 'approval_required', approval: { url: required.url, message: required.message, requestState: required.requestState } },
              403,
              maximumResponseBytes,
              { [applicationApprovalRequiredHeaderName]: '1' },
            );
          }
          const refused = applicationApprovalRefusal(error);
          if (refused) {
            return json({ error: 'approval_refused', reason: refused }, 403, maximumResponseBytes);
          }
          throw error;
        }
      }
      const output = binding.validateOutput(
        await binding.invoke(input, {
          invocation,
          signal: request.signal,
          ...(approval ? { approval } : {}),
        }),
      );
      return json(
        { value: output, invocationId: invocation.id, ...(approval ? { approval: { ...approval } } : {}) },
        200,
        maximumResponseBytes,
      );
    } catch (error) {
      if (error instanceof ApplicationInternalOperationRequestError) {
        return json(
          { error: error.code },
          error.status,
          maximumResponseBytes,
        );
      }
      // The operation answered a declared client error (a typed refusal): the caller gets its status, code and
      // notice, marked as declared so it is never mistaken for this handler's own request errors.
      const declared = applicationRequestErrorResponse(error);
      if (declared) {
        return json(applicationRequestErrorBody(declared), declared.status, maximumResponseBytes, {
          [applicationRequestErrorHeaderName]: 'declared',
        });
      }
      console.error(JSON.stringify({
        event: 'archimancy-internal-operation-error',
        operationId,
        error: {
          name: error instanceof Error ? error.name : 'Error',
          ...(error instanceof ApplicationInternalOperationTransportError
            ? { code: error.code }
            : {}),
          message: error instanceof Error
            ? error.message
            : 'Unknown internal operation failure.',
        },
      }));
      return json(
        { error: 'invocation_invalid' },
        400,
        maximumResponseBytes,
      );
    }
  };
}

function matchStandingScope(input: object, scopes: ApplicationOperationApprovalPolicy['standing']): string | undefined {
  if (!scopes) return undefined;
  const matches = Object.entries(scopes).filter(([, fields]) =>
    Object.entries(fields).every(([field, value]) => Object.getOwnPropertyDescriptor(input, field)?.value === value));
  return matches.length === 1 ? matches[0]?.[0] : undefined;
}

function approvalPreview(
  input: JsonValue,
  names: readonly string[] | undefined,
): readonly ApplicationApprovalPreviewField[] | undefined {
  if (!names) return undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApplicationInternalOperationRequestError('approval_preview_invalid', 'Approval previews require an object input.', 400);
  }
  const fields = names.flatMap((field) => {
    const property = Object.getOwnPropertyDescriptor(input, field);
    return property ? [{ field, value: JSON.stringify(property.value) }] : [];
  });
  if (fields.length === 0 || new TextEncoder().encode(JSON.stringify(fields)).byteLength > 16 * 1024) {
    throw new ApplicationInternalOperationRequestError('approval_preview_invalid', 'The approval preview is empty or exceeds its byte limit.', 400);
  }
  return fields;
}

async function boundedBody(
  request: Request,
  maximumBytes: number,
): Promise<Readonly<Record<string, unknown>>> {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > maximumBytes) {
    throw new ApplicationInternalOperationRequestError(
      'request_too_large',
      'The internal operation request exceeds its size bound.',
      413,
    );
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > maximumBytes) {
    throw new ApplicationInternalOperationRequestError(
      'request_too_large',
      'The internal operation request exceeds its size bound.',
      413,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ApplicationInternalOperationRequestError(
      'request_invalid',
      'The internal operation request is not JSON.',
      400,
    );
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApplicationInternalOperationRequestError(
      'request_invalid',
      'The internal operation request must be an object.',
      400,
    );
  }
  return value as Readonly<Record<string, unknown>>;
}

function jsonValue(value: unknown): JsonValue {
  if (
    value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value))
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(jsonValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, jsonValue(entry)]),
    );
  }
  throw new ApplicationInternalOperationRequestError(
    'request_invalid',
    'The internal operation input is not JSON.',
    400,
  );
}

function json(
  value: JsonValue,
  status: number,
  maximumBytes: number,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const body = JSON.stringify(value);
  if (new TextEncoder().encode(body).byteLength > maximumBytes) {
    return new Response(
      JSON.stringify({ error: 'response_too_large' }),
      {
        status: 502,
        headers: responseHeaders(),
      },
    );
  }
  return new Response(body, {
    status,
    headers: { ...responseHeaders(), ...headers },
  });
}

function responseHeaders(): Readonly<Record<string, string>> {
  return {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
}

function normalizePath(value: string): string {
  const normalized = `/${value.split('/').filter(Boolean).join('/')}`;
  if (normalized === '/') {
    throw new Error('Internal operation path must not be root.');
  }
  return normalized;
}

function boundedBytes(value: number, label: string): number {
  if (
    !Number.isSafeInteger(value)
    || value < 1_024
    || value > 100 * 1024 * 1024
  ) {
    throw new Error(
      `Internal operation ${label} must be between 1 KiB and 100 MiB.`,
    );
  }
  return value;
}

export class ApplicationInternalOperationRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApplicationInternalOperationRequestError';
  }
}
