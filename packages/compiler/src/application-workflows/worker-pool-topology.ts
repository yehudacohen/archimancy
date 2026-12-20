import type {
  ApplicationGraph,
  ApplicationWorkflowHandlerNode,
  ApplicationWorkflowWorkerNode,
  Diagnostic,
} from '@archimancy/core';

export interface WorkflowWorkerPoolCycle {
  readonly code: 'APPLICATION_WORKFLOW_WORKER_POOL_CYCLE';
  readonly kind: 'self-loop' | 'multi-group';
  readonly workflowEngineNodeId: string;
  /** Worker group names along the closed cycle (first and last element are identical). */
  readonly workerGroups: readonly string[];
  /** Sorted parent -> child workflow call witnesses participating in the cycle. */
  readonly witnesses: readonly string[];
  /** Smallest declared durableSlots across workers in the cycle, when numeric. */
  readonly minimumDurableSlots?: number;
}

/**
 * Detects durable-slot deadlock cycles in a graph's workflow worker-pool topology:
 * - Same-group cycles where a workflow invokes and awaits a child workflow assigned
 *   to the same worker group (`G -> G`).
 * - Multi-group cycles (`G1 -> G2 -> ... -> G1`) on the same workflow engine.
 *
 * Ordinary tasks run on `taskSlots` rather than `durableSlots`, so only durable
 * workflow-to-workflow edges (`childWorkflows` and `childWorkflowBindings`) are
 * tracked. Runs deterministically on authored graphs and post-layout graphs alike.
 */
export function findApplicationWorkflowWorkerPoolCycles(
  graph: ApplicationGraph,
): readonly WorkflowWorkerPoolCycle[] {
  const workflowNameById = new Map<string, string>();
  const handlerById = new Map<string, ApplicationWorkflowHandlerNode>();
  const workers: ApplicationWorkflowWorkerNode[] = [];

  for (const node of graph.nodes) {
    if (node.kind === 'workflow') workflowNameById.set(node.id, node.name);
    else if (node.kind === 'workflowHandler') handlerById.set(node.id, node);
    else if (node.kind === 'workflowWorker') workers.push(node);
  }
  if (workers.length === 0) return [];

  const workersByEngine = new Map<string, ApplicationWorkflowWorkerNode[]>();
  for (const worker of workers) {
    const engineId = worker.workflowEngine.nodeId;
    const list = workersByEngine.get(engineId) ?? [];
    list.push(worker);
    workersByEngine.set(engineId, list);
  }

  const cycles: WorkflowWorkerPoolCycle[] = [];

  for (const [engineId, engineWorkers] of [...workersByEngine.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sortedWorkers = [...engineWorkers].sort((a, b) => a.name.localeCompare(b.name));
    const workerById = new Map(sortedWorkers.map((worker) => [worker.id, worker]));
    const ownerByWorkflowId = new Map<string, ApplicationWorkflowWorkerNode>();

    for (const worker of sortedWorkers) {
      for (const ref of worker.handlers) {
        const handler = handlerById.get(ref.nodeId);
        if (!handler || handler.workflowEngine.nodeId !== engineId) continue;
        ownerByWorkflowId.set(handler.workflow.nodeId, worker);
      }
    }

    const adjacency = new Map<string, Map<string, Set<string>>>();
    for (const worker of sortedWorkers) {
      adjacency.set(worker.id, new Map());
    }

    for (const worker of sortedWorkers) {
      const outgoing = adjacency.get(worker.id);
      if (!outgoing) continue;
      for (const ref of worker.handlers) {
        const handler = handlerById.get(ref.nodeId);
        if (!handler || handler.workflowEngine.nodeId !== engineId) continue;
        const parentName = workflowNameById.get(handler.workflow.nodeId) ?? handler.name;
        const childWorkflowIds = new Set<string>([
          ...handler.childWorkflows.map((child) => child.nodeId),
          ...handler.childWorkflowBindings.map((binding) => binding.workflow.nodeId),
        ]);
        for (const childWorkflowId of childWorkflowIds) {
          const targetWorker = ownerByWorkflowId.get(childWorkflowId);
          if (!targetWorker) continue;
          const childName = workflowNameById.get(childWorkflowId) ?? childWorkflowId;
          const witnesses = outgoing.get(targetWorker.id) ?? new Set<string>();
          witnesses.add(`${parentName} -> ${childName}`);
          outgoing.set(targetWorker.id, witnesses);
        }
      }
    }

    // 1. Self-loops: parent and awaited child workflow assigned to the same worker group.
    for (const worker of sortedWorkers) {
      const selfWitnesses = adjacency.get(worker.id)?.get(worker.id);
      if (!selfWitnesses || selfWitnesses.size === 0) continue;
      const durableSlots = typeof worker.deployment.durableSlots === 'number'
        ? worker.deployment.durableSlots
        : undefined;
      cycles.push({
        code: 'APPLICATION_WORKFLOW_WORKER_POOL_CYCLE',
        kind: 'self-loop',
        workflowEngineNodeId: engineId,
        workerGroups: [worker.name, worker.name],
        witnesses: [...selfWitnesses].sort(),
        ...(durableSlots === undefined ? {} : { minimumDurableSlots: durableSlots }),
      });
    }

    // 2. Multi-group strongly connected components (Tarjan's algorithm).
    const indexByNode = new Map<string, number>();
    const lowlinkByNode = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    let nextIndex = 0;
    const sccs: string[][] = [];

    const strongConnect = (nodeId: string): void => {
      indexByNode.set(nodeId, nextIndex);
      lowlinkByNode.set(nodeId, nextIndex);
      nextIndex += 1;
      stack.push(nodeId);
      onStack.add(nodeId);

      const neighbors = [...(adjacency.get(nodeId)?.keys() ?? [])].sort();
      for (const neighbor of neighbors) {
        if (neighbor === nodeId) continue;
        if (!indexByNode.has(neighbor)) {
          strongConnect(neighbor);
          lowlinkByNode.set(
            nodeId,
            Math.min(lowlinkByNode.get(nodeId) ?? 0, lowlinkByNode.get(neighbor) ?? 0),
          );
        } else if (onStack.has(neighbor)) {
          lowlinkByNode.set(
            nodeId,
            Math.min(lowlinkByNode.get(nodeId) ?? 0, indexByNode.get(neighbor) ?? 0),
          );
        }
      }

      if (lowlinkByNode.get(nodeId) === indexByNode.get(nodeId)) {
        const component: string[] = [];
        while (stack.length > 0) {
          const popped = stack.pop();
          if (!popped) break;
          onStack.delete(popped);
          component.push(popped);
          if (popped === nodeId) break;
        }
        if (component.length >= 2) sccs.push(component);
      }
    };

    for (const worker of sortedWorkers) {
      if (!indexByNode.has(worker.id)) strongConnect(worker.id);
    }

    const sortedSccs = sccs
      .map((component) => [...component].sort((a, b) => (workerById.get(a)?.name ?? a).localeCompare(workerById.get(b)?.name ?? b)))
      .sort((left, right) => (workerById.get(left[0] ?? '')?.name ?? '').localeCompare(workerById.get(right[0] ?? '')?.name ?? ''));

    for (const component of sortedSccs) {
      const memberSet = new Set(component);
      const startId = component[0];
      if (!startId) continue;
      const cyclePath = shortestClosedCycle(startId, memberSet, adjacency, workerById);
      const cycleIds = cyclePath ?? [...component, startId];
      const cycleNames = cycleIds.map((id) => workerById.get(id)?.name ?? id);
      const witnesses = new Set<string>();
      for (let i = 0; i < cycleIds.length - 1; i += 1) {
        const fromId = cycleIds[i];
        const toId = cycleIds[i + 1];
        if (!fromId || !toId) continue;
        for (const witness of adjacency.get(fromId)?.get(toId) ?? []) witnesses.add(witness);
      }
      const numericSlots = component
        .map((id) => workerById.get(id)?.deployment.durableSlots)
        .filter((value): value is number => typeof value === 'number');
      cycles.push({
        code: 'APPLICATION_WORKFLOW_WORKER_POOL_CYCLE',
        kind: 'multi-group',
        workflowEngineNodeId: engineId,
        workerGroups: cycleNames,
        witnesses: [...witnesses].sort(),
        ...(numericSlots.length > 0 ? { minimumDurableSlots: Math.min(...numericSlots) } : {}),
      });
    }
  }

  return Object.freeze(cycles);
}

function shortestClosedCycle(
  startId: string,
  memberSet: ReadonlySet<string>,
  adjacency: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>,
  workerById: ReadonlyMap<string, ApplicationWorkflowWorkerNode>,
): readonly string[] | undefined {
  const queue: string[][] = [[startId]];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const path = queue.shift();
    if (!path) break;
    const current = path[path.length - 1];
    if (!current) continue;
    const neighbors = [...(adjacency.get(current)?.keys() ?? [])]
      .filter((neighbor) => neighbor !== current && memberSet.has(neighbor))
      .sort((a, b) => (workerById.get(a)?.name ?? a).localeCompare(workerById.get(b)?.name ?? b));
    for (const neighbor of neighbors) {
      if (neighbor === startId) return [...path, startId];
      if (visited.has(neighbor)) continue;
      visited.add(neighbor);
      queue.push([...path, neighbor]);
    }
  }
  return undefined;
}

/**
 * Formats workflow worker-pool cycles as actionable compiler diagnostics.
 */
export function diagnoseApplicationWorkflowWorkerPoolCycles(
  graph: ApplicationGraph,
): readonly Diagnostic[] {
  return findApplicationWorkflowWorkerPoolCycles(graph).map((cycle): Diagnostic => {
    const slotsSuffix = cycle.minimumDurableSlots === undefined
      ? ''
      : ` (durableSlots=${cycle.minimumDurableSlots})`;
    const message = cycle.kind === 'self-loop'
      ? `APPLICATION_WORKFLOW_WORKER_POOL_CYCLE: workflow worker group "${cycle.workerGroups[0]}" handles both parent and awaited child workflow(s) (${cycle.witnesses.join(', ')}), which can exhaust durableSlots${slotsSuffix} and self-deadlock. Place parent and child workflows in separate acyclic worker groups.`
      : `APPLICATION_WORKFLOW_WORKER_POOL_CYCLE: workflow worker groups form a child-workflow cycle (${cycle.workerGroups.join(' -> ')}) via ${cycle.witnesses.join(', ')}, which can exhaust durableSlots${slotsSuffix} and deadlock. Break the cycle so child workflows only target downstream worker groups.`;
    return {
      severity: 'warning',
      code: 'COMPATIBILITY_FAILED',
      message,
      recovery: {
        summary: 'Assign parent workflows and their awaited child workflows to separate acyclic worker groups.',
        suggestedAction: cycle.kind === 'self-loop'
          ? `Split awaited child workflows out of worker group "${cycle.workerGroups[0]}" into a dedicated downstream worker group.`
          : `Remove the back-edge in (${cycle.workerGroups.join(' -> ')}) so awaited child workflows only flow downstream across worker groups.`,
      },
    };
  });
}
