import type { ApplicationGatewayNode, ApplicationGraph, ApplicationOperationCatalog, ApplicationOperationDescriptor } from '@archimancy/core';

/** @internal One compiler-selected edge, shared by reader wiring and receiver
 * grants. This is metadata, never a runtime credential or authorization receipt. */
export interface ApplicationQueryWorkflowObservationContract {
  readonly queryId: string;
  readonly queryNodeId: string;
  readonly application: string;
  readonly operation: ApplicationOperationDescriptor;
  readonly catalogRevision: string;
  readonly audience: string;
  readonly timeoutMs: number;
  readonly bindings: readonly {
    readonly identifier: string;
    readonly contract: string;
    readonly version: string;
    readonly workerNodeId: string;
    readonly workflowNodeId: string;
  }[];
}

/** Resolve exact authored roots through their selected handler and worker. Do
 * not infer an engine/worker from a matching name or drop an unresolved edge. */
export function applicationQueryWorkflowObservationContracts(
  graph: ApplicationGraph, gateway: ApplicationGatewayNode, catalog: ApplicationOperationCatalog,
): readonly ApplicationQueryWorkflowObservationContract[] {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const selectedQueries = gateway.queries.flatMap(reference => {
    const query = nodes.get(reference.nodeId);
    return query?.kind === 'query' && query.workflowObservationBindings?.length ? [query] : [];
  });
  if (!selectedQueries.length) return [];
  const invalid: (code: string) => never = code => { throw new Error(`APPLICATION_QUERY_WORKFLOW_OBSERVATION_${code}`); };
  if (nodes.size !== graph.nodes.length || nodes.get(gateway.id) !== gateway
    || new Set(gateway.queries.map(reference => reference.nodeId)).size !== gateway.queries.length) invalid('GRAPH_INVALID');
  if (catalog.application !== graph.metadata.name || !catalog.revision.trim()) invalid('CATALOG_MISSING');
  return selectedQueries.map(query => {
    const operations = catalog.operations.filter(operation => operation.placement.nodeId === query.id && operation.kind === 'query');
    const operation = operations[0];
    if (operations.length !== 1 || !operation || operation.version !== query.version) invalid('CATALOG_MISSING');
    // The first maintained sender is a relational one-shot query callback. Other
    // query families keep their early refusal until their own invocation gates.
    if (!query.database || query.kubernetes || query.search || query.selection
      || !Number.isSafeInteger(query.budgets.timeoutMs) || query.budgets.timeoutMs < 1 || query.budgets.timeoutMs > 120000) invalid('QUERY_UNSUPPORTED');
    const identifiers = new Set<string>();
    const bindings = (query.workflowObservationBindings ?? []).map(binding => {
      if (!/^[A-Za-z_$][\w$]*$/u.test(binding.identifier) || identifiers.has(binding.identifier)
        || binding.methods.length !== 2 || binding.methods[0] !== 'attach' || binding.methods[1] !== 'observe') invalid('BINDING_INVALID');
      identifiers.add(binding.identifier);
      const workflow = nodes.get(binding.workflow.nodeId), engine = nodes.get(binding.workflowEngine.nodeId);
      const handlers = graph.nodes.filter(node => node.kind === 'workflowHandler' && node.workflow.nodeId === binding.workflow.nodeId);
      const handler = handlers[0];
      if (workflow?.kind !== 'workflow' || engine?.kind !== 'provider' || engine.interface !== 'WorkflowEngine'
        || handlers.length !== 1 || handler?.kind !== 'workflowHandler' || handler.workflowEngine.nodeId !== engine.id) invalid('BINDING_INVALID');
      const workers = graph.nodes.filter(node => node.kind === 'workflowWorker'
        && node.handlers.some(reference => reference.nodeId === handler.id));
      const worker = workers[0];
      if (workers.length !== 1 || worker?.kind !== 'workflowWorker' || worker.workflowEngine.nodeId !== engine.id) invalid('WORKER_INVALID');
      return Object.freeze({ identifier: binding.identifier, contract: workflow.name, version: workflow.contract.version,
        workerNodeId: worker.id, workflowNodeId: workflow.id });
    });
    return Object.freeze({ queryId: query.publicId ?? `${query.name}.${query.version}`, queryNodeId: query.id,
      application: graph.metadata.name, operation, catalogRevision: catalog.revision, audience: gateway.id,
      timeoutMs: query.budgets.timeoutMs, bindings: Object.freeze(bindings) });
  });
}
