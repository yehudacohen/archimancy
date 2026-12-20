import type { ApplicationGraph } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import {
  captureDiscoveredApplicationProfileAuthority,
  inheritApplicationProfileAuthority,
  sealApplicationProfileAuthorityGraph,
  withTrustedDiscoveryMaterializationScope,
} from '../src/application-profile-authority.js';
import { captureUnchangedOwnData } from '../src/own-data-comparison.js';

describe('captureUnchangedOwnData', () => {
  it('supports memoized frozen-object getters and detects changed return identity', () => {
    const schema = Object.freeze({
      type: 'object',
      properties: Object.freeze({ id: Object.freeze({ type: 'string' }) }),
    });
    let currentSchema: Record<string, unknown> = schema;
    const holder = Object.freeze({
      kind: 'declared',
      get jsonSchema() {
        return currentSchema;
      },
    });
    const graph = { nodes: [{ id: 'node.a', schema: holder }] };

    const unchanged = captureUnchangedOwnData(graph);
    expect(unchanged).toBeDefined();
    expect(unchanged?.()).toBe(true);

    // Returning a different object instance (even with identical fields) must fail closed.
    currentSchema = Object.freeze({
      type: 'object',
      properties: Object.freeze({ id: Object.freeze({ type: 'string' }) }),
    });
    expect(unchanged?.()).toBe(false);
  });

  it('tracks mutable descendants returned by a memoized object getter', () => {
    const mutableNested = { count: 1 };
    const holder = Object.freeze({
      get details() {
        return mutableNested;
      },
    });
    const unchanged = captureUnchangedOwnData({ holder });
    expect(unchanged).toBeDefined();
    expect(unchanged?.()).toBe(true);

    mutableNested.count = 2;
    expect(unchanged?.()).toBe(false);
  });

  it('reuses deeply frozen pure subtrees safely while still detecting mutable parent edits', () => {
    const frozenSubtree = Object.freeze({
      items: Object.freeze([Object.freeze({ name: 'alpha' })]),
    });
    const parentA = { shared: frozenSubtree, tag: 'v1' };
    const parentB = { shared: frozenSubtree, tag: 'v1' };

    const checkA = captureUnchangedOwnData(parentA);
    const checkB = captureUnchangedOwnData(parentB);
    expect(checkA?.()).toBe(true);
    expect(checkB?.()).toBe(true);

    parentB.tag = 'v2';
    expect(checkA?.()).toBe(true);
    expect(checkB?.()).toBe(false);
  });

  it('refuses cycles and proxies fail-closed', () => {
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    expect(captureUnchangedOwnData(cycle)).toBeUndefined();

    const proxy = new Proxy({ value: 1 }, {});
    expect(captureUnchangedOwnData({ proxy })).toBeUndefined();
  });

  it('revokes unsealed intermediate graphs on materialization scope exit and seals escaping graphs fail-closed', async () => {
    const baseGraph: ApplicationGraph = {
      apiVersion: 'archimancy.appGraph/v1alpha1',
      kind: 'ApplicationGraph',
      metadata: { name: 'neutral-app', namespace: 'neutral-ns' },
      nodes: [],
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
    const escapingMetadata = { name: 'neutral-app', namespace: 'neutral-ns' };
    const intermediateGraph: ApplicationGraph = { ...baseGraph, metadata: { ...baseGraph.metadata } };
    const escapingGraph: ApplicationGraph = { ...baseGraph, metadata: escapingMetadata };

    await withTrustedDiscoveryMaterializationScope(async () => {
      captureDiscoveredApplicationProfileAuthority(baseGraph);
      expect(inheritApplicationProfileAuthority(baseGraph, intermediateGraph)).toBe(true);
      expect(inheritApplicationProfileAuthority(intermediateGraph, escapingGraph)).toBe(true);
      sealApplicationProfileAuthorityGraph(escapingGraph);
    });

    // Unsealed intermediate graphs must have their temporary grant revoked after scope exit.
    expect(inheritApplicationProfileAuthority(baseGraph, { ...baseGraph })).toBe(false);
    expect(inheritApplicationProfileAuthority(intermediateGraph, { ...baseGraph })).toBe(false);

    // Sealed escaping graph keeps valid authority until mutated.
    expect(inheritApplicationProfileAuthority(escapingGraph, { ...escapingGraph })).toBe(true);
    escapingMetadata.name = 'tampered-app';
    expect(inheritApplicationProfileAuthority(escapingGraph, { ...escapingGraph })).toBe(false);
  });

  it('shares one own-data checker across unchanged captures and forks a fresh checker after mutation', () => {
    const graph = {
      nodes: Array.from({ length: 16 }, (_, index) => ({
        id: `node.${index}`,
        tags: ['alpha', `item-${index}`],
        meta: { active: true, revision: index },
      })),
    };

    const first = captureUnchangedOwnData(graph);
    const second = captureUnchangedOwnData(graph);
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(first?.()).toBe(true);

    // Deep array element mutation invalidates the shared checker and forces a fresh capture.
    const targetNode = graph.nodes[7];
    if (!targetNode) throw new Error('Expected target node.');
    targetNode.tags[1] = 'item-7-edited';
    expect(first?.()).toBe(false);

    const third = captureUnchangedOwnData(graph);
    expect(third).toBeDefined();
    expect(third).not.toBe(first);
    expect(third?.()).toBe(true);
    expect(first?.()).toBe(false);

    // Array length / structural changes must also fail closed.
    targetNode.tags.push('extra');
    expect(third?.()).toBe(false);
  });
});
