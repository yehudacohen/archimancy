import type { ApplicationGatewayNode, ApplicationGraph, ApplicationProviderNode, ApplicationQueryNode, ApplicationServerNode } from '@archimancy/core';

/**
 * How a route admits a caller. Queries and commands declare their admission in
 * the graph; this names it so a caller knows what to send.
 * - `anonymous-query`: a query with anonymous access; no principal.
 * - `authenticated-query` / `authenticated-command`: the selected identity provider must admit the request.
 * - `anonymous-command`: a route with a declared public invocation.
 * - `webhook`: the route's own webhook authentication verifies the raw request.
 * - `internal`: served by its workload inside the application, never through the application host.
 * - `application-defined`: a raw server route; its handler decides.
 */
export type LocalRouteAdmission = 'anonymous-query' | 'authenticated-query' | 'authenticated-command' | 'anonymous-command'
  | 'webhook' | 'internal' | 'application-defined';

export interface LocalRouteParameter {
  readonly in: 'path' | 'query' | 'header' | 'body';
  readonly name: string;
  /** `json`: the value is JSON (a GET query alias takes its input as `?input=<JSON>`). */
  readonly encoding?: 'json';
  /** The caller may leave it out: an absent GET query input is read as `{}` and the query's input schema accepts that. */
  readonly optional?: true;
}

export interface LocalRoute {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  /** Where a caller sends the request: the application host when one fronts the route, else the serving workload. */
  readonly origin?: string;
  readonly host?: string;
  readonly port?: number;
  readonly parameters: readonly LocalRouteParameter[];
  readonly admission: LocalRouteAdmission;
  /** The graph node the route belongs to (a server or a query). */
  readonly node: string;
}

export interface LocalRouteMap {
  readonly apiVersion: 'archimancy.localRouteMap/v1alpha1';
  readonly application: string;
  readonly profile: string;
  /** The application host's origin, when the application selects one. */
  readonly origin?: string;
  readonly routes: readonly LocalRoute[];
  /** Every Ready workload's own listener. Direct calls are internal: they are for framework callers. */
  readonly workloads: readonly { readonly node: string; readonly role: string; readonly origin: string }[];
}

/** A Local process identity is `runtime:<role>:<semantic node id>` (see `applicationRuntimeArtifactId`). */
function processWorkload(nodeId: string): { readonly role: string; readonly node: string } | undefined {
  const match = /^runtime:([a-z-]+):(.+)$/u.exec(nodeId);
  return match?.[1] && match[2] ? { role: match[1], node: match[2] } : undefined;
}

function located(origin: string | undefined): Pick<LocalRoute, 'origin' | 'host' | 'port'> {
  if (!origin) return {};
  const url = new URL(origin);
  return { origin, host: url.hostname, port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)) };
}

/**
 * The `?input=` parameter of a GET query alias. An absent input is read as
 * `{}`, so an object schema with no required property makes it optional, and
 * one with no properties at all means the query takes no input.
 */
function getInputParameter(schema: unknown): LocalRouteParameter | undefined {
  const parameter = { in: 'query', name: 'input', encoding: 'json' } as const;
  if (!schema || typeof schema !== 'object' || Reflect.get(schema, 'type') !== 'object') return parameter;
  const required: unknown = Reflect.get(schema, 'required');
  if (Array.isArray(required) ? required.length > 0 : required !== undefined) return parameter;
  const properties: unknown = Reflect.get(schema, 'properties');
  const additional: unknown = Reflect.get(schema, 'additionalProperties');
  const open = (additional !== undefined && additional !== false) || Reflect.has(schema, 'patternProperties');
  return properties && typeof properties === 'object' && Object.keys(properties).length > 0 || open ? { ...parameter, optional: true } : undefined;
}

const pathParameters = (path: string): LocalRouteParameter[] =>
  path.split('/').filter(segment => segment.startsWith(':') && segment.length > 1).map(segment => ({ in: 'path', name: segment.slice(1) }));

/**
 * The route map of a Ready Local application: every published HTTP route with
 * the origin to call, its method and path, required parameters and admission
 * mode, from the compiled graph and the Ready workload endpoints.
 */
export function localApplicationRouteMap(input: {
  readonly graph: ApplicationGraph;
  readonly profile: string;
  readonly endpoints: readonly { readonly nodeId: string; readonly origin: string }[];
}): LocalRouteMap {
  const { graph } = input;
  const workloads = input.endpoints.flatMap(endpoint => {
    const workload = processWorkload(endpoint.nodeId);
    return workload ? [{ ...workload, origin: endpoint.origin }] : [];
  });
  const originOf = (node: string) => workloads.find(workload => workload.node === node)?.origin;
  const applicationHost = graph.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider' && node.interface === 'ApplicationHost');
  const front = applicationHost ? originOf(applicationHost.id) : undefined;
  const publicGateway = graph.nodes.find((node): node is ApplicationGatewayNode => node.kind === 'gateway' && node.visibility === 'public');
  const routes: LocalRoute[] = [];
  for (const node of graph.nodes) {
    if (node.kind === 'server') {
      const server: ApplicationServerNode = node;
      for (const route of server.routes) {
        const native = route.functionNative;
        const admission: LocalRouteAdmission = !native ? 'application-defined'
          : native.internal ? 'internal'
            : native.webhookAuthentication ? 'webhook'
              : native.publicInvocation ? 'anonymous-command'
                : route.method === 'GET' ? 'authenticated-query' : 'authenticated-command';
        const parameters: LocalRouteParameter[] = [...pathParameters(route.path)];
        if (native && route.method !== 'GET') {
          if (native.idempotency.source === 'http-idempotency-key') parameters.push({ in: 'header', name: 'idempotency-key' });
          parameters.push({ in: 'body', name: 'input', encoding: 'json' });
        }
        routes.push({ name: route.id, method: route.method, path: route.path,
          ...located(admission === 'internal' ? originOf(server.id) : front ?? originOf(server.id)),
          parameters, admission, node: server.id });
      }
    }
    if (node.kind === 'query') {
      const query: ApplicationQueryNode = node;
      for (const read of query.httpReads ?? []) {
        const method = read.method ?? 'GET';
        const input = method === 'GET' ? getInputParameter(query.input?.jsonSchema) : { in: 'body', name: 'input', encoding: 'json' } as const;
        const inputParameters: LocalRouteParameter[] = input ? [input] : [];
        routes.push({ name: read.name, method, path: read.path,
          ...located(front ?? (publicGateway ? originOf(publicGateway.id) : undefined) ?? originOf(`server.${read.server}`)),
          parameters: [...pathParameters(read.path), ...inputParameters],
          admission: query.authority?.anonymousAccess ? 'anonymous-query' : 'authenticated-query', node: query.id });
      }
    }
  }
  routes.sort((left, right) => left.path.localeCompare(right.path) || left.method.localeCompare(right.method));
  return Object.freeze({ apiVersion: 'archimancy.localRouteMap/v1alpha1', application: graph.metadata.name, profile: input.profile,
    ...(front ? { origin: front } : {}), routes, workloads });
}

const describeParameter = (parameter: LocalRouteParameter): string => parameter.in === 'query' ? `?${parameter.name}=`
  : parameter.in === 'header' ? `${parameter.name} header` : parameter.in === 'path' ? `:${parameter.name}` : 'JSON body';

/** One line per route, for the Ready output. */
export function formatLocalRouteMap(map: LocalRouteMap): string[] {
  return map.routes.map(route => {
    const required = route.parameters.filter(parameter => !parameter.optional).map(describeParameter);
    const optional = route.parameters.filter(parameter => parameter.optional).map(describeParameter);
    return `  ${route.method.padEnd(6)} ${route.origin ?? '(no listener)'}${route.path}  ${route.admission}${
      required.length ? `  needs ${required.join(', ')}` : ''}${optional.length ? `  optional ${optional.join(', ')}` : ''}`;
  });
}

/**
 * The Ready line: the URL a caller uses (the application host, else the one
 * origin its public routes share). Workload listeners are internal; the route
 * map file lists them.
 */
export function localApplicationReadyLine(map: LocalRouteMap): string {
  const routeOrigins = [...new Set(map.routes.filter(route => route.admission !== 'internal' && route.origin).map(route => route.origin))];
  const url = map.origin ?? (routeOrigins.length === 1 ? routeOrigins[0] : undefined);
  if (url) return `Local application ready at ${url}`;
  if (routeOrigins.length) return `Local application ready. Its routes are served at ${routeOrigins.join(', ')}`;
  return `Local application ready. Its workloads listen at ${map.workloads.map(workload => `${workload.origin} (${workload.node})`).join(', ') || 'no address'}`;
}

/**
 * One line naming what the application declares but the Local runtime does not run: Kubernetes resources
 * declared with infra(...) and the reconcile loop of managed models, which run under a cluster OperatorRuntime.
 */
export function localDevelopmentUnrunNotice(graph: ApplicationGraph): string | undefined {
  const resources = graph.nodes.filter(node => node.kind === 'typeKroResource').map(node => node.name).sort();
  const managed = graph.nodes.filter(node => node.kind === 'model' && node.managed).map(node => node.name).sort();
  const parts = [
    ...(resources.length ? [`infra(...) resources ${resources.join(', ')}`] : []),
    ...(managed.length ? [`reconcile and finalize handlers of managed models ${managed.join(', ')}`] : []),
  ];
  return parts.length ? `Not run by archimancy dev (cluster runtimes only): ${parts.join('; ')}.` : undefined;
}
