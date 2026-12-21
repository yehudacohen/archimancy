import { AI } from '@archimancy/ai';
import { app, applicationGraphFor, type } from '@archimancy/archimancy';
import {
  type ApplicationGraph,
  type ApplicationGraphEdge,
  type ApplicationGraphNodeRef,
  normalizeApplicationGraph,
} from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationGraphState,
  addApplicationGraphEdge,
  applicationGraphFromState,
} from '../src/application-graph-state.js';

function emptyGraphState(): ApplicationGraphState {
  return {
    graphNodes: [],
    graphEdges: [],
    providerRequirements: [],
    providerBindings: [],
  };
}

function edgeWithInterface(
  fromNodeId: string,
  toNodeId: string,
  relationship: ApplicationGraphEdge['relationship'],
  providerInterface?: string,
): ApplicationGraphEdge {
  const fromRef: ApplicationGraphNodeRef = providerInterface !== undefined
    ? Object.assign({ nodeId: fromNodeId }, { interface: providerInterface })
    : { nodeId: fromNodeId };
  return {
    from: fromRef,
    to: { nodeId: toNodeId },
    relationship,
  };
}

describe('application graph edge deduplication across interface metadata', () => {
  it('merges duplicate (from.nodeId, relationship, to.nodeId) edges while preserving defined interface metadata in either order', () => {
    const state = emptyGraphState();

    // Interface-bearing edge first, then bare nodeId edge.
    addApplicationGraphEdge(state, edgeWithInterface('provider.ai', 'taskHandler.step-a', 'provides', 'AI'));
    addApplicationGraphEdge(state, edgeWithInterface('provider.ai', 'taskHandler.step-a', 'provides'));

    // Bare nodeId edge first, then interface-bearing edge.
    addApplicationGraphEdge(state, edgeWithInterface('provider.ai', 'taskHandler.step-b', 'provides'));
    addApplicationGraphEdge(state, edgeWithInterface('provider.ai', 'taskHandler.step-b', 'provides', 'AI'));

    // Empty interface string treated as omitted when merged with a defined interface.
    addApplicationGraphEdge(state, edgeWithInterface('provider.ai', 'taskHandler.step-c', 'provides', ''));
    addApplicationGraphEdge(state, edgeWithInterface('provider.ai', 'taskHandler.step-c', 'provides', 'AI'));

    expect(state.graphEdges).toHaveLength(3);
    for (const target of ['taskHandler.step-a', 'taskHandler.step-b', 'taskHandler.step-c']) {
      const matching = state.graphEdges.filter(
        (edge) => edge.from.nodeId === 'provider.ai' && edge.to.nodeId === target && edge.relationship === 'provides',
      );
      expect(matching).toHaveLength(1);
      expect(matching[0] && Reflect.get(matching[0].from, 'interface')).toBe('AI');
    }

    const graph = applicationGraphFromState('neutral-edge-dedup', state);
    expect(graph.edges).toHaveLength(3);
  });

  it('fails closed when duplicate edges declare conflicting non-empty interfaces', () => {
    const state = emptyGraphState();
    addApplicationGraphEdge(state, edgeWithInterface('provider.shared', 'taskHandler.step', 'provides', 'AI'));

    expect(() =>
      addApplicationGraphEdge(state, edgeWithInterface('provider.shared', 'taskHandler.step', 'provides', 'EventLog')),
    ).toThrow(/conflicting from\.interface metadata \(AI vs EventLog\)/u);

    const rawGraph: ApplicationGraph = {
      ...applicationGraphFromState('neutral-edge-conflict', state),
      edges: [
        edgeWithInterface('provider.shared', 'taskHandler.step', 'provides', 'AI'),
        edgeWithInterface('provider.shared', 'taskHandler.step', 'provides', 'EventLog'),
      ],
    };
    expect(() => normalizeApplicationGraph(rawGraph)).toThrow(
      /conflicting from\.interface metadata \(AI vs EventLog\)/u,
    );
  });

  it('deduplicates provides edges when normalizeApplicationGraph receives edges with and without interface', () => {
    const state = emptyGraphState();
    const base = applicationGraphFromState('neutral-normalize-dedup', state);
    const normalized = normalizeApplicationGraph({
      ...base,
      edges: [
        edgeWithInterface('provider.ai', 'taskHandler.step', 'provides'),
        edgeWithInterface('provider.ai', 'taskHandler.step', 'provides', 'AI'),
      ],
    });
    expect(normalized.edges).toHaveLength(1);
    expect(normalized.edges[0] && Reflect.get(normalized.edges[0].from, 'interface')).toBe('AI');
  });

  it('emits exactly one canonical provides edge for a workflow step consuming an injected AI capability', () => {
    const application = app('neutral-ai-workflow-dedup');
    const Inference = AI.named('inference');
    application.profile('local', (profile) => {
      profile.provide(Inference, AI.deterministic({ fixture: { response: 'bounded' } }));
    });
    const inference = application.inject(Inference);

    application.workflow(
      'neutral-ai-step.v1',
      {
        input: type({ threadId: 'string' }),
        output: type({ ready: 'boolean' }),
      },
      {
        requires: [Inference],
        __generatedBindings: { Inference },
      },
      async () => {
        void Inference;
        return { ready: true };
      },
    );

    const graph = applicationGraphFor(application.composition);
    expect(graph).toBeDefined();
    if (!graph) return;

    const aiProvidesEdges = graph.edges.filter(
      (edge) =>
        edge.from.nodeId === 'provider.ai.v1alpha1.inference'
        && edge.relationship === 'provides',
    );
    expect(aiProvidesEdges).toHaveLength(1);
    expect(aiProvidesEdges[0] && Reflect.get(aiProvidesEdges[0].from, 'interface')).toBe('AI');

    const keys = graph.edges.map((edge) => `${edge.from.nodeId}\0${edge.relationship}\0${edge.to.nodeId}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
