// typecast-file-boundary: MCP authoring values are runtime-validated before they cross the typed operation and graph boundary.
import {
  getApplicationOperationContract,
  type ApplicationOperationLike,
} from '@archimancy/client';
import {
  applicationMcpRateLimitProblem,
  applicationOperationId,
  canonicalHttpsUri,
  type ApplicationMcpClientNode,
  type ApplicationMcpRateLimitPolicy,
  type ApplicationMcpServerNode,
  type ApplicationOperationId,
} from '@archimancy/core';
import {
  type ApplicationGraphState,
  addApplicationGraphNode,
} from './application-graph-state.js';
import { kubernetesNameSegment } from './application-identifiers.js';

export type ApplicationMcpToolSelection =
  | ApplicationOperationLike
  | {
    readonly name?: string;
    readonly operation: ApplicationOperationLike;
    /** Display name for clients; also the tool annotation title. */
    readonly title?: string;
    readonly description?: string;
    /**
     * OAuth scopes a token must carry to list or call this tool. Defaults to
     * the server's `scopes`. Anonymous public queries take none.
     */
    readonly scopes?: readonly string[];
  };

/**
 * Exposes existing operation handles as MCP tools. Public queries declared
 * with `.public({ anonymous: true })` are callable without a credential; every
 * other tool requires an admitted bearer token carrying the tool's scopes.
 * Scopes bound what a token may reach; operation authority still decides
 * every call.
 */
export interface ApplicationMcpServerOptions {
  readonly tools: readonly ApplicationMcpToolSelection[];
  /** Display name published in the Server Card. */
  readonly title?: string;
  /** One-line purpose (at most 100 characters) for discovery and instructions. */
  readonly description?: string;
  /** Defaults to `<publicRoutes.mcpBasePath ?? '/mcp'>/<name>`. */
  readonly path?: string;
  /**
   * Canonical public OAuth resource URI. It may be omitted until deployment
   * binds a public ApplicationHost; runtime admission still fails closed until
   * a concrete URI exists.
   */
  readonly resource?: string;
  readonly audience?: string;
  readonly authorizationServers?: readonly string[];
  /** Default scopes for tools that declare none. Defaults to `operations:invoke`. */
  readonly scopes?: readonly string[];
  /** Budgets applied by the generated server's existing call limiter. */
  readonly rateLimits?: ApplicationMcpRateLimitPolicy;
  /** Require canonical roles and short-lived OAuth tokens on a protected server. */
  readonly access?: ApplicationMcpServerNode['access'];
  readonly maximumRequestBytes?: number;
  readonly maximumResponseBytes?: number;
}

export interface ApplicationMcpServerBinding {
  readonly kind: 'applicationMcpServer';
  readonly name: string;
  readonly id: string;
  readonly path: string;
  readonly tools: readonly {
    readonly name: string;
    readonly operation: ApplicationOperationLike;
    readonly operationId: ApplicationOperationId;
  }[];
}

export interface ApplicationMcpClientOptions {
  readonly server: string;
  readonly tools: readonly (
    | string
    | { readonly name: string; readonly schemaRevision: string }
  )[];
  readonly audience: string;
  readonly resource?: string;
  readonly credentials: {
    readonly kind: 'applicationSecret';
    readonly name: string;
  };
  readonly timeout: string | number;
  readonly concurrency: number;
  readonly maximumRequestBytes?: number;
  readonly maximumResponseBytes: number;
}

export interface ApplicationMcpClientBinding {
  readonly kind: 'applicationMcpClient';
  readonly name: string;
  readonly id: string;
  readonly server: string;
  readonly tools: readonly string[];
}

export interface ApplicationMcpRegistrar {
  (
    name: string,
    options: ApplicationMcpServerOptions,
  ): ApplicationMcpServerBinding;
  client(
    name: string,
    options: ApplicationMcpClientOptions,
  ): ApplicationMcpClientBinding;
}

export interface ApplicationMcpGraphState extends ApplicationGraphState {
  readonly authorityApplicationName: string;
}

export function applicationMcpRegistrar(
  state: ApplicationMcpGraphState,
): ApplicationMcpRegistrar {
  const register = (
    name: string,
    options: ApplicationMcpServerOptions,
  ): ApplicationMcpServerBinding => {
    const normalizedName = stableName(name, 'MCP server');
    if (options.tools.length === 0) {
      throw new Error(
        `Application MCP server ${normalizedName} requires at least one existing operation handle.`,
      );
    }
    const id = `mcpServer.${kubernetesNameSegment(normalizedName)}`;
    const selected = options.tools.map((selection) => {
      const operation = isAliasedTool(selection)
        ? selection.operation
        : selection;
      const contract = getApplicationOperationContract(operation);
      if (!contract) {
        throw new Error(
          `Application MCP server ${normalizedName} tools must be existing application operation handles.`,
        );
      }
      const defaultName = contract.transport === 'query'
        && contract.name === 'read'
        && contract.model === contract.id
        && contract.id.endsWith('.search')
        ? contract.id
        : contract.name;
      const publicName = isAliasedTool(selection) && selection.name
        ? toolName(selection.name)
        : toolName(defaultName);
      return {
        name: publicName,
        operation,
        operationId: canonicalOperationId(contract),
        ...(isAliasedTool(selection) && selection.title
          ? { title: boundedText(selection.title, `${publicName} title`, 128) }
          : {}),
        ...(isAliasedTool(selection) && selection.description
          ? { description: boundedText(selection.description, `${publicName} description`, 2_048) }
          : {}),
        ...(isAliasedTool(selection) && selection.scopes
          ? { scopes: uniqueStrings(selection.scopes, `MCP tool ${publicName} scopes`) }
          : {}),
      };
    });
    for (const duplicate of duplicates(selected.map((tool) => tool.name))) {
      throw new Error(
        `Application MCP server ${normalizedName} declares duplicate public tool name ${duplicate}; provide an explicit alias.`,
      );
    }
    for (const duplicate of duplicates(selected.map((tool) => tool.operationId))) {
      throw new Error(
        `Application MCP server ${normalizedName} exposes operation ${duplicate} more than once.`,
      );
    }
    const resource = options.resource
      ? canonicalUri(options.resource, `${normalizedName} resource`)
      : undefined;
    const audience = options.audience
      ? canonicalUri(options.audience, `${normalizedName} audience`)
      : resource;
    if (resource && audience !== resource) {
      throw new Error(
        `Application MCP server ${normalizedName} audience must equal its canonical OAuth resource URI.`,
      );
    }
    const rateLimits = options.rateLimits;
    if (rateLimits !== undefined) {
      const problem = applicationMcpRateLimitProblem(rateLimits);
      if (problem) throw new RangeError(problem);
    }
    const node: ApplicationMcpServerNode = {
      id,
      kind: 'mcpServer',
      name: normalizedName,
      stability: 'stable',
      protocol: {
        preferred: '2026-07-28',
        supported: ['2026-07-28', '2025-11-25'],
        sdk: '@modelcontextprotocol/client@2.4.0',
        extensions: [
          'io.modelcontextprotocol/oauth-client-credentials/v1',
        ],
      },
      ...(options.title ? { title: boundedText(options.title, `${normalizedName} title`, 100) } : {}),
      ...(options.description
        ? { description: boundedText(options.description, `${normalizedName} description`, 100) }
        : {}),
      path: normalizedMcpPath(
        options.path
          ?? `${state.publicRoutes?.mcpBasePath ?? '/mcp'}/${kubernetesNameSegment(normalizedName)}`,
      ),
      ...(resource ? { resource } : {}),
      ...(audience ? { audience } : {}),
      authorizationServers: (options.authorizationServers ?? []).map(
        (value) => canonicalUri(value, `${normalizedName} authorization server`),
      ),
      scopes: uniqueStrings(options.scopes ?? ['operations:invoke'], 'MCP scopes'),
      ...(rateLimits ? { rateLimits: structuredClone(rateLimits) } : {}),
      ...(options.access ? {
        access: {
          roles: uniqueStrings(options.access.roles, 'MCP access roles'),
          maximumTokenLifetimeSeconds: boundedInteger(
            options.access.maximumTokenLifetimeSeconds, 'MCP maximumTokenLifetimeSeconds', 1, 86_400,
          ),
          ...(options.access.withoutOAuth ? { withoutOAuth: options.access.withoutOAuth } : {}),
          ...(options.access.localBrowser ? { localBrowser: structuredClone(options.access.localBrowser) } : {}),
        },
      } : {}),
      tools: selected.map((tool) => ({
        publicName: tool.name,
        operationId: tool.operationId,
        schemaRevision: 'operation',
        ...(tool.title ? { title: tool.title } : {}),
        ...(tool.description ? { description: tool.description } : {}),
        ...(tool.scopes ? { scopes: tool.scopes } : {}),
      })),
      catalogBinding: {
        mode: 'stateless-served-revisions',
        authorization: 'revalidate-every-call',
        ambiguousNames: 'rediscover',
      },
      transport: {
        kind: 'streamable-http',
        protectedResourceMetadata: true,
        tokenPassthrough: 'forbidden',
        maximumRequestBytes: boundedInteger(
          options.maximumRequestBytes ?? 1_048_576,
          'MCP maximumRequestBytes',
          1_024,
          100_000_000,
        ),
        maximumResponseBytes: boundedInteger(
          options.maximumResponseBytes ?? 10_000_000,
          'MCP maximumResponseBytes',
          1_024,
          100_000_000,
        ),
      },
    };
    addApplicationGraphNode(state, node);
    return Object.freeze({
      kind: 'applicationMcpServer',
      name: normalizedName,
      id,
      path: node.path,
      tools: Object.freeze(selected),
    });
  };
  const registrar = register as ApplicationMcpRegistrar;
  registrar.client = (
    name: string,
    options: ApplicationMcpClientOptions,
  ): ApplicationMcpClientBinding => {
    const normalizedName = stableName(name, 'MCP client');
    const id = `mcpClient.${kubernetesNameSegment(normalizedName)}`;
    const server = canonicalUri(options.server, `${normalizedName} server`);
    const resource = canonicalUri(
      options.resource ?? options.server,
      `${normalizedName} resource`,
    );
    const audience = canonicalUri(
      options.audience,
      `${normalizedName} audience`,
    );
    if (server !== resource || audience !== resource) {
      throw new Error(
        `Application MCP client ${normalizedName} server, OAuth resource, and audience must be the same canonical URI.`,
      );
    }
    if (options.tools.length === 0) {
      throw new Error(
        `Application MCP client ${normalizedName} must allowlist at least one external tool.`,
      );
    }
    const tools = options.tools.map((tool) =>
      typeof tool === 'string'
        ? { name: toolName(tool), contentClassification: 'untrusted-external' as const }
        : {
          name: toolName(tool.name),
          schemaRevision: stableName(tool.schemaRevision, 'MCP schema revision'),
          contentClassification: 'untrusted-external' as const,
        });
    for (const duplicate of duplicates(tools.map((tool) => tool.name))) {
      throw new Error(
        `Application MCP client ${normalizedName} allowlists tool ${duplicate} more than once.`,
      );
    }
    const node: ApplicationMcpClientNode = {
      id,
      kind: 'mcpClient',
      name: normalizedName,
      stability: 'stable',
      server,
      audience,
      resource,
      protocol: {
        preferred: '2025-11-25',
        supported: ['2025-11-25'],
        clientCredentials:
          'io.modelcontextprotocol/oauth-client-credentials/v1',
      },
      tools,
      credentials: {
        nodeId: `secret.${kubernetesNameSegment(options.credentials.name)}`,
      },
      egress: {
        timeoutMs: durationMilliseconds(options.timeout, 'MCP client timeout'),
        concurrency: boundedInteger(
          options.concurrency,
          'MCP client concurrency',
          1,
          1_000,
        ),
        maximumRequestBytes: boundedInteger(
          options.maximumRequestBytes ?? 1_048_576,
          'MCP client maximumRequestBytes',
          1_024,
          100_000_000,
        ),
        maximumResponseBytes: boundedInteger(
          options.maximumResponseBytes,
          'MCP client maximumResponseBytes',
          1_024,
          100_000_000,
        ),
        tokenPassthrough: 'forbidden',
        schemaChanges: 'quarantine',
      },
      audit: {
        arguments: 'digest',
        result: 'digest',
        causation: 'required',
      },
    };
    addApplicationGraphNode(state, node);
    return Object.freeze({
      kind: 'applicationMcpClient',
      name: normalizedName,
      id,
      server,
      tools: Object.freeze(tools.map((tool) => tool.name)),
    });
  };
  return registrar;
}

function canonicalOperationId(
  contract: NonNullable<ReturnType<typeof getApplicationOperationContract>>,
): ApplicationOperationId {
  if (contract.id.startsWith('archimancy://')) {
    return contract.id as ApplicationOperationId;
  }
  return applicationOperationId({
    domain: contract.transport === 'query' ? 'queries' : 'models',
    owner: contract.model,
    operation: contract.name,
  });
}

function isAliasedTool(
  value: ApplicationMcpToolSelection,
): value is Exclude<ApplicationMcpToolSelection, ApplicationOperationLike> {
  return Boolean(
    value
    && typeof value === 'object'
    && !getApplicationOperationContract(value)
    && getApplicationOperationContract(Reflect.get(value, 'operation')) !== undefined,
  );
}

function boundedText(value: string, field: string, maximum: number): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum || containsControlCharacter(normalized)) {
    throw new Error(`MCP ${field} must be 1-${maximum} printable characters.`);
  }
  return normalized;
}

function toolName(value: string): string {
  if (!/^[A-Za-z0-9_.-]{1,128}$/u.test(value)) {
    throw new Error(
      `MCP tool name ${JSON.stringify(value)} must contain 1-128 letters, digits, _, ., or -.`,
    );
  }
  return value;
}

function stableName(value: string, field: string): string {
  const normalized = value.trim();
  if (
    !normalized
    || normalized.length > 512
    || /[\s?#]/u.test(normalized)
    || containsControlCharacter(normalized)
  ) {
    throw new Error(`${field} must be a stable non-empty identifier.`);
  }
  return normalized;
}

function containsControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint <= 0x1f || codePoint === 0x7f);
  });
}

function normalizedMcpPath(value: string): string {
  if (!/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/u.test(value)) {
    throw new Error(
      `MCP path ${JSON.stringify(value)} must be an absolute URL-safe path without query or fragment.`,
    );
  }
  return value;
}

function canonicalUri(value: string, field: string): string {
  return canonicalHttpsUri(value, field);
}

function uniqueStrings(
  values: readonly string[],
  field: string,
): readonly string[] {
  const result = [...new Set(values.map((value) => stableName(value, field)))].sort();
  if (result.length === 0) throw new Error(`${field} must not be empty.`);
  return result;
}

function boundedInteger(
  value: number,
  field: string,
  minimum: number,
  maximum: number,
): number {
  if (
    !Number.isSafeInteger(value)
    || value < minimum
    || value > maximum
  ) {
    throw new Error(`${field} must be between ${minimum} and ${maximum}.`);
  }
  return value;
}

function durationMilliseconds(value: string | number, field: string): number {
  if (typeof value === 'number') {
    return boundedInteger(value, field, 100, 600_000);
  }
  const match = /^(\d+)(ms|s|m)$/u.exec(value.trim());
  if (!match) {
    throw new Error(`${field} must use an integer ms, s, or m duration.`);
  }
  const magnitude = Number(match[1]);
  const multiplier = match[2] === 'ms' ? 1 : match[2] === 's' ? 1_000 : 60_000;
  return boundedInteger(magnitude * multiplier, field, 100, 600_000);
}

function duplicates(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return [...duplicates].sort();
}
