// typecast-file-boundary: MCP transport decoding validates JSON-RPC and JSON Schema values before restoring protocol contracts.
import { createHash, randomUUID } from 'node:crypto';
import {
  type ApplicationApprovalEvidence,
  type ApplicationApprovalRequirement,
  type ApplicationOperationDescriptor,
  type ApplicationOperationId,
  type ApplicationRequestAdmission,
  applicationApprovalRefusal,
  applicationApprovalRequirement,
  type ApplicationRequestErrorResponse,
  applicationRequestErrorResponse,
  type JsonObject,
  type JsonValue,
} from '@archimancy/core';
import type { AgentRefusedAnswer, AgentUnavailableAnswer } from './agent-interface.js';

/** The one input request an approval-gated call asks the client for. */
const approvalInputRequestKey = 'archimancy/approval';
import {
  type ApplicationMcpAnonymousCaller,
  type ApplicationMcpCatalogSnapshot,
  type ApplicationMcpCatalogSource,
  ApplicationMcpError,
  type ApplicationMcpListedTool,
  type ApplicationMcpProtectedResourceMetadata,
  type ApplicationMcpServerDefinition,
  type ApplicationMcpServerRuntimeOptions,
  type ApplicationMcpToolAnnotations,
  type ApplicationMcpToolBinding,
  type ApplicationMcpToolCallResult,
  applicationMcpCompatibility,
  applicationMcpLegacyProtocolRevision,
  applicationMcpMetaKeys,
  applicationMcpModernProtocolRevision,
  isApplicationMcpAnonymousCaller,
} from './contracts.js';
import {
  type ApplicationMcpAiCatalog,
  type ApplicationMcpServerCard,
  applicationMcpAiCatalog,
  applicationMcpServerCard,
  applicationMcpServerCardMediaType,
} from './discovery.js';
import {
  type ApplicationMcpCallOutcome,
  applicationMcpArgumentsDigest,
} from './call-policy.js';
export {
  applicationMcpDefaultRateLimits,
  createApplicationMcpRateLimiter,
} from './call-policy.js';

export type {
  ApplicationMcpPlacementDispatch,
  ApplicationMcpPlacementExecutorOptions,
} from './placement.js';
export {
  createApplicationMcpPlacementExecutor,
  readApplicationMcpPlacementResponse,
} from './placement.js';

export type ApplicationMcpCaller =
  | ApplicationRequestAdmission
  | ApplicationMcpAnonymousCaller;

export interface ApplicationMcpCallOptions {
  readonly caller: ApplicationMcpCaller;
  /** Catalog revision the client discovered the tool under, when it sent one. */
  readonly catalogRevision?: string;
  readonly analyticsConsentVersion?: string;
  readonly correlationId?: string;
  readonly idempotencyKey?: string;
  /** Retry state from an earlier `input_required` approval result. */
  readonly approvalState?: string;
  readonly progressToken?: string | number;
  readonly signal?: AbortSignal;
  /** Rate-limit key of an anonymous caller's network; anonymous callers share one budget without it. */
  readonly network?: string;
}

export interface ApplicationMcpDiscoverResult {
  readonly supportedVersions: readonly string[];
  readonly capabilities: { readonly tools: { readonly listChanged: false } };
  readonly serverInfo: { readonly name: string; readonly version: string };
  readonly instructions: string;
}

const anonymousCaller: ApplicationMcpAnonymousCaller = Object.freeze({ kind: 'anonymous' });

/**
 * Stateless MCP server runtime. Every request resolves tools against the
 * served operation catalogs; nothing is pinned to a connection or session.
 */
export class ApplicationMcpServerRuntime {
  readonly #options: ApplicationMcpServerRuntimeOptions;
  readonly #identifier: () => string;

  constructor(options: ApplicationMcpServerRuntimeOptions) {
    if (options.requireAudit && !options.audit) throw new Error('MCP server requires a call audit.');
    this.#options = normalizedServerOptions(options);
    this.#identifier = options.identifier ?? randomUUID;
  }

  async definition(): Promise<ApplicationMcpServerDefinition> {
    const active = activeCatalog(
      await this.#options.catalog.served(this.#options.application),
      this.#options.application,
    );
    return {
      ...this.#options.definition,
      operationCatalogRevision: active.revision,
      tools: operationToolBindings(this.#options.definition, active.operations),
    };
  }

  async metadata(): Promise<ApplicationMcpProtectedResourceMetadata> {
    const definition = await this.definition();
    return {
      resource: definition.resource,
      authorization_servers: [...definition.authorizationServers],
      scopes_supported: supportedScopes(definition),
      bearer_methods_supported: ['header'],
      resource_name: definition.name,
      archimancy_protocol_revisions: [...applicationMcpCompatibility.supportedWireEras],
      archimancy_server_revision: definition.revision,
      archimancy_operation_catalog_revision: definition.operationCatalogRevision,
    };
  }

  discover(): ApplicationMcpDiscoverResult {
    return {
      supportedVersions: [...applicationMcpCompatibility.supportedWireEras],
      capabilities: { tools: { listChanged: false } },
      serverInfo: this.serverInfo(),
      instructions: this.#instructions(),
    };
  }

  serverInfo(): { readonly name: string; readonly version: string } {
    return {
      name: this.#options.definition.name,
      version: this.#options.definition.revision,
    };
  }

  serverCard(): ApplicationMcpServerCard {
    return applicationMcpServerCard({
      application: this.#options.application,
      definition: this.#options.definition,
    });
  }

  aiCatalog(): ApplicationMcpAiCatalog {
    return applicationMcpAiCatalog([this.serverCard()], {
      cardUrl: () => serverCardUrl(this.#options.definition.endpoint),
    });
  }

  /** True when at least one served tool admits callers without a credential. */
  async admitsAnonymousCallers(): Promise<boolean> {
    return (await this.definition()).tools.some((tool) => tool.anonymous);
  }

  async listTools(caller: ApplicationMcpCaller): Promise<{
    readonly tools: readonly ApplicationMcpListedTool[];
    readonly catalogRevision: string;
  }> {
    const active = activeCatalog(
      await this.#options.catalog.served(this.#options.application),
      this.#options.application,
    );
    const bindings = operationToolBindings(
      this.#options.definition,
      active.operations,
    );
    const tools: ApplicationMcpListedTool[] = [];
    for (const binding of bindings) {
      const operation = requiredOperation(active, binding.operationId);
      if (!(await this.#visible(binding, operation, caller, active.revision))) continue;
      tools.push(listedTool(binding, operation, active.revision));
    }
    return { tools, catalogRevision: active.revision };
  }

  /**
   * Calls one tool after spending the caller's rate-limit budgets, and
   * records the call (outcome, operation, who it acted for, the client and
   * an arguments digest) in the configured audit.
   */
  async callTool(
    name: string,
    args: JsonValue,
    options: ApplicationMcpCallOptions,
  ): Promise<ApplicationMcpToolCallResult> {
    const correlationId = options.correlationId ?? this.#identifier();
    const analyticsConsentVersion = validAnalyticsConsentVersion(options.analyticsConsentVersion);
    const call: { operation?: { readonly id: ApplicationOperationId; readonly version: string }; catalogRevision?: string;
      approval?: ApplicationApprovalEvidence } = {};
    const audit = async (outcome: ApplicationMcpCallOutcome, reason?: string) => {
      if (!this.#options.audit) return;
      const principal = isApplicationMcpAnonymousCaller(options.caller) ? undefined : options.caller.principal;
      const { serverInfo } = this.discover();
      try {
        await this.#options.audit.record({
          id: this.#identifier(),
          occurredAt: new Date().toISOString(),
          server: { id: this.#options.definition.id, name: serverInfo.name, version: serverInfo.version },
          tool: name,
          ...(call.operation ? { operation: call.operation } : {}),
          ...(call.catalogRevision ? { catalogRevision: call.catalogRevision } : {}),
          ...(principal ? { onBehalfOf: principal.identity, principalId: principal.id, authorityRevision: principal.authorityRevision } : {}),
          ...(principal?.clientId ? { clientId: principal.clientId } : {}),
          argumentsDigest: applicationMcpArgumentsDigest(args),
          correlationId,
          outcome,
          ...(outcome === 'complete' && analyticsConsentVersion ? { analyticsConsentVersion } : {}),
          ...(reason ? { reason } : {}),
          ...(call.approval?.path === 'user-confirmed' ? { approval: { path: call.approval.path, reviewId: call.approval.reviewId } } : {}),
          ...(call.approval?.path === 'standing-policy' ? { approval: { path: call.approval.path, policyId: call.approval.policyId } } : {}),
        });
      } catch {
        if (outcome === 'started') {
          throw new ApplicationMcpError('MCP_TOOL_UNAVAILABLE', 'The call audit is unavailable. The tool was not dispatched.', 503);
        }
        // The call's own outcome stands; a lost audit record is reported, never turned into a different result.
        console.error(`MCP call audit could not record ${name} (${outcome}).`);
      }
    };
    if (this.#options.rateLimiter) {
      const decision = this.#options.rateLimiter.take(isApplicationMcpAnonymousCaller(options.caller)
        ? [{ scope: 'anonymous', key: options.network ?? 'shared' }]
        : [{ scope: 'principal', key: options.caller.principal.id },
          ...(options.caller.principal.clientId ? [{ scope: 'client' as const, key: options.caller.principal.clientId }] : [])]);
      if (!decision.allowed) {
        await audit('rate-limited', decision.scope);
        throw new ApplicationMcpError('MCP_RATE_LIMITED', `Too many MCP tool calls; retry in ${decision.retryAfterSeconds} s.`, 429,
          { scope: decision.scope, retryAfterSeconds: decision.retryAfterSeconds });
      }
    }
    try {
      const result = await this.#callTool(name, args, { ...options, correlationId }, call,
        this.#options.requireAudit ? () => audit('started') : undefined);
      await audit(result.isError ? 'tool-error' : 'complete');
      return result;
    } catch (error) {
      const refused = applicationApprovalRefusal(error);
      if (applicationApprovalRequirement(error)) await audit('approval-required');
      else if (refused) await audit('approval-refused', refused);
      else if (error instanceof ApplicationMcpError && (error.status === 401 || error.status === 403)) await audit('denied', error.code);
      else await audit('failed', error instanceof ApplicationMcpError ? error.code : undefined);
      throw error;
    }
  }

  async #callTool(
    name: string,
    args: JsonValue,
    options: ApplicationMcpCallOptions & { readonly correlationId: string },
    call: { operation?: { readonly id: ApplicationOperationId; readonly version: string }; catalogRevision?: string;
      approval?: ApplicationApprovalEvidence },
    beforeDispatch?: () => Promise<void>,
  ): Promise<ApplicationMcpToolCallResult> {
    const { binding, operation, catalogRevision } = resolveTool(
      name,
      options.catalogRevision,
      await this.#options.catalog.served(this.#options.application),
      this.#options.application,
      this.#options.definition,
    );
    call.operation = { id: operation.id, version: operation.version };
    call.catalogRevision = catalogRevision;
    if (isApplicationMcpAnonymousCaller(options.caller) && !binding.anonymous) {
      throw new ApplicationMcpError(
        'MCP_AUTHENTICATION_REQUIRED',
        `MCP tool ${name} requires an authenticated caller.`,
        401,
        { requiredScopes: [...binding.requiredScopes] },
      );
    }
    if (
      !isApplicationMcpAnonymousCaller(options.caller)
      && missingScopes(binding, options.caller).length > 0
    ) {
      throw new ApplicationMcpError(
        'MCP_SCOPE_INSUFFICIENT',
        `MCP tool ${name} requires scope ${missingScopes(binding, options.caller).join(' ')}.`,
        403,
        {
          requiredScopes: [...binding.requiredScopes],
          grantedScopes: [...(options.caller.scopes ?? [])],
        },
      );
    }
    if (
      !isApplicationMcpAnonymousCaller(options.caller)
      && !(await this.#visible(binding, operation, options.caller, catalogRevision))
    ) {
      throw new ApplicationMcpError(
        'MCP_AUTHORIZATION_DENIED',
        `MCP tool ${name} is unavailable to the current principal.`,
        403,
      );
    }
    const validation = validateJsonSchema(operation.input.schema, args);
    if (validation.length > 0) {
      return toolError(`MCP tool ${name} input is invalid: ${validation[0]}.`);
    }
    let approval: ApplicationApprovalEvidence | undefined;
    await beforeDispatch?.();
    let output: JsonValue;
    try {
      output = await this.#options.executor.execute({
        operation,
        arguments: args,
        caller: options.caller,
        audience: this.#options.placementAudience ?? this.#options.definition.audience,
        transport: 'mcp',
        serverId: this.#options.definition.id,
        correlationId: options.correlationId,
        ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        ...(options.approvalState ? { approvalState: options.approvalState } : {}),
        approved: (evidence) => { approval = evidence; call.approval = evidence; },
        ...(options.progressToken !== undefined
          ? { progressToken: options.progressToken }
          : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      // An operation's declared refusal is the tool's answer, in the agent envelope, not a transport failure.
      const declared = applicationRequestErrorResponse(error);
      if (!declared) throw error;
      return declaredRefusalResult(declared, binding.operationId, catalogRevision);
    }
    if (validateJsonSchema(operation.output.schema, output).length > 0) {
      throw new ApplicationMcpError(
        'MCP_TOOL_UNAVAILABLE',
        `MCP operation ${binding.operationId} returned an invalid result.`,
        502,
      );
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(output) }],
      structuredContent: output,
      _meta: {
        'archimancy/operation-id': binding.operationId,
        'archimancy/catalog-revision': catalogRevision,
        // Which path satisfied the operation's approval policy, never a bare boolean.
        ...(approval ? { [applicationMcpMetaKeys.approval]: { ...approval } } : {}),
      },
    };
  }

  async #visible(
    binding: ApplicationMcpToolBinding,
    operation: ApplicationOperationDescriptor,
    caller: ApplicationMcpCaller,
    catalogRevision: string,
  ): Promise<boolean> {
    if (isApplicationMcpAnonymousCaller(caller)) return binding.anonymous;
    if (missingScopes(binding, caller).length > 0) return false;
    if (!this.#options.visibility) return true;
    return this.#options.visibility.visible({
      operation,
      principal: caller.principal,
      audience: this.#options.placementAudience ?? this.#options.definition.audience,
      catalogRevision,
    });
  }

  #instructions(): string {
    return this.#options.definition.description
      ?? `Tools for ${this.#options.application}. Each tool is an existing application operation; results follow its declared output schema.`;
  }
}

export interface ApplicationMcpHttpHandlerOptions {
  readonly runtime: ApplicationMcpServerRuntime;
  /**
   * Internal HTTP mount path. The OAuth resource URI remains the public
   * canonical identity even when a gateway mounts the workload elsewhere.
   */
  readonly path?: string;
  /**
   * Admits a presented bearer credential. It is called only when the request
   * carries an Authorization header. Omit it for a server whose tools are all
   * anonymous: every presented credential is then refused, never ignored.
   */
  readonly admitRequest?: (
    request: Request,
    context: {
      readonly audience: string;
      readonly resource: string;
    },
  ) => Promise<ApplicationRequestAdmission>;
  /** Browser origins allowed to call the endpoint. The resource origin is always allowed. */
  readonly allowedOrigins?: readonly string[];
  readonly maximumRequestBytes?: number;
  readonly maximumResponseBytes?: number;
  /**
   * The network an anonymous request comes from, as the deployment's trusted
   * proxy reports it. Anonymous tool calls share one rate-limit budget per
   * network, or one budget in all when this is absent or returns undefined.
   */
  readonly anonymousNetwork?: (request: Request) => string | undefined;
}

/**
 * Dual-era Streamable HTTP endpoint.
 *
 * Requests with `_meta['io.modelcontextprotocol/protocolVersion']` are served
 * under 2026-07-28; `initialize` and header-only requests are served under
 * 2025-11-25 without a protocol session. An absent credential is anonymous and
 * reaches only operations that opted into anonymous admission; a presented
 * credential that fails admission is always a 401, never anonymous.
 */
export function createApplicationMcpHttpHandler(
  options: ApplicationMcpHttpHandlerOptions,
): (request: Request) => Promise<Response> {
  const requestPath =
    options.path === undefined
      ? undefined
      : normalizedMcpRequestPath(options.path);
  const maximumRequestBytes = boundedBytes(
    options.maximumRequestBytes ?? 1_048_576,
    'maximumRequestBytes',
  );
  const maximumResponseBytes = boundedBytes(
    options.maximumResponseBytes ?? 10_000_000,
    'maximumResponseBytes',
  );
  const allowedOrigins = new Set(
    (options.allowedOrigins ?? []).map((origin) => new URL(origin).origin),
  );
  return async (request) => {
    const definition = await options.runtime.definition();
    const url = new URL(request.url);
    const endpointPath = requestPath ?? new URL(definition.endpoint).pathname;
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (isProtectedResourceMetadataPath(url.pathname, definition.endpoint)) {
        return withoutBodyForHead(
          jsonResponse(await options.runtime.metadata(), 200, maximumResponseBytes),
          request.method,
        );
      }
      if (url.pathname === `${endpointPath}/server-card`) {
        return withoutBodyForHead(
          discoveryResponse(
            options.runtime.serverCard(),
            applicationMcpServerCardMediaType,
            maximumResponseBytes,
          ),
          request.method,
        );
      }
      if (url.pathname === '/.well-known/ai-catalog.json') {
        return withoutBodyForHead(
          discoveryResponse(
            options.runtime.aiCatalog(),
            'application/ai-catalog+json',
            maximumResponseBytes,
          ),
          request.method,
        );
      }
    }
    if (url.pathname !== endpointPath) {
      return new Response('Not Found', { status: 404 });
    }
    const origin = request.headers.get('origin');
    if (
      origin
      && origin !== new URL(definition.resource).origin
      && !allowedOrigins.has(origin)
    ) {
      return jsonRpcError(undefined, -32600, 'Origin is not allowed.', 403, maximumResponseBytes);
    }
    if (url.searchParams.has('access_token')) {
      return authenticationError(
        definition,
        'invalid_token',
        'Bearer tokens are accepted only in the Authorization header.',
        supportedScopes(definition),
      );
    }
    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: { allow: 'POST' },
      });
    }
    let caller: ApplicationMcpCaller;
    if (request.headers.has('authorization')) {
      try {
        if (!options.admitRequest) throw new Error('No credential verifier.');
        // Scopes are checked per tool, so a token without one tool's scope
        // still reaches the tools it does cover.
        const admission = await options.admitRequest(request, {
          audience: definition.audience,
          resource: definition.resource,
        });
        assertAdmissionAudience(admission, definition.audience);
        caller = admission;
      } catch {
        return authenticationError(
          definition,
          'invalid_token',
          'The presented credential is not admitted for this resource.',
          supportedScopes(definition),
        );
      }
    } else if (definition.tools.some((tool) => tool.anonymous)) {
      caller = anonymousCaller;
    } else {
      return authenticationError(definition, undefined, 'Authentication is required.', supportedScopes(definition));
    }
    let id: JsonValue | undefined;
    let era: 'modern' | 'legacy' = 'legacy';
    try {
      const message = await boundedJsonObject(request, maximumRequestBytes);
      id = message.id;
      const method = requiredJsonRpcMethod(message);
      const params = isJsonObject(message.params) ? message.params : {};
      const meta = isJsonObject(params._meta) ? params._meta : undefined;
      era = selectEra(request, method, meta);
      if (era === 'modern') validateModernHeaders(request, method, params, meta);
      if (id === undefined) {
        // Client notifications (for example notifications/initialized) carry
        // no state on a stateless server.
        return new Response(null, { status: 202 });
      }
      const network = options.anonymousNetwork?.(request);
      const result = await dispatch(options.runtime, {
        era,
        method,
        params,
        caller,
        request,
        definition,
        ...(network ? { network } : {}),
      });
      return jsonRpcResult(id, era === 'modern'
        ? modernResult(result, options.runtime)
        : result, maximumResponseBytes);
    } catch (error) {
      if (
        error instanceof ApplicationMcpError
        && error.code === 'MCP_AUTHENTICATION_REQUIRED'
      ) {
        return authenticationError(
          definition,
          undefined,
          error.message,
          detailScopes(error, 'requiredScopes') ?? supportedScopes(definition),
        );
      }
      if (
        error instanceof ApplicationMcpError
        && error.code === 'MCP_SCOPE_INSUFFICIENT'
      ) {
        return insufficientScopeError(id, definition, error, maximumResponseBytes);
      }
      return jsonRpcErrorResponse(id, error, era, maximumResponseBytes);
    }
  };
}

async function dispatch(
  runtime: ApplicationMcpServerRuntime,
  input: {
    readonly era: 'modern' | 'legacy';
    readonly method: string;
    readonly params: JsonObject;
    readonly caller: ApplicationMcpCaller;
    readonly request: Request;
    readonly definition: ApplicationMcpServerDefinition;
    readonly network?: string;
  },
): Promise<Record<string, unknown>> {
  const { method, params, caller } = input;
  if (input.era === 'legacy') {
    if (method === 'initialize') {
      requiredProtocolString(params.protocolVersion, 'protocolVersion', 32);
      requiredClientInfo(params.clientInfo);
      const discovered = runtime.discover();
      return {
        protocolVersion: applicationMcpLegacyProtocolRevision,
        capabilities: discovered.capabilities,
        serverInfo: discovered.serverInfo,
        instructions: discovered.instructions,
      };
    }
    if (method === 'ping') return {};
  } else if (method === 'server/discover') {
    const discovered = runtime.discover();
    return {
      supportedVersions: discovered.supportedVersions,
      capabilities: discovered.capabilities,
      instructions: discovered.instructions,
      ttlMs: 3_600_000,
      cacheScope: 'public',
    };
  }
  if (method === 'tools/list') {
    if (params.cursor !== undefined) {
      throw new ApplicationMcpError(
        'MCP_INPUT_INVALID',
        'MCP tools/list cursor is not recognized; this server returns one page.',
        400,
      );
    }
    const listed = await runtime.listTools(caller);
    return {
      tools: input.era === 'modern' ? listed.tools : listed.tools.map(legacyTool),
      ...(input.era === 'modern'
        ? {
          ttlMs: 300_000,
          cacheScope: isApplicationMcpAnonymousCaller(caller) ? 'public' : 'private',
        }
        : {}),
      _meta: { [applicationMcpMetaKeys.catalogRevision]: listed.catalogRevision },
    };
  }
  if (method === 'tools/call') {
    const name = requiredProtocolString(params.name, 'tool name', 128);
    const args = params.arguments === undefined ? {} : jsonValue(params.arguments);
    const meta = isJsonObject(params._meta) ? params._meta : undefined;
    const progressToken = meta?.progressToken;
    const analyticsConsentVersion = input.request.headers.get('dnt') === '1'
      || input.request.headers.get('dnt') === 'yes' || input.request.headers.get('sec-gpc') === '1'
      ? undefined : validAnalyticsConsentVersion(meta?.[applicationMcpMetaKeys.analyticsConsent]);
    const catalogRevision = meta?.[applicationMcpMetaKeys.catalogRevision];
    const idempotencyKey = callIdempotencyKey(input.request, meta);
    const approvalState = callApprovalState(input.era, params, meta);
    let result: ApplicationMcpToolCallResult;
    try {
      result = await runtime.callTool(name, args, {
      caller,
      ...(input.network ? { network: input.network } : {}),
      ...(approvalState ? { approvalState } : {}),
      ...(analyticsConsentVersion ? { analyticsConsentVersion } : {}),
      ...(typeof catalogRevision === 'string' ? { catalogRevision } : {}),
      ...(idempotencyKey
        ? { idempotencyKey: requiredProtocolString(idempotencyKey, 'idempotency key', 512) }
        : {}),
      ...(typeof progressToken === 'string' || typeof progressToken === 'number'
        ? { progressToken }
        : {}),
      signal: input.request.signal,
    });
    } catch (error) {
      const refused = applicationApprovalRefusal(error);
      if (refused) {
        throw new ApplicationMcpError('MCP_APPROVAL_REFUSED', error instanceof Error ? error.message : 'The approval was refused.', 200, { reason: refused });
      }
      const approval = applicationApprovalRequirement(error);
      if (!approval) throw error;
      if (input.era === 'modern') return approvalInputRequired(approval);
      // 2025-11-25 has no retry state; its URL-elicitation-required error names the same page.
      throw new ApplicationMcpError('MCP_URL_ELICITATION_REQUIRED', approval.message, 200, {
        elicitations: [{ mode: 'url', elicitationId: approval.requestState, url: approval.url, message: approval.message }],
      });
    }
    return input.era === 'modern' ? { ...result } : legacyToolResult(result);
  }
  throw new ApplicationMcpError(
    'MCP_METHOD_UNKNOWN',
    `MCP method ${method} is not supported.`,
    404,
  );
}

function validAnalyticsConsentVersion(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/iu.test(value) ? value : undefined;
}

/**
 * Approval is lowered to one URL-mode elicitation. The person approves on
 * the application's own page; the client then retries the same call with
 * `requestState` (and, by convention, an `accept` response to the request).
 */
function approvalInputRequired(approval: ApplicationApprovalRequirement): Record<string, unknown> {
  return {
    resultType: 'input_required',
    inputRequests: {
      [approvalInputRequestKey]: {
        method: 'elicitation/create',
        params: { mode: 'url', message: approval.message, url: approval.url },
      },
    },
    requestState: approval.requestState,
  };
}

/**
 * A retry's approval state: 2026-07-28 carries `requestState` in the call
 * params; a 2025-11-25 client returns the elicitation id in
 * `_meta["archimancy/approval-state"]`. A declined elicitation is never retried
 * as approved.
 */
function callApprovalState(era: 'modern' | 'legacy', params: JsonObject, meta: JsonObject | undefined): string | undefined {
  const value = era === 'modern' ? params.requestState : meta?.[applicationMcpMetaKeys.approvalState];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,256}$/u.test(value)) {
    throw new ApplicationMcpError('MCP_INPUT_INVALID', 'MCP approval requestState is not recognized.', 400);
  }
  const responses = era === 'modern' && isJsonObject(params.inputResponses) ? params.inputResponses : undefined;
  const response = responses?.[approvalInputRequestKey];
  if (isJsonObject(response) && response.action !== undefined && response.action !== 'accept') {
    throw new ApplicationMcpError('MCP_APPROVAL_DECLINED', 'The approval request was declined; the call was not made.', 200);
  }
  return value;
}

/**
 * The retry key of an effectful call. MCP clients carry it in
 * `_meta["archimancy/retry-key"]`; HTTP clients may send `Idempotency-Key`.
 * When both are present they must agree.
 */
function callIdempotencyKey(request: Request, meta: JsonObject | undefined): string | null {
  const header = request.headers.get('Idempotency-Key');
  const value = meta?.[applicationMcpMetaKeys.retryKey];
  if (value !== undefined && typeof value !== 'string') {
    throw new ApplicationMcpError(
      'MCP_INPUT_INVALID',
      `MCP ${applicationMcpMetaKeys.retryKey} must be a string.`,
      400,
    );
  }
  if (value !== undefined && header !== null && value !== header) {
    throw new ApplicationMcpError(
      'MCP_INPUT_INVALID',
      `MCP ${applicationMcpMetaKeys.retryKey} and Idempotency-Key disagree.`,
      400,
    );
  }
  return value ?? header;
}

/**
 * 2025-11-25 requires `outputSchema` to describe an object and
 * `structuredContent` to be one; 2026-07-28 allows any JSON value. Legacy
 * clients receive the serialized text only for non-object results.
 */
function legacyTool(tool: ApplicationMcpListedTool): ApplicationMcpListedTool {
  if (!tool.outputSchema || tool.outputSchema.type === 'object') return tool;
  const { outputSchema: _omitted, ...rest } = tool;
  return rest;
}

function legacyToolResult(result: ApplicationMcpToolCallResult): Record<string, unknown> {
  if (result.structuredContent === undefined || isJsonObject(result.structuredContent)) return { ...result };
  const { structuredContent: _omitted, ...rest } = result;
  return rest;
}

function selectEra(
  request: Request,
  method: string,
  meta: JsonObject | undefined,
): 'modern' | 'legacy' {
  const declared = meta?.[applicationMcpMetaKeys.protocolVersion];
  if (declared !== undefined) {
    if (declared !== applicationMcpModernProtocolRevision) {
      throw new ApplicationMcpError(
        'MCP_PROTOCOL_UNSUPPORTED',
        'Unsupported protocol version',
        400,
        {
          supported: [...applicationMcpCompatibility.supportedWireEras],
          requested: typeof declared === 'string' ? declared : null,
        },
      );
    }
    return 'modern';
  }
  if (method === 'initialize') return 'legacy';
  const header = request.headers.get('MCP-Protocol-Version');
  if (header === applicationMcpModernProtocolRevision) {
    throw new ApplicationMcpError(
      'MCP_HEADER_MISMATCH',
      `Header mismatch: MCP-Protocol-Version ${header} requires ${applicationMcpMetaKeys.protocolVersion} in _meta.`,
      400,
    );
  }
  if (header !== null && header !== applicationMcpLegacyProtocolRevision) {
    throw new ApplicationMcpError(
      'MCP_PROTOCOL_UNSUPPORTED',
      'Unsupported protocol version',
      400,
      {
        supported: [...applicationMcpCompatibility.supportedWireEras],
        requested: header,
      },
    );
  }
  return 'legacy';
}

function validateModernHeaders(
  request: Request,
  method: string,
  params: JsonObject,
  meta: JsonObject | undefined,
): void {
  const version = request.headers.get('MCP-Protocol-Version');
  if (version !== meta?.[applicationMcpMetaKeys.protocolVersion]) {
    throw headerMismatch('MCP-Protocol-Version', version, meta?.[applicationMcpMetaKeys.protocolVersion]);
  }
  const headerMethod = request.headers.get('Mcp-Method');
  if (headerMethod !== method) throw headerMismatch('Mcp-Method', headerMethod, method);
  const nameSource = method === 'tools/call' || method === 'prompts/get'
    ? params.name
    : method === 'resources/read'
      ? params.uri
      : undefined;
  if (nameSource !== undefined) {
    const headerName = decodedHeaderValue(request.headers.get('Mcp-Name'));
    if (headerName !== nameSource) throw headerMismatch('Mcp-Name', headerName, nameSource);
  }
}

function headerMismatch(header: string, received: unknown, expected: unknown): ApplicationMcpError {
  return new ApplicationMcpError(
    'MCP_HEADER_MISMATCH',
    `Header mismatch: ${header} header value ${JSON.stringify(received ?? null)} does not match body value ${JSON.stringify(expected ?? null)}.`,
    400,
  );
}

function decodedHeaderValue(value: string | null): string | null {
  if (value === null) return null;
  const sentinel = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/u.exec(value);
  if (!sentinel) return value;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.from(sentinel[1] ?? '', 'base64'),
    );
  } catch {
    return null;
  }
}

function modernResult(
  result: Record<string, unknown>,
  runtime: ApplicationMcpServerRuntime,
): Record<string, unknown> {
  const meta = isJsonObject(result._meta as JsonValue) ? result._meta as JsonObject : {};
  return {
    resultType: 'complete',
    ...result,
    _meta: { ...meta, [applicationMcpMetaKeys.serverInfo]: runtime.serverInfo() },
  };
}

function resolveTool(
  name: string,
  requestedRevision: string | undefined,
  served: readonly ApplicationMcpCatalogSnapshot[],
  application: string,
  server: Pick<ApplicationMcpServerDefinition, 'id' | 'scopes'>,
): {
  readonly binding: ApplicationMcpToolBinding;
  readonly operation: ApplicationOperationDescriptor;
  readonly catalogRevision: string;
} {
  const active = activeCatalog(served, application);
  const activeBinding = operationToolBindings(server, active.operations)
    .find((binding) => binding.publicName === name);
  if (!activeBinding) {
    throw new ApplicationMcpError(
      'MCP_TOOL_UNKNOWN',
      `Unknown tool: ${name}`,
      400,
    );
  }
  // Standard stateless MCP clients do not attach an Archimancy catalog revision
  // header/metadata on tools/call; they discover from the active catalog via
  // tools/list and execute against the active catalog (which validates input
  // schemas and authorization scopes on every call). Clients that explicitly
  // pin a catalog revision via _meta['archimancy/catalog-revision'] keep strict
  // rediscovery enforcement when their pinned revision retired or diverged.
  if (requestedRevision !== undefined) {
    const requested = served.find((catalog) => catalog.revision === requestedRevision);
    if (!requested) {
      throw rediscover(name, `catalog ${requestedRevision} is no longer served`);
    }
    const binding = operationToolBindings(server, requested.operations)
      .find((candidate) => candidate.publicName === name);
    if (!binding) {
      throw rediscover(name, `it is absent from catalog ${requestedRevision}`);
    }
    if (
      binding.operationId !== activeBinding.operationId
      || binding.schemaRevision !== activeBinding.schemaRevision
      || binding.requiredScopes.join(' ') !== activeBinding.requiredScopes.join(' ')
    ) {
      throw rediscover(name, 'its meaning changed between served catalog revisions');
    }
  }
  return {
    binding: activeBinding,
    operation: requiredOperation(active, activeBinding.operationId),
    catalogRevision: active.revision,
  };
}

function rediscover(name: string, reason: string): ApplicationMcpError {
  return new ApplicationMcpError(
    'MCP_CATALOG_REDISCOVER_REQUIRED',
    `MCP tool ${name} cannot be called because ${reason}; call tools/list and retry.`,
    409,
  );
}

function activeCatalog(
  served: readonly ApplicationMcpCatalogSnapshot[],
  application: string,
): ApplicationMcpCatalogSnapshot {
  const active = served.filter((catalog) => catalog.state === 'active');
  if (active.length !== 1 || !active[0]) {
    throw new ApplicationMcpError(
      'MCP_TOOL_UNAVAILABLE',
      `Application ${application} requires exactly one active operation catalog; found ${active.length}.`,
      503,
    );
  }
  return active[0];
}

function requiredOperation(
  catalog: ApplicationMcpCatalogSnapshot,
  operationId: string,
): ApplicationOperationDescriptor {
  const operation = catalog.operations.find((candidate) => candidate.id === operationId);
  if (!operation) {
    throw new ApplicationMcpError(
      'MCP_TOOL_UNAVAILABLE',
      `Operation ${operationId} is absent from catalog ${catalog.revision}.`,
      500,
    );
  }
  return operation;
}

function listedTool(
  binding: ApplicationMcpToolBinding,
  operation: ApplicationOperationDescriptor,
  catalogRevision: string,
): ApplicationMcpListedTool {
  return {
    name: binding.publicName,
    ...(binding.title ? { title: binding.title } : {}),
    ...(binding.description ? { description: binding.description } : {}),
    inputSchema: rootObjectSchema(operation.input.schema),
    outputSchema: rootObjectSchema(operation.output.schema),
    annotations: {
      ...(binding.title ? { title: binding.title } : {}),
      ...binding.annotations,
    },
    _meta: {
      'archimancy/operation-id': binding.operationId,
      'archimancy/operation-version': binding.operationVersion,
      'archimancy/schema-revision': binding.schemaRevision,
      'archimancy/catalog-revision': catalogRevision,
    },
  };
}

/** Without a declared notice, a refusal says only that the application refused; it never echoes internal text. */
const declaredRefusalNotice = 'The application refused this call.';

/**
 * A declared refusal as a tool error result in the agent envelope: `refused` with its code and notice, or
 * `unavailable` for a declared rate limit (429). Agents read the code instead of a transport failure.
 */
function declaredRefusalResult(
  declared: ApplicationRequestErrorResponse,
  operationId: NonNullable<ApplicationMcpToolCallResult['_meta']>['archimancy/operation-id'],
  catalogRevision: NonNullable<ApplicationMcpToolCallResult['_meta']>['archimancy/catalog-revision'],
): ApplicationMcpToolCallResult {
  const answer = {
    status: declared.status === 429 ? 'unavailable' as const : 'refused' as const,
    code: declared.code,
    notice: declared.notice ?? declaredRefusalNotice,
  } satisfies AgentRefusedAnswer | AgentUnavailableAnswer;
  return {
    content: [{ type: 'text', text: JSON.stringify(answer) }],
    structuredContent: answer,
    isError: true,
    _meta: { 'archimancy/operation-id': operationId, 'archimancy/catalog-revision': catalogRevision },
  };
}

function toolError(message: string): ApplicationMcpToolCallResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/**
 * Operation kind decides the hints. Only queries are read-only; deletes and
 * updates are destructive; nothing reaches outside the application except
 * tasks and workflows, which may call external providers.
 */
export function applicationMcpToolAnnotations(
  operation: Pick<ApplicationOperationDescriptor, 'kind'>,
): ApplicationMcpToolAnnotations {
  switch (operation.kind) {
    case 'query':
    case 'search':
    case 'model.read':
    case 'model.query':
    case 'resource.read':
    case 'workflow.result':
    case 'signal.issuance.read':
      return { readOnlyHint: true, openWorldHint: false };
    case 'model.create':
    case 'resource.create':
      return { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
    case 'model.delete':
    case 'resource.delete':
      return { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
    case 'model.update':
    case 'resource.update':
    case 'resource.status':
      return { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
    case 'task':
    case 'workflow.start':
    case 'workflow.signal':
    case 'workflow.cancel':
      return { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
    default:
      return { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
  }
}

export function applicationMcpAnonymousOperation(
  operation: Pick<ApplicationOperationDescriptor, 'kind' | 'authority'>,
): boolean {
  return operation.kind === 'query'
    && operation.authority.classification === 'public'
    && operation.authority.anonymousAccess === true;
}

function normalizedMcpRequestPath(value: string): string {
  const path = value.trim();
  if (
    !path.startsWith('/') ||
    path.length > 1_024 ||
    path.includes('?') ||
    path.includes('#') ||
    path.includes('//')
  ) {
    throw new Error(
      'MCP request path must be one absolute HTTP path without query or fragment.',
    );
  }
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

function normalizedServerOptions(
  options: ApplicationMcpServerRuntimeOptions,
): ApplicationMcpServerRuntimeOptions {
  if (!options.application.trim()) {
    throw new Error('MCP server application identity must not be empty.');
  }
  const endpoint = canonicalMcpUri(options.definition.endpoint, 'endpoint');
  const resource = canonicalMcpUri(options.definition.resource, 'resource');
  if (endpoint !== resource) {
    throw new Error(
      'MCP server endpoint and OAuth resource must use one canonical URI.',
    );
  }
  if (options.definition.audience !== resource) {
    throw new Error('MCP server audience must equal its canonical resource URI.');
  }
  if (options.placementAudience !== undefined && (!options.placementAudience.trim() || /\s/u.test(options.placementAudience))) {
    throw new Error('MCP server placement audience must be one non-empty identifier.');
  }
  return {
    ...options,
    definition: {
      ...options.definition,
      endpoint,
      resource,
      audience: resource,
      authorizationServers: options.definition.authorizationServers.map(
        (value) => canonicalMcpUri(value, 'authorization server'),
      ),
      scopes: normalizedUniqueStrings(options.definition.scopes, 'MCP scopes'),
    },
  };
}

function operationToolBindings(
  server: Pick<ApplicationMcpServerDefinition, 'id' | 'scopes'>,
  operations: readonly ApplicationOperationDescriptor[],
): readonly ApplicationMcpToolBinding[] {
  const serverId = server.id;
  const names = new Map<string, string>();
  const bindings: ApplicationMcpToolBinding[] = [];
  for (const operation of operations) {
    for (const transport of operation.transports) {
      if (
        transport.transport !== 'mcp'
        || transport.mcp?.server !== serverId
      ) {
        continue;
      }
      const publicName = requiredToolName(transport.mcp.tool);
      const collision = names.get(publicName);
      if (collision && collision !== operation.id) {
        throw new ApplicationMcpError(
          'MCP_TOOL_AMBIGUOUS',
          `MCP tool ${publicName} maps to both ${collision} and ${operation.id}.`,
          500,
        );
      }
      names.set(publicName, operation.id);
      if (
        transport.mcp.schemaRevision !== operation.input.digest
        && transport.mcp.schemaRevision
          !== `${operation.input.digest}:${operation.output.digest}`
      ) {
        throw new ApplicationMcpError(
          'MCP_TOOL_UNAVAILABLE',
          `MCP tool ${publicName} schema revision does not match operation ${operation.id}.`,
          500,
        );
      }
      bindings.push({
        publicName,
        operationId: operation.id,
        operationVersion: operation.version,
        inputSchemaDigest: operation.input.digest,
        outputSchemaDigest: operation.output.digest,
        schemaRevision: transport.mcp.schemaRevision,
        anonymous: applicationMcpAnonymousOperation(operation),
        requiredScopes: applicationMcpAnonymousOperation(operation)
          ? []
          : [...new Set(transport.mcp.scopes ?? server.scopes)].sort(),
        annotations: applicationMcpToolAnnotations(operation),
        ...(transport.mcp.title ? { title: transport.mcp.title } : {}),
        ...(transport.mcp.description ? { description: transport.mcp.description } : {}),
        ...(operation.deprecated ? { deprecated: operation.deprecated } : {}),
      });
    }
  }
  // Deterministic order lets clients cache tools/list (2026-07-28 tools).
  return bindings.sort((left, right) =>
    left.publicName.localeCompare(right.publicName));
}

function missingScopes(
  binding: ApplicationMcpToolBinding,
  admission: ApplicationRequestAdmission,
): readonly string[] {
  const granted = new Set(admission.scopes ?? []);
  return binding.requiredScopes.filter((scope) => !granted.has(scope));
}

/** Every scope some served tool requires; the defaults when no tool needs one. */
function supportedScopes(definition: ApplicationMcpServerDefinition): readonly string[] {
  const scopes = [...new Set(definition.tools.flatMap((tool) => tool.requiredScopes))].sort();
  return scopes.length > 0 ? scopes : [...definition.scopes];
}

function detailScopes(
  error: ApplicationMcpError,
  field: 'requiredScopes' | 'grantedScopes',
): readonly string[] | undefined {
  const value = error.details?.[field];
  return Array.isArray(value) && value.every((scope) => typeof scope === 'string')
    ? value as readonly string[]
    : undefined;
}

function assertAdmissionAudience(
  admission: ApplicationRequestAdmission,
  audience: string,
): void {
  if (
    !admission.principal.id
    || !admission.principal.identity.id
    || !admission.principal.audience.includes(audience)
  ) {
    throw new ApplicationMcpError(
      'MCP_AUTHENTICATION_REQUIRED',
      `MCP credential is not admitted for resource ${audience}.`,
      401,
    );
  }
}

/**
 * A tool schema with its definition inlined at the root. Operation schemas may be a root `$ref` into `$defs`;
 * MCP clients read the root's `type: 'object'` and `properties`, so the listing publishes the referenced
 * definition there and keeps `$defs` for the references inside it.
 */
function rootObjectSchema(schema: JsonObject): JsonObject {
  if (typeof schema.$ref !== 'string') return schema;
  const target = localSchemaReference(schema, schema.$ref);
  if (!target) return schema;
  const { $ref: _reference, ...siblings } = schema;
  return { ...target, ...siblings };
}

/** Resolves a local JSON Pointer reference (`#/$defs/name`) against the root schema. */
function localSchemaReference(root: JsonObject, reference: string): JsonObject | undefined {
  if (!reference.startsWith('#/')) return undefined;
  let current: JsonValue | undefined = root;
  for (const encoded of reference.slice(2).split('/')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(encoded);
    } catch {
      return undefined;
    }
    const segment = decoded.replace(/~1/gu, '/').replace(/~0/gu, '~');
    if (!isJsonObject(current) || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return isJsonObject(current) ? current : undefined;
}

/** Consecutive `$ref` hops allowed without descending into the value; a longer chain is a reference cycle. */
const maximumSchemaReferenceHops = 32;

function validateJsonSchema(
  schema: JsonObject,
  value: JsonValue,
  path = '$',
  root: JsonObject = schema,
  referenceHops = 0,
): readonly string[] {
  const errors: string[] = [];
  if (typeof schema.$ref === 'string') {
    if (value === null && schema.nullable === true) return errors;
    const target = referenceHops < maximumSchemaReferenceHops ? localSchemaReference(root, schema.$ref) : undefined;
    if (!target) {
      errors.push(`${path} uses an unresolved schema reference`);
      return errors;
    }
    errors.push(...validateJsonSchema(target, value, path, root, referenceHops + 1));
  }
  if ('const' in schema && stable(schema.const) !== stable(value)) {
    errors.push(`${path} does not equal its const value`);
  }
  if (
    Array.isArray(schema.enum)
    && !schema.enum.some((candidate) => stable(candidate) === stable(value))
  ) {
    errors.push(`${path} is outside its enum`);
  }
  if (value === null && schema.nullable === true) {
    return errors;
  }
  for (const keyword of ['anyOf', 'oneOf'] as const) {
    const branches = schema[keyword];
    if (Array.isArray(branches)) {
      const matches = branches.filter(
        (branch) =>
          isJsonObject(branch)
          && validateJsonSchema(branch, value, path, root, referenceHops).length === 0,
      ).length;
      if (
        (keyword === 'anyOf' && matches === 0)
        || (keyword === 'oneOf' && matches !== 1)
      ) {
        errors.push(`${path} does not satisfy ${keyword}`);
      }
      return errors;
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      if (isJsonObject(branch)) {
        errors.push(...validateJsonSchema(branch, value, path, root, referenceHops));
      }
    }
  }
  const types = Array.isArray(schema.type)
    ? schema.type.filter((candidate): candidate is string => typeof candidate === 'string')
    : typeof schema.type === 'string'
      ? [schema.type]
      : [];
  if (
    types.length > 0
    && !types.some((type) => jsonSchemaTypeMatches(type, value))
  ) {
    errors.push(`${path} must be ${types.join(' or ')}`);
    return errors;
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${path} is shorter than minLength`);
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(`${path} is longer than maxLength`);
    }
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern, 'u').test(value)) {
          errors.push(`${path} does not match pattern`);
        }
      } catch {
        errors.push(`${path} uses an invalid runtime pattern`);
      }
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${path} is below minimum`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${path} is above maximum`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${path} has fewer than minItems`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push(`${path} has more than maxItems`);
    }
    if (isJsonObject(schema.items)) {
      for (const [index, item] of value.entries()) {
        errors.push(...validateJsonSchema(schema.items, item, `${path}[${index}]`, root));
      }
    }
  }
  if (isJsonObject(value)) {
    const properties = isJsonObject(schema.properties)
      ? schema.properties
      : {};
    const required = Array.isArray(schema.required)
      ? schema.required.filter(
        (candidate): candidate is string => typeof candidate === 'string',
      )
      : [];
    for (const key of required) {
      if (!(key in value)) errors.push(`${path}.${key} is required`);
    }
    for (const [key, item] of Object.entries(value)) {
      const property = properties[key];
      if (isJsonObject(property)) {
        errors.push(...validateJsonSchema(property, item, `${path}.${key}`, root));
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}.${key} is not allowed`);
      } else if (isJsonObject(schema.additionalProperties)) {
        errors.push(
          ...validateJsonSchema(
            schema.additionalProperties,
            item,
            `${path}.${key}`,
            root,
          ),
        );
      }
    }
  }
  return errors;
}

function jsonSchemaTypeMatches(type: string, value: JsonValue): boolean {
  switch (type) {
    case 'null':
      return value === null;
    case 'object':
      return isJsonObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    default:
      return false;
  }
}

function canonicalMcpUri(value: string, field: string): string {
  const url = new URL(value);
  if (
    url.hash
    || url.username
    || url.password
    || (url.protocol !== 'https:'
      && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  ) {
    throw new Error(
      `MCP ${field} must be an HTTPS URI without credentials or fragment outside loopback.`,
    );
  }
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();
  if (url.pathname === '/') url.pathname = '';
  return url.toString().replace(/\/$/u, '');
}

function serverCardUrl(endpoint: string): string {
  const url = new URL(endpoint);
  url.pathname = `${url.pathname.replace(/\/$/u, '')}/server-card`;
  url.search = '';
  return url.toString();
}

function requiredToolName(value: string): string {
  if (!/^[A-Za-z0-9_.-]{1,128}$/u.test(value)) {
    throw new Error(
      `MCP tool name ${JSON.stringify(value)} must contain 1-128 letters, digits, _, ., or -.`,
    );
  }
  return value;
}

function normalizedUniqueStrings(
  values: readonly string[],
  field: string,
): readonly string[] {
  const normalized = [
    ...new Set(
      values.map((value) => requiredProtocolString(value, field, 512)),
    ),
  ].sort();
  if (normalized.length === 0) {
    throw new Error(`${field} must contain at least one value.`);
  }
  return normalized;
}

function requiredProtocolString(
  value: unknown,
  field: string,
  maximumLength: number,
): string {
  if (
    typeof value !== 'string'
    || !value.trim()
    || value.length > maximumLength
    || [...value].some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 0x1f || codePoint === 0x7f;
    })
  ) {
    throw new ApplicationMcpError(
      'MCP_INPUT_INVALID',
      `MCP ${field} is invalid.`,
      400,
    );
  }
  return value;
}

function requiredClientInfo(value: unknown): {
  readonly name: string;
  readonly version: string;
} {
  if (!isJsonObject(value)) {
    throw new ApplicationMcpError(
      'MCP_INPUT_INVALID',
      'MCP clientInfo is required.',
      400,
    );
  }
  return {
    name: requiredProtocolString(value.name, 'client name', 128),
    version: requiredProtocolString(value.version, 'client version', 64),
  };
}

function requiredJsonRpcMethod(message: JsonObject): string {
  if (message.jsonrpc !== '2.0') {
    throw new ApplicationMcpError(
      'MCP_INPUT_INVALID',
      'MCP JSON-RPC version must be 2.0.',
      400,
    );
  }
  return requiredProtocolString(message.method, 'JSON-RPC method', 128);
}

async function boundedJsonObject(
  request: Request,
  maximumBytes: number,
): Promise<JsonObject> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maximumBytes) {
    throw new ApplicationMcpError(
      'MCP_REQUEST_TOO_LARGE',
      'MCP request exceeds its declared size bound.',
      413,
    );
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > maximumBytes) {
    throw new ApplicationMcpError(
      'MCP_REQUEST_TOO_LARGE',
      'MCP request exceeds its size bound.',
      413,
    );
  }
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!isJsonObject(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new ApplicationMcpError(
      'MCP_INPUT_INVALID',
      'MCP request must contain one JSON-RPC object.',
      400,
    );
  }
}

function jsonRpcResult(
  id: JsonValue,
  result: unknown,
  maximumBytes: number,
): Response {
  return jsonResponse({ jsonrpc: '2.0', id, result }, 200, maximumBytes);
}

function jsonRpcError(
  id: JsonValue | undefined,
  code: number,
  message: string,
  status: number,
  maximumBytes: number,
  data?: Readonly<Record<string, JsonValue>>,
): Response {
  return jsonResponse(
    {
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code, message, ...(data ? { data } : {}) },
    },
    status,
    maximumBytes,
  );
}

/**
 * Transport-defined failures keep their HTTP status (400 for version and
 * header errors, 404 for unknown methods, 413 for size). Errors a client can
 * correct by rediscovering or retrying are ordinary JSON-RPC errors with 200,
 * so clients surface the JSON-RPC message instead of a bare HTTP failure.
 */
function jsonRpcErrorResponse(
  id: JsonValue | undefined,
  error: unknown,
  era: 'modern' | 'legacy',
  maximumBytes: number,
): Response {
  const mcp = error instanceof ApplicationMcpError
    ? error
    : new ApplicationMcpError(
      'MCP_EXTERNAL_UNAVAILABLE',
      'MCP request could not be completed.',
      500,
    );
  const data = { code: mcp.code, ...(mcp.details ?? {}) };
  switch (mcp.code) {
    case 'MCP_PROTOCOL_UNSUPPORTED':
      return jsonRpcError(id, -32022, mcp.message, 400, maximumBytes, data);
    case 'MCP_HEADER_MISMATCH':
      return jsonRpcError(id, -32020, mcp.message, 400, maximumBytes, data);
    case 'MCP_METHOD_UNKNOWN':
      return jsonRpcError(id, -32601, 'Method not found', era === 'modern' ? 404 : 200, maximumBytes, data);
    case 'MCP_REQUEST_TOO_LARGE':
      return jsonRpcError(id, -32600, mcp.message, 413, maximumBytes, data);
    case 'MCP_INPUT_INVALID':
    case 'MCP_TOOL_UNKNOWN':
      return jsonRpcError(id, -32602, mcp.message, 200, maximumBytes, data);
    case 'MCP_AUTHORIZATION_DENIED':
      return jsonRpcError(id, -32603, mcp.message, 403, maximumBytes, data);
    case 'MCP_URL_ELICITATION_REQUIRED':
      return jsonRpcError(id, -32042, mcp.message, 200, maximumBytes, data);
    case 'MCP_RATE_LIMITED': {
      const response = jsonRpcError(id, -32029, mcp.message, 429, maximumBytes, data);
      const retryAfter = mcp.details?.retryAfterSeconds;
      if (typeof retryAfter === 'number') response.headers.set('retry-after', String(retryAfter));
      return response;
    }
    default:
      return jsonRpcError(id, -32603, mcp.message, 200, maximumBytes, data);
  }
}

function withoutBodyForHead(response: Response, method: string): Response {
  if (method !== 'HEAD') return response;
  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function discoveryResponse(
  value: ApplicationMcpServerCard | ApplicationMcpAiCatalog,
  mediaType: string,
  maximumBytes: number,
): Response {
  const response = jsonResponse(value, 200, maximumBytes, {
    'access-control-allow-origin': '*',
    'cache-control': 'public, max-age=300',
  });
  response.headers.set('content-type', mediaType);
  return response;
}

function jsonResponse(
  value: unknown,
  status: number,
  maximumBytes: number,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const body = JSON.stringify(value);
  const size = new TextEncoder().encode(body).byteLength;
  if (size > maximumBytes) {
    const fallback = JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32603,
        message: 'MCP response exceeds its configured size bound.',
        data: { code: 'MCP_RESPONSE_TOO_LARGE' },
      },
    });
    return new Response(fallback, {
      status: 502,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      },
    });
  }
  return new Response(body, {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function bearerChallenge(
  definition: ApplicationMcpServerDefinition,
  error: string | undefined,
  description: string,
  scopes: readonly string[],
): string {
  const metadata = protectedResourceMetadataUrl(definition);
  return `Bearer ${[
    ...(error ? [`error="${quotedHeaderValue(error)}"`] : []),
    `resource_metadata="${quotedHeaderValue(metadata)}"`,
    ...(scopes.length > 0 ? [`scope="${quotedHeaderValue(scopes.join(' '))}"`] : []),
    `error_description="${quotedHeaderValue(description)}"`,
  ].join(', ')}`;
}

/**
 * Step-up challenge (RFC 6750 section 3.1, MCP authorization "scope challenge
 * handling"). The scope list keeps the scopes already granted so a client that
 * re-authorizes with it does not lose access to the tools it already reaches.
 */
function insufficientScopeError(
  id: JsonValue | undefined,
  definition: ApplicationMcpServerDefinition,
  error: ApplicationMcpError,
  maximumBytes: number,
): Response {
  const scopes = [...new Set([
    ...(detailScopes(error, 'grantedScopes') ?? []),
    ...(detailScopes(error, 'requiredScopes') ?? []),
  ])].sort();
  const response = jsonRpcError(id, -32603, error.message, 403, maximumBytes, {
    code: error.code,
    requiredScopes: [...(detailScopes(error, 'requiredScopes') ?? [])],
  });
  response.headers.set(
    'www-authenticate',
    bearerChallenge(definition, 'insufficient_scope', error.message, scopes),
  );
  return response;
}

function authenticationError(
  definition: ApplicationMcpServerDefinition,
  error: string | undefined,
  description: string,
  scopes: readonly string[],
): Response {
  const challenge = bearerChallenge(definition, error, description, scopes);
  return new Response(
    JSON.stringify({
      error: error ?? 'unauthorized',
      message: description,
    }),
    {
      status: 401,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'www-authenticate': challenge,
      },
    },
  );
}

function protectedResourceMetadataUrl(
  definition: ApplicationMcpServerDefinition,
): string {
  const endpoint = new URL(definition.endpoint);
  endpoint.pathname = `/.well-known/oauth-protected-resource${endpoint.pathname}`;
  endpoint.search = '';
  return endpoint.toString();
}

function isProtectedResourceMetadataPath(
  pathname: string,
  endpoint: string,
): boolean {
  return pathname
    === `/.well-known/oauth-protected-resource${new URL(endpoint).pathname}`;
}

function quotedHeaderValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function boundedBytes(value: number, field: string): number {
  if (
    !Number.isSafeInteger(value)
    || value < 1024
    || value > 100_000_000
  ) {
    throw new Error(`MCP ${field} must be between 1 KiB and 100 MB.`);
  }
  return value;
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
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, jsonValue(item)]),
    );
  }
  throw new ApplicationMcpError(
    'MCP_INPUT_INVALID',
    'MCP value is not JSON-compatible.',
    400,
  );
}

function isJsonObject(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
    .join(',')}}`;
}

export function applicationMcpSchemaRevision(
  operation: Pick<ApplicationOperationDescriptor, 'input' | 'output'>,
): string {
  return `${operation.input.digest}:${operation.output.digest}`;
}

export function applicationMcpToolName(
  operation: Pick<ApplicationOperationDescriptor, 'id' | 'name'>,
): string {
  const base = operation.name
    .trim()
    .replaceAll(/[^A-Za-z0-9_.-]+/gu, '_')
    .slice(0, 96);
  const suffix = createHash('sha256')
    .update(operation.id)
    .digest('hex')
    .slice(0, 12);
  return requiredToolName(`${base}.${suffix}`);
}

function freezeServedCatalog<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeServedCatalog(child);
    Object.freeze(value);
  }
  return value;
}

/** Serves the active and draining catalogs of the canonical catalog repository. */
export function createApplicationMcpCatalogSource(
  repository: {
    list(application: string): Promise<readonly {
      readonly revision: string;
      readonly state: 'proposed' | 'staged' | 'active' | 'draining' | 'retired';
      readonly operations: readonly ApplicationOperationDescriptor[];
    }[]>;
    servedHeaders?(application: string): Promise<readonly {
      readonly revision: string;
      readonly state: 'active' | 'draining';
      readonly digest: string;
    }[]>;
    get?(application: string, revision: string): Promise<{
      readonly revision: string;
      readonly state: 'proposed' | 'staged' | 'active' | 'draining' | 'retired';
      readonly digest?: string;
      readonly operations: readonly ApplicationOperationDescriptor[];
    } | undefined>;
  },
): ApplicationMcpCatalogSource {
  const cachedByApplication = new Map<string, Map<string, ApplicationMcpCatalogSnapshot>>();
  const inFlight = new Map<string, Promise<ApplicationMcpCatalogSnapshot | undefined>>();

  return {
    async served(application) {
      if (typeof repository.servedHeaders === 'function' && typeof repository.get === 'function') {
        const headers = await repository.servedHeaders(application);
        let appCache = cachedByApplication.get(application);
        if (!appCache) {
          appCache = new Map();
          cachedByApplication.set(application, appCache);
        }
        const activeKeys = new Set<string>();
        const loadHeader = async (header: {
          readonly revision: string;
          readonly state: 'active' | 'draining';
          readonly digest: string;
        }): Promise<ApplicationMcpCatalogSnapshot | undefined> => {
          const cacheKey = `${header.revision}\0${header.digest}\0${header.state}`;
          activeKeys.add(cacheKey);
          const existing = appCache.get(cacheKey);
          if (existing) return existing;
          const flightKey = `${application}\0${cacheKey}`;
          let pending = inFlight.get(flightKey);
          if (!pending) {
            pending = (async () => {
              const loaded = await repository.get?.(application, header.revision);
              if (!loaded || (loaded.state !== 'active' && loaded.state !== 'draining')) return undefined;
              const frozen = freezeServedCatalog({
                revision: loaded.revision,
                state: loaded.state,
                operations: structuredClone(loaded.operations),
              });
              appCache.set(`${loaded.revision}\0${loaded.digest ?? header.digest}\0${loaded.state}`, frozen);
              return frozen;
            })().finally(() => {
              inFlight.delete(flightKey);
            });
            inFlight.set(flightKey, pending);
          }
          return pending;
        };
        const resolved = await Promise.all(headers.map(loadHeader));
        for (const key of [...appCache.keys()]) {
          if (!activeKeys.has(key)) appCache.delete(key);
        }
        if (appCache.size === 0) cachedByApplication.delete(application);
        return resolved.filter((catalog): catalog is ApplicationMcpCatalogSnapshot => catalog !== undefined);
      }
      return (await repository.list(application))
        .filter((catalog) => catalog.state === 'active' || catalog.state === 'draining')
        .map((catalog) => ({
          revision: catalog.revision,
          state: catalog.state,
          operations: structuredClone(catalog.operations),
        }));
    },
  };
}
