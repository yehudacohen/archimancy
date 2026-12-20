import type {
  ApplicationAuthoritySelection,
  ApplicationGatewayOptions,
  ApplicationMcpServerBinding,
  ApplicationMcpServerOptions,
  ApplicationMcpToolSelection,
  ApplicationModelCommandBinding,
  ApplicationQueryBinding,
  KubernetesApplicationScope,
} from '@archimancy/archimancy';
import {
  type ApplicationOperationLike,
  type AuthorizableOperation,
  getApplicationOperationContract,
} from '@archimancy/client';
import {
  type BindOperatorConsoleBridgeOptions,
  bindOperatorConsoleBridge,
  type OperatorConsoleBridge,
  type OperatorMcpSurfaceDescriptor,
} from '@archimancy/mcp';

export type OperatorReadSelection = ApplicationQueryBinding | (ApplicationOperationLike & AuthorizableOperation<never, unknown>);
export type OperatorCommandSelection = ApplicationModelCommandBinding | (ApplicationOperationLike & AuthorizableOperation<never, unknown>);

/**
 * One of the two internal Admin MCP servers. The OAuth options are the
 * framework's own `application.mcp(...)` options: a deployed (non-Local)
 * server needs its canonical `resource`, and `audience` defaults to it.
 */
export interface OperatorMcpServerOptions extends Pick<
  ApplicationMcpServerOptions,
  'path' | 'resource' | 'audience' | 'authorizationServers' | 'scopes' | 'rateLimits'
> {
  /** MCP server name (defaults: `'admin-read'` and `'admin-mutate'`). The default path is `/__archimancy/mcp/<name>`. */
  readonly name?: string;
}

/** The owning gateway's command authorization, as `application.gateway(...)` takes it. */
export type OperatorCommandAuthorization = NonNullable<ApplicationGatewayOptions['authorizeCommand']>;

export interface DefineOperatorMcpSurfaceOptions {
  /** Read-only operator queries exposed on internal Admin MCP (`admin-read`) and the console bridge. */
  readonly reads?: readonly OperatorReadSelection[];
  /**
   * Approval-gated operator model commands exposed on internal Admin MCP
   * (`admin-mutate`) and the console bridge. A durable operator action (a
   * workflow) is requested through a model command whose committed create
   * starts it; see docs/operator-mcp-surface.md.
   */
  readonly commands?: readonly OperatorCommandSelection[];
  /**
   * Command admission for the owning gateway, passed to `application.gateway(...)`
   * as `authorizeCommand`. Defaults to requiring the operator role on the
   * admitted principal. Operation authority (the role grants) and each
   * command's approval still decide every call.
   */
  readonly authorizeCommand?: OperatorCommandAuthorization;
  /** Canonical owning internal gateway name (default: `'admin-operations'` -> `gateway.admin-operations`). */
  readonly gatewayName?: string;
  /** The read-only Admin MCP server (default name `'admin-read'`). */
  readonly readOnlyServer?: OperatorMcpServerOptions;
  /** The approval-gated Admin MCP server (default name `'admin-mutate'`). */
  readonly approvalGatedServer?: OperatorMcpServerOptions;
  /** Signed-in browser operator console bridge prefix (default: `'/__archimancy/admin/v1'`). */
  readonly consoleBasePath?: string;
  /** Canonical operator role granted reads + commands (default: `'application-operator'`). */
  readonly operatorRole?: string;
  /** Read-only observer role granted reads only (default: `'application-observer'`). */
  readonly observerRole?: string;
  /** Maximum short-lived OAuth token TTL in seconds for internal Admin MCP (default: `300`). */
  readonly maximumTokenLifetimeSeconds?: number;
  /**
   * Fail closed if any command in `commands` does not carry `.requireApproval(...)`
   * (default: `true`).
   */
  readonly requireApprovalOnCommands?: boolean;
  /** Optional Kubernetes deployment config for the owning `gateway.admin-operations` gateway. */
  readonly deployment?: ApplicationGatewayOptions['deployment'];
}

export interface OperatorMcpSurface extends OperatorMcpSurfaceDescriptor {
  readonly gateway: ReturnType<KubernetesApplicationScope['gateway']>;
  readonly readOnlyMcp?: ApplicationMcpServerBinding;
  readonly approvalGatedMcp?: ApplicationMcpServerBinding;
  readonly reads: readonly OperatorReadSelection[];
  readonly commands: readonly OperatorCommandSelection[];
  bindConsoleBridge(options: BindOperatorConsoleBridgeOptions): OperatorConsoleBridge;
}

function operationIdOf(operation: unknown, label: string): string {
  const contract = getApplicationOperationContract(operation);
  if (contract?.id) return contract.id;
  if (operation && typeof operation === 'object') {
    const id = Reflect.get(operation, 'id');
    if (typeof id === 'string' && id.trim().length > 0) return id;
  }
  throw new Error(`OPERATOR_MCP_OPERATION_INVALID: ${label} is not a recognized Archimancy query or operation handle.`);
}

function hasApprovalContract(operation: unknown): boolean {
  const contract = getApplicationOperationContract(operation);
  if (contract && 'authority' in contract) {
    const contractAuthority = Reflect.get(contract, 'authority');
    if (contractAuthority && typeof contractAuthority === 'object' && Reflect.get(contractAuthority, 'approval')) {
      return true;
    }
  }
  if (operation && typeof operation === 'object') {
    const authority = Reflect.get(operation, 'authority');
    if (authority && typeof authority === 'object' && Reflect.get(authority, 'approval')) {
      return true;
    }
  }
  return false;
}

/**
 * Operator slots take what the owning gateway and MCP placement can receive:
 * queries in `reads`, model commands in `commands`. Anything else (a workflow,
 * actor, signal or HTTP route has a `runtime` transport) is refused here with
 * the supported pattern instead of failing later in the gateway or planner.
 */
function assertSlotTransport(operation: unknown, id: string, slot: 'reads' | 'commands'): void {
  const transport = getApplicationOperationContract(operation)?.transport;
  const expected = slot === 'reads' ? 'query' : 'command';
  if (transport === undefined || transport === expected) return;
  throw new Error(slot === 'reads'
    ? `OPERATOR_MCP_SLOT_UNSUPPORTED: Operator read ${JSON.stringify(id)} is a ${transport} operation; reads take queries and views.`
    : `OPERATOR_MCP_SLOT_UNSUPPORTED: Operator command ${JSON.stringify(id)} is a ${transport} operation; commands take approval-gated model commands. `
      + 'To expose a durable action, expose an approval-gated model command that records the request and start the workflow from its committed create (docs/operator-mcp-surface.md).');
}

/**
 * The default command admission: the admitted principal carries the operator
 * role. Its source is closure-free so the compiler emits it unchanged into the
 * generated gateway, the same way this package's operations snapshot does.
 */
function operatorRoleCommandAuthorization(operatorRole: string): OperatorCommandAuthorization {
  const authorize: OperatorCommandAuthorization = ({ principal }) => principal.roles?.includes(operatorRole) === true;
  Object.defineProperty(authorize, Symbol.for('archimancy.applicationCallbackSource'), {
    enumerable: false,
    value: Object.freeze({
      file: import.meta.url,
      line: 1,
      column: 1,
      generated: true,
      source: `({ principal }) => principal.roles?.includes(${JSON.stringify(operatorRole)}) === true`,
    }),
  });
  return authorize;
}

function mcpServerOAuthOptions(server: OperatorMcpServerOptions | undefined): Pick<
  ApplicationMcpServerOptions,
  'resource' | 'audience' | 'authorizationServers' | 'scopes' | 'rateLimits'
> {
  return {
    ...(server?.resource ? { resource: server.resource } : {}),
    ...(server?.audience ? { audience: server.audience } : {}),
    ...(server?.authorizationServers ? { authorizationServers: server.authorizationServers } : {}),
    ...(server?.scopes ? { scopes: server.scopes } : {}),
    ...(server?.rateLimits ? { rateLimits: server.rateLimits } : {}),
  };
}

/**
 * Declares a unified dual Admin MCP + signed-in operator console surface owned
 * by a SINGLE canonical internal gateway (`gateway.admin-operations`).
 *
 * Because all operator reads and `.requireApproval()` commands live on one
 * owning generated gateway (`gateway.admin-operations`) and the browser
 * operator console reaches them via `surface.bindConsoleBridge(...)` (instead
 * of duplicating them onto a second public gateway), `compileApplicationMcpPlacementRoutes`
 * resolves every Admin MCP tool cleanly with zero `ambiguous receivers` errors.
 */
export function defineOperatorMcpSurface(
  application: Pick<KubernetesApplicationScope, 'gateway' | 'mcp' | 'role'>,
  options: DefineOperatorMcpSurfaceOptions,
): OperatorMcpSurface {
  const reads = options.reads ?? [];
  const commands = options.commands ?? [];
  if (reads.length === 0 && commands.length === 0) {
    throw new Error('OPERATOR_MCP_EMPTY_SURFACE: defineOperatorMcpSurface requires at least one read query or command.');
  }

  const gatewayName = options.gatewayName ?? 'admin-operations';
  const gatewayId = `gateway.${gatewayName}`;
  const readOnlyMcpName = options.readOnlyServer?.name ?? 'admin-read';
  const approvalGatedMcpName = options.approvalGatedServer?.name ?? 'admin-mutate';
  const readOnlyMcpPath = options.readOnlyServer?.path ?? `/__archimancy/mcp/${readOnlyMcpName}`;
  const approvalGatedMcpPath = options.approvalGatedServer?.path ?? `/__archimancy/mcp/${approvalGatedMcpName}`;
  const consoleBasePath = options.consoleBasePath ?? '/__archimancy/admin/v1';
  const operatorRole = options.operatorRole ?? 'application-operator';
  const observerRole = options.observerRole ?? 'application-observer';
  const maximumTokenLifetimeSeconds = options.maximumTokenLifetimeSeconds ?? 300;
  const requireApprovalOnCommands = options.requireApprovalOnCommands !== false;

  const readOperationIds = reads.map((read, index) => {
    const id = operationIdOf(read, `reads[${index}]`);
    assertSlotTransport(read, id, 'reads');
    return id;
  });
  const commandOperationIds = commands.map((command, index) => {
    const id = operationIdOf(command, `commands[${index}]`);
    assertSlotTransport(command, id, 'commands');
    if (requireApprovalOnCommands && !hasApprovalContract(command)) {
      throw new Error(
        `OPERATOR_MCP_APPROVAL_REQUIRED: Operator command ${JSON.stringify(id)} must declare .requireApproval(...) before being exposed on ${approvalGatedMcpName}.`,
      );
    }
    return id;
  });

  // Least-privilege role grants, declared before the gateway so its command
  // admission sees role-assigned (classified) commands.
  if (reads.length > 0) {
    // typecast: OperatorReadSelection elements are authorizable Archimancy queries/operations
    application.role(observerRole).can(...(reads as readonly ApplicationAuthoritySelection[]));
  }
  const operatorPermissions = [...reads, ...commands];
  // typecast: reads and commands are authorizable Archimancy queries/operations
  application.role(operatorRole).can(...(operatorPermissions as readonly ApplicationAuthoritySelection[]));

  // Single canonical owning internal gateway — eliminates `ambiguous receivers`.
  const gateway = application.gateway(gatewayName, {
    visibility: 'internal',
    ...(reads.length > 0 ? { queries: reads } : {}),
    ...(commands.length > 0
      ? { commands, authorizeCommand: options.authorizeCommand ?? operatorRoleCommandAuthorization(operatorRole) }
      : {}),
    ...(options.deployment ? { deployment: options.deployment } : {}),
  });

  // Dual Admin MCP servers: read-only surface + approval-gated mutation surface.
  const readOnlyMcp = reads.length > 0
    ? application.mcp(readOnlyMcpName, {
        // typecast: OperatorReadSelection elements satisfy ApplicationMcpToolSelection at runtime
        tools: reads as readonly ApplicationMcpToolSelection[],
        title: 'Operator Read-Only MCP',
        description: 'Read-only operational diagnostics routed through the owning internal operator gateway.',
        path: readOnlyMcpPath,
        ...mcpServerOAuthOptions(options.readOnlyServer),
        access: {
          roles: [observerRole, operatorRole],
          maximumTokenLifetimeSeconds,
        },
      })
    : undefined;

  const approvalGatedMcp = commands.length > 0
    ? application.mcp(approvalGatedMcpName, {
        // typecast: OperatorCommandSelection elements satisfy ApplicationMcpToolSelection at runtime
        tools: commands as readonly ApplicationMcpToolSelection[],
        title: 'Operator Approval-Gated MCP',
        description: 'Approval-gated operator mutations routed through the owning internal operator gateway.',
        path: approvalGatedMcpPath,
        ...mcpServerOAuthOptions(options.approvalGatedServer),
        access: {
          roles: [operatorRole],
          maximumTokenLifetimeSeconds,
        },
      })
    : undefined;

  const descriptor: OperatorMcpSurfaceDescriptor = Object.freeze({
    gatewayName,
    gatewayId,
    consoleBasePath,
    operatorRole,
    observerRole,
    readOperationIds: Object.freeze(readOperationIds),
    commandOperationIds: Object.freeze(commandOperationIds),
    readOnlyMcpPath,
    ...(approvalGatedMcp ? { approvalGatedMcpPath } : {}),
  });

  return Object.freeze({
    ...descriptor,
    gateway,
    ...(readOnlyMcp ? { readOnlyMcp } : {}),
    ...(approvalGatedMcp ? { approvalGatedMcp } : {}),
    reads: Object.freeze([...reads]),
    commands: Object.freeze([...commands]),
    bindConsoleBridge: (bridgeOptions: BindOperatorConsoleBridgeOptions) =>
      bindOperatorConsoleBridge(descriptor, bridgeOptions),
  });
}

export {
  type BindOperatorConsoleBridgeOptions,
  bindOperatorConsoleBridge,
  type OperatorConsoleBridge,
  type OperatorConsoleGatewayReceiver,
  type OperatorConsoleReceiver,
  type OperatorConsoleSessionPrincipal,
  type OperatorMcpSurfaceDescriptor,
} from '@archimancy/mcp';
