import type { ApplicationGatewayNode, ApplicationGraph, ApplicationQueryNode } from '@archimancy/core';

/** Resolve the generated execution boundary for a query shared by internal
 * callbacks and explicit browser publication. Inferred HTTP callback receivers
 * retain their private placement; multiplicity within that class remains an
 * error for the caller, never an arbitrary first-wins choice. */
export function applicationQueryExecutionGateways(
  graph: ApplicationGraph,
  queryId: string,
): readonly ApplicationGatewayNode[] {
  const gateways = applicationQueryEmissionGateways(graph, queryId);
  const callbackReceivers = gateways.filter((candidate) =>
    candidate.visibility === 'internal' && candidate.inference === 'http-query-dependencies');
  return callbackReceivers.length > 0 ? callbackReceivers : gateways;
}

/** All generated copies of a query callback, including publication and private
 * receivers. Execution-route preference must not hide a copy from rebuilds. */
export function applicationQueryEmissionGateways(graph: ApplicationGraph, queryId: string): readonly ApplicationGatewayNode[] {
  return graph.nodes.filter((candidate): candidate is ApplicationGatewayNode =>
    candidate.kind === 'gateway' && candidate.materialization === 'generatedDeployment'
    && candidate.queries.some(reference => reference.nodeId === queryId));
}

/**
 * The operation identity of a view or query handle that a generated worker binds in place of a captured handle: the
 * public id its gateway serves, and the model, name and version the authored handle carries.
 */
export function applicationQueryHandleOperation(graph: ApplicationGraph, query: ApplicationQueryNode): {
  readonly id: string;
  readonly model: string;
  readonly name: string;
  readonly version: string;
} {
  const id = query.publicId ?? `${query.name}.${query.version}`;
  if (!query.modelOperation) return { id, model: 'Application', name: query.name, version: query.version };
  const modelNodeId = query.modelOperation.model.nodeId;
  const model = graph.nodes.find((node) => node.id === modelNodeId);
  if (model?.kind !== 'model') throw new Error(`Query ${query.id} names missing model ${modelNodeId}.`);
  return { id, model: model.name, name: query.modelOperation.name, version: query.version };
}
