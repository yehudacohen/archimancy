import type { ApplicationGraph } from '@archimancy/core';
import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from '@archimancy/operations';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

describe('native model HTTP dependency authority', () => {
  let graph: ApplicationGraph;
  const operationId = 'archimancy://models/Entry/operations/create';

  beforeAll(async () => {
    const result = await discoverApplicationGraphWithExports(
      new URL('./fixtures/native-model-http-authority.ts', import.meta.url).pathname,
      'httpAuthority',
    );
    if (!result.ok) throw new Error(result.error.message);
    graph = result.value.graph;
  }, 60_000);

  it('compiles an actual authored route dependency under internal HTTP policy', () => {
    const catalog = compileApplicationOperationCatalog(graph, { requireClassified: true });
    expect(catalog.operations.find(operation => operation.id === operationId)).toMatchObject({
      authority: {
        classification: 'application-policy',
        grantable: false,
        delegable: false,
        defaultScope: { kind: 'all' },
        transports: ['http'],
      },
      transports: [{ transport: 'http', server: 'application-http-handler' }],
    });
    // Authoring the internal dependency must not publish a raw model command.
    const binding = graph.nodes.find(node => node.kind === 'server')?.routes[0]?.functionNative?.operationBindings?.[0];
    if (!binding) throw new Error('Expected the discovered model command binding.');
    const command = graph.nodes.find(node => node.kind === 'command' && node.id === binding.command.nodeId);
    expect(command).toBeDefined();
    expect(graph.nodes.filter(node => node.kind === 'gateway').some(gateway =>
      gateway.commands.some(binding => binding.command.nodeId === command?.id))).toBe(false);
  });

  it('keeps the enclosing route fail-closed when it has no authorization declaration', () => {
    const unclassified: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map(node => node.kind === 'server' ? {
        ...node,
        routes: node.routes.map(({ authority: _authority, ...route }) => route),
      } : node),
    };
    expect(() => compileApplicationOperationCatalog(unclassified, { requireClassified: true }))
      .toThrow(/http.*has no authority classification/);
  });

  it('requires the runtime policy decision and rejects other invocation transports', async () => {
    const catalog = {
      ...compileApplicationOperationCatalog(graph, { requireClassified: true }),
      // typecast: Keep catalog, principal, transport and exposure literals within the real authority contracts.
      state: 'active' as const,
    };
    const operation = catalog.operations.find(value => value.id === operationId);
    if (!operation) throw new Error('Expected the compiled create operation.');
    const authority = new ApplicationAuthorityService(new InMemoryApplicationAuthorityRepository());
    const request = {
      application: catalog.application, catalog, operation,
      principal: {
        // typecast: Keep catalog, principal, transport and exposure literals within the real authority contracts.
        id: 'principal:test', kind: 'human' as const, authenticationMethod: 'test-provider',
        // typecast: Keep catalog, principal, transport and exposure literals within the real authority contracts.
        identity: { id: 'test', kind: 'human' as const, issuer: 'test', subject: 'test' },
        audience: [catalog.application], trustedContextDigest: 'sha256:context',
        catalogRevision: catalog.revision, authorityRevision: '0', admittedAt: new Date().toISOString(),
      },
      // typecast: Keep catalog, principal, transport and exposure literals within the real authority contracts.
      target: { kind: 'all' as const }, audience: catalog.application,
      // typecast: Keep catalog, principal, transport and exposure literals within the real authority contracts.
      transport: 'http' as const, inputDigest: 'sha256:input', trustedContextDigest: 'sha256:context',
    };
    await expect(authority.authorize(request)).resolves.toMatchObject({
      allowed: false, code: 'AUTHORIZATION_POLICY_DENIED',
    });
    await expect(authority.authorize({ ...request, applicationPolicyAllowed: true }))
      .resolves.toMatchObject({ allowed: true });
    // typecast: Keep catalog, principal, transport and exposure literals within the real authority contracts.
    for (const transport of ['event', 'direct', 'workflow', 'control-plane'] as const) {
      await expect(authority.authorize({ ...request, applicationPolicyAllowed: true, transport }))
        .resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_TRANSPORT_DENIED' });
    }
  });

  it('still rejects an unclassified command exposed alongside the HTTP handler', () => {
    const server = graph.nodes.find(node => node.kind === 'server');
    const binding = server?.routes[0]?.functionNative?.operationBindings?.[0];
    if (!binding) throw new Error('Expected the discovered model command binding.');
    const exposed: ApplicationGraph = {
      ...graph,
      nodes: [...graph.nodes, {
        id: 'gateway.public', kind: 'gateway', name: 'public', stability: 'stable',
        visibility: 'public', queries: [], commands: [{ command: binding.command, handler: binding.handler }],
        subscriptions: [], transport: 'http-sse', authentication: 'external-provider',
        trustedContextAdmission: 'server-validated', browserCredentials: 'forbidden',
        subscriptionLimits: { perPrincipal: 10, total: 100 },
        routes: {
          snapshots: '/queries/:query/snapshot', subscriptions: '/queries/:query/subscribe',
          streamReplay: '/streams/:subscription/replay', streamSubscriptions: '/streams/:subscription/subscribe',
          commandSubmission: '/commands/:command/submit', commandProgress: '/commands/:command/progress',
        },
        resume: 'resumableInvalidation', materialization: 'runtimeOnly',
        commandAuthorizationSource: '() => true',
      }],
    };
    expect(() => compileApplicationOperationCatalog(exposed, { requireClassified: true }))
      .toThrow(/models\/Entry\/operations\/create.*has no authority classification/);
  });

  it('retains both internal transports when a workflow also declares the operation', () => {
    const binding = graph.nodes.find(node => node.kind === 'server')?.routes[0]?.functionNative?.operationBindings?.[0];
    if (!binding) throw new Error('Expected the discovered model command binding.');
    const shared: ApplicationGraph = {
      ...graph,
      nodes: [...graph.nodes, {
        id: 'task-handler.write', kind: 'taskHandler', name: 'write', stability: 'stable',
        task: { nodeId: 'task.write' },
        workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
        operations: [{
          alias: 'create', command: binding.command, handler: binding.handler,
          authority: {
            apiVersion: 'archimancy.operationDependency/v1alpha1', alias: 'create',
            operationId, invocation: 'context.invoke', authorization: 'reauthorize',
            restrictions: { target: { kind: 'all' }, predicates: [] }, terminal: true,
          },
        }],
        retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3, initialDelayMs: 100, maxDelayMs: 1000 },
        executionTimeoutSeconds: 60, scheduleTimeoutSeconds: 300,
        idempotency: { required: true, keySource: 'invocation', guarantee: 'atLeastOnceRetrySafe' },
        effectBoundary: 'externalEffectsAllowed', handlerSource: 'async () => ({})',
      }],
    };
    const catalog = compileApplicationOperationCatalog(shared, { requireClassified: true });
    expect(catalog.operations.find(operation => operation.id === operationId)?.authority).toMatchObject({
      classification: 'application-policy', transports: ['http', 'workflow'],
    });
  });

  // typecast: Keep catalog, principal, transport and exposure literals within the real authority contracts.
  it.each(['mcp', 'agent'] as const)('does not inherit HTTP policy for external %s exposure', (kind) => {
    const exposure: ApplicationGraph['nodes'][number] = kind === 'mcp' ? {
      id: 'mcpServer.writer', kind: 'mcpServer', name: 'writer', stability: 'stable',
      protocol: {
        preferred: '2026-07-28', supported: ['2026-07-28', '2025-11-25'], sdk: '@modelcontextprotocol/client@2.4.0',
        extensions: ['io.modelcontextprotocol/oauth-client-credentials/v1'],
      },
      path: '/mcp', authorizationServers: [], scopes: [],
      tools: [{ publicName: 'create', operationId, schemaRevision: 'operation' }],
      catalogBinding: { mode: 'stateless-served-revisions', authorization: 'revalidate-every-call', ambiguousNames: 'rediscover' },
      transport: { kind: 'streamable-http', protectedResourceMetadata: true, tokenPassthrough: 'forbidden', maximumRequestBytes: 4096, maximumResponseBytes: 4096 },
    } : {
      id: 'aiAgent.writer', kind: 'aiAgent', name: 'writer', stability: 'stable',
      serviceIdentity: { id: 'identity:writer', kind: 'service', issuer: 'test', subject: 'writer' },
      model: { apiVersion: 'archimancy.aiModel/v1alpha1', name: 'test', capabilities: ['chat', 'tools'], constraints: {} },
      inference: { interface: 'AI', nodeId: 'provider.ai' },
      state: { interface: 'TransactionalDatabase', nodeId: 'provider.database' },
      instructions: { kind: 'static', value: 'Write admitted entries.' },
      tools: [{
        operationId, operationVersion: 'v1', transport: 'command', graphNode: { nodeId: 'model.Entry' },
        authority: { classification: 'unclassified', permissionIds: [], grantable: false, delegable: false, scope: { kind: 'none', reason: 'undeclared' } },
      }],
      budgets: { timeoutMs: 60_000 }, executionPolicy: { callerDelegation: 'forbidden', uncertainCompletion: 'escalate' },
      compatibility: {
        apiVersion: 'archimancy.aiCompatibility/v1alpha1', tanstackAI: '0.45.1', tanstackAIClient: '0.23.3',
        tanstackAIReact: '0.19.3', tanstackAIPersistence: '0.1.5', agUi: '0.1.1-canary.beta.0',
        archimancyAdapter: 'archimancy.ai-tanstack/v1alpha1',
      },
      handlerSource: 'async () => ({})', runtime: 'node', lifecycle: 'longLived',
      deployment: { replicas: 1, port: 3000, healthPort: 8081, gracefulShutdownSeconds: 30, maximumConcurrency: 16 },
    };
    expect(() => compileApplicationOperationCatalog({ ...graph, nodes: [...graph.nodes, exposure] }, { requireClassified: true }))
      .toThrow(/models\/Entry\/operations\/create.*has no authority classification/);
  });

  it('carries a tool\'s own MCP scopes onto its operation transport binding', () => {
    const server: ApplicationGraph['nodes'][number] = {
      id: 'mcpServer.writer', kind: 'mcpServer', name: 'writer', stability: 'stable',
      protocol: {
        preferred: '2026-07-28', supported: ['2026-07-28', '2025-11-25'], sdk: '@modelcontextprotocol/client@2.4.0',
        extensions: ['io.modelcontextprotocol/oauth-client-credentials/v1'],
      },
      path: '/mcp', authorizationServers: [], scopes: ['operations:invoke'],
      tools: [{ publicName: 'create', operationId, schemaRevision: 'operation', scopes: ['entries:write'] }],
      catalogBinding: { mode: 'stateless-served-revisions', authorization: 'revalidate-every-call', ambiguousNames: 'rediscover' },
      transport: { kind: 'streamable-http', protectedResourceMetadata: true, tokenPassthrough: 'forbidden', maximumRequestBytes: 4096, maximumResponseBytes: 4096 },
    };
    const exposed: ApplicationGraph = {
      ...graph,
      nodes: [...graph.nodes.map(node => node.kind === 'model' && node.name === 'Entry' && node.common ? {
        ...node,
        common: {
          ...node.common,
          operations: (node.common?.operations ?? []).map(operation => operation.name === 'create' ? {
            ...operation,
            authority: {
              classification: 'application-policy' as const, permissionIds: [], grantable: false,
              delegable: false, scope: { kind: 'all' as const }, transports: ['mcp' as const],
            },
          } : operation),
        },
      } : node), server],
    };
    const catalog = compileApplicationOperationCatalog(exposed, { requireClassified: true });
    const transport = catalog.operations.find(operation => operation.id === operationId)?.transports
      .find(candidate => candidate.transport === 'mcp');
    expect(transport?.mcp).toMatchObject({ server: 'writer', tool: 'create', scopes: ['entries:write'] });
  });

  it('preserves an explicit restrictive model operation policy', () => {
    const restricted: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map(node => node.kind === 'model' && node.name === 'Entry' && node.common ? {
        ...node,
        common: {
          ...node.common,
          operations: (node.common?.operations ?? []).map(operation => operation.name === 'create' ? {
            ...operation,
            authority: {
              classification: 'application-policy', permissionIds: [], grantable: false,
              delegable: false, scope: { kind: 'none', reason: 'explicitly denied' },
              transports: ['workflow'],
            },
          } : operation),
        },
      } : node),
    };
    const catalog = compileApplicationOperationCatalog(restricted, { requireClassified: true });
    expect(catalog.operations.find(operation => operation.id === operationId)?.authority).toMatchObject({
      defaultScope: { kind: 'none', reason: 'explicitly denied' },
      transports: ['workflow'],
    });
  });
});
