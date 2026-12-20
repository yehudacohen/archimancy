import type { WorkflowContract } from './contracts.js';

export interface WorkflowExecutionDeclaration {
  readonly nodeId: string; readonly handlerId: string; readonly name: string;
  readonly kind: 'task' | 'signal-task' | 'workflow' | 'saga';
  readonly registration: 'ordinary' | 'durable';
}

/** @internal Complete compiler-declared membership of one emitted worker
 * process. Shared by actual registration emission and future DEV preparation;
 * never filter this roster down to the edited handler. A graph contract is not
 * a genuine worker/provider identity, history floor or engine-ingress fence. */
export function workflowWorkerExecutionUnit(contract: Pick<WorkflowContract, 'worker' | 'provider' | 'tasks' | 'workflows' | 'sagas'>) {
  const declarations: WorkflowExecutionDeclaration[] = [];
  for (const { task, handler } of contract.tasks) {
    const durable = Boolean(handler.signalBindings?.length);
    declarations.push(Object.freeze({ nodeId: task.id, handlerId: handler.id, name: task.name,
      kind: durable ? 'signal-task' : 'task', registration: durable ? 'durable' : 'ordinary' }));
  }
  for (const { workflow, handler } of contract.workflows) declarations.push(Object.freeze({ nodeId: workflow.id,
    handlerId: handler.id, name: workflow.name, kind: 'workflow', registration: 'durable' }));
  for (const saga of contract.sagas) declarations.push(Object.freeze({ nodeId: saga.id,
    handlerId: saga.id, name: saga.name, kind: 'saga', registration: 'ordinary' }));
  const declarationKinds: WorkflowExecutionDeclaration['kind'][] = [];
  for (const kind of ['task', 'signal-task', 'workflow', 'saga'] as const) { // typecast: exact established registration-log vocabulary/order.
    if (declarations.some(value => value.kind === kind)) declarationKinds.push(kind);
  }
  return Object.freeze({
    workerId: contract.worker.id, providerId: contract.provider.id,
    declarations: Object.freeze(declarations), declarationKinds: Object.freeze(declarationKinds),
    registration: Object.freeze({ workerName: contract.worker.name,
      ordinary: Object.freeze(declarations.filter(value => value.registration === 'ordinary').map(value => value.name)),
      durable: Object.freeze(declarations.filter(value => value.registration === 'durable').map(value => value.name)) }),
    // Declared startup cron targets only. Dynamically reconciled engine timers,
    // events and crons remain separate provider/dispatcher coverage obligations.
    declaredCrons: Object.freeze(contract.workflows.flatMap(({ workflow }) => workflow.triggers.crons.map(cron =>
      Object.freeze({ workflowNodeId: workflow.id, workflowName: workflow.name, name: cron.name })))),
  });
}

/** @internal Required history-observation candidates, not an idle receipt.
 * An upstream task/workflow can enqueue into an idle replaced worker later.
 * Include every compiler-declared transitive caller, without pausing it or
 * expanding the process replacement set. Unknown ingress still refuses DEV. */
export function workflowWorkerCausalObservationScope(contract: Pick<WorkflowContract, 'graph' | 'worker' | 'provider' | 'tasks' | 'workflows' | 'sagas'>) {
  // Selected-engine trigger acknowledgement may precede SQL materialization;
  // SDK cancellation can settle/remove a future before its callback settles.
  // Neither an empty snapshot nor Worker.stop() discharges these obligations.
  const remainingChecks = Object.freeze(['all-ingress-coverage', 'owned-history-floor', 'accepted-run-materialization', 'accepted-child-materialization', 'engine-fence-and-snapshot', 'genuine-worker-identities', 'actual-callback-settlement', 'selected-currentness']);
  const refuse = (check: 'duplicate-node' | 'member-absent' | 'member-provider' | 'member-handler' | 'caller-absent' | 'caller-provider') =>
    Object.freeze({ kind: 'checkpoint-required', check });
  const nodes = new Map(contract.graph.nodes.map(node => [node.id, node]));
  if (nodes.size !== contract.graph.nodes.length) return refuse('duplicate-node');
  if (contract.worker.workflowEngine.nodeId !== contract.provider.id) return refuse('member-provider');
  const unit = workflowWorkerExecutionUnit(contract);
  const scope = new Set<string>();
  for (const member of unit.declarations) {
    const node = nodes.get(member.nodeId);
    const expectedKind = member.kind === 'signal-task' ? 'task' : member.kind;
    if (!node || node.kind !== expectedKind) return refuse('member-absent');
    if (node.kind === 'saga') {
      if (node.workflowEngine.nodeId !== contract.provider.id) return refuse('member-provider');
    } else {
      const handler = nodes.get(member.handlerId);
      if (!handler || node.kind === 'task' && (handler.kind !== 'taskHandler' || handler.task.nodeId !== node.id)
        || node.kind === 'workflow' && (handler.kind !== 'workflowHandler' || handler.workflow.nodeId !== node.id)) return refuse('member-handler');
      if ((handler.kind !== 'taskHandler' && handler.kind !== 'workflowHandler')
        || handler.workflowEngine.nodeId !== contract.provider.id) return refuse('member-provider');
    }
    scope.add(node.id);
  }
  const incoming = new Map<string, { source: string; provider: string; kind: 'task' | 'workflow' }[]>();
  const edge = (source: string, target: string, provider: string, kind: 'task' | 'workflow') => {
    const edges = incoming.get(target) ?? []; edges.push({ source, provider, kind }); incoming.set(target, edges);
  };
  for (const node of contract.graph.nodes) {
    if (node.kind === 'workflowHandler') {
      for (const target of [...node.tasks, ...node.childWorkflows]) edge(node.workflow.nodeId, target.nodeId, node.workflowEngine.nodeId, 'workflow');
      // Keep the explicit injected bindings as well as the execution list. A
      // source analysis mismatch cannot silently shorten the observed scope.
      for (const target of node.taskBindings) edge(node.workflow.nodeId, target.task.nodeId, node.workflowEngine.nodeId, 'workflow');
      for (const target of node.childWorkflowBindings) edge(node.workflow.nodeId, target.workflow.nodeId, node.workflowEngine.nodeId, 'workflow');
    } else if (node.kind === 'taskHandler') {
      for (const target of node.childWorkflowBindings ?? []) edge(node.task.nodeId, target.workflow.nodeId, node.workflowEngine.nodeId, 'task');
    }
  }
  const queue = [...scope];
  for (let index = 0; index < queue.length; index++) {
    const target = queue[index]; if (!target) continue;
    for (const caller of incoming.get(target) ?? []) {
      if (caller.provider !== contract.provider.id) return refuse('caller-provider');
      const node = nodes.get(caller.source);
      if (!node || node.kind !== caller.kind) return refuse('caller-absent');
      if (!scope.has(node.id)) { scope.add(node.id); queue.push(node.id); }
    }
  }
  return Object.freeze({ kind: 'scope-candidate', replacementNodeIds: Object.freeze(unit.declarations.map(value => value.nodeId)),
    observationNodeIds: Object.freeze([...scope].sort()), remainingChecks });
}
