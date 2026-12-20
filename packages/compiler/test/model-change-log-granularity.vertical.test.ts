// typecast-file-boundary: synthetic minimal graph nodes isolate model change-log granularity classification.
import { describe, expect, it } from 'vitest';
import type { ApplicationGraph } from '@archimancy/core';
import {
  invalidationChangeTrackedModelNames,
  nativeModelChangeLogGranularity,
  rowChangeTrackedModelNames,
} from '../src/application-native-edit-lifecycle.js';

describe('nativeModelChangeLogGranularity (unconsumed model_changes suppression)', () => {
  it('assigns row granularity to indexed models, invalidation to public live-gateway models, and none to internal/unsubscribed models', () => {
    const graphNodes: ApplicationGraph['nodes'][number][] = [
      { id: 'model.IndexedItem', kind: 'model', name: 'IndexedItem', runtime: { name: 'IndexedItem' } } as unknown as ApplicationGraph['nodes'][number],
      { id: 'model.LiveItem', kind: 'model', name: 'LiveItem', runtime: { name: 'LiveItem' } } as unknown as ApplicationGraph['nodes'][number],
      { id: 'model.InternalOnly', kind: 'model', name: 'InternalOnly', runtime: { name: 'InternalOnly' } } as unknown as ApplicationGraph['nodes'][number],
      { id: 'model.RpcSnapshotOnly', kind: 'model', name: 'RpcSnapshotOnly', runtime: { name: 'RpcSnapshotOnly' } } as unknown as ApplicationGraph['nodes'][number],
      { id: 'model.InternalGatewayOnly', kind: 'model', name: 'InternalGatewayOnly', runtime: { name: 'InternalGatewayOnly' } } as unknown as ApplicationGraph['nodes'][number],
      {
        id: 'index.items',
        kind: 'index',
        name: 'items-search',
        source: { nodeId: 'model.IndexedItem' },
      } as unknown as ApplicationGraph['nodes'][number],
      {
        id: 'query.live-list',
        kind: 'query',
        name: 'live-list',
        reads: [{ model: { nodeId: 'model.LiveItem' } }],
      } as unknown as ApplicationGraph['nodes'][number],
      {
        id: 'query.internal-rpc',
        kind: 'query',
        name: 'internal-rpc',
        reads: [{ model: { nodeId: 'model.RpcSnapshotOnly' } }],
      } as unknown as ApplicationGraph['nodes'][number],
      {
        id: 'query.internal-gateway-read',
        kind: 'query',
        name: 'internal-gateway-read',
        reads: [{ model: { nodeId: 'model.InternalGatewayOnly' } }],
      } as unknown as ApplicationGraph['nodes'][number],
      {
        id: 'gateway.public-ui',
        kind: 'gateway',
        name: 'public-ui',
        visibility: 'public',
        queries: [{ nodeId: 'query.live-list' }],
      } as unknown as ApplicationGraph['nodes'][number],
      {
        id: 'gateway.http-deps',
        kind: 'gateway',
        name: 'http-deps',
        visibility: 'internal',
        inference: 'http-query-dependencies',
        queries: [{ nodeId: 'query.internal-rpc' }],
      } as unknown as ApplicationGraph['nodes'][number],
      {
        id: 'gateway.internal-only',
        kind: 'gateway',
        name: 'internal-only',
        visibility: 'internal',
        queries: [{ nodeId: 'query.internal-gateway-read' }],
      } as unknown as ApplicationGraph['nodes'][number],
    ];
    const nodes = new Map(graphNodes.map((node) => [node.id, node]));

    expect([...rowChangeTrackedModelNames(nodes, [])]).toEqual(['IndexedItem']);
    expect([...invalidationChangeTrackedModelNames(nodes, [])]).toEqual(['LiveItem']);
    expect(nativeModelChangeLogGranularity(nodes, [], 'IndexedItem')).toBe('row');
    expect(nativeModelChangeLogGranularity(nodes, [], 'LiveItem')).toBe('invalidation');
    expect(nativeModelChangeLogGranularity(nodes, [], 'InternalOnly')).toBe('none');
    expect(nativeModelChangeLogGranularity(nodes, [], 'RpcSnapshotOnly')).toBe('none');
    expect(nativeModelChangeLogGranularity(nodes, [], 'InternalGatewayOnly')).toBe('none');
  });
});
