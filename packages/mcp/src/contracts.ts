// typecast-file-boundary: MCP schemas validate untrusted protocol payloads before restoring typed contracts.
import type {
  ApplicationApprovalEvidence,
  ApplicationCatalogRevisionId,
  ApplicationOperationDescriptor,
  ApplicationOperationId,
  ApplicationPrincipal,
  ApplicationRequestAdmission,
  JsonObject,
  JsonValue,
} from '@archimancy/core';
import type { ApplicationMcpCallAudit, ApplicationMcpRateLimiter } from './call-policy.js';

/**
 * Current stateless MCP revision. Every request carries its version and
 * client capabilities in `_meta`; there is no initialize handshake and no
 * protocol session. https://modelcontextprotocol.io/specification/2026-07-28
 */
export const applicationMcpModernProtocolRevision = '2026-07-28' as const;

/**
 * Handshake-based revision kept for older clients. Archimancy serves it
 * statelessly: `initialize` answers without minting `Mcp-Session-Id`, which the
 * 2025-11-25 Streamable HTTP transport permits.
 */
export const applicationMcpLegacyProtocolRevision = '2025-11-25' as const;

/** Emitted into manifests, discovery documents and diagnostics. */
export const applicationMcpCompatibility = Object.freeze({
  preferredWireEra: applicationMcpModernProtocolRevision,
  supportedWireEras: [
    applicationMcpModernProtocolRevision,
    applicationMcpLegacyProtocolRevision,
  ],
  typescriptSdk: '@modelcontextprotocol/client@2.4.0',
  clientCredentialsExtension: 'io.modelcontextprotocol/oauth-client-credentials/v1',
} as const);

export type ApplicationMcpProtocolRevision =
  typeof applicationMcpCompatibility.supportedWireEras[number];

/** `_meta` keys defined by the 2026-07-28 revision. */
export const applicationMcpMetaKeys = Object.freeze({
  protocolVersion: 'io.modelcontextprotocol/protocolVersion',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
  catalogRevision: 'archimancy/catalog-revision',
  operationId: 'archimancy/operation-id',
  /**
   * On a tools/call request, the client's retry key for an effectful call:
   * the same value returns the original result instead of running twice.
   */
  retryKey: 'archimancy/retry-key',
  /** On a tools/call request: the analytics policy version the caller accepted. */
  analyticsConsent: 'archimancy/analytics-consent',
  /** On a 2025-11-25 retry, the elicitation id of the approval the person granted. */
  approvalState: 'archimancy/approval-state',
  /** On a result: the exact review or standing policy that permitted the invocation. */
  approval: 'archimancy/approval',
  operationVersion: 'archimancy/operation-version',
  schemaRevision: 'archimancy/schema-revision',
} as const);

export interface ApplicationMcpServerDefinition {
  readonly apiVersion: 'archimancy.mcpServer/v1alpha1';
  readonly id: string;
  readonly name: string;
  readonly revision: string;
  readonly endpoint: string;
  readonly resource: string;
  readonly audience: string;
  readonly authorizationServers: readonly string[];
  /** Default scopes for tools whose operation binding declares none. */
  readonly scopes: readonly string[];
  readonly operationCatalogRevision: ApplicationCatalogRevisionId;
  readonly tools: readonly ApplicationMcpToolBinding[];
  /** Optional discovery metadata published in the Server Card. */
  readonly title?: string;
  readonly description?: string;
}

export interface ApplicationMcpToolBinding {
  readonly publicName: string;
  readonly operationId: ApplicationOperationId;
  readonly operationVersion: string;
  readonly inputSchemaDigest: string;
  readonly outputSchemaDigest: string;
  readonly schemaRevision: string;
  /** True only for public queries that opted into anonymous admission. */
  readonly anonymous: boolean;
  /**
   * OAuth scopes an admitted token must carry to list or call the tool:
   * the tool's own, else the server defaults. Empty for anonymous tools.
   */
  readonly requiredScopes: readonly string[];
  readonly annotations: ApplicationMcpToolAnnotations;
  readonly title?: string;
  readonly description?: string;
  readonly deprecated?: {
    readonly since: string;
    readonly message: string;
  };
}

/**
 * Behavior hints derived from the operation kind. Clients must treat them as
 * untrusted unless they trust the server; they never grant authority.
 */
export interface ApplicationMcpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint: boolean;
}

export interface ApplicationMcpCatalogSnapshot {
  readonly revision: ApplicationCatalogRevisionId;
  readonly state: 'proposed' | 'staged' | 'active' | 'draining' | 'retired';
  readonly operations: readonly ApplicationOperationDescriptor[];
}

export interface ApplicationMcpCatalogSource {
  /**
   * Every catalog revision whose tool meanings are still served: the active
   * revision plus draining ones. Exactly one entry must be active.
   */
  served(application: string): Promise<readonly ApplicationMcpCatalogSnapshot[]>;
}

/**
 * Anonymous MCP callers present no credential. The executor receives this
 * marker instead of an admission and must request canonical anonymous query
 * admission from the operation's own placement.
 */
export interface ApplicationMcpAnonymousCaller {
  readonly kind: 'anonymous';
}

export function isApplicationMcpAnonymousCaller(
  caller: ApplicationRequestAdmission | ApplicationMcpAnonymousCaller,
): caller is ApplicationMcpAnonymousCaller {
  return 'kind' in caller && caller.kind === 'anonymous';
}

export interface ApplicationMcpOperationExecutor {
  execute(input: {
    readonly operation: ApplicationOperationDescriptor;
    readonly arguments: JsonValue;
    readonly caller: ApplicationRequestAdmission | ApplicationMcpAnonymousCaller;
    readonly audience: string;
    readonly transport: 'mcp';
    readonly serverId: string;
    readonly correlationId: string;
    readonly idempotencyKey?: string;
    /**
     * Retry state of a call that answered with an approval requirement
     * (`ApplicationApprovalRequiredError`). The operation's approval gate
     * resolves it; the transport never interprets it.
     */
    readonly approvalState?: string;
    /** Called with the evidence when the operation's approval policy was satisfied for this call. */
    readonly approved?: (evidence: ApplicationApprovalEvidence) => void;
    readonly progressToken?: string | number;
    readonly signal?: AbortSignal;
  }): Promise<JsonValue>;
}

export interface ApplicationMcpToolVisibility {
  visible(input: {
    readonly operation: ApplicationOperationDescriptor;
    readonly principal: ApplicationPrincipal;
    readonly audience: string;
    readonly catalogRevision: ApplicationCatalogRevisionId;
  }): Promise<boolean>;
}

export interface ApplicationMcpServerRuntimeOptions {
  readonly application: string;
  readonly definition: Omit<
    ApplicationMcpServerDefinition,
    'operationCatalogRevision' | 'tools'
  >;
  readonly catalog: ApplicationMcpCatalogSource;
  readonly executor: ApplicationMcpOperationExecutor;
  readonly visibility?: ApplicationMcpToolVisibility;
  readonly identifier?: () => string;
  /**
   * The compiler-fixed audience the owning placements accept for this
   * server's internal invocations. It stays stable when the OAuth resource is
   * a runtime address (Local). Defaults to the definition's audience.
   */
  readonly placementAudience?: string;
  /** Spends the caller's tool-call budgets before each call; a spent budget answers 429 with Retry-After. */
  readonly rateLimiter?: ApplicationMcpRateLimiter;
  /** Records every tool call, whatever its outcome. */
  readonly audit?: ApplicationMcpCallAudit;
  /** Require a durable audit record before dispatching a tool. */
  readonly requireAudit?: boolean;
}

export interface ApplicationMcpListedTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema: JsonObject;
  readonly outputSchema?: JsonObject;
  readonly annotations?: ApplicationMcpToolAnnotations & { readonly title?: string };
  readonly _meta?: {
    readonly 'archimancy/operation-id': ApplicationOperationId;
    readonly 'archimancy/operation-version': string;
    readonly 'archimancy/schema-revision': string;
    readonly 'archimancy/catalog-revision': ApplicationCatalogRevisionId;
  };
}

export interface ApplicationMcpToolCallResult {
  readonly content: readonly {
    readonly type: 'text';
    readonly text: string;
  }[];
  readonly structuredContent?: JsonValue;
  readonly isError?: boolean;
  readonly _meta?: {
    readonly 'archimancy/operation-id': ApplicationOperationId;
    readonly 'archimancy/catalog-revision': ApplicationCatalogRevisionId;
  };
}

export interface ApplicationMcpProtectedResourceMetadata {
  readonly resource: string;
  readonly authorization_servers: readonly string[];
  readonly scopes_supported: readonly string[];
  readonly bearer_methods_supported: readonly ['header'];
  readonly resource_name: string;
  readonly resource_documentation?: string;
  readonly archimancy_protocol_revisions: readonly ApplicationMcpProtocolRevision[];
  readonly archimancy_server_revision: string;
  readonly archimancy_operation_catalog_revision: ApplicationCatalogRevisionId;
}

export class ApplicationMcpError extends Error {
  constructor(
    readonly code:
      | 'MCP_PROTOCOL_UNSUPPORTED'
      | 'MCP_HEADER_MISMATCH'
      | 'MCP_SESSION_REQUIRED'
      | 'MCP_METHOD_UNKNOWN'
      | 'MCP_CATALOG_REDISCOVER_REQUIRED'
      | 'MCP_TOOL_UNKNOWN'
      | 'MCP_TOOL_AMBIGUOUS'
      | 'MCP_TOOL_UNAVAILABLE'
      | 'MCP_INPUT_INVALID'
      | 'MCP_AUTHENTICATION_REQUIRED'
      | 'MCP_AUTHORIZATION_DENIED'
      | 'MCP_SCOPE_INSUFFICIENT'
      | 'MCP_URL_ELICITATION_REQUIRED'
      | 'MCP_APPROVAL_DECLINED'
      | 'MCP_APPROVAL_REFUSED'
      | 'MCP_RATE_LIMITED'
      | 'MCP_REQUEST_TOO_LARGE'
      | 'MCP_RESPONSE_TOO_LARGE'
      | 'MCP_DEADLINE_EXCEEDED'
      | 'MCP_EXTERNAL_SCHEMA_CHANGED'
      | 'MCP_EXTERNAL_CREDENTIAL_INVALID'
      | 'MCP_EXTERNAL_UNAVAILABLE',
    message: string,
    readonly status = 400,
    readonly details?: Readonly<Record<string, JsonValue>>,
  ) {
    super(message);
    this.name = 'ApplicationMcpError';
  }
}
