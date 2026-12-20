import { type ApplicationGraph, type ApplicationGatewayNode, validateApplicationGraphStructure } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { applicationGraphWithEntrypointPublicSurface } from '../src/application-facade/public-surface.js';
import { publicSurfaceAuthorityGraph as graph } from './fixtures/public-surface-authority-graph.js';

function withPolicy(
  authored: ApplicationGraph,
  classification: 'application-policy' | 'public' | 'runtime-grantable' = 'application-policy',
): ApplicationGraph {
  return {
    ...authored,
    nodes: authored.nodes.map(node => {
      if (node.kind !== 'model' || node.id !== 'model.Workspace') return node;
      const common = node.common;
      if (!common) throw new Error('Expected neutral common model contract.');
      return { ...node, common: { ...common, operations: (common.operations ?? []).map(operation =>
        operation.name === 'create'
          ? { ...operation, authority: {
            classification, permissionIds: [], grantable: classification === 'runtime-grantable', delegable: false,
            scope: { kind: 'all' as const },
          } }
          : operation) } };
    }),
  };
}

function authoredGateway(policySource: string): ApplicationGraph {
  const published = applicationGraphWithEntrypointPublicSurface(graph(), {
    operationIds: [], modelNames: ['Workspace'],
  });
  return withPolicy({
    ...published,
    nodes: published.nodes.map(node => node.kind === 'gateway'
      ? { ...node, id: 'gateway.authored', name: 'authored', commandAuthorizationSource: policySource }
      : node),
    edges: published.edges.map(edge => ({
      ...edge,
      from: edge.from.nodeId === 'gateway.web' ? { ...edge.from, nodeId: 'gateway.authored' } : edge.from,
      to: edge.to.nodeId === 'gateway.web' ? { ...edge.to, nodeId: 'gateway.authored' } : edge.to,
    })),
  });
}

describe('inferred public command policy boundary', () => {
  it.each([
    { label: 'model export', operationIds: [], modelNames: ['Workspace'] },
    { label: 'direct operation export', operationIds: ['Workspace.create'], modelNames: [] },
  ])('refuses a missing application transport policy for $label', (surface) => {
    expect(() => applicationGraphWithEntrypointPublicSurface(withPolicy(graph()), surface))
      .toThrow(/cannot supply application policy.*Workspace.create.*authorizeCommand/);
  });

  it('does not substitute a transactional beforeCommit callback for transport policy', () => {
    const authored = withPolicy(graph());
    const transactionPolicy: ApplicationGraph = {
      ...authored,
      nodes: authored.nodes.map(node => node.kind === 'commandHandler'
        ? { ...node, beforeCommit: { source: 'async () => {}' } }
        : node),
    };
    expect(() => applicationGraphWithEntrypointPublicSurface(transactionPolicy, {
      operationIds: [], modelNames: ['Workspace'],
    })).toThrow(/cannot supply application policy/);
  });

  it('applies the same refusal to custom model command names', () => {
    const authored = withPolicy(graph());
    const custom: ApplicationGraph = {
      ...authored,
      nodes: authored.nodes.map(node => {
        if (node.kind !== 'model' || !node.common) return node;
        const common = node.common;
        return { ...node, common: { ...common, operations: (common.operations ?? []).map(operation =>
          operation.name === 'create' ? { ...operation, name: 'custom-write', operation: 'custom' as const } : operation) } };
      }),
    };
    expect(() => applicationGraphWithEntrypointPublicSurface(custom, {
      operationIds: ['Workspace.create'], modelNames: [],
    })).toThrow(/cannot supply application policy/);
  });

  it.each(['async () => false', 'async () => true'])('preserves the explicit authored policy %s', (source) => {
    const authored = authoredGateway(source);
    const published = applicationGraphWithEntrypointPublicSurface(authored, {
      operationIds: [], modelNames: ['Workspace'],
    });
    expect(published.nodes.filter(node => node.kind === 'gateway')).toEqual(
      authored.nodes.filter(node => node.kind === 'gateway'),
    );
    expect(published.nodes.find(node => node.kind === 'gateway')).toMatchObject({
      commandAuthorizationSource: source,
    });
  });

  it('leaves query-only exports independent of unexposed policy commands', () => {
    const published = applicationGraphWithEntrypointPublicSurface(withPolicy(graph()), {
      operationIds: ['Workspace.list'], modelNames: [],
    });
    expect(published.nodes.find(node => node.kind === 'gateway')).toMatchObject({
      queries: [{ nodeId: 'query.Workspace.list' }], commands: [],
    });
  });

  it.each(['assigned', 'public', 'runtime-grantable'])('retains deliberate %s authority without inventing application policy', (classification) => {
    const authored = classification === 'assigned' ? graph()
      : withPolicy(graph(), classification === 'public' ? 'public' : 'runtime-grantable');
    const published = applicationGraphWithEntrypointPublicSurface(authored, {
      operationIds: [], modelNames: ['Workspace'],
    });
    expect(published.nodes.find(node => node.kind === 'gateway')).toMatchObject({
      commands: [{
        command: { nodeId: 'command.Workspace.create' },
        handler: { nodeId: 'command-handler.Workspace.create' },
      }],
    });
    const model = published.nodes.find(node => node.id === 'model.Workspace');
    expect(model?.kind === 'model' ? model.common?.operations?.[0]?.authority?.classification : undefined)
      .toBe(classification);
  });

  it('retains an internal command receiver without publishing its application-policy command', () => {
    const authored = authoredGateway('async () => true');
    const internal: ApplicationGraph = {
      ...authored,
      nodes: authored.nodes.map(node => node.kind === 'gateway' ? { ...node, visibility: 'internal', queries: [] } : node),
    };
    const published = applicationGraphWithEntrypointPublicSurface(internal, {
      operationIds: [], modelNames: ['Workspace'],
    });
    const gateways = published.nodes.filter((node): node is ApplicationGatewayNode => node.kind === 'gateway');
    expect(gateways.find(node => node.visibility === 'internal')?.commands).toHaveLength(1);
    expect(gateways.find(node => node.visibility === 'public')?.commands).toEqual([]);
  });

  it('preserves a hosted gateway policy when an explicit command export is attached', () => {
    const source = 'async () => false';
    const authored = authoredGateway(source);
    const hosted: ApplicationGraph = {
      ...authored,
      nodes: authored.nodes.map(node => node.kind === 'gateway'
        ? { ...node, materialization: 'runtimeOnly', commands: [], queries: [] }
        : node),
      edges: [],
    };
    const published = applicationGraphWithEntrypointPublicSurface(hosted, {
      hosted: true, operationIds: ['Workspace.create'], modelNames: [],
    });
    expect(published.nodes.find(node => node.kind === 'gateway')).toMatchObject({
      commands: [{ command: { nodeId: 'command.Workspace.create' }, handler: { nodeId: 'command-handler.Workspace.create' } }],
      commandAuthorizationSource: source,
    });
  });

  it('refuses a command public identity claimed by two different model owners', () => {
    const authored = graph();
    const model = authored.nodes.find(node => node.kind === 'model' && node.id === 'model.Workspace');
    if (model?.kind !== 'model') throw new Error('Expected neutral model fixture.');
    expect(() => applicationGraphWithEntrypointPublicSurface({
      ...authored, nodes: [...authored.nodes, { ...model, id: 'model.unrelated', name: 'Unrelated' }],
    }, { operationIds: [], modelNames: ['Workspace'] })).toThrow(/ambiguous model command authority/);
  });

  it('keeps the existing missing-callback refusal when a hosted gateway receives a command', () => {
    const authored = authoredGateway('async () => false');
    const hosted: ApplicationGraph = {
      ...authored,
      nodes: authored.nodes.map(node => {
        if (node.kind !== 'gateway') return node;
        const { commandAuthorizationSource: _source, ...withoutPolicy } = node;
        return { ...withoutPolicy, materialization: 'runtimeOnly', commands: [], queries: [] };
      }),
      edges: [],
    };
    const published = applicationGraphWithEntrypointPublicSurface(hosted, {
      hosted: true, operationIds: ['Workspace.create'], modelNames: [],
    });
    const gateway = published.nodes.find(node => node.kind === 'gateway');
    if (gateway?.kind !== 'gateway') throw new Error('Expected hosted gateway.');
    // The shared fixture is intentionally erased outside gateway structure.
    // Follow the existing gateway-only validator pattern and assert the exact
    // diagnostic, with a paired callback restoration control.
    const missingPolicy = (candidate: ApplicationGatewayNode) => validateApplicationGraphStructure({
      ...published, nodes: [candidate], edges: [],
    }).some(diagnostic => diagnostic.message
      === 'Application gateway gateway.authored exposes commands without an application authorization callback.');
    expect(missingPolicy(gateway)).toBe(true);
    expect(missingPolicy({ ...gateway, commandAuthorizationSource: 'async () => false' })).toBe(false);
  });

  it('refuses a mismatched selected command handler instead of deriving authority from another model', () => {
    const authored = graph();
    const mismatched: ApplicationGraph = {
      ...authored,
      nodes: authored.nodes.map(node => node.kind === 'commandHandler'
        ? { ...node, model: { nodeId: 'model.absent' } }
        : node),
    };
    expect(() => applicationGraphWithEntrypointPublicSurface(mismatched, {
      operationIds: [], modelNames: ['Workspace'],
    })).toThrow(/requires an exact model command binding/);
  });
});
