import type { ApplicationGraphEdge } from './application-graph.js';

function mergeNormalizedEdgeEndpoint(
  existing: ApplicationGraphEdge['from'],
  incoming: ApplicationGraphEdge['from'],
  edgeLabel: string,
  side: 'from' | 'to',
): ApplicationGraphEdge['from'] {
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (value === undefined || (key === 'interface' && value === '')) continue;
    merged[key] = value;
  }
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || (key === 'interface' && value === '')) continue;
    const current = merged[key];
    if (current === undefined) {
      merged[key] = value;
      continue;
    }
    if (current !== value) {
      throw new Error(
        `Application graph edge ${edgeLabel} has conflicting ${side}.${key} metadata (${String(current)} vs ${String(value)}).`,
      );
    }
  }
  return { ...merged, nodeId: existing.nodeId };
}

export function dedupeApplicationGraphEdges(edges: readonly ApplicationGraphEdge[]): ApplicationGraphEdge[] {
  const byKey = new Map<string, ApplicationGraphEdge>();
  for (const edge of edges) {
    const key = `${edge.from.nodeId}\0${edge.relationship}\0${edge.to.nodeId}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, edge);
      continue;
    }
    const edgeLabel = `${existing.from.nodeId} --${existing.relationship}--> ${existing.to.nodeId}`;
    byKey.set(key, {
      from: mergeNormalizedEdgeEndpoint(existing.from, edge.from, edgeLabel, 'from'),
      to: mergeNormalizedEdgeEndpoint(existing.to, edge.to, edgeLabel, 'to'),
      relationship: existing.relationship,
    });
  }
  return [...byKey.values()];
}
