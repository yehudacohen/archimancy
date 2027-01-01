import { generatedSharedPostgresClient, generatedSharedPostgresImport } from '../generated-postgres-pool.js';
import { kubernetesDnsLabelName } from '../kubernetes-naming.js';
import { generatedCloseServerSource, generatedHealthProbeBranchSource, generatedHostnameTopologySpreadConstraints, generatedHttpPreStopLifecycle, generatedHttpTerminationGracePeriodSeconds, generatedListenHttpServerSource, generatedMainModuleEnteredSource, generatedPreferredHostnamePodAntiAffinity, generatedRequiredEnvSource, generatedShutdownSource, generatedWriteWebResponseSource } from '../generated-worker-prelude.js';
import { generatedLivenessWithStartupProbe } from '@archimancy/deployment-contract';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
// typecast-file-boundary: MCP plans are validated before strongly typed generated-source fragments are emitted.
import { shouldEmitLocalRuntimeArtifact } from '../pipeline/local-runtime-artifact-selection.js';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { applicationPublicPagePaths } from '@archimancy/core';
import type {
  ApplicationExposureNode,
  ApplicationGraph,
  ApplicationMcpServerNode,
  ApplicationOperationCatalog,
  ApplicationProviderNode,
  ApplicationReactiveDatabaseRuntimeContract,
} from '@archimancy/core';
import { type ApplicationFrameworkCredentialDependency, type ApplicationRuntimeEndpointDependency,
  applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import { assertKubernetesDatabaseConnection } from '../application-database-connection.js';
import { applicationIdentityEnvironment } from '../application-identity-environment.js';
import { applicationGraphStringValue } from '../application-installation-values.js';
import {
  applicationStaticAuthorityManifest,
  compileApplicationOperationCatalog,
} from '../application-operations/index.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { buildGeneratedApplicationArtifact } from '../bundling/local-artifact-build-memo.js';
import { writeGeneratedBuildInput } from '../bundling/generated-build-input.js';
import {
  buildGeneratedNodeBundleOptions,
  emittedJavaScriptOutputs,
  finalizeGeneratedWorkerArtifact,
} from '../bundling/worker-artifact-finalizer.js';
import { settleCompilerEmissions } from '../emission-settlement.js';
import { compressedGeneratedJson, generatedCompressedJsonImports } from '../generated-compressed-json.js';
import { createGeneratedJsonConstantPool } from '../generated-json-constant-pool.js';
import { generatedContainerEnvironment, secretKeyRefEnv } from '../generated-container-environment.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';
import {
  type ApplicationMcpPlacementRoute,
  compileApplicationMcpPlacementRoutes,
  compileApplicationLocalMcpBrowserRoute,
  applicationMcpPlacementAudience,
} from './planner.js';
import { generatedLightweightWorkerResources, withNodeHeapCeiling } from '../application-workload-resources.js';

const DEFAULT_MCP_IMAGE =
  'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

export interface GeneratedApplicationMcpResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly spec?: Readonly<Record<string, unknown>>;
}

export interface GeneratedApplicationMcpArtifact {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly serverId: string;
  readonly sourcePath: string;
  readonly sourceMapPath: string;
  readonly manifestPath: string;
  readonly metafilePath: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: GeneratedApplicationContainerArtifact;
  readonly resources: readonly GeneratedApplicationMcpResource[];
  readonly runtimeEndpoints: readonly ApplicationRuntimeEndpointDependency[];
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
  /** Present for Local execution, where the supervisor probes the process directly. */
  readonly localReadiness?: { readonly path: string; readonly port: number };
}

interface ApplicationMcpCompilerContract {
  readonly graph: ApplicationGraph;
  readonly server: ApplicationMcpServerNode;
  readonly catalog: ApplicationOperationCatalog;
  readonly routes: readonly ApplicationMcpPlacementRoute[];
  readonly database: ApplicationReactiveDatabaseRuntimeContract;
  readonly databaseConsumerNodeIds: readonly string[];
  readonly namespace: string;
  /**
   * Bearer admission through Hydra. Absent only when every exposed tool is an
   * anonymous public query: such a server refuses every presented credential
   * rather than ignoring it.
   */
  readonly identity?: {
    /** In-cluster Hydra addresses. Local receives them from the supervisor instead. */
    readonly hydraAdminUrl?: string;
    readonly hydraPublicUrl?: string;
    /**
     * MCP OAuth is materialized only for installation profiles whose selected
     * identity infrastructure contains Hydra. The logical MCP declaration
     * remains application-owned; unsupported profiles do not receive a
     * misleading unauthenticated transport.
     */
    readonly includeWhen?: string;
  };
  readonly localBrowser?: {
    readonly host: ApplicationRuntimeEndpointDependency;
    /** The application's public approval page base. */
    readonly approvalsPath: string;
    readonly external?: NonNullable<NonNullable<ApplicationMcpServerNode['access']>['localBrowser']>['external'];
  };
  readonly deployment: {
    readonly replicas: number;
    readonly port: number;
  };
  readonly executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws';
}

export async function emitGeneratedApplicationMcpServers(options: {
  readonly packRetainedRuntime?: boolean;
  readonly graph: ApplicationGraph;
  readonly operationCatalog?: ApplicationOperationCatalog;
  readonly outDir: string;
  readonly entrypoint: string;
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
}): Promise<readonly GeneratedApplicationMcpArtifact[]> {
  const executionTarget = options.executionTarget ?? 'kubernetes';
  const servers = options.graph.nodes.filter(
    (node): node is ApplicationMcpServerNode => node.kind === 'mcpServer'
      && shouldEmitLocalRuntimeArtifact('mcp', node.id)
      && (node.access?.withoutOAuth !== 'omit' || node.access.localBrowser && executionTarget === 'local'
        || graphHasOryHydraIdentity(options.graph, executionTarget)),
  );
  if (servers.length === 0) return [];
  const catalog =
    options.operationCatalog ?? compileApplicationOperationCatalog(options.graph);
  const routes = compileApplicationMcpPlacementRoutes(options.graph, catalog);
  const browserRoute = executionTarget === 'local'
    ? compileApplicationLocalMcpBrowserRoute(options.graph, catalog, routes) : undefined;
  await mkdir(options.outDir, { recursive: true });
  return settleCompilerEmissions(servers, (server) =>
    emitMcpServer(
      mcpCompilerContract(
        options.graph,
        server,
        catalog,
        routes.filter((route) => route.serverId === server.id),
        executionTarget,
        browserRoute?.hostNodeId,
      ),
      options.outDir,
      options.entrypoint,
      options.packRetainedRuntime,
    ));
}

function mcpCompilerContract(
  graph: ApplicationGraph,
  server: ApplicationMcpServerNode,
  catalog: ApplicationOperationCatalog,
  routes: readonly ApplicationMcpPlacementRoute[],
  executionTarget: ApplicationMcpCompilerContract['executionTarget'],
  browserHostNodeId?: string,
): ApplicationMcpCompilerContract {
  // Local binds the resource to the listener's own loopback address.
  if (executionTarget !== 'local' && (!server.resource || !server.audience)) {
    throw new Error(
      `Generated MCP server ${server.id} requires a canonical resource and audience.`,
    );
  }
  if (routes.length !== server.tools.length) {
    throw new Error(
      `Generated MCP server ${server.id} resolved ${routes.length} placement routes for ${server.tools.length} tools.`,
    );
  }
  const { database, databaseConsumerNodeIds } = mcpDatabase(graph, routes);
  const namespace =
    applicationGraphStringValue(database.secretNamespace)
    ?? applicationGraphStringValue(graph.metadata.namespace)
    ?? 'default';
  const anonymousTools = routes.filter((route) => {
    const operation = catalog.operations.find((candidate) => candidate.id === route.operationId);
    // Same predicate as the runtime's anonymous admission: a public query
    // that opted in with .public({ anonymous: true }).
    return operation?.kind === 'query'
      && operation.authority.classification === 'public'
      && operation.authority.anonymousAccess === true;
  });
  if (server.access && anonymousTools.length > 0) {
    throw new Error(`Protected MCP server ${server.id} cannot expose anonymous operations.`);
  }
  const anonymousOnly = anonymousTools.length === routes.length;
  const localBrowser = browserHostNodeId && server.access?.localBrowser ? {
    host: { nodeId: browserHostNodeId, environmentName: applicationRuntimeEndpointEnvironmentName(browserHostNodeId), requiredAt: 'invocation' as const },
    approvalsPath: applicationPublicPagePaths(graph.metadata.publicRoutes).approvals,
    ...(server.access.localBrowser.external ? { external: server.access.localBrowser.external } : {}),
  } : undefined;
  if (localBrowser && !localBrowser.external && !selectedLocalOryStack(graph)) {
    throw new Error(`Local MCP browser binding for ${server.id} requires a selected Kratos and Hydra stack or explicit external Ory endpoints.`);
  }
  const identity = localBrowser?.external ? {}
    : anonymousOnly && !graphHasOryHydraIdentity(graph, executionTarget) ? undefined
      : mcpOryIdentity(graph, executionTarget);
  return {
    graph,
    server,
    catalog,
    routes,
    database,
    databaseConsumerNodeIds,
    namespace,
    ...(identity ? { identity } : {}),
    ...(localBrowser ? { localBrowser } : {}),
    deployment: { replicas: 2, port: 8080 },
    executionTarget,
  };
}

async function emitMcpServer(
  contract: ApplicationMcpCompilerContract,
  outDir: string,
  applicationEntrypoint: string,
  packRetainedRuntime = false,
): Promise<GeneratedApplicationMcpArtifact> {
  const name = kubernetesName(
    `${contract.graph.metadata.name}-${contract.server.name}-mcp`,
  );
  const artifactDir = join(outDir, name);
  const entrypoint = join(artifactDir, 'mcp.generated.ts');
  const sourcePath = join(artifactDir, 'runtime.mjs');
  const sourceMapPath = `${sourcePath}.map`;
  const manifestPath = join(artifactDir, 'runtime.manifest.json');
  const metafilePath = join(artifactDir, 'runtime.esbuild-meta.json');
  await mkdir(artifactDir, { recursive: true });
  const metadataPlugin = handlerSourceMetadataPlugin(applicationEntrypoint, { includeMaintainedPackages: false, runtimeGraph: contract.graph });
  const result = await buildGeneratedApplicationArtifact({
    entrypoint: applicationEntrypoint, executionTarget: contract.executionTarget, target: name, metadataPlugin,
    layout: { family: 'mcp', generatedEntry: 'mcp.generated.ts', runtimeEntry: 'runtime.mjs' },
    async prepare() { await writeGeneratedBuildInput(entrypoint, generatedMcpSource(contract)); },
    options: buildGeneratedNodeBundleOptions({
      entryPoint: entrypoint,
      outfile: sourcePath,
      applicationEntrypoint,
      lineLimit: 160,
      plugins: [metadataPlugin, nativeRuntimePackagePlugin(contract.executionTarget, applicationEntrypoint, true), archimancyWorkspaceSourcePlugin()],
    }),
  });
  const runtimeEndpoints = [...new Map(contract.routes.map(({ receiver }) => [
    receiver.environmentName,
    { nodeId: receiver.nodeId, environmentName: receiver.environmentName },
  ])).values(), ...(contract.localBrowser ? [contract.localBrowser.host] : [])]
    .sort((left, right) => left.environmentName.localeCompare(right.environmentName));
  const finalized = await finalizeGeneratedWorkerArtifact({
    graphName: contract.graph.metadata.name,
    workloadName: name,
    role: 'mcp-server',
    artifactDir,
    sourcePath,
    sourceMapPath,
    entrypoint: '/app/runtime.mjs',
    baseImage: DEFAULT_MCP_IMAGE,
    metafile: result.metafile,
    manifestPath,
    metafilePath,
    moduleClosure: { root: artifactDir, modules: emittedJavaScriptOutputs(result.metafile) },
    packRetainedRuntime,
    buildResources: ({ container, digest }) => generatedMcpResources(contract, name, container.image, digest),
    buildManifest: ({ container, digest, sizeBytes, resources }) => ({
      apiVersion: 'archimancy.mcpArtifact/v1alpha1',
      kind: 'GeneratedApplicationMcpServer',
      metadata: { name },
      spec: {
        application: contract.graph.metadata.name,
        server: contract.server.id,
        protocolRevisions: contract.server.protocol.supported,
        operationCatalogRevision: contract.catalog.revision,
        routes: contract.routes,
        runtimeEndpoints,
        digest,
        sizeBytes,
        distribution: 'ociImage',
        image: container.image,
        container,
        namespace: contract.namespace,
        resources: resources.map((resource) => ({
          apiVersion: resource.apiVersion,
          kind: resource.kind,
          metadata: resource.metadata,
        })),
      },
    }),
  });
  return {
    name,
    serverId: contract.server.id,
    databaseConsumerNodeIds: contract.databaseConsumerNodeIds,
    sourcePath,
    sourceMapPath,
    manifestPath,
    metafilePath,
    digest: finalized.digest,
    sizeBytes: finalized.sizeBytes,
    container: finalized.container,
    resources: finalized.resources,
    runtimeEndpoints,
    frameworkCredentials: finalized.frameworkCredentials,
    ...(finalized.resources.length === 0
      ? { localReadiness: { path: '/ready', port: contract.deployment.port } }
      : {}),
  };
}

function generatedMcpSource(contract: ApplicationMcpCompilerContract): string {
  const jsonPool = createGeneratedJsonConstantPool();
  const emitJson = (value: unknown) => jsonPool.emit(value);
  const revision = `sha256:${createHash('sha256')
    .update(JSON.stringify(contract.server))
    .digest('hex')}`;
  const routeEntries = contract.routes.map((route) =>
    `[${JSON.stringify(route.operationId)}, ${emitJson({
      baseUrl: route.receiver.baseUrl,
      path: route.receiver.path,
      environmentName: route.receiver.environmentName,
      maximumRequestBytes: contract.server.transport.maximumRequestBytes,
      maximumResponseBytes: contract.server.transport.maximumResponseBytes,
    })}]`,
  ).join(',\n');
  const identity = contract.identity;
  const localBrowser = contract.localBrowser;
  const hydraPublicUrl = localBrowser?.external
    ? JSON.stringify(localBrowser.external.hydraPublicUrl) : "requiredEnv('ARCHIMANCY_ORY_HYDRA_PUBLIC_URL')";
  const hydraAdminUrl = localBrowser?.external
    ? JSON.stringify(localBrowser.external.hydraAdminUrl) : "requiredEnv('ARCHIMANCY_ORY_HYDRA_ADMIN_URL')";
  const browserIssuer = localBrowser?.external
    ? JSON.stringify(localBrowser.external.kratosIssuer) : "requiredEnv('ARCHIMANCY_ORY_KRATOS_ISSUER')";
  return jsonPool.finalize(`${generatedMainModuleEnteredSource}
import { createServer } from 'node:http';
${generatedCompressedJsonImports}
import postgres from 'postgres';
${generatedSharedPostgresImport}
${identity ? `import { applicationOAuthIdentityReference, createApplicationOAuthResourceAdmission } from '@archimancy/identity/server';
import { OryHydraOAuthAdapter${localBrowser ? ', oryKratosIdentityFromHydraSession' : ''} } from '@archimancy/identity-ory';` : ''}
import { ApplicationMcpServerRuntime, createApplicationMcpHttpHandler, createApplicationMcpPlacementExecutor, createApplicationMcpRateLimiter, readApplicationMcpPlacementResponse } from '@archimancy/mcp/server';
import { createPostgresApplicationMcpCallAudit, createPostgresApplicationMcpCatalogSource } from '@archimancy/mcp/postgres';
import { createApplicationOperationAuthorityRuntime } from '@archimancy/operations';
${jsonPool.declarationsPlaceholder}

${generatedRequiredEnvSource}
function runtimeEndpoint(baseUrl, environmentName, path) { let selected = process.env[environmentName] || baseUrl; while (selected.endsWith('/')) selected = selected.slice(0, -1); return selected + path; }
const sql = ${generatedSharedPostgresClient(`requiredEnv(${JSON.stringify(contract.database.connectionEnvName)})`)};
const catalog = ${compressedGeneratedJson(contract.catalog)};
const authority = createApplicationOperationAuthorityRuntime({
  schemaMode: 'verify',
  sql,
  application: ${JSON.stringify(contract.graph.metadata.name)},
  catalog,
  ${applicationStaticAuthorityManifest(contract.graph) ? `authorityManifest: ${compressedGeneratedJson(applicationStaticAuthorityManifest(contract.graph))},` : ''}
});
const catalogs = createPostgresApplicationMcpCatalogSource({ sql });
// Every tool call is recorded in the authority audit and spends the caller's budgets.
const audit = createPostgresApplicationMcpCallAudit({ sql, application: ${JSON.stringify(contract.graph.metadata.name)} });
// Prepared by the readiness loop, which retries with backoff: a database that is
// unavailable at startup leaves the server unready instead of ending the process.
let dependenciesPrepared = false;
async function prepareDependencies() {
  if (dependenciesPrepared) return;
  await authority.prepare();
  await catalogs.prepare();
  await audit.prepare();
  dependenciesPrepared = true;
}
const rateLimiter = createApplicationMcpRateLimiter(${contract.server.rateLimits ? emitJson(contract.server.rateLimits) : ''});
// Anonymous calls are budgeted per peer address of the connection (never a client-supplied header).
const peerAddresses = new WeakMap();
const placementAudience = ${emitJson(applicationMcpPlacementAudience(contract.graph, contract.server))};
${identity ? `const hydra = new OryHydraOAuthAdapter({ adminUrl: ${hydraAdminUrl}, publicUrl: ${hydraPublicUrl}, timeoutMs: 5000 });
const admitRequest = createApplicationOAuthResourceAdmission({
  provider: hydra,
  ${contract.server.access ? `maximumTokenLifetimeSeconds: ${contract.server.access.maximumTokenLifetimeSeconds},` : ''}
  ${localBrowser ? `identityFromProvider: (token) => oryKratosIdentityFromHydraSession(token, ${browserIssuer}),` : ''}
  admitPrincipal: ({ introspection, identity: linkedIdentity, context, trustedContextDigest }) => {
    ${localBrowser ? `const identity = linkedIdentity;
    const id = ${JSON.stringify(`principal:${contract.graph.metadata.name}:ory:`)} + identity.subject;
    const workload = false;` : `const subject = introspection.subject ?? introspection.clientId;
    const issuer = introspection.issuer ?? new URL(${hydraPublicUrl}).origin;
    const workload = Boolean(introspection.clientId && introspection.clientId === subject);
    const identity = applicationOAuthIdentityReference({ issuer, subject, kind: workload ? 'workload' : 'human' });
    const id = identity.id.replace(/^identity:/u, 'principal:');`}
    return authority.admitPrincipal({
      id,
      identity,
      kind: workload ? 'workload' : 'human',
      authenticationMethod: 'oauth-token-introspection',
      // Every verified OAuth 2.1 caller (human or workload) carries the built-in
      // authenticated role, matching verified session admission. Canonical-only
      // roles (such as application-operator) are still stripped by authority
      // admission unless backed by a canonical grant.
      roles: ['authenticated'],
      // The token's resource, plus the fixed audience the owning placements accept.
      audience: [...new Set([context.audience, placementAudience])],
      ...(introspection.expiresAt ? { expiresAt: new Date(introspection.expiresAt * 1000).toISOString() } : {}),
      ...(introspection.clientId ? { clientId: introspection.clientId } : {}),
    }, trustedContextDigest);
  },
});` : '// Every exposed tool is an anonymous public query; presented credentials are refused.\nconst admitRequest = undefined;'}
const routes = new Map([${routeEntries}]);
const executor = createApplicationMcpPlacementExecutor({
  authority,
  transportSecret: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
  dispatch: {
    async dispatch({ operation, arguments: input, invocation, approvalState, approved, signal }) {
      const route = routes.get(operation.id);
      if (!route) throw new Error('MCP operation has no compiled placement route.');
      const response = await fetch(runtimeEndpoint(route.baseUrl, route.environmentName, route.path), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          operationId: operation.id,
          input,
          ...(invocation.kind === 'anonymous' ? { anonymousInvocation: invocation.token } : { invocation: invocation.token }),
          ...(approvalState ? { approvalState } : {}),
        }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000),
      });
      // Approval-required and refused responses become the errors the MCP runtime lowers.
      return readApplicationMcpPlacementResponse(response, { maximumResponseBytes: route.maximumResponseBytes, ${localBrowser ? `approvalBrowserOrigin: requiredEnv(${JSON.stringify(localBrowser.host.environmentName)}), approvalsPath: ${JSON.stringify(localBrowser.approvalsPath)}, ` : ''}...(approved ? { approved } : {}) });
    },
  },
});
// Local serves its OAuth resource at the listener's own loopback address, so
// discovery and token audiences name what clients actually reach. Internal
// placement invocations keep the compiler-fixed audience either way.
const resource = ${contract.executionTarget === 'local'
  ? `'http://127.0.0.1:' + requiredEnv('ARCHIMANCY_HTTP_PORT') + ${JSON.stringify(contract.server.path)}`
  : JSON.stringify(contract.server.resource)};
// On Local the authorization server is the application's own Hydra, at its bound address.
const authorizationServers = ${contract.executionTarget === 'local' && identity
  ? `[${hydraPublicUrl}]`
  : emitJson(contract.server.authorizationServers)};
const runtime = new ApplicationMcpServerRuntime({
  application: ${JSON.stringify(contract.graph.metadata.name)},
  definition: {
    apiVersion: 'archimancy.mcpServer/v1alpha1',
    id: ${JSON.stringify(contract.server.name)},
    name: ${JSON.stringify(contract.server.name)},
    revision: ${JSON.stringify(revision)},
    endpoint: resource,
    resource,
    audience: resource,
    authorizationServers,
    scopes: ${emitJson(contract.server.scopes)},
    ${contract.server.title ? `title: ${JSON.stringify(contract.server.title)},` : ''}
    ${contract.server.description ? `description: ${JSON.stringify(contract.server.description)},` : ''}
  },
  catalog: catalogs.catalog,
  executor,
  placementAudience,
  rateLimiter,
  audit,
  ${contract.server.access ? `requireAudit: true,
  visibility: {
    visible: ({ principal }) => ${emitJson(contract.server.access.roles)}.every((role) => principal.roles?.includes(role)),
  },` : ''}
});
const handle = createApplicationMcpHttpHandler({
  runtime,
  path: ${JSON.stringify(contract.server.path)},
  ...(admitRequest ? { admitRequest } : {}),
  anonymousNetwork: (request) => peerAddresses.get(request),
  maximumRequestBytes: ${contract.server.transport.maximumRequestBytes},
  maximumResponseBytes: ${contract.server.transport.maximumResponseBytes},
});
let ready = false;
let stopping = false;
let lastError;
const server = createServer(async (incoming, outgoing) => {
  try {
    ${generatedHealthProbeBranchSource({
      livePath: '/live',
      readyPath: '/ready',
      readyExpression: 'ready && !stopping',
      bodyExpression: '{ ready, stopping, lastError }',
    })}
    if (!dependenciesPrepared) {
      outgoing.writeHead(503, { 'content-type': 'application/json', 'retry-after': '5' });
      outgoing.end(JSON.stringify({ error: 'not_ready' }));
      return;
    }
    if (stopping) outgoing.setHeader('connection', 'close');
    const request = await webRequest(incoming);
    if (incoming.socket.remoteAddress) peerAddresses.set(request, incoming.socket.remoteAddress);
    await writeResponse(outgoing, await handle(request));
  } catch (error) {
    console.error(error);
    if (!outgoing.headersSent) outgoing.writeHead(500, { 'content-type': 'application/json' });
    outgoing.end(JSON.stringify({ error: 'internal_error' }));
  }
});
${generatedListenHttpServerSource({
  portExpression: `Number(process.env.ARCHIMANCY_HTTP_PORT ?? ${JSON.stringify(String(contract.deployment.port))})`,
  hostExpression: "process.env.HOST ?? '0.0.0.0'",
})}
let monitor;
let monitorStopping = false;
let failureDelayMs = 1_000;
async function checkReady() {
  try {
    await prepareDependencies();
    await sql.unsafe('SELECT 1 AS archimancy_ready');
    await runtime.definition();
    ready = true;
    lastError = undefined;
    failureDelayMs = 1_000;
    if (!monitorStopping) {
      monitor = setTimeout(checkReady, 5_000);
      monitor.unref();
    }
  } catch (error) {
    ready = false;
    lastError = error instanceof Error ? error.message : 'MCP dependency unavailable.';
    if (!monitorStopping) {
      monitor = setTimeout(checkReady, failureDelayMs);
      monitor.unref();
      failureDelayMs = Math.min(60_000, failureDelayMs * 2);
    }
  }
}
void checkReady();
async function webRequest(request) { const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : request; return new Request('http://' + (request.headers.host ?? 'localhost') + (request.url ?? '/'), { method: request.method, headers: request.headers, ...(body ? { body, duplex: 'half' } : {}) }); }
${generatedWriteWebResponseSource({ functionName: 'writeResponse', mode: 'async-iterable' })}
${generatedShutdownSource(`monitorStopping = true; if (monitor) clearTimeout(monitor); ${generatedCloseServerSource('server', { closeIdleConnections: true, forceTimeoutMs: 20_000 })} await sql.end({ timeout: 5 });`)}
`);
}

function generatedMcpResources(
  contract: ApplicationMcpCompilerContract,
  name: string,
  image: string,
  digest: string,
): readonly GeneratedApplicationMcpResource[] {
  // A provider-backed connection on Local is supervisor material: the process
  // runs natively and receives its connection from the selected provider.
  if (contract.database.connectionKind === 'provider' && contract.executionTarget === 'local') {
    return [];
  }
  assertKubernetesDatabaseConnection(contract.database, 'Kubernetes MCP server');
  const inclusionAnnotations = contract.identity?.includeWhen
    ? { 'archimancy.com/include-when': contract.identity.includeWhen }
    : {};
  const labels = {
    'app.kubernetes.io/name': name,
    'app.kubernetes.io/component': 'mcp-server',
    'app.kubernetes.io/managed-by': 'archimancy',
    'archimancy.com/graph': contract.graph.metadata.name,
  };
  const metadata = {
    name,
    namespace: contract.namespace,
    labels,
    ...(Object.keys(inclusionAnnotations).length > 0
      ? { annotations: inclusionAnnotations }
      : {}),
  };
  const mcpResources = generatedLightweightWorkerResources();
  const env = generatedContainerEnvironment(`Generated MCP server ${name}`, [
    ['its runtime', [
      { name: 'NODE_ENV', value: 'production' },
      { name: 'ARCHIMANCY_HTTP_PORT', value: String(contract.deployment.port) },
      secretKeyRefEnv(contract.database.connectionEnvName, contract.database.secretName, contract.database.secretKey),
      secretKeyRefEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET', `${kubernetesName(contract.graph.metadata.name)}-internal-operation`, 'key'),
      ...(contract.identity?.hydraAdminUrl && contract.identity.hydraPublicUrl
        ? [
          { name: 'ARCHIMANCY_ORY_HYDRA_ADMIN_URL', value: contract.identity.hydraAdminUrl },
          { name: 'ARCHIMANCY_ORY_HYDRA_PUBLIC_URL', value: contract.identity.hydraPublicUrl },
        ]
        : []),
    ]],
  ]);
  const resources: GeneratedApplicationMcpResource[] = [
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        ...metadata,
        annotations: {
          ...inclusionAnnotations,
          'archimancy.com/source-digest': digest,
        },
      },
      spec: {
        replicas: contract.deployment.replicas,
        strategy: {
          type: 'RollingUpdate',
          rollingUpdate: { maxUnavailable: 0, maxSurge: 1 },
        },
        selector: { matchLabels: labels },
        template: {
          metadata: { labels, annotations: { 'archimancy.com/source-digest': digest } },
          spec: {
            automountServiceAccountToken: false,
            terminationGracePeriodSeconds: generatedHttpTerminationGracePeriodSeconds,
            topologySpreadConstraints: generatedHostnameTopologySpreadConstraints(labels),
            affinity: generatedPreferredHostnamePodAntiAffinity(labels),
            securityContext: { seccompProfile: { type: 'RuntimeDefault' } },
            containers: [{
              name: 'mcp',
              image,
              imagePullPolicy: 'IfNotPresent',
              env: withNodeHeapCeiling(env, mcpResources),
              ports: [{ name: 'http', containerPort: contract.deployment.port }],
              lifecycle: generatedHttpPreStopLifecycle,
              readinessProbe: { httpGet: { path: '/ready', port: 'http' }, periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 6 },
              ...generatedLivenessWithStartupProbe({ httpGet: { path: '/live', port: 'http' }, periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 6 }),
              resources: mcpResources,
              securityContext: {
                allowPrivilegeEscalation: false,
                readOnlyRootFilesystem: true,
                runAsNonRoot: true,
                capabilities: { drop: ['ALL'] },
              },
            }],
          },
        },
      },
    },
    {
      apiVersion: 'v1',
      kind: 'Service',
      metadata,
      spec: {
        selector: labels,
        trafficDistribution: 'PreferClose',
        ports: [{ name: 'http', port: contract.deployment.port, targetPort: 'http' }],
      },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata,
      spec: {
        podSelector: { matchLabels: labels },
        policyTypes: ['Ingress'],
        ingress: [{ ports: [{ protocol: 'TCP', port: contract.deployment.port }] }],
      },
    },
    ...(typeof contract.deployment.replicas === 'number' && contract.deployment.replicas <= 1
      ? []
      : [{
          apiVersion: 'policy/v1',
          kind: 'PodDisruptionBudget',
          metadata,
          spec: { maxUnavailable: 1, selector: { matchLabels: labels } },
        }]),
  ];
  const route = mcpGatewayHttpRoute(contract, name, labels);
  if (route) resources.push(route);
  return resources;
}

function mcpGatewayHttpRoute(
  contract: ApplicationMcpCompilerContract,
  serviceName: string,
  labels: Readonly<Record<string, string>>,
): GeneratedApplicationMcpResource | undefined {
  if (contract.executionTarget === 'local') return undefined;
  const exposures = contract.graph.nodes.filter(
    (node): node is ApplicationExposureNode =>
      node.kind === 'exposure'
      && node.transport.kind === 'gateway'
      && node.enabled !== false
      && node.hostnames.length > 0,
  );
  if (exposures.length === 0) return undefined;
  const resourceUrl = concreteUrl(contract.server.resource);
  const exposure = (resourceUrl
    ? exposures.find((candidate) => candidate.hostnames.includes(resourceUrl.hostname))
    : undefined) ?? exposures[0];
  if (!exposure || exposure.transport.kind !== 'gateway') return undefined;

  const endpointPath = normalizeHttpPath(contract.server.path);
  const serverCardPath = `${endpointPath === '/' ? '' : endpointPath}/server-card`;
  const protectedResourcePaths = new Set<string>([
    `/.well-known/oauth-protected-resource${endpointPath}`,
  ]);
  if (resourceUrl && resourceUrl.pathname) {
    protectedResourcePaths.add(
      `/.well-known/oauth-protected-resource${normalizeHttpPath(resourceUrl.pathname)}`,
    );
  }
  const routePaths = [endpointPath, serverCardPath, ...protectedResourcePaths];
  const scheme = exposure.publicUrl.startsWith('http://') ? 'http' : 'https';
  const forwardedHost = exposure.hostnames.length === 1 ? exposure.hostnames[0] : undefined;
  const includeWhen = combineIncludeWhen(
    contract.identity?.includeWhen,
    typeof exposure.enabled === 'string' ? exposure.enabled : undefined,
  );
  return {
    apiVersion: 'gateway.networking.k8s.io/v1',
    kind: 'HTTPRoute',
    metadata: {
      name: kubernetesName(`${serviceName}-route`),
      namespace: contract.namespace,
      labels,
      ...(includeWhen ? { annotations: { 'archimancy.com/include-when': includeWhen } } : {}),
    },
    spec: {
      parentRefs: [{
        name: exposure.transport.gateway.name,
        namespace: exposure.transport.gateway.namespace,
        sectionName: exposure.transport.listener,
      }],
      hostnames: [...exposure.hostnames],
      rules: [{
        matches: routePaths.map((value) => ({ path: { type: 'Exact', value } })),
        filters: [{
          type: 'RequestHeaderModifier',
          requestHeaderModifier: {
            set: [
              ...(forwardedHost ? [{ name: 'x-forwarded-host', value: forwardedHost }] : []),
              { name: 'x-forwarded-proto', value: scheme },
            ],
          },
        }],
        backendRefs: [{ name: serviceName, port: contract.deployment.port }],
      }],
    },
  };
}

function concreteUrl(value: string | undefined): URL | undefined {
  if (!value || value.includes('${')) return undefined;
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function normalizeHttpPath(value: string): string {
  const withLeadingSlash = value.startsWith('/') ? value : `/${value}`;
  return withLeadingSlash.length > 1 && withLeadingSlash.endsWith('/')
    ? withLeadingSlash.slice(0, -1)
    : withLeadingSlash;
}

function combineIncludeWhen(
  left: string | undefined,
  right: string | undefined,
): string | undefined {
  if (!left) return right;
  if (!right) return left;
  if (left === right) return left;
  const unwrap = (expression: string): string =>
    expression.startsWith('${') && expression.endsWith('}')
      ? expression.slice(2, -1).trim()
      : expression.trim();
  return `\${(${unwrap(left)}) && (${unwrap(right)})}`;
}

function mcpDatabase(
  graph: ApplicationGraph,
  routes: readonly ApplicationMcpPlacementRoute[],
): { readonly database: ApplicationReactiveDatabaseRuntimeContract; readonly databaseConsumerNodeIds: readonly string[] } {
  const consumers = new Set<string>();
  const values: ApplicationReactiveDatabaseRuntimeContract[] = [];
  for (const route of routes) {
    const placement = graph.nodes.find(
      (node) => node.id === route.placement.nodeId,
    );
    if (placement?.kind === 'commandHandler') {
      const model = graph.nodes.find(
        (node) => node.kind === 'model' && node.id === placement.model.nodeId,
      );
      if (model?.kind === 'model' && model.runtime) { values.push(model.runtime); consumers.add(model.id); }
      continue;
    }
    if (placement?.kind === 'query' && placement.database) {
      values.push(placement.database);
      consumers.add(placement.id);
      continue;
    }
    if (route.placement.runtime === 'server') {
      const modelQuery = graph.nodes.find(
        (node) =>
          node.kind === 'query'
          && node.modelOperation?.model.nodeId === route.placement.nodeId,
      );
      if (modelQuery?.kind === 'query' && modelQuery.database) {
        values.push(modelQuery.database);
        consumers.add(modelQuery.id);
      }
    }
  }
  const byConnection = new Map(
    values.map((value) => [value.connectionEnvName, value]),
  );
  if (byConnection.size !== 1) {
    throw new Error(
      `Generated MCP state and authority require exactly one transactional PostgreSQL database; resolved ${byConnection.size}.`,
    );
  }
  const database = byConnection.values().next().value;
  if (!database) {
    throw new Error(
      'Generated MCP state and authority require one transactional PostgreSQL database.',
    );
  }
  return { database, databaseConsumerNodeIds: [...consumers].sort() };
}

function graphHasOryHydraIdentity(
  graph: ApplicationGraph,
  executionTarget: ApplicationMcpCompilerContract['executionTarget'],
): boolean {
  try {
    mcpOryIdentity(graph, executionTarget);
    return true;
  } catch {
    return false;
  }
}

function selectedLocalOryStack(graph: ApplicationGraph): boolean {
  return graph.nodes.some(node => {
    if (node.kind !== 'provider' || node.interface !== 'IdentityProvider' || node.config?.qualification) return false;
    const infrastructure = objectValue(node.config?.identityInfrastructure ?? node.config?.infrastructure);
    return infrastructure.kind === 'ory' && infrastructure.stack === 'identity'
      && Object.hasOwn(objectValue(infrastructure.spec), 'hydra');
  });
}

function mcpOryIdentity(
  graph: ApplicationGraph,
  executionTarget: ApplicationMcpCompilerContract['executionTarget'],
): NonNullable<ApplicationMcpCompilerContract['identity']> {
  const candidates = graph.nodes.filter(
    (node): node is ApplicationProviderNode =>
      node.kind === 'provider'
      && node.interface === 'IdentityProvider'
      && !node.config?.qualification,
  );
  if (candidates.length !== 1) {
    throw new Error(
      `Generated MCP OAuth admission requires exactly one unqualified IdentityProvider; resolved ${candidates.length}.`,
    );
  }
  const provider = candidates[0];
  const runtimeEnvironment = objectValue(provider?.config?.runtimeEnvironment);
  if (Object.hasOwn(runtimeEnvironment, 'ARCHIMANCY_ORY_HYDRA_ADMIN_URL') || Object.hasOwn(runtimeEnvironment, 'ARCHIMANCY_ORY_HYDRA_PUBLIC_URL')) {
    const environment = applicationIdentityEnvironment(graph);
    const hydraAdminUrl = environment.find(({ name }) => name === 'ARCHIMANCY_ORY_HYDRA_ADMIN_URL')?.value;
    const hydraPublicUrl = environment.find(({ name }) => name === 'ARCHIMANCY_ORY_HYDRA_PUBLIC_URL')?.value;
    if (!hydraAdminUrl || !hydraPublicUrl) throw new Error('Generated MCP OAuth admission requires both selected Hydra endpoints.');
    return { hydraAdminUrl, hydraPublicUrl };
  }
  const infrastructure = objectValue(provider?.config?.identityInfrastructure ?? provider?.config?.infrastructure);
  // Local owns an identity stack's Hydra natively and projects its addresses
  // into the MCP process.
  if (executionTarget === 'local' && selectedLocalOryStack(graph)) {
    return {};
  }
  if (infrastructure.kind === 'application-provider-selection') {
    return mcpProfiledOryIdentity(infrastructure);
  }
  return mcpConcreteOryIdentity(infrastructure);
}

function mcpConcreteOryIdentity(
  infrastructure: Readonly<Record<string, unknown>>,
): {
  readonly hydraAdminUrl: string;
  readonly hydraPublicUrl: string;
} {
  const spec = objectValue(infrastructure.spec);
  if (infrastructure.kind !== 'ory' || infrastructure.stack !== 'platform') {
    throw new Error(
      'Generated MCP OAuth admission requires an Ory platform IdentityProvider with Hydra.',
    );
  }
  const name = applicationGraphStringValue(spec.name);
  const namespace = applicationGraphStringValue(spec.namespace);
  if (!name || !namespace) {
    throw new Error(
      'Generated MCP Ory admission requires portable identity name and namespace values.',
    );
  }
  return {
    hydraAdminUrl: `http://${name}-hydra-admin.${namespace}.svc:4445`,
    hydraPublicUrl: `http://${name}-hydra-public.${namespace}.svc:4444`,
  };
}

function mcpProfiledOryIdentity(
  selection: Readonly<Record<string, unknown>>,
): {
  readonly hydraAdminUrl: string;
  readonly hydraPublicUrl: string;
  readonly includeWhen?: string;
} {
  const selector = typeof selection.selector === 'string'
    ? selection.selector
    : undefined;
  const match = selector
    ? /^schema\.spec\.([A-Za-z_][A-Za-z0-9_.]*)$/u.exec(selector)
    : undefined;
  if (!selector || !match?.[1]) {
    throw new Error(
      'Generated MCP OAuth admission requires a direct installation profile selector.',
    );
  }
  const cases = objectValue(selection.cases);
  const supported = Object.entries(cases).flatMap(([variant, value]) => {
    const infrastructure = objectValue(value);
    if (
      infrastructure.kind !== 'ory'
      || infrastructure.stack !== 'platform'
    ) {
      return [];
    }
    return [{
      variant,
      identity: mcpConcreteOryIdentity(infrastructure),
    }];
  });
  const fallbackInfrastructure = objectValue(selection.default);
  const fallback =
    fallbackInfrastructure.kind === 'ory'
    && fallbackInfrastructure.stack === 'platform'
      ? mcpConcreteOryIdentity(fallbackInfrastructure)
      : undefined;
  const first = supported[0]?.identity ?? fallback;
  if (!first) {
    throw new Error(
      'Generated MCP OAuth admission requires at least one installation profile backed by an Ory platform IdentityProvider with Hydra.',
    );
  }
  const selectedValue = (
    property: 'hydraAdminUrl' | 'hydraPublicUrl',
  ): string => {
    if (supported.length === 1 && !fallback) {
      return first[property];
    }
    const fallbackValue = fallback?.[property] ?? first[property];
    const expression = supported.reduceRight(
      (otherwise, entry) =>
        `${selector} == ${JSON.stringify(entry.variant)} ? ${JSON.stringify(entry.identity[property])} : (${otherwise})`,
      JSON.stringify(fallbackValue),
    );
    return `\${${expression}}`;
  };
  const allCasesSupported =
    Object.keys(cases).length > 0
    && supported.length === Object.keys(cases).length
    && Boolean(fallback);
  const includeWhen = allCasesSupported
    ? undefined
    : supported.length === 0
      ? undefined
      : `\${${supported
          .map((entry) => `${selector} == ${JSON.stringify(entry.variant)}`)
          .join(' || ')}}`;
  return {
    hydraAdminUrl: selectedValue('hydraAdminUrl'),
    hydraPublicUrl: selectedValue('hydraPublicUrl'),
    ...(includeWhen ? { includeWhen } : {}),
  };
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}

function kubernetesName(value: string): string {
  return kubernetesDnsLabelName(value, { emptyMessage: raw => `Application MCP name ${JSON.stringify(raw)} is empty.` });
}
