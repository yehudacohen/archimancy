// typecast-file-boundary: Test fixtures intentionally inspect generated manifests after asserting their structural shape.
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  ApplicationGraph,
  ApplicationOperationCatalog,
} from '@archimancy/core';
import {
  applicationOAuthIdentityReference,
  type ApplicationOAuthResourceAdmissionError,
  createApplicationOAuthResourceAdmission,
} from '@archimancy/identity/server';
import {
  ApplicationAuthorityService,
  InMemoryApplicationAuthorityRepository,
} from '@archimancy/operations';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationMcpServers } from '../src/application-mcp/emitter.js';
import { compileApplicationMcpPlacementRoutes } from '../src/application-mcp/index.js';
import { compileApplicationLocalMcpBrowserRoute } from '../src/application-mcp/planner.js';

const operationId = 'archimancy://models/Post/operations/create' as const;
const compilerTestEntrypoint = new URL('./application-mcp.vertical.test.ts', import.meta.url).pathname;
const rateLimits = {
  anonymous: { limit: 10, windowSeconds: 60 },
  principal: { limit: 20, windowSeconds: 120 },
  client: { limit: 40, windowSeconds: 60 },
};

function fixture(options: {
  readonly secondGateway?: boolean;
  readonly exposeCommand?: boolean;
} = {}): {
  readonly graph: ApplicationGraph;
  readonly catalog: ApplicationOperationCatalog;
} {
  const gateway = (id: string, name: string) => ({
    id,
    kind: 'gateway' as const,
    name,
    stability: 'stable' as const,
    visibility: 'public' as const,
    queries: [],
    commands: options.exposeCommand === false
      ? []
      : [{
          command: { nodeId: 'command.posts.create.v1' },
          handler: { nodeId: 'commandHandler.post-create' },
        }],
    subscriptions: [],
    transport: 'http-sse' as const,
    authentication: 'external-provider' as const,
    trustedContextAdmission: 'server-validated' as const,
    browserCredentials: 'forbidden' as const,
    subscriptionLimits: { perPrincipal: 20, total: 1_000 },
    routes: {
      snapshots: '/queries/:query/snapshot',
      subscriptions: '/queries/:query/subscribe',
      streamReplay: '/streams/:subscription/replay',
      streamSubscriptions: '/streams/:subscription/subscribe',
      commandSubmission: '/commands/:command/submit',
      commandProgress: '/commands/:command/progress',
    },
    resume: 'resumableInvalidation' as const,
    materialization: 'generatedDeployment' as const,
    deployment: {
      namespace: 'chirp-system',
      image: 'example.invalid/chirp@sha256:deadbeef',
      replicas: 2,
      port: 8080,
    },
  });
  const graph: ApplicationGraph = {
    apiVersion: 'archimancy.appGraph/v1alpha1',
    kind: 'ApplicationGraph',
    metadata: { name: 'chirp', namespace: 'chirp-system' },
    nodes: [
      {
        id: 'provider.identity-provider',
        kind: 'provider',
        name: 'IdentityProvider',
        stability: 'stable',
        interface: 'IdentityProvider',
        implementation: 'identity-provider',
        config: {
          identityInfrastructure: {
            kind: 'ory',
            stack: 'platform',
            provision: true,
            spec: { name: 'chirp-identity', namespace: 'chirp-system' },
            deletionPolicy: 'retain',
          },
        },
      },
      {
        id: 'model.post',
        kind: 'model',
        name: 'Post',
        stability: 'stable',
        entity: { name: 'Post' },
        database: {
          interface: 'TransactionalDatabase',
          nodeId: 'provider.transactional-database',
        },
        schema: {
          identity: ['id'],
          constraints: [],
          indexes: [],
          migrations: {
            strategy: 'generatedJob',
            compatibility: 'requiresExplicitMigration',
          },
          transactions: 'required',
        },
        materialization: {
          mode: 'providerBacked',
          provider: {
            interface: 'TransactionalDatabase',
            nodeId: 'provider.transactional-database',
          },
          backingResources: [],
          connection: {},
          runtimeBoundary: {
            serializedCallbacks: 'generatedRuntimeClient',
            scriptExecution: 'scriptRuntimeClient',
          },
          reconciliation: {
            ownership: 'application',
            schemaDrift: 'failClosed',
            deletionPolicy: 'retain',
          },
        },
        runtime: {
          name: 'Post',
          tableName: 'posts',
          provider: 'postgres',
          database: 'application',
          clusterName: 'chirp-db',
          secretName: 'chirp-db-app',
          secretKey: 'uri',
          secretNamespace: 'chirp-system',
          connectionEnvName: 'ARCHIMANCY_DATABASE_APPLICATION_URL',
          constraints: [],
          indexes: [],
          retention: { mode: 'retain' },
        },
      },
      {
        id: 'commandHandler.post-create',
        kind: 'commandHandler',
        name: 'Post-posts.create.v1',
        stability: 'stable',
        model: { nodeId: 'model.post' },
        command: { nodeId: 'command.posts.create.v1' },
        key: { kind: 'field', source: 'input.id' },
        ordering: 'serial',
        missing: 'reject',
        transaction: { models: [{ nodeId: 'model.post' }], history: [], outbox: [] },
        retry: {
          mode: 'boundedExponentialBackoff',
          maxAttempts: 3,
          initialDelayMs: 100,
          maxDelayMs: 1_000,
        },
        retention: {
          replayWindowSeconds: 3_600,
          auditWindowSeconds: 7_200,
          publishedOutboxWindowSeconds: 3_600,
          cleanupIntervalSeconds: 60,
          cleanupBatchSize: 100,
        },
        effectBoundary: 'transactionSafeOnly',
        effectEnforcement: {
          sourceAnalysis: 'closedStructuralAllowlist',
          runtimeMembrane: 'asyncContextAmbientIo',
          externalEffects: 'outboxOrTaskOnly',
        },
        handlerSource: 'async () => ({ created: true })',
        projectionReadiness: {
          submissionAcknowledgement: 'transportOnly',
          durableResultAuthority: 'postgresCommandResults',
          duplicateRecovery: 'idempotentRedelivery',
          correlation: 'commandCorrelationCausation',
          resultRevisionAuthority: 'postgresCommandResults',
          stateRevisionAuthority: 'modelRevision',
          reconciliationLink: 'modelRevisionWhenPresent',
        },
      },
      gateway('gateway.social', 'social'),
      ...(options.secondGateway
        ? [gateway('gateway.other', 'other')]
        : []),
      {
        id: 'mcpServer.public',
        kind: 'mcpServer',
        name: 'public',
        stability: 'stable',
        protocol: {
          preferred: '2026-07-28',
          supported: ['2026-07-28', '2025-11-25'],
          sdk: '@modelcontextprotocol/client@2.4.0',
          extensions: [
            'io.modelcontextprotocol/oauth-client-credentials/v1',
          ],
        },
        path: '/mcp/public',
        resource: 'https://chirp.example.test/mcp',
        audience: 'https://chirp.example.test/mcp',
        authorizationServers: ['https://identity.example.test'],
        scopes: ['operations:invoke'],
        rateLimits,
        tools: [{
          publicName: 'create-post',
          operationId,
          schemaRevision: 'operation',
        }],
        catalogBinding: { mode: 'stateless-served-revisions', authorization: 'revalidate-every-call', ambiguousNames: 'rediscover' },
        transport: {
          kind: 'streamable-http',
          protectedResourceMetadata: true,
          tokenPassthrough: 'forbidden',
          maximumRequestBytes: 1_048_576,
          maximumResponseBytes: 10_485_760,
        },
      },
    ],
    edges: [],
    providerRequirements: [],
    providerBindings: [],
    compatibility: {
      stablePublicApis: [],
      documentedInternalContracts: [],
      experimentalSurfaces: [],
      postV3Surfaces: [],
      labels: [],
    },
  };
  const catalog: ApplicationOperationCatalog = {
    apiVersion: 'archimancy.operationCatalog/v1alpha1',
    application: 'chirp',
    revision: 'catalog-1',
    digest: 'sha256:catalog',
    state: 'active',
    operations: [{
      apiVersion: 'archimancy.operation/v1alpha1',
      id: operationId,
      version: 'v1',
      name: 'create',
      kind: 'model.create',
      input: {
        digest: 'sha256:input',
        schema: { type: 'object' },
      },
      output: {
        digest: 'sha256:output',
        schema: { type: 'object' },
      },
      errors: {},
      authority: {
        classification: 'public',
        grantable: false,
        delegable: false,
        checks: ['admission', 'enqueue', 'execution', 'pre-commit', 'result-read'],
        defaultScope: { kind: 'all' },
        transports: ['http', 'mcp'],
      },
      transports: [{
        id: 'mcp.public.create-post',
        transport: 'mcp',
        server: 'public',
        mcp: {
          server: 'public',
          tool: 'create-post',
          schemaRevision: 'sha256:input:sha256:output',
        },
      }],
      placement: {
        nodeId: 'commandHandler.post-create',
        runtime: 'command-processor',
      },
    }],
  };
  return { graph, catalog };
}

describe('application MCP placement routing', () => {
  it('selects the declared Local host and the placement that owns the protected effect', () => {
    const { graph, catalog } = fixture();
    const external = {
      hydraPublicUrl: 'http://127.0.0.1:4200',
      hydraAdminUrl: 'http://127.0.0.1:4201',
      kratosIssuer: 'http://127.0.0.1:4300',
    };
    const optedNodes = graph.nodes.map(node => node.kind === 'mcpServer' ? {
      ...node, access: { roles: ['operator'], maximumTokenLifetimeSeconds: 300, localBrowser: { external } },
    } : node);
    const declared: ApplicationGraph = {
      ...graph, nodes: [
        ...optedNodes,
        { id: 'provider.host', kind: 'provider', name: 'test host', stability: 'stable',
          interface: 'ApplicationHost', implementation: 'managed-application-host' },
      ],
    };
    expect(compileApplicationLocalMcpBrowserRoute(graph, catalog)).toBeUndefined();
    expect(() => compileApplicationLocalMcpBrowserRoute({ ...graph, nodes: optedNodes }, catalog))
      .toThrow(/selected ApplicationHost/u);
    expect(() => compileApplicationLocalMcpBrowserRoute(declared, catalog)).toThrow(/approval-gated tool/u);
    const gated = {
      ...catalog, operations: catalog.operations.map(operation => ({
        ...operation, authority: { ...operation.authority, approval: { expiresIn: '1m', message: 'Confirm?' } },
      })),
    };
    expect(compileApplicationLocalMcpBrowserRoute(declared, gated)).toMatchObject({
      hostNodeId: 'provider.host', receiver: { nodeId: 'gateway.social' }, external,
      servers: [{ id: 'mcpServer.public' }],
    });
  });

  it('routes through the generated gateway while preserving command placement', () => {
    const { graph, catalog } = fixture();

    expect(compileApplicationMcpPlacementRoutes(graph, catalog)).toEqual([{
      serverId: 'mcpServer.public',
      serverName: 'public',
      tool: 'create-post',
      operationId,
      operationVersion: 'v1',
      audience: 'https://chirp.example.test/mcp',
      placement: {
        nodeId: 'commandHandler.post-create',
        runtime: 'command-processor',
      },
      receiver: {
        nodeId: 'gateway.social',
        kind: 'generatedGateway',
        serviceName: 'chirp-social',
        namespace: 'chirp-system',
        port: 8080,
        path: '/__archimancy/internal/v1/operations',
        baseUrl: 'http://chirp-social.chirp-system.svc:8080',
        environmentName: 'ARCHIMANCY_RUNTIME_ENDPOINT_3F2D11115CC1B5916218',
        url: 'http://chirp-social.chirp-system.svc:8080/__archimancy/internal/v1/operations',
      },
    }]);
  });

  it('gives a server without an authored resource a fixed logical placement audience', () => {
    const { graph, catalog } = fixture();
    const unbound = {
      ...graph,
      nodes: graph.nodes.map((node) => node.kind === 'mcpServer'
        ? { ...node, resource: undefined, audience: undefined }
        : node),
    } as typeof graph;
    expect(compileApplicationMcpPlacementRoutes(unbound, catalog)[0]?.audience)
      .toBe(`archimancy://${graph.metadata.name}/mcp/public`);
  });

  it('fails closed when no generated receiver owns the operation', () => {
    const { graph, catalog } = fixture({ exposeCommand: false });

    expect(() => compileApplicationMcpPlacementRoutes(graph, catalog))
      .toThrow(/cannot route.+command-processor placement/);
  });

  it('fails closed instead of choosing between ambiguous receivers', () => {
    const { graph, catalog } = fixture({ secondGateway: true });

    expect(() => compileApplicationMcpPlacementRoutes(graph, catalog))
      .toThrow(/ambiguous receivers.+gateway.other, gateway.social/);
  });

  it('emits a durable OAuth-protected MCP workload without copying operation handlers', async () => {
    const { graph, catalog } = fixture();
    const protectedGraph: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map(node => node.kind === 'mcpServer'
        ? { ...node, access: { roles: ['maintainer'], maximumTokenLifetimeSeconds: 300 } } : node),
    };
    const [artifact] = await emitGeneratedApplicationMcpServers({
      entrypoint: compilerTestEntrypoint,
      graph: protectedGraph,
      operationCatalog: catalog,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-mcp-artifact-')),
    });
    if (!artifact) throw new Error('Expected one generated MCP artifact.');
    expect(artifact.databaseConsumerNodeIds).toEqual(['model.post']);
    const generated = await readFile(
      join(dirname(artifact.sourcePath), 'mcp.generated.ts'),
      'utf8',
    );
    const deployment = artifact.resources.find(
      (resource) => resource.kind === 'Deployment',
    );
    // A database unavailable at startup leaves the server unready; it never ends the process.
    expect(generated).not.toMatch(/^await (authority|catalogs|audit)\.prepare\(\);$/mu);
    expect(generated).toContain('await prepareDependencies();\n    await sql.unsafe(\'SELECT 1 AS archimancy_ready\');');
    expect(generated).toContain("if (!dependenciesPrepared) {");

    expect(artifact).toMatchObject({
      name: 'chirp-public-mcp',
      serverId: 'mcpServer.public',
      container: {
        entrypoint: '/app/runtime.mjs',
        baseImage: expect.stringContaining('node:22-alpine@sha256:'),
      },
    });
    expect(artifact.resources.map((resource) => resource.kind)).toEqual([
      'Deployment',
      'Service',
      'NetworkPolicy',
      'PodDisruptionBudget',
    ]);
    expect(generated).toContain('createPostgresApplicationMcpCatalogSource');
    expect(generated).toContain('createApplicationOAuthResourceAdmission');
    expect(generated).toContain('maximumTokenLifetimeSeconds: 300');
    expect(generated).toContain("authenticationMethod: 'oauth-token-introspection',");
    expect(generated).toContain("roles: ['authenticated'],");
    expect(generated).toContain('["maintainer"].every((role) => principal.roles?.includes(role))');
    expect(generated).toContain('requireAudit: true');
    expect(generated).toContain('applicationOAuthIdentityReference');
    expect(generated).toContain('OryHydraOAuthAdapter');
    expect(generated).toContain('createApplicationMcpPlacementExecutor');
    expect(generated).toContain('path: "/mcp/public"');
    // Internal invocations carry the fixed placement audience next to the token's resource.
    expect(generated).toContain('const placementAudience = "https://chirp.example.test/mcp"');
    expect(generated).toContain('const resource = "https://chirp.example.test/mcp"');
    expect(generated).toContain('anonymousInvocation: invocation.token');
    // Every call is audited and rate-limited; anonymous budgets follow the connection's peer, never a header.
    expect(generated).toContain('const audit = createPostgresApplicationMcpCallAudit({ sql, application: "chirp" });');
    expect(generated).toContain(`const rateLimiter = createApplicationMcpRateLimiter(${JSON.stringify(rateLimits)});`);
    expect(generated).toMatch(/placementAudience,\s*rateLimiter,\s*audit,/u);
    expect(generated).toContain('anonymousNetwork: (request) => peerAddresses.get(request)');
    expect(generated).toContain('peerAddresses.set(request, incoming.socket.remoteAddress)');
    expect(generated).not.toContain('x-archimancy-internal-invocation');
    expect(generated).not.toContain('created: true');
    expect(generated).not.toContain('Authorization:');
    expect(JSON.stringify(deployment)).toContain(
      'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
    );
    expect(JSON.stringify(deployment)).toContain(
      'http://chirp-identity-hydra-admin.chirp-system.svc:4445',
    );
  });

  it('waits for an earlier MCP artifact before reporting a later contract rejection', async () => {
    const { graph, catalog } = fixture();
    const first = graph.nodes.find(node => node.kind === 'mcpServer');
    if (!first || first.kind !== 'mcpServer') throw new Error('Missing MCP server');
    const mixedGraph: ApplicationGraph = {
      ...graph,
      nodes: [...graph.nodes, {
        ...first, id: 'mcpServer.invalid', name: 'invalid',
        resource: '', audience: '', tools: [],
      }],
    };
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-mcp-settlement-'));
    try {
      await expect(emitGeneratedApplicationMcpServers({
        entrypoint: compilerTestEntrypoint,
        graph: mixedGraph,
        operationCatalog: catalog,
        outDir,
      })).rejects.toThrow(/mcpServer\.invalid requires a canonical resource and audience/);
      await expect(access(join(outDir, 'chirp-public-mcp', 'runtime.manifest.json'))).resolves.toBeUndefined();
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('materializes MCP only for profile branches with OAuth-capable identity infrastructure', async () => {
    const { graph, catalog } = fixture();
    const profiledGraph: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.kind === 'provider' && node.interface === 'IdentityProvider'
          ? {
              ...node,
              implementation: 'application-provider-selection',
              config: {
                ...node.config,
                identityInfrastructure: {
                  kind: 'application-provider-selection',
                  selector: 'schema.spec.profile',
                  cases: {
                    starter: null,
                    dedicated: {
                      kind: 'ory',
                      stack: 'platform',
                      provision: true,
                      spec: {
                        name: 'chirp-identity',
                        namespace: 'chirp-system',
                      },
                      deletionPolicy: 'retain',
                    },
                    external: null,
                  },
                  default: null,
                },
              },
            }
          : node,
      ),
    };
    const [artifact] = await emitGeneratedApplicationMcpServers({
      entrypoint: compilerTestEntrypoint,
      graph: profiledGraph,
      operationCatalog: catalog,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-profiled-mcp-')),
    });
    if (!artifact) throw new Error('Expected one generated MCP artifact.');
    for (const resource of artifact.resources) {
      expect(resource.metadata).toMatchObject({
        annotations: {
          'archimancy.com/include-when':
            '${schema.spec.profile == "dedicated"}',
        },
      });
    }
    const deployment = artifact.resources.find(
      (resource) => resource.kind === 'Deployment',
    );
    expect(JSON.stringify(deployment)).toContain(
      'http://chirp-identity-hydra-admin.chirp-system.svc:4445',
    );
    expect(JSON.stringify(deployment)).toContain(
      'http://chirp-identity-hydra-public.chirp-system.svc:4444',
    );
  });

  it('routes and emits anonymous public search-query MCP tools through the owning generated gateway', async () => {
    const searchOperationId = 'archimancy://queries/catalog-search.search/operations/read' as const;
    const { graph, catalog } = fixture();
    const modelNode = graph.nodes.find((node) => node.kind === 'model');
    if (!modelNode || modelNode.kind !== 'model' || !modelNode.runtime) {
      throw new Error('Expected model fixture with Postgres runtime.');
    }
    const searchGraph: ApplicationGraph = {
      ...graph,
      nodes: [
        ...graph.nodes
          .filter((node) => node.kind !== 'provider' || node.interface !== 'IdentityProvider')
          .map((node) => {
            if (node.kind === 'gateway') {
              return {
                ...node,
                queries: [{ nodeId: 'query.catalog-search.search' }],
              };
            }
            if (node.kind === 'mcpServer') {
              return {
                ...node,
                tools: [{
                  publicName: 'search_catalog',
                  operationId: searchOperationId,
                  schemaRevision: 'operation' as const,
                }],
              };
            }
            return node;
          }),
        {
          id: 'query.catalog-search.search',
          kind: 'query',
          name: 'catalog-search.search',
          publicId: 'catalog-search.search',
          stability: 'stable',
          version: 'v1',
          input: {
            kind: 'declared',
            runtime: 'arktype',
            jsonSchema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } } },
          },
          output: {
            kind: 'declared',
            runtime: 'arktype',
            jsonSchema: { type: 'object' },
          },
          reads: [{ model: { nodeId: modelNode.id } }],
          authorization: 'application-defined',
          authority: {
            classification: 'public',
            anonymousAccess: true,
            permissionIds: [],
            grantable: false,
            delegable: false,
            scope: { kind: 'all' },
          },
          trustedContext: [],
          budgets: { timeoutMs: 10_000, maxResultBytes: 2 * 1024 * 1024, maxRows: 100 },
          snapshotResume: 'resumableInvalidation',
          incremental: 'invalidation-requery',
          cursor: 'opaque-query-version-context-scoped',
          database: modelNode.runtime,
          search: {
            index: { nodeId: 'index.catalog-search' },
            provider: { interface: 'Search', nodeId: 'provider.search' },
          },
          authorizationSource: 'async () => true',
          handlerSource: 'async (input, context) => context.search.execute(input)',
        },
      ],
    };
    const searchCatalog: ApplicationOperationCatalog = {
      ...catalog,
      operations: [{
        apiVersion: 'archimancy.operation/v1alpha1',
        id: searchOperationId,
        version: 'v1',
        name: 'read',
        kind: 'query',
        input: {
          digest: 'sha256:search-in',
          schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } } },
        },
        output: {
          digest: 'sha256:search-out',
          schema: { type: 'object' },
        },
        errors: {},
        authority: {
          classification: 'public',
          anonymousAccess: true,
          grantable: false,
          delegable: false,
          checks: ['admission'],
          defaultScope: { kind: 'all' },
          transports: ['http', 'mcp'],
        },
        transports: [{
          id: 'mcp.public.search_catalog',
          transport: 'mcp',
          server: 'public',
          mcp: {
            server: 'public',
            tool: 'search_catalog',
            schemaRevision: 'sha256:search-in:sha256:search-out',
          },
        }],
        placement: {
          nodeId: 'query.catalog-search.search',
          runtime: 'server',
        },
      }],
    };

    const routes = compileApplicationMcpPlacementRoutes(searchGraph, searchCatalog);
    expect(routes).toEqual([
      expect.objectContaining({
        serverName: 'public',
        tool: 'search_catalog',
        operationId: searchOperationId,
        placement: { nodeId: 'query.catalog-search.search', runtime: 'server' },
        receiver: expect.objectContaining({ nodeId: 'gateway.social' }),
      }),
    ]);

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-mcp-search-'));
    try {
      const [artifact] = await emitGeneratedApplicationMcpServers({
        entrypoint: compilerTestEntrypoint,
        graph: searchGraph,
        operationCatalog: searchCatalog,
        outDir,
      });
      if (!artifact) throw new Error('Expected generated MCP artifact for search tool.');
      expect(artifact.databaseConsumerNodeIds).toEqual(['query.catalog-search.search']);
      const generated = await readFile(join(dirname(artifact.sourcePath), 'mcp.generated.ts'), 'utf8');
      expect(generated).toContain(searchOperationId);
      expect(generated).toContain('const admitRequest = undefined;');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('emits a Gateway HTTPRoute for public MCP endpoints when the graph declares a gateway exposure', async () => {
    const { graph, catalog } = fixture();
    const exposedGraph: ApplicationGraph = {
      ...graph,
      nodes: [
        ...graph.nodes.map((node) => node.kind === 'mcpServer'
          ? {
              ...node,
              path: '/mcp/public',
              resource: 'https://chirp.example.test/mcp/public',
              audience: 'https://chirp.example.test/mcp/public',
            }
          : node),
        {
          id: 'exposure.web',
          kind: 'exposure',
          name: 'web',
          stability: 'stable',
          provider: { interface: 'HttpExposure', nodeId: 'provider.http-exposure' },
          service: 'chirp-app',
          hostnames: ['chirp.example.test', 'edge.example.test'],
          tlsIntent: { mode: 'external', secretName: 'platform-tls' },
          publicUrl: 'https://chirp.example.test',
          transport: {
            kind: 'gateway',
            gateway: { name: 'internal', namespace: 'platform-gateway' },
            listener: 'https',
          },
          readiness: {
            ingress: 'resourceApplied',
            service: 'notRequested',
            loadBalancer: 'notRequested',
            certificate: 'external',
            dns: 'notRequested',
            publicUrl: 'derived',
          },
          generatedResources: [],
        },
      ],
    };
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-mcp-route-'));
    try {
      const [artifact] = await emitGeneratedApplicationMcpServers({
        entrypoint: compilerTestEntrypoint,
        graph: exposedGraph,
        operationCatalog: catalog,
        outDir,
      });
      if (!artifact) throw new Error('Expected generated MCP artifact.');
      const route = artifact.resources.find((resource) => resource.kind === 'HTTPRoute');
      expect(route).toEqual({
        apiVersion: 'gateway.networking.k8s.io/v1',
        kind: 'HTTPRoute',
        metadata: {
          name: 'chirp-public-mcp-route',
          namespace: 'chirp-system',
          labels: {
            'app.kubernetes.io/name': 'chirp-public-mcp',
            'app.kubernetes.io/component': 'mcp-server',
            'app.kubernetes.io/managed-by': 'archimancy',
            'archimancy.com/graph': 'chirp',
          },
        },
        spec: {
          parentRefs: [{
            name: 'internal',
            namespace: 'platform-gateway',
            sectionName: 'https',
          }],
          hostnames: ['chirp.example.test', 'edge.example.test'],
          rules: [{
            matches: [
              { path: { type: 'Exact', value: '/mcp/public' } },
              { path: { type: 'Exact', value: '/mcp/public/server-card' } },
              { path: { type: 'Exact', value: '/.well-known/oauth-protected-resource/mcp/public' } },
            ],
            filters: [{
              type: 'RequestHeaderModifier',
              requestHeaderModifier: {
                set: [{ name: 'x-forwarded-proto', value: 'https' }],
              },
            }],
            backendRefs: [{ name: 'chirp-public-mcp', port: 8080 }],
          }],
        },
      });
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('admits verified OAuth 2.1 human and workload tokens with the authenticated role while keeping operator-only, scope, audience, and unauthenticated checks fail-closed', async () => {
    const resource = 'https://chirp.example.test/mcp/catalog';
    const issuer = 'https://identity.example.test';
    const now = new Date('2026-12-22T12:00:00Z');
    const expiresAt = Math.floor(now.getTime() / 1000) + 300;
    const readOpId = 'archimancy://queries/catalog.read/operations/read' as const;
    const operatorOpId = 'archimancy://queries/admin.inspect/operations/read' as const;
    const mcpCatalog: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'chirp',
      revision: 'catalog-v1',
      digest: 'sha256:mcp-catalog',
      state: 'active',
      operations: [
        {
          apiVersion: 'archimancy.operation/v1alpha1',
          id: readOpId,
          version: 'v1',
          name: 'read',
          kind: 'query',
          input: { digest: 'sha256:in', schema: { type: 'object' } },
          output: { digest: 'sha256:out', schema: { type: 'object' } },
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
          placement: { nodeId: 'query.catalog.read', runtime: 'server' },
        },
        {
          apiVersion: 'archimancy.operation/v1alpha1',
          id: operatorOpId,
          version: 'v1',
          name: 'read',
          kind: 'query',
          input: { digest: 'sha256:in', schema: { type: 'object' } },
          output: { digest: 'sha256:out', schema: { type: 'object' } },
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
          placement: { nodeId: 'query.admin.inspect', runtime: 'server' },
        },
      ],
    };

    const repository = new InMemoryApplicationAuthorityRepository();
    await repository.putPermission({
      apiVersion: 'archimancy.permission/v1alpha1',
      id: 'permission:chirp:authenticated-read',
      name: 'authenticated-read',
      origin: 'application',
      catalogRevision: mcpCatalog.revision,
      operationIds: [readOpId],
      scope: { kind: 'all' },
      grantable: false,
      createdAt: now.toISOString(),
    });
    await repository.putRole({
      apiVersion: 'archimancy.role/v1alpha1',
      id: 'role:chirp:authenticated',
      name: 'authenticated',
      origin: 'application',
      permissionIds: ['permission:chirp:authenticated-read'],
      createdAt: now.toISOString(),
    });
    await repository.putPermission({
      apiVersion: 'archimancy.permission/v1alpha1',
      id: 'permission:chirp:operator-inspect',
      name: 'operator-inspect',
      origin: 'application',
      catalogRevision: mcpCatalog.revision,
      operationIds: [operatorOpId],
      scope: { kind: 'all' },
      grantable: false,
      createdAt: now.toISOString(),
    });
    await repository.putRole({
      apiVersion: 'archimancy.role/v1alpha1',
      id: 'role:chirp:application-operator',
      name: 'application-operator',
      origin: 'application',
      permissionIds: ['permission:chirp:operator-inspect'],
      createdAt: now.toISOString(),
    });
    const authority = new ApplicationAuthorityService(repository, { now: () => now });

    const tokens = new Map([
      ['human-token', { active: true, issuer, subject: 'user-1', clientId: 'oauth-client', audience: [resource], scope: ['openid', 'catalog:read'], expiresAt }],
      ['workload-token', { active: true, issuer, subject: 'svc-client', clientId: 'svc-client', audience: [resource], scope: ['catalog:read'], expiresAt }],
      ['missing-scope-token', { active: true, issuer, subject: 'user-2', clientId: 'oauth-client', audience: [resource], scope: ['openid'], expiresAt }],
      ['wrong-audience-token', { active: true, issuer, subject: 'user-3', clientId: 'oauth-client', audience: ['https://other.example.test/mcp'], scope: ['catalog:read'], expiresAt }],
      ['inactive-token', { active: false, issuer, subject: 'user-4', clientId: 'oauth-client', audience: [resource], scope: ['catalog:read'], expiresAt }],
    ]);
    const admitRequest = createApplicationOAuthResourceAdmission({
      provider: {
        introspectToken: async (token) => tokens.get(token) ?? { active: false, audience: [], scope: [] },
      },
      clock: () => now,
      admitPrincipal: ({ introspection, context, trustedContextDigest }) => {
        const subject = introspection.subject ?? introspection.clientId ?? '';
        const workload = Boolean(introspection.clientId && introspection.clientId === subject);
        const identity = applicationOAuthIdentityReference({ issuer, subject, kind: workload ? 'workload' : 'human' });
        return {
          id: identity.id.replace(/^identity:/u, 'principal:'),
          identity,
          kind: workload ? 'workload' : 'human',
          authenticationMethod: 'oauth-token-introspection',
          roles: ['authenticated'],
          audience: [context.audience],
          trustedContextDigest,
          catalogRevision: mcpCatalog.revision,
          authorityRevision: '0',
          admittedAt: now.toISOString(),
          expiresAt: new Date(expiresAt * 1000).toISOString(),
          ...(introspection.clientId ? { clientId: introspection.clientId } : {}),
        };
      },
    });

    const context = { audience: resource, resource, requiredScopes: ['catalog:read'] };
    const req = (token?: string) => new Request(resource, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

    const [readOperation, operatorOperation] = mcpCatalog.operations;
    if (!readOperation || !operatorOperation) {
      throw new Error('Expected read and operator MCP operations.');
    }

    for (const token of ['human-token', 'workload-token']) {
      const admitted = await admitRequest(req(token), context);
      const readAuth = await authority.authorize({
        application: 'chirp',
        catalog: mcpCatalog,
        operation: readOperation,
        principal: admitted.principal,
        target: { kind: 'all' },
        audience: resource,
        transport: 'mcp',
        inputDigest: 'sha256:in',
        trustedContextDigest: admitted.principal.trustedContextDigest,
      });
      expect(readAuth.allowed).toBe(true);

      const operatorAuth = await authority.authorize({
        application: 'chirp',
        catalog: mcpCatalog,
        operation: operatorOperation,
        principal: admitted.principal,
        target: { kind: 'all' },
        audience: resource,
        transport: 'mcp',
        inputDigest: 'sha256:in',
        trustedContextDigest: admitted.principal.trustedContextDigest,
      });
      expect(operatorAuth).toMatchObject({ allowed: false, code: 'AUTHORIZATION_NO_GRANT' });
    }

    await expect(admitRequest(req(), context)).rejects.toMatchObject({
      code: 'OAUTH_AUTHENTICATION_REQUIRED',
    } satisfies Partial<ApplicationOAuthResourceAdmissionError>);
    await expect(admitRequest(req('inactive-token'), context)).rejects.toMatchObject({
      code: 'OAUTH_TOKEN_INACTIVE',
    } satisfies Partial<ApplicationOAuthResourceAdmissionError>);
    await expect(admitRequest(req('wrong-audience-token'), context)).rejects.toMatchObject({
      code: 'OAUTH_AUDIENCE_DENIED',
    } satisfies Partial<ApplicationOAuthResourceAdmissionError>);
    await expect(admitRequest(req('missing-scope-token'), context)).rejects.toMatchObject({
      code: 'OAUTH_SCOPE_DENIED',
    } satisfies Partial<ApplicationOAuthResourceAdmissionError>);
  });
});
