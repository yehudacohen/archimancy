import type { ApplicationGraph } from '@archimancy/core';

function collectNodeReferences(value: unknown, owner: string, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectNodeReferences(item, owner, into);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'nodeId' && typeof entry === 'string' && entry !== owner) into.add(entry);
    else collectNodeReferences(entry, owner, into);
  }
}

/**
 * Queries that nothing in this graph reaches. A query executes only inside a
 * workload that some other node places it in (a gateway exposing it, an agent
 * tool, a task reading it, ...), and every such placement references the
 * query by graph edge or by `nodeId`. A query declared in an included module
 * but exposed by nothing in the selected entrypoint has no workload and no
 * caller, so a deployed target emits no runtime-access envelope for it. A
 * query that is referenced but still not placed stays an error.
 */
export function applicationUnreferencedQueryNodeIds(graph: ApplicationGraph): readonly string[] {
  const referenced = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.from.nodeId !== edge.to.nodeId) referenced.add(edge.to.nodeId);
  }
  for (const node of graph.nodes) collectNodeReferences(node, node.id, referenced);
  return graph.nodes
    .flatMap((node) => node.kind === 'query' && !referenced.has(node.id) ? [node.id] : [])
    .sort();
}
