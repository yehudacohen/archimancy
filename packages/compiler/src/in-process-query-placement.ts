import type { ApplicationGraph } from '@archimancy/core';

/**
 * A member that binds a relational query in-process (a processor or stream
 * processor calling a view on its own database) runs that query inside its
 * own workload, so the query executes there too.
 */
export function withInProcessQueryExecutions<T extends { readonly executionNodeIds?: readonly string[] }>(
  graph: ApplicationGraph,
  placement: T,
): T {
  const members = placement.executionNodeIds;
  if (!members) return placement;
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const queries = new Set<string>();
  for (const id of members) {
    const node = nodes.get(id);
    const bindings = node && "queryBindings" in node ? node.queryBindings : undefined;
    if (!Array.isArray(bindings)) continue;
    for (const binding of bindings) {
      const queryId = binding?.query?.nodeId;
      if (typeof queryId === "string" && nodes.get(queryId)?.kind === "query" && !members.includes(queryId)) {
        queries.add(queryId);
      }
    }
  }
  return queries.size === 0 ? placement : { ...placement, executionNodeIds: [...members, ...[...queries].sort()] };
}
