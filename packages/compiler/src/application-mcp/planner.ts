// typecast-file-boundary: MCP graph metadata is validated and normalized at this planner boundary before typed plans are returned.
import type {
  ApplicationGatewayNode,
  ApplicationGraph,
  ApplicationMcpServerNode,
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationQueryNode,
} from '@archimancy/core';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { applicationGraphNumberValue, applicationGraphStringValue } from '../application-installation-values.js';
import { kubernetesSubdomainName } from '../kubernetes-naming.js';

export interface ApplicationMcpPlacementRoute {
  readonly serverId: string;
  readonly serverName: string;
  readonly tool: string;
  readonly operationId: ApplicationOperationDescriptor['id'];
  readonly operationVersion: string;
  readonly audience: string;
  readonly placement: ApplicationOperationDescriptor['placement'];
  readonly receiver: ApplicationOperationPlacementReceiver;
}

export interface ApplicationOperationPlacementReceiver {
  readonly nodeId: string;
  readonly kind: 'generatedGateway';
  readonly serviceName: string;
  readonly namespace: string;
  readonly port: number;
  readonly path: '/__archimancy/internal/v1/operations';
  readonly baseUrl: string;
  readonly environmentName: string;
  readonly url: string;
}

/**
 * The fixed audience an MCP server's internal placement invocations carry:
 * its authored OAuth audience or resource, or a logical identifier when the
 * resource is only known at run time (Local binds the listener's address).
 */
export function applicationMcpPlacementAudience(
  graph: ApplicationGraph,
  server: Pick<ApplicationMcpServerNode, 'name' | 'audience' | 'resource'>,
): string {
  return server.audience ?? server.resource ?? `archimancy://${graph.metadata.name}/mcp/${server.name}`;
}

/**
 * Resolves every MCP tool to the generated workload that already owns its
 * public transport boundary. The route does not move or copy an operation
 * implementation: command execution remains in its command processor, while
 * the generated gateway performs the existing durable submission.
 */
export function compileApplicationMcpPlacementRoutes(
  graph: ApplicationGraph,
  catalog: ApplicationOperationCatalog,
): readonly ApplicationMcpPlacementRoute[] {
  if (catalog.application !== graph.metadata.name) {
    throw new Error(
      `Operation catalog ${catalog.application} does not belong to ${graph.metadata.name}.`,
    );
  }
  const operations = new Map(
    catalog.operations.map((operation) => [operation.id, operation]),
  );
  return graph.nodes
    .filter((node): node is ApplicationMcpServerNode => node.kind === 'mcpServer')
    .flatMap((server) => server.tools.map((tool) => {
      const operation = operations.get(tool.operationId);
      if (!operation) {
        throw new Error(
          `Application MCP server ${server.name} exposes unavailable operation ${tool.operationId}.`,
        );
      }
      const audience = applicationMcpPlacementAudience(graph, server);
      if (operation.kind === 'subscription') {
        throw new Error(
          `Application MCP tool ${server.name}.${tool.publicName} cannot expose subscription operation ${operation.id} as a unary MCP tool.`,
        );
      }
      const receiver = compileApplicationOperationPlacementReceiver(
        graph,
        operation,
        `Application MCP tool ${server.name}.${tool.publicName}`,
      );
      return {
        serverId: server.id,
        serverName: server.name,
        tool: tool.publicName,
        operationId: operation.id,
        operationVersion: operation.version,
        audience,
        placement: operation.placement,
        receiver,
      };
    }))
    .sort((left, right) =>
      `${left.serverName}:${left.tool}`.localeCompare(
        `${right.serverName}:${right.tool}`,
      ),
    );
}

type LocalBrowserBinding = NonNullable<NonNullable<ApplicationMcpServerNode['access']>['localBrowser']>;
export interface ApplicationLocalMcpBrowserRoute {
  readonly hostNodeId: string;
  readonly receiver: ApplicationOperationPlacementReceiver;
  readonly external?: NonNullable<LocalBrowserBinding['external']>;
  readonly servers: readonly Pick<ApplicationMcpServerNode, 'id' | 'path'>[];
}

/** A Local browser route has one selected host and one owning approval receiver. */
export function compileApplicationLocalMcpBrowserRoute(
  graph: ApplicationGraph,
  catalog: ApplicationOperationCatalog,
  routes: readonly ApplicationMcpPlacementRoute[] = compileApplicationMcpPlacementRoutes(graph, catalog),
): ApplicationLocalMcpBrowserRoute | undefined {
  const servers = graph.nodes.filter(
    (node): node is ApplicationMcpServerNode => node.kind === 'mcpServer' && !!node.access?.localBrowser,
  );
  if (servers.length === 0) return undefined;
  const hosts = graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'ApplicationHost'
    && !node.config?.qualification);
  const host = hosts.length === 1 ? hosts[0] : undefined;
  if (!host) throw new Error('Local MCP browser approvals require exactly one selected ApplicationHost.');
  const approvals = new Set(catalog.operations.filter(operation => operation.authority.approval).map(operation => operation.id));
  const receivers = new Map<string, ApplicationOperationPlacementReceiver>();
  for (const server of servers) {
    const owned = routes.filter(route => route.serverId === server.id && approvals.has(route.operationId));
    if (owned.length === 0) throw new Error(`Local MCP browser approvals for ${server.id} require an approval-gated tool.`);
    for (const { receiver } of owned) receivers.set(receiver.nodeId, receiver);
  }
  const receiver = receivers.size === 1 ? receivers.values().next().value : undefined;
  if (!receiver) throw new Error('Local MCP browser approvals require exactly one owning gateway for the selected tools.');
  const external = servers[0]?.access?.localBrowser?.external;
  if (servers.some(server => {
    const binding = server.access?.localBrowser?.external;
    return binding?.hydraPublicUrl !== external?.hydraPublicUrl || binding?.hydraAdminUrl !== external?.hydraAdminUrl
      || binding?.kratosIssuer !== external?.kratosIssuer;
  })) throw new Error('Local MCP browser approvals require the same selected Ory binding across its protected servers.');
  return { hostNodeId: host.id, receiver, servers: servers.map(({ id, path }) => ({ id, path })), ...(external ? { external } : {}) };
}

export function compileApplicationOperationPlacementReceiver(
  graph: ApplicationGraph,
  operation: ApplicationOperationDescriptor,
  owner: string,
): ApplicationOperationPlacementReceiver {
  const gateways = graph.nodes.filter(
    (node): node is ApplicationGatewayNode =>
      node.kind === 'gateway'
      && node.materialization === 'generatedDeployment',
  );
  const queries = new Map(
    graph.nodes
      .filter((node): node is ApplicationQueryNode => node.kind === 'query')
      .map((query) => [query.id, query]),
  );
  if (
    operation.placement.runtime === 'server'
    && gatewayQueryForOperation(gateways, operation, queries)?.kubernetes
  ) {
    throw new Error(
      `${owner} cannot route Kubernetes query ${operation.id}; use a relational/projection query or add an internal Kubernetes snapshot receiver.`,
    );
  }
  const candidates = gateways.filter((gateway) =>
    gatewayReceivesOperation(gateway, operation, queries),
  );
  if (candidates.length === 0) {
    throw new Error(
      `${owner} cannot route ${operation.id} at ${operation.placement.runtime} placement ${operation.placement.nodeId}. Expose the operation through one generated app.gateway(...) boundary or add a placement receiver for that runtime.`,
    );
  }
  if (candidates.length > 1) {
    throw new Error(
      `${owner} has ambiguous receivers for ${operation.id}: ${candidates.map((candidate) => candidate.id).sort().join(', ')}.`,
    );
  }
  const receiver = candidates.at(0);
  if (!receiver?.deployment) {
    throw new Error(`${owner} has no generated placement receiver.`);
  }
  const namespace =
    applicationGraphStringValue(receiver.deployment.namespace) ?? 'default';
  const port =
    applicationGraphNumberValue(receiver.deployment.port)
    ?? receiver.deployment.port;
  if (typeof port !== 'number') {
    throw new Error(
      `Application operation receiver ${receiver.id} has a non-concrete service port.`,
    );
  }
  const serviceName = kubernetesName(
    `${graph.metadata.name}-${receiver.name}`,
  );
  const path = '/__archimancy/internal/v1/operations' as const;
  const baseUrl = `http://${serviceName}.${namespace}.svc:${port}`;
  return {
    nodeId: receiver.id,
    kind: 'generatedGateway',
    serviceName,
    namespace,
    port,
    path,
    baseUrl,
    environmentName: applicationRuntimeEndpointEnvironmentName(receiver.id),
    url: `${baseUrl}${path}`,
  };
}

function gatewayQueryForOperation(
  gateways: readonly ApplicationGatewayNode[],
  operation: ApplicationOperationDescriptor,
  queries: ReadonlyMap<string, ApplicationQueryNode>,
): ApplicationQueryNode | undefined {
  for (const gateway of gateways) {
    for (const reference of gateway.queries) {
      const query = queries.get(reference.nodeId);
      if (
        query
        && (
          query.id === operation.placement.nodeId
          || (
            operation.target?.model
            && query.modelOperation?.model.nodeId
              === operation.placement.nodeId
            && query.modelOperation.name === operation.name
          )
        )
      ) {
        return query;
      }
    }
  }
  return undefined;
}

function gatewayReceivesOperation(
  gateway: ApplicationGatewayNode,
  operation: ApplicationOperationDescriptor,
  queries: ReadonlyMap<string, ApplicationQueryNode>,
): boolean {
  if (
    operation.placement.runtime === 'command-processor'
    && gateway.commands.some(
      (command) => command.handler.nodeId === operation.placement.nodeId,
    )
  ) {
    return true;
  }
  if (
    operation.placement.runtime !== 'server'
    || operation.kind === 'http.raw'
  ) {
    return false;
  }
  if (
    gateway.queries.some(
      (query) => query.nodeId === operation.placement.nodeId,
    )
    || gateway.subscriptions.some(
      (subscription) =>
        subscription.nodeId === operation.placement.nodeId,
    )
  ) {
    return true;
  }
  if (!operation.target?.model) return false;
  return gateway.queries.some((reference) => {
    const query = queries.get(reference.nodeId);
    return query?.modelOperation?.model.nodeId === operation.placement.nodeId
      && query.modelOperation.name === operation.name;
  });
}

function kubernetesName(value: string): string {
  return kubernetesSubdomainName(value, { maxLength: null, fallback: 'app' });
}
