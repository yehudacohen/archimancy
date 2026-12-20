// typecast-file-boundary: the fixture intentionally assembles the smallest
// erased graph needed to exercise compiler-owned browser publication.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ApplicationGatewayNode, type ApplicationGraph, validateApplicationGraphStructure } from '@archimancy/core';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { applicationFacadeManifest, generatedApplicationFacadeSource } from '../src/application-facade/index.js';
import { applicationGraphWithEntrypointPublicSurface } from '../src/application-facade/public-surface.js';
import { publicSurfaceAuthorityGraph as graph } from './fixtures/public-surface-authority-graph.js';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';

describe('entrypoint-driven application public surface', () => {
  it.each(['missing', 'ambiguous'])('rejects %s selected identity for an inferred HTTP receiver', mode => {
    const authored = inferredReceiverGraph();
    const identity = authored.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    if (!identity) throw new Error('Missing fixture identity');
    const nodes = mode === 'missing'
      ? authored.nodes.filter(node => node.id !== identity.id)
      : [...authored.nodes, { ...identity, id: 'provider.second-identity', name: 'SecondIdentity' }];
    expect(() => applicationGraphWithEntrypointPublicSurface({ ...authored, nodes }, {
      operationIds: [], modelNames: [],
    })).toThrow(/requires exactly one unqualified IdentityProvider/);
  });

  it('resolves an inferred receiver from selected identity without changing private routing', () => {
    const result = applicationGraphWithEntrypointPublicSurface(inferredReceiverGraph(), {
      operationIds: [], modelNames: [],
    });
    expect(result.nodes.find(node => node.kind === 'gateway')).toMatchObject({
      visibility: 'internal', inference: 'http-query-dependencies',
      authenticationOrigin: 'identity-provider',
      authenticationSource: expect.stringContaining('principal'),
    });
  });

  it('rejects conflicting HTTP caller namespaces instead of sharing a cursor secret across them', () => {
    const authored = inferredReceiverGraph();
    const server = graphWithHttp().nodes.find(node => node.kind === 'server');
    if (server?.kind !== 'server' || !server.deployment) throw new Error('Missing HTTP fixture');
    const deployment = server.deployment;
    const callers = ['namespace-one', 'namespace-two'].map(namespace => ({ ...server,
      id: `server.${namespace}`, name: namespace, deployment: { ...deployment, namespace },
      routes: server.routes.map(route => route.functionNative ? { ...route, functionNative: {
        ...route.functionNative, queryBindings: [{ identifier: 'read', query: { nodeId: 'query.Workspace.list' } }],
      } } : route),
    }));
    expect(() => applicationGraphWithEntrypointPublicSurface({ ...authored, nodes: [...authored.nodes, ...callers] }, {
      operationIds: [], modelNames: [],
    })).toThrow('HTTP callers in multiple namespaces');
  });

  it('preserves an explicit gateway authentication choice without selecting another identity', () => {
    const authored = applicationGraphWithEntrypointPublicSurface(graph(), { operationIds: [], modelNames: ['Workspace'] });
    const explicit = authored.nodes.find(node => node.kind === 'gateway');
    const result = applicationGraphWithEntrypointPublicSurface({ ...authored,
      nodes: authored.nodes.filter(node => !(node.kind === 'provider' && node.interface === 'IdentityProvider')),
    }, { operationIds: [], modelNames: [] });
    expect(result.nodes.find(node => node.kind === 'gateway')).toEqual(explicit);
  });

  it('publishes an exported model command family and view through one compiler-owned gateway', () => {
    const result = applicationGraphWithEntrypointPublicSurface(graph(), {
      operationIds: [],
      modelNames: ['Workspace'],
    });

    const gateways = result.nodes.filter(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    expect(gateways).toHaveLength(1);
    expect(gateways[0]).toMatchObject({
      id: 'gateway.web',
      authenticationOrigin: 'identity-provider',
      visibility: 'public',
      materialization: 'generatedDeployment',
      queries: [{ nodeId: 'query.Workspace.list' }],
      commands: [{
        command: { nodeId: 'command.Workspace.create' },
        handler: { nodeId: 'command-handler.Workspace.create' },
      }],
    });
    expect(result.edges).toEqual(expect.arrayContaining([
      {
        from: { nodeId: 'gateway.web' },
        to: { nodeId: 'query.Workspace.list' },
        relationship: 'exposes',
      },
      {
        from: { nodeId: 'gateway.web' },
        to: { nodeId: 'command.Workspace.create' },
        relationship: 'exposes',
      },
    ]));
  });

  it('keeps a Kubernetes-native browser surface inside the selected ApplicationHost', () => {
    const authored = graph();
    const result = applicationGraphWithEntrypointPublicSurface({
      ...authored,
      nodes: [
        ...authored.nodes.map((node) =>
          node.id === 'query.Workspace.list'
            ? {
                ...node,
                kubernetes: {
                  invocation: 'model-native',
                  kind: 'kubernetes-list-watch',
                  model: { nodeId: 'model.Workspace' },
                  resource: {
                    apiVersion: 'example.test/v1',
                    kind: 'Workspace',
                    plural: 'workspaces',
                    scope: 'Namespaced',
                  },
                  pageSize: 100,
                  maxPages: 10,
                  maxItems: 1_000,
                  project: { source: '(value) => value' },
                },
              }
            : node),
        {
          id: 'provider.application-host',
          kind: 'provider',
          name: 'ApplicationHost',
          stability: 'stable',
          interface: 'ApplicationHost',
          implementation: 'kubernetes-application-host',
          config: {
            host: {
              kind: 'kubernetes-application-host',
              namespace: 'agentic-start-system',
            },
          },
        },
      ],
    } as ApplicationGraph, {
      operationIds: ['Workspace.list'],
      modelNames: [],
    });

    const gateway = result.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    expect(gateway).toMatchObject({
      id: 'gateway.web',
      materialization: 'runtimeOnly',
      queries: [{ nodeId: 'query.Workspace.list' }],
      commands: [],
      subscriptions: [],
    });
  });

  it('records an exported native CRD create route as exact public-gateway authority', () => {
    const authored = graph();
    const result = applicationGraphWithEntrypointPublicSurface({
      ...authored,
      nodes: [
        ...authored.nodes.filter((node) => node.id !== 'model.Workspace'),
        {
          id: 'model.Workspace',
          kind: 'crd',
          name: 'Workspace',
          stability: 'stable',
          resource: {
            apiVersion: 'example.test/v1',
            kind: 'Workspace',
            plural: 'workspaces',
            scope: 'Namespaced',
          },
          materialization: 'kubernetes-crd',
          create: { authorizationSource: '() => true', placementSource: '() => ({ namespace: "default" })' },
          common: {
            operations: [{
              name: 'create',
              operation: 'create',
              transport: 'command',
              publicId: 'Workspace.create',
              authorization: 'application-defined',
              authority: {
                classification: 'assigned', permissionIds: ['workspace:create'], grantable: false, delegable: false, scope: { kind: 'all' },
              },
            }],
          },
        },
        {
          id: 'gateway.authored',
          kind: 'gateway',
          name: 'authored',
          stability: 'stable',
          visibility: 'public',
          queries: [{ nodeId: 'query.Workspace.list' }],
          commands: [],
          subscriptions: [],
        },
      ],
    } as unknown as ApplicationGraph, {
      operationIds: [],
      modelNames: ['Workspace'],
    });

    expect(result.nodes).toContainEqual(expect.objectContaining({
      id: 'permission.gateway.authored.native-model-operations',
      kind: 'permission',
      owner: { nodeId: 'gateway.authored' },
      mode: 'inferred',
      rules: [{
        apiGroups: ['example.test'],
        resources: ['workspaces'],
        verbs: ['create'],
        scope: 'Namespaced',
      }],
    }));
  });

  it('does not publish models that the entrypoint keeps private', () => {
    const authored = graph();
    const result = applicationGraphWithEntrypointPublicSurface(authored, {
      operationIds: [],
      modelNames: [],
    });

    expect(result).toBe(authored);
    expect(result.nodes.some((node) => node.kind === 'gateway')).toBe(false);
  });

  it('keeps internal receiver assignments while publishing uncovered browser handles', () => {
    const inferred = applicationGraphWithEntrypointPublicSurface(graph(), {
      operationIds: [],
      modelNames: ['Workspace'],
    });
    const generated = inferred.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    if (!generated) throw new Error('Expected generated gateway fixture.');
    const authored = graph();
    const result = applicationGraphWithEntrypointPublicSurface({
      ...authored,
      nodes: [
        ...authored.nodes,
        {
          ...generated,
          id: 'gateway.system',
          name: 'system',
          visibility: 'internal',
          queries: [],
        },
      ],
    }, {
      operationIds: [],
      modelNames: ['Workspace'],
    });

    expect(result.nodes.filter((node) => node.kind === 'gateway')).toEqual([
      expect.objectContaining({
        id: 'gateway.system',
        visibility: 'internal',
        commands: [{
          command: { nodeId: 'command.Workspace.create' },
          handler: { nodeId: 'command-handler.Workspace.create' },
        }],
      }),
      expect.objectContaining({
        id: 'gateway.web',
        visibility: 'public',
        commands: [],
        queries: [{ nodeId: 'query.Workspace.list' }],
      }),
    ]);
  });

  it('adds uncovered entrypoint handles to one hosted runtime gateway without publishing an internal callback query', () => {
    const authored = graph();
    const templateGraph = applicationGraphWithEntrypointPublicSurface(authored, {
      operationIds: [],
      modelNames: ['Workspace'],
    });
    const templateGateway = templateGraph.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    const workspaceList = authored.nodes.find(
      (node) => node.id === 'query.Workspace.list',
    );
    if (
      !templateGateway
      || workspaceList?.kind !== 'query'
      || workspaceList.modelOperation === undefined
    ) {
      throw new Error('Incomplete hosted facade fixture.');
    }
    const { modelOperation, ...standaloneQuery } = workspaceList;
    const statusQuery = {
      ...standaloneQuery,
      id: 'query.system.status.v1',
      name: 'system.status',
      publicId: 'system.status.v1',
    };
    const internalQuery = {
      ...workspaceList,
      id: 'query.Workspace.internalLookup',
      name: 'Workspace.internalLookup',
      publicId: 'Workspace.internalLookup',
      modelOperation: {
        ...modelOperation,
        name: 'internalLookup',
      },
    };
    const hostedGateway: ApplicationGatewayNode = {
      ...templateGateway,
      id: 'gateway.host',
      name: 'host',
      materialization: 'runtimeOnly',
      queries: [{ nodeId: statusQuery.id }],
      commands: [],
    };
    const internalReceiver: ApplicationGatewayNode = {
      ...templateGateway,
      id: 'gateway.callback-receiver',
      name: 'callback-receiver',
      visibility: 'internal',
      queries: [{ nodeId: internalQuery.id }],
      commands: [],
    };
    const result = applicationGraphWithEntrypointPublicSurface({
      ...authored,
      nodes: [
        ...authored.nodes,
        statusQuery,
        internalQuery,
        hostedGateway,
        internalReceiver,
      ],
      edges: [
        ...authored.edges,
        {
          from: { nodeId: hostedGateway.id },
          to: { nodeId: statusQuery.id },
          relationship: 'exposes',
        },
        {
          from: { nodeId: internalReceiver.id },
          to: { nodeId: internalQuery.id },
          relationship: 'exposes',
        },
      ],
    }, {
      hosted: true,
      operationIds: [
        'Workspace.list',
        'Workspace.internalLookup',
        'Workspace.create',
      ],
      modelNames: ['Workspace'],
    });

    expect(result.nodes.find((node) => node.id === hostedGateway.id)).toMatchObject({
      visibility: 'public',
      materialization: 'runtimeOnly',
      queries: [
        { nodeId: statusQuery.id },
        { nodeId: workspaceList.id },
      ],
      commands: [{ command: { nodeId: 'command.Workspace.create' } }],
    });
    expect(result.nodes.find((node) => node.id === internalReceiver.id)).toMatchObject({
      visibility: 'internal',
      queries: [{ nodeId: internalQuery.id }],
    });
    for (const operationId of [workspaceList.id, internalQuery.id]) {
      expect(result.nodes
        .filter((node): node is ApplicationGatewayNode => node.kind === 'gateway')
        .filter((gateway) => gateway.queries.some((query) => query.nodeId === operationId)))
        .toHaveLength(1);
    }
    const facade = applicationFacadeManifest(result, {
      modelExports: [{ name: 'Workspace', modelName: 'Workspace' }],
      operationExports: [
        { name: 'WorkspaceList', operationId: 'Workspace.list' },
        { name: 'InternalWorkspace', operationId: 'Workspace.internalLookup' },
        { name: 'CreateWorkspace', operationId: 'Workspace.create' },
      ],
    });
    const browser = generatedApplicationFacadeSource(facade, 'browser');
    expect(browser).toContain('export const WorkspaceList');
    expect(browser).toContain('export const CreateWorkspace');
    expect(browser).not.toContain('InternalWorkspace');
    expect(browser).not.toContain('system.status.v1');
  });

  it('relocates explicitly exported queries from inferred HTTP receivers without publishing private siblings', () => {
    const original = graph();
    const inferred = applicationGraphWithEntrypointPublicSurface(original, { operationIds: [], modelNames: ['Workspace'] });
    const publicGateway = inferred.nodes.find((node): node is ApplicationGatewayNode => node.kind === 'gateway');
    const query = original.nodes.find(node => node.id === 'query.Workspace.list');
    if (!publicGateway || query?.kind !== 'query') throw new Error('Incomplete graph fixture');
    const { modelOperation: _modelOperation, ...privateQuery } = query;
    const receiver: ApplicationGatewayNode = { ...publicGateway, id: 'gateway.http-private', name: 'http-private',
      visibility: 'internal', inference: 'http-query-dependencies', commands: [],
      queries: [{ nodeId: query.id }, { nodeId: 'query.private' }],
    };
    // typecast: preserve the graph's closed exposes relationship discriminant in the fixture.
    const input: ApplicationGraph = { ...original,
      nodes: [...original.nodes, { ...privateQuery, id: 'query.private', name: 'private', publicId: 'private' }, receiver],
      edges: [...original.edges, ...receiver.queries.map(to => ({ from: { nodeId: receiver.id }, to, relationship: 'exposes' as const }))],
    };
    const result = applicationGraphWithEntrypointPublicSurface(input, { operationIds: [], modelNames: ['Workspace'] });
    expect(validateApplicationGraphStructure({ ...input,
      nodes: [{ ...receiver, visibility: 'public' }], edges: [],
    }).some(diagnostic => diagnostic.message.includes('private generated query-only receiver'))).toBe(true);
    expect(result.nodes.find(node => node.id === receiver.id)).toMatchObject({
      visibility: 'internal', queries: [{ nodeId: 'query.private' }],
    });
    expect(result.nodes.find(node => node.id === 'gateway.web')).toMatchObject({ queries: [{ nodeId: query.id }] });
    const explicitOperation = applicationGraphWithEntrypointPublicSurface(input, {
      operationIds: [query.publicId ?? `${query.name}.${query.version}`], modelNames: [],
    });
    expect(explicitOperation.nodes.find(node => node.id === 'gateway.web')).toMatchObject({
      queries: [{ nodeId: query.id }], commands: [],
    });
    expect(result.edges).not.toContainEqual({ from: { nodeId: receiver.id }, to: { nodeId: query.id }, relationship: 'exposes' });
    const withoutPrivate = applicationGraphWithEntrypointPublicSurface({ ...input,
      nodes: input.nodes.map(node => node.id === receiver.id ? { ...receiver, queries: [{ nodeId: query.id }] } : node),
      edges: input.edges.filter(edge => edge.to.nodeId !== 'query.private'),
    }, { operationIds: [], modelNames: ['Workspace'] });
    expect(withoutPrivate.nodes.some(node => node.id === receiver.id)).toBe(false);
    expect(withoutPrivate.edges.some(edge => edge.from.nodeId === receiver.id || edge.to.nodeId === receiver.id)).toBe(false);
  });

  it('publishes an explicitly exported callback query without moving its inferred receiver or private siblings', () => {
    const original = graph();
    const inferred = applicationGraphWithEntrypointPublicSurface(original, { operationIds: [], modelNames: ['Workspace'] });
    const publicGateway = inferred.nodes.find((node): node is ApplicationGatewayNode => node.kind === 'gateway');
    const query = original.nodes.find(node => node.id === 'query.Workspace.list');
    if (!publicGateway || query?.kind !== 'query') throw new Error('Incomplete graph fixture');
    const callbackQuery = { ...query, httpReads: [{ server: 'http', name: 'list', path: '/list' }] };
    const receiver: ApplicationGatewayNode = {
      ...publicGateway,
      id: 'gateway.http-callback',
      name: 'http-callback',
      visibility: 'internal',
      inference: 'http-query-dependencies',
      commands: [],
      queries: [{ nodeId: callbackQuery.id }],
    };
    const publicHost: ApplicationGatewayNode = { ...publicGateway, queries: [] };
    const input: ApplicationGraph = {
      ...original,
      nodes: [...original.nodes.filter(node => node.id !== query.id), callbackQuery, publicHost, receiver],
      edges: [...original.edges, { from: { nodeId: receiver.id }, to: { nodeId: callbackQuery.id }, relationship: 'exposes' }],
    };
    const result = applicationGraphWithEntrypointPublicSurface(input, {
      operationIds: [query.publicId ?? `${query.name}.${query.version}`],
      modelNames: [],
    });
    expect(result.nodes.find(node => node.id === receiver.id)).toMatchObject({
      visibility: 'internal',
      inference: 'http-query-dependencies',
      materialization: 'generatedDeployment',
      queries: [{ nodeId: callbackQuery.id }],
    });
    expect(result.nodes.find(node => node.id === publicGateway.id)).toMatchObject({
      visibility: 'public',
      queries: [{ nodeId: callbackQuery.id }],
    });
    expect(result.edges).toEqual(expect.arrayContaining([
      {
        from: { nodeId: receiver.id },
        to: { nodeId: callbackQuery.id },
        relationship: 'exposes',
      },
      {
        from: { nodeId: publicGateway.id },
        to: { nodeId: callbackQuery.id },
        relationship: 'exposes',
      },
    ]));
  });

  it('keeps function-native callback query bindings on their inferred hosted receiver', () => {
    const original = graph();
    const inferred = applicationGraphWithEntrypointPublicSurface(original, {
      operationIds: [], modelNames: ['Workspace'],
    });
    const generated = inferred.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    const server = graphWithHttp().nodes.find(
      (node) => node.kind === 'server',
    );
    if (!generated || server?.kind !== 'server' || !server.deployment) {
      throw new Error('Incomplete hosted HTTP fixture');
    }
    const query = original.nodes.find(node => node.id === 'query.Workspace.list');
    if (query?.kind !== 'query') throw new Error('Missing hosted callback query');
    const queryReference = { nodeId: query.id };
    const receiver: ApplicationGatewayNode = {
      ...generated,
      id: 'gateway.administration-http-query-receiver',
      name: 'administration-http-query-receiver',
      visibility: 'internal',
      inference: 'http-query-dependencies',
      queries: [queryReference],
      commands: [],
      subscriptions: [],
      cursorSecret: {
        apiVersion: 'v1', kind: 'Secret',
        name: 'inventory-administration-http-query-receiver-cursor', key: 'key',
      },
      deployment: {
        namespace: 'inventory-system', image: 'registry.example/inventory-query:1.0.0',
        replicas: 1, port: 8080,
      },
    };
    const publicGateway: ApplicationGatewayNode = {
      ...generated,
      id: 'gateway.public',
      name: 'public',
      materialization: 'runtimeOnly',
      queries: [],
      commands: [],
      subscriptions: [],
    };
    const callbackServer = {
      ...server,
      id: 'server.administration',
      name: 'administration',
      deployment: { ...server.deployment, namespace: 'inventory-system' },
      routes: server.routes.map((route, index) => index === 0 && route.functionNative
        ? {
            ...route,
            functionNative: {
              ...route.functionNative,
              // Server-only: this test checks receiver placement, not publication.
              internal: true as const,
              queryBindings: [{ identifier: 'WorkspaceList', query: queryReference }],
            },
          }
        : route),
    };
    const input: ApplicationGraph = {
      ...original,
      nodes: [...original.nodes, receiver, publicGateway, callbackServer],
      edges: [
        ...original.edges,
        { from: { nodeId: receiver.id }, to: queryReference, relationship: 'exposes' },
      ],
    };

    const result = applicationGraphWithEntrypointPublicSurface(input, {
      hosted: true,
      operationIds: [],
      modelNames: ['Workspace'],
    });
    const retained = result.nodes.find(
      (node): node is ApplicationGatewayNode => node.id === receiver.id && node.kind === 'gateway',
    );
    expect(retained?.queries).toBe(receiver.queries);
    expect(retained?.queries[0]).toBe(queryReference);
    expect(retained?.cursorSecret).toBe(receiver.cursorSecret);
    expect(retained).toMatchObject({
      id: 'gateway.administration-http-query-receiver',
      visibility: 'internal',
      inference: 'http-query-dependencies',
      materialization: 'generatedDeployment',
      queries: [{ nodeId: query.id }],
      deployment: { namespace: 'inventory-system' },
      cursorSecret: {
        apiVersion: 'v1', kind: 'Secret',
        name: 'inventory-administration-http-query-receiver-cursor', key: 'key',
      },
    });
    expect(result.nodes.filter(node => node.id === receiver.id)).toHaveLength(1);
    expect(result.nodes.find(node => node.id === publicGateway.id)).toMatchObject({ queries: [] });
    expect(result.edges).toContainEqual({
      from: { nodeId: receiver.id }, to: queryReference, relationship: 'exposes',
    });
  });

  it('keeps an authored public gateway authoritative', () => {
    const inferred = applicationGraphWithEntrypointPublicSurface(graph(), {
      operationIds: [],
      modelNames: ['Workspace'],
    });
    const generated = inferred.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    if (!generated) throw new Error('Expected generated gateway fixture.');
    const authored: ApplicationGraph = {
      ...graph(),
      nodes: [
        ...graph().nodes,
        {
          ...generated,
          id: 'gateway.authored',
          name: 'authored',
          queries: [],
          commands: [],
        },
      ],
    };

    const result = applicationGraphWithEntrypointPublicSurface(authored, {
      operationIds: [],
      modelNames: ['Workspace'],
    });
    const gateways = result.nodes.filter(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    expect(gateways).toHaveLength(1);
    expect(gateways[0]).toMatchObject({
      id: 'gateway.authored',
      queries: [],
      commands: [],
    });
  });

  it('keeps a hosted query-only authored gateway free of model-export commands', () => {
    const inferred = applicationGraphWithEntrypointPublicSurface(graph(), {
      operationIds: [],
      modelNames: ['Workspace'],
    });
    const generated = inferred.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    if (!generated) throw new Error('Expected generated gateway fixture.');
    const authored: ApplicationGraph = {
      ...graph(),
      nodes: [
        ...graph().nodes,
        {
          ...generated,
          id: 'gateway.authored',
          name: 'authored',
          queries: [],
          commands: [],
          materialization: 'runtimeOnly',
        },
        {
          id: 'provider.application-host',
          kind: 'provider',
          name: 'ApplicationHost',
          stability: 'stable',
          interface: 'ApplicationHost',
          implementation: 'managed-application-host',
          config: { host: { kind: 'managed-application-host' } },
        },
      ],
    };

    const result = applicationGraphWithEntrypointPublicSurface(authored, {
      hosted: true,
      operationIds: [],
      modelNames: ['Workspace'],
    });
    const gateway = result.nodes.find(
      (node): node is ApplicationGatewayNode => node.id === 'gateway.authored',
    );
    expect(gateway).toMatchObject({ queries: [{ nodeId: 'query.Workspace.list' }], commands: [] });
  });

  it('publishes an exported signal subscription through the existing public gateway', () => {
    const inferred = applicationGraphWithEntrypointPublicSurface(graph(), {
      operationIds: [],
      modelNames: ['Workspace'],
    });
    const generated = inferred.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    if (!generated) throw new Error('Expected generated gateway fixture.');
    const authored = graphWithSignal({
      ...generated,
      id: 'gateway.authored',
      name: 'authored',
      queries: [],
      commands: [],
    });

    const result = applicationGraphWithEntrypointPublicSurface(authored, {
      operationIds: [],
      modelNames: [],
      signalIds: ['review-decision.v1'],
    });
    const gateway = result.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway',
    );
    expect(gateway).toMatchObject({
      id: 'gateway.authored',
      queries: [],
      commands: [],
      subscriptions: [{ nodeId: 'subscription.review-decisions' }],
    });
    expect(result.edges).toContainEqual({
      from: { nodeId: 'gateway.authored' },
      to: { nodeId: 'subscription.review-decisions' },
      relationship: 'exposes',
    });
  });

  it('marks only exported function-native HTTP handles for browser publication', () => {
    const authored = graphWithHttp();
    const operationId =
      'archimancy://http/public-assistant/operations/ask';
    const published = applicationGraphWithEntrypointPublicSurface(authored, {
      operationIds: [operationId],
      modelNames: [],
    });
    const server = published.nodes.find((node) => node.kind === 'server');
    expect(server?.kind === 'server' ? server.routes : []).toEqual([
      expect.objectContaining({
        id: 'ask',
        functionNative: expect.objectContaining({
          publication: { boundary: 'entrypoint-export' },
        }),
      }),
      expect.objectContaining({
        id: 'internal',
        functionNative: expect.not.objectContaining({
          publication: expect.anything(),
        }),
      }),
    ]);
  });

  it('publishes exported standalone queries as direct browser handles', () => {
    const authored = graph();
    const modelQuery = authored.nodes.find((node) => node.id === 'query.Workspace.list');
    if (!modelQuery || modelQuery.kind !== 'query') throw new Error('Expected query fixture.');
    const { modelOperation: _modelOperation, ...standaloneQuery } = modelQuery;
    const standalone = {
      ...standaloneQuery,
      id: 'query.workspace.activity.v1',
      name: 'workspace.activity',
      publicId: 'workspace.activity.v1',
    };
    const published = applicationGraphWithEntrypointPublicSurface({
      ...authored,
      nodes: [...authored.nodes, standalone],
    }, { operationIds: ['workspace.activity.v1'], modelNames: [] });
    const manifest = applicationFacadeManifest(published, {
      operationExports: [{ name: 'WorkspaceActivitySnapshot', operationId: 'workspace.activity.v1' }],
    });
    expect(manifest.operations).toContainEqual(expect.objectContaining({
      id: 'workspace.activity.v1',
      transport: 'query',
      exportNames: ['WorkspaceActivitySnapshot'],
    }));
    expect(generatedApplicationFacadeSource(manifest, 'browser')).toContain(
      'export const WorkspaceActivitySnapshot = createApplicationQueryOperation',
    );
  });

  it('emits callable agent exports from their function-native invocation contract', () => {
    const manifest = {
      apiVersion: 'archimancy.facade/v1alpha1',
      application: 'research',
      models: [], operations: [], objectStores: [], signals: [], actors: [],
      agents: [{
        name: 'market-research.v1',
        invocation: {
          key: 'threadId',
          input: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } },
          output: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } },
        },
        exportNames: ['MarketResearcher'],
      }],
    } as const;
    const source = generatedApplicationFacadeSource(manifest, 'browser', { browserBaseUrl: 'https://app.example.test' });
    const serverSource = generatedApplicationFacadeSource(manifest, 'server');

    expect(source).toContain('createApplicationAgentClient');
    expect(source).toContain('export const MarketResearcher = createApplicationAgentClient');
    expect(source).not.toContain('Object.assign(createApplicationAgentClient');
    expect(source).toContain('"key":"threadId"');
    expect(source).toContain('https://app.example.test');
    expect(serverSource).toContain("import { createArchimancyServerAgentOperation } from '@archimancy/server'");
    expect(serverSource).toContain('export const MarketResearcher = createArchimancyServerAgentOperation');
    expect(serverSource).not.toContain('Object.assign(createArchimancyServerAgentOperation');
    expect(serverSource).not.toContain('createApplicationAgentClient');
  });

  it('does not provision a dynamic scheduler for an immediate HTTP workflow call', () => {
    const authored = workflowScheduleGraph();
    const published = applicationGraphWithEntrypointPublicSurface({
      ...authored,
      nodes: [
        ...authored.nodes,
        {
          id: 'server.workflow-start',
          kind: 'server',
          name: 'workflow-start',
          stability: 'stable',
          routes: [{
            id: 'start-onboarding',
            named: true,
            method: 'POST',
            path: '/start',
            functionNative: {
              input: { jsonSchema: { type: 'object' } },
              output: { jsonSchema: { type: 'object' } },
              handler: { source: 'async input => Onboarding(input)' },
              workflowBindings: [{
                identifier: 'Onboarding',
                target: { nodeId: 'workflow.tenant.onboarding.v1' },
                contract: {
                  name: 'tenant.onboarding',
                  version: 'v1',
                  input: { jsonSchema: { type: 'object' } },
                  output: { jsonSchema: { type: 'object' } },
                  signals: [],
                },
              }],
              workflowEngine: {
                interface: 'WorkflowEngine',
                nodeId: 'provider.workflow-engine',
              },
              idempotency: {
                source: 'http-idempotency-key',
                contextScoped: true,
              },
              requestBoundary: {
                durableValues: 'schema-normalized-only',
                rawRequestCapture: 'rejected',
                principal: 'framework-authenticated',
              },
            },
            diagnostics: {
              declaredName: true,
              staticPath: true,
              portableHandler: true,
              requestBoundary: true,
            },
          }],
          deployment: {
            namespace: 'workflow-system',
            replicas: 1,
            port: 80,
            maxRequestBodyBytes: 8_192,
            mutationRateLimit: { maxRequests: 20, windowSeconds: 60 },
          },
          resources: [],
          indexes: [],
          observability: {
            tracing: 'openTelemetry',
            metrics: 'prometheus',
            logs: 'structured',
          },
        },
      ],
    } as unknown as ApplicationGraph, {
      operationIds: ['archimancy://http/workflow-start/operations/start-onboarding'],
      modelNames: [],
    });

    expect(published.nodes).not.toContainEqual(expect.objectContaining({
      id: 'schedule.workflow-start.tenant.onboarding.v1',
    }));
    expect(published.nodes).toContainEqual(expect.objectContaining({
      kind: 'schedule',
      definition: expect.objectContaining({
        configuration: 'fixed',
        cron: '0 4 * * *',
      }),
    }));
  });

  it('lowers legacy workflow crons through the shared schedule graph without duplicating provider cron ownership', () => {
    const published = applicationGraphWithEntrypointPublicSurface(
      workflowScheduleGraph(),
      {
        operationIds: [],
        modelNames: [],
        durables: [{ kind: 'workflow', id: 'tenant.onboarding.v1' }],
      },
    );
    const workflow = published.nodes.find(
      (node) => node.id === 'workflow.tenant.onboarding.v1',
    );
    expect(workflow?.kind === 'workflow' ? workflow.triggers.crons : undefined)
      .toEqual([]);
    const scheduled = published.nodes.find(
      (node) => node.kind === 'schedule'
        && node.target?.kind === 'durableStart'
        && node.definition.configuration === 'fixed',
    );
    expect(scheduled).toMatchObject({
      kind: 'schedule',
      definition: {
        configuration: 'fixed',
        cron: '0 4 * * *',
        timezone: 'UTC',
        overlap: 'skip',
        misfires: 'latest',
      },
      scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
      target: {
        kind: 'durableStart',
        durable: { kind: 'workflow', nodeId: 'workflow.tenant.onboarding.v1' },
        contract: { name: 'tenant.onboarding', version: 'v1' },
        input: { kind: 'literal', value: { tenantId: 'scheduled', requestId: 'daily' } },
      },
    });
    expect(published.edges).toContainEqual({
      from: { nodeId: scheduled?.id },
      to: { nodeId: 'workflow.tenant.onboarding.v1' },
      relationship: 'dependsOn',
    });
    expect(published.providerRequirements).toEqual(expect.arrayContaining([
      expect.objectContaining({
        consumer: { nodeId: scheduled?.id },
        interface: 'Scheduler',
      }),
    ]));
    expect(published.nodes).toContainEqual(expect.objectContaining({
      id: 'schedule.workflow-start.tenant.onboarding.v1',
      definition: expect.objectContaining({ configuration: 'dynamic' }),
      state: {
        interface: 'TransactionalDatabase',
        nodeId: 'provider.TransactionalDatabase',
      },
      target: expect.objectContaining({
        kind: 'durableStart',
        durable: { kind: 'workflow', nodeId: 'workflow.tenant.onboarding.v1' },
        input: { kind: 'scheduleInput' },
      }),
    }));
    expect(published.nodes).toContainEqual(expect.objectContaining({
      id: 'provider.TransactionalDatabase',
      kind: 'provider',
      interface: 'TransactionalDatabase',
      implementation: 'postgres',
      config: {
        transactionalDatabase: expect.objectContaining({
          clusterName: 'agentic-start-schedule-state',
          ownership: 'direct-provisioned',
        }),
      },
    }));
    expect(validateApplicationGraphStructure(published)).toEqual([]);

    const source = generatedApplicationFetchGatewayModules(published)
      ?.files['gateway.generated.ts'] ?? '';
    expect(source).toContain('startScheduledWorkflow');
    expect(source).toContain('tenant.onboarding.v1');
    expect(source).toContain("'idempotency-key': options.idempotencyKey");
    expect(source).toContain('startScheduledWorkflowRun(target.endpoint, target.contract, target.input, context.occurrenceId, context)');
    expect(source).toContain('context.occurrenceId');
    expect(source).toContain("purpose: 'archimancy.workflow-gateway-admission/v1'");
  });

  it('reuses one qualified application database as schedule state without provisioning a shadow authority', () => {
    const authored = workflowScheduleGraph();
    const published = applicationGraphWithEntrypointPublicSurface({
      ...authored,
      nodes: [
        ...authored.nodes,
        {
          id: 'provider.transactional-database.v1alpha1.primary',
          kind: 'provider',
          name: 'TransactionalDatabase',
          stability: 'stable',
          interface: 'TransactionalDatabase',
          implementation: 'postgres',
          config: {
            qualification: { apiVersion: 'v1alpha1', name: 'primary' },
            transactionalDatabase: {
              kind: 'postgres',
              clusterName: 'primary-db',
              namespace: 'workflow-system',
            },
          },
        },
      ],
    } as ApplicationGraph, {
      operationIds: [],
      modelNames: [],
      durables: [{ kind: 'workflow', id: 'tenant.onboarding.v1' }],
    });

    expect(published.nodes.filter((node) => node.kind === 'schedule')).not.toHaveLength(0);
    expect(published.nodes.filter((node) => node.kind === 'schedule')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: {
            interface: 'TransactionalDatabase',
            nodeId: 'provider.transactional-database.v1alpha1.primary',
          },
        }),
      ]),
    );
    expect(published.nodes.some((node) => node.id === 'provider.TransactionalDatabase')).toBe(false);
  });

  it('lowers workflow schedules even when the application has no web host', () => {
    const authored = workflowScheduleGraph();
    const published = applicationGraphWithEntrypointPublicSurface({
      ...authored,
      nodes: authored.nodes.filter((node) =>
        node.kind !== 'provider' || node.interface !== 'ApplicationHost'),
    } as ApplicationGraph, {
      operationIds: [],
      modelNames: [],
      durables: [{ kind: 'workflow', id: 'tenant.onboarding.v1' }],
    });

    expect(published.nodes).toContainEqual(expect.objectContaining({
      id: 'schedule.workflow-start.tenant.onboarding.v1',
      kind: 'schedule',
      definition: expect.objectContaining({ configuration: 'dynamic' }),
    }));
    expect(published.nodes).toContainEqual(expect.objectContaining({
      kind: 'schedule',
      definition: expect.objectContaining({
        configuration: 'fixed',
        cron: '0 4 * * *',
      }),
      target: expect.objectContaining({
        kind: 'durableStart',
        durable: { kind: 'workflow', nodeId: 'workflow.tenant.onboarding.v1' },
      }),
    }));
    expect(validateApplicationGraphStructure(published)).toEqual([]);
  });

  it('lowers exported Jobs through the shared scheduler into the private Job controller', () => {
    const authored = jobScheduleGraph();
    const published = applicationGraphWithEntrypointPublicSurface(authored, {
      operationIds: [],
      modelNames: [],
      durables: [{ kind: 'job', id: 'search.rebuild.v1' }],
    });
    const scheduled = published.nodes.find(
      (node) => node.id === 'schedule.job-start.search.rebuild.v1',
    );
    expect(scheduled).toMatchObject({
      kind: 'schedule',
      definition: {
        configuration: 'dynamic',
        requirements: { configuration: 'dynamic', cardinality: 'high', precision: 'second' },
      },
      target: {
        kind: 'durableStart',
        durable: { kind: 'job', nodeId: 'job.search.rebuild.v1' },
        contract: { name: 'search.rebuild', version: 'v1' },
        input: { kind: 'scheduleInput' },
      },
    });
    expect(published.edges).toContainEqual({
      from: { nodeId: scheduled?.id },
      to: { nodeId: 'job.search.rebuild.v1' },
      relationship: 'dependsOn',
    });
    expect(validateApplicationGraphStructure(published)).toEqual([]);

    const source = generatedApplicationFetchGatewayModules(published)
      ?.files['gateway.generated.ts'] ?? '';
    expect(source).toContain('startScheduledJob');
    expect(source).toContain('archimancy.jobControllerRequest/v1alpha1');
    expect(source).toContain("purpose: 'archimancy.job-controller-admission/v1'");
    expect(source).toContain('agentic-start-jobs.workflow-system.svc:8091/v1/jobs');
    expect(source).toContain('context.occurrenceId');
    expect(source).not.toContain('async input => ({ rebuilt: input.workspaceId })');
  });
  it('routes local exported Job schedules through the supervisor-bound durable controller', async () => {
    const authored = jobScheduleGraph();
    const localGraph: ApplicationGraph = {
      ...authored,
      nodes: authored.nodes.map(node => node.kind === 'provider' && node.interface === 'JobRuntime'
        ? { ...node, implementation: 'local-job-runtime', config: { jobRuntime: { kind: 'local-job-runtime', persistence: 'application-database' } } }
        : node),
    };
    const published = applicationGraphWithEntrypointPublicSurface(localGraph, {
      operationIds: [], modelNames: [], durables: [{ kind: 'job', id: 'search.rebuild.v1' }],
    });
    const generated = generatedApplicationFetchGatewayModules(published, { surface: 'schedules' });
    const source = generated?.files['gateway.generated.ts'] ?? '';
    expect(source).toContain('endpointEnvironmentName');
    expect(source).toContain('archimancy.jobControllerRequest/v1alpha1');
    expect(source).toContain('context.admission');
    expect(source).toContain('context.occurrenceId');
    expect(source).not.toContain('agentic-start-jobs.workflow-system.svc:8091/v1/jobs');
    const provider = published.nodes.find(node => node.kind === 'provider' && node.interface === 'JobRuntime');
    if (!provider) throw new Error('Missing Job provider');
    const endpoints = [{ nodeId: provider.id, environmentName: applicationRuntimeEndpointEnvironmentName(provider.id) }];
    expect(generated?.runtimeEndpoints).toEqual(endpoints);
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-local-scheduled-jobs-'));
    try {
      // A hand-built graph carries no discovered profile authority, so Local emission (which requires the
      // selected plan) is covered by local-native-schedule.vertical.test.ts; endpoint derivation is target-independent.
      const artifacts = await emitGeneratedApplicationReactive({ graph: published, outDir, entrypoint: import.meta.filename, executionTarget: 'kubernetes' });
      expect(artifacts.find(artifact => artifact.kind === 'scheduleControlWorker')?.runtimeEndpoints).toEqual(endpoints);
    } finally { await rm(outDir, { recursive: true, force: true }); }
    const memoryGraph: ApplicationGraph = { ...published, nodes: published.nodes.map(node => node.kind === 'provider' && node.id === provider.id
      ? { ...node, config: { jobRuntime: { kind: 'local-job-runtime', persistence: 'memory' } } }
      : node) };
    expect(() => generatedApplicationFetchGatewayModules(memoryGraph, { surface: 'schedules' })).toThrow('requires application-database Job persistence');
  }, 60_000);
});

function jobScheduleGraph(): ApplicationGraph {
  const authored = workflowScheduleGraph();
  return {
    ...authored,
    nodes: [
      ...authored.nodes.filter((node) =>
        node.kind !== 'workflow'
        && node.kind !== 'workflowHandler'
        && node.kind !== 'workflowWorker'
        && !(node.kind === 'provider' && node.interface === 'WorkflowEngine')),
      {
        id: 'provider.job-runtime',
        kind: 'provider',
        name: 'JobRuntime',
        stability: 'experimental',
        interface: 'JobRuntime',
        implementation: 'kubernetes-job-runtime',
        config: { namespace: 'workflow-system' },
      },
      {
        id: 'job.search.rebuild.v1',
        kind: 'job',
        name: 'search.rebuild.v1',
        stability: 'experimental',
        contract: {
          name: 'search.rebuild',
          version: 'v1',
          input: { jsonSchema: { type: 'object', properties: { workspaceId: { type: 'string' } }, required: ['workspaceId'] } },
          output: { jsonSchema: { type: 'object', properties: { rebuilt: { type: 'string' } }, required: ['rebuilt'] } },
        },
        handlerSource: 'async input => ({ rebuilt: input.workspaceId })',
        events: Object.fromEntries(
          ['started', 'progressed', 'succeeded', 'failed', 'cancelled', 'timedOut'].map((name) => [
            name,
            {
              id: `jobs.search.rebuild.${name}.v1`,
              contract: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } },
            },
          ]),
        ),
        retry: { maxAttempts: 1, wholeAttempt: true },
        idempotency: { scope: 'applicationDeploymentContractContextAuthority', keySource: 'invocation', conflict: 'failClosed' },
        cancellation: { request: 'durableReceipt', terminal: 'firstTransitionWins', behavior: 'cooperativeThenProviderBounded' },
        retention: { source: 'profileWithAuthoredOverrides' },
        runtime: { interface: 'JobRuntime', selection: 'profile', protocol: 'archimancy.jobRuntime/v1alpha1' },
      },
    ],
    edges: [
      ...authored.edges,
      {
        from: { nodeId: 'provider.job-runtime' },
        to: { nodeId: 'job.search.rebuild.v1' },
        relationship: 'provides',
      },
    ],
  } as unknown as ApplicationGraph;
}

function workflowScheduleGraph(): ApplicationGraph {
  const authored = graph();
  return {
    ...authored,
    metadata: { ...authored.metadata, namespace: 'workflow-system' },
    nodes: [
      ...authored.nodes.filter((node) => node.kind === 'provider'),
      {
        id: 'provider.workflow-gateway', kind: 'provider', name: 'WorkflowGateway', stability: 'experimental',
        interface: 'WorkflowGateway', implementation: 'kubernetes-workflow-gateway', config: { kind: 'kubernetes-workflow-gateway' },
      },
      {
        id: 'provider.application-host',
        kind: 'provider',
        name: 'ApplicationHost',
        stability: 'stable',
        interface: 'ApplicationHost',
        implementation: 'managed-application-host',
        config: { host: { name: 'workflow-web', namespace: 'workflow-system' } },
      },
      {
        id: 'provider.workflow-engine',
        kind: 'provider',
        name: 'WorkflowEngine',
        stability: 'stable',
        interface: 'WorkflowEngine',
        implementation: 'hatchet',
        config: { namespace: 'workflow-system' },
      },
      {
        id: 'workflow.tenant.onboarding.v1',
        kind: 'workflow',
        name: 'tenant.onboarding.v1',
        stability: 'stable',
        contract: {
          name: 'tenant.onboarding',
          version: 'v1',
          input: { jsonSchema: { type: 'object' } },
          output: { jsonSchema: { type: 'object' } },
          errors: [],
          signals: [],
        },
        triggers: {
          crons: [{
            name: 'daily-onboarding',
            expression: '0 4 * * *',
            input: { tenantId: 'scheduled', requestId: 'daily' },
          }],
        },
      },
      {
        id: 'workflow-handler.tenant.onboarding.v1',
        kind: 'workflowHandler',
        name: 'tenant.onboarding.v1',
        stability: 'stable',
        workflow: { nodeId: 'workflow.tenant.onboarding.v1' },
        workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
        tasks: [],
        childWorkflows: [],
        taskBindings: [],
        childWorkflowBindings: [],
        handlerSource: 'async input => input',
        orchestrationBoundary: 'durableEffectsThroughTasks',
        deterministicOperations: ['task'],
        sourceAnalysis: 'closedWorkflowAllowlist',
      },
      {
        id: 'workflow-worker.tenant.onboarding.v1',
        kind: 'workflowWorker',
        name: 'tenant-onboarding-worker',
        stability: 'stable',
        workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
        handlers: [{ nodeId: 'workflow-handler.tenant.onboarding.v1' }],
        runtime: 'node',
        lifecycle: 'longLived',
        deployment: {
          replicas: 1,
          taskSlots: 4,
          durableSlots: 4,
          gracefulShutdownSeconds: 30,
          healthPort: 8080,
          egress: 'allowAll',
          scaling: { mode: 'fixed' },
        },
      },
    ],
  } as unknown as ApplicationGraph;
}

function graphWithHttp(): ApplicationGraph {
  const authored = graph();
  return {
    ...authored,
    nodes: [
      ...authored.nodes,
      {
        id: 'server.public-assistant',
        kind: 'server',
        name: 'public-assistant',
        stability: 'stable',
        routes: ['ask', 'internal'].map((id) => ({
          id,
          named: true,
          method: 'POST',
          path: `/${id}`,
          functionNative: {
            // 'internal' is the declared server-only route.
            ...(id === 'internal' ? { internal: true as const } : {}),
            input: { jsonSchema: { type: 'object' } },
            output: { jsonSchema: { type: 'object' } },
            handler: { source: 'async () => ({})' },
            idempotency: {
              source: 'http-idempotency-key',
              contextScoped: true,
            },
            requestBoundary: {
              durableValues: 'schema-normalized-only',
              rawRequestCapture: 'rejected',
              principal: 'framework-authenticated',
            },
          },
          diagnostics: {
            declaredName: true,
            staticPath: true,
            portableHandler: true,
            requestBoundary: true,
          },
        })),
        deployment: {
          namespace: 'agentic-start-system',
          replicas: 1,
          port: 80,
          maxRequestBodyBytes: 8_192,
          mutationRateLimit: { maxRequests: 20, windowSeconds: 60 },
        },
        resources: [],
        indexes: [],
        observability: {
          tracing: 'openTelemetry',
          metrics: 'prometheus',
          logs: 'structured',
        },
      },
    ],
  } as unknown as ApplicationGraph;
}

function graphWithSignal(gateway: ApplicationGatewayNode): ApplicationGraph {
  const authored = graph();
  return {
    ...authored,
    nodes: [
      ...authored.nodes,
      {
        id: 'stream.review-decision.v1',
        kind: 'stream',
        name: 'review-decision',
        version: 'v1',
        stability: 'stable',
        payload: { jsonSchema: { type: 'object' } },
        authority: 'postgres-outbox',
        delivery: 'at-least-once',
        replay: 'supported',
        partitioning: 'declared',
        compatibility: 'versioned-schema',
        authorization: 'application-defined',
        signal: {
          id: 'review-decision.v1',
          name: 'review-decision',
          version: 'v1',
          actions: [],
        },
      },
      {
        id: 'subscription.review-decisions',
        kind: 'subscription',
        name: 'review-decisions',
        stability: 'stable',
        source: { nodeId: 'stream.review-decision.v1' },
        delivery: 'sse',
        cursor: 'opaque-scoped',
        authorization: 'application-defined',
        authorizationSource: '() => true',
        retry: {
          mode: 'boundedExponentialBackoff',
          maxAttempts: 5,
          initialDelayMs: 250,
          maxDelayMs: 30_000,
          factor: 2,
        },
        suspension: 'bounded-failures',
      },
      gateway,
    ],
  } as unknown as ApplicationGraph;
}


function inferredReceiverGraph(): ApplicationGraph {
  const authored = applicationGraphWithEntrypointPublicSurface(graph(), { operationIds: [], modelNames: ['Workspace'] });
  return { ...authored, nodes: authored.nodes.map(node => {
    if (node.kind !== 'gateway') return node;
    const { authenticationSource: _source, authenticationProfile: _profile, ...receiver } = node;
    return { ...receiver, visibility: 'internal', inference: 'http-query-dependencies' };
  }) };
}
