// Browser publication through the real compiler when a profile layout partitions the public gateway.
// The neutral fixture has one authored public gateway, an internal gateway with commands and authorizeCommand,
// an MCP agent interface, and an HTTP POST query that the entrypoint also exports for the browser. A layout
// partition is a workload of its authored gateway, so publication still has exactly one boundary.
import type { ApplicationGatewayNode, ApplicationGraph } from '@archimancy/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/partitioned-public-gateway/app.ts', import.meta.url).pathname;

async function discover(profile: string): Promise<ApplicationGraph> {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile, hosted: true });
  if (!discovered.ok) throw new Error(discovered.error.message);
  return discovered.value.graph;
}

function gateway(graph: ApplicationGraph, id: string): ApplicationGatewayNode {
  const node = graph.nodes.find((candidate): candidate is ApplicationGatewayNode => candidate.kind === 'gateway' && candidate.id === id);
  if (!node) throw new Error(`Missing ${id}; gateways: ${graph.nodes.filter(candidate => candidate.kind === 'gateway').map(candidate => candidate.id).join(', ')}`);
  return node;
}

function queryNodeId(graph: ApplicationGraph, publicId: string): string {
  const node = graph.nodes.find(candidate => candidate.kind === 'query' && (candidate.publicId ?? `${candidate.name}.${candidate.version}`) === publicId);
  if (!node) throw new Error(`Missing query ${publicId}`);
  return node.id;
}

function httpQueryNodeId(graph: ApplicationGraph, path: string): string {
  const node = graph.nodes.find(candidate => candidate.kind === 'query' && candidate.httpReads?.some(read => read.path === path));
  if (!node) throw new Error(`Missing HTTP query ${path}`);
  return node.id;
}

const queryIds = (node: ApplicationGatewayNode) => node.queries.map(query => query.nodeId).sort();

describe('browser publication with a partitioned public gateway', () => {
  let authored: ApplicationGraph;
  let partitioned: ApplicationGraph;
  beforeAll(async () => {
    authored = await discover('local');
    partitioned = await discover('local-partitioned');
  }, 300_000);

  it('publishes the exported HTTP query through the single authored public gateway', () => {
    for (const graph of [authored, partitioned]) {
      const directory = httpQueryNodeId(graph, '/operator/tickets');
      expect(queryIds(gateway(graph, 'gateway.public'))).toContain(directory);
      expect(graph.edges).toContainEqual({ from: { nodeId: 'gateway.public' }, to: { nodeId: directory }, relationship: 'exposes' });
    }
  });

  it('keeps the layout partition a public workload of the authored gateway without attached operations', () => {
    const catalog = queryNodeId(partitioned, 'neutral.partition.catalog.v1');
    const partition = gateway(partitioned, 'gateway.public-reads');
    expect(partition).toMatchObject({ visibility: 'public', commands: [], subscriptions: [],
      layout: { kind: 'http', group: 'public-reads', members: ['public'], reason: 'authority' } });
    expect(queryIds(partition)).toEqual([catalog]);
    expect(queryIds(gateway(partitioned, 'gateway.public'))).not.toContain(catalog);
    expect(partitioned.nodes.filter(node => node.kind === 'gateway' && node.visibility === 'public' && node.layout === undefined)
      .map(node => node.id)).toEqual(['gateway.public']);
  });

  it('leaves the internal gateway, its commands and the agent interface off the browser boundary', () => {
    for (const graph of [authored, partitioned]) {
      const operations = gateway(graph, 'gateway.operations');
      expect(operations.visibility).toBe('internal');
      expect(operations.commands.length).toBe(1);
      expect(queryIds(operations)).toEqual([queryNodeId(graph, 'neutral.partition.ticket-queue.v1')]);
      const browserQueries = graph.nodes.filter((node): node is ApplicationGatewayNode => node.kind === 'gateway' && node.visibility === 'public')
        .flatMap(queryIds);
      expect(browserQueries).not.toContain(queryNodeId(graph, 'neutral.partition.ticket-queue.v1'));
    }
  });
});
