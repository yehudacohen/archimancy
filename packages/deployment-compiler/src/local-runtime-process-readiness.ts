/** @internal Pure startup-DAG validation; invocation locations carry no startup edge. */
export function assertLocalRuntimeProcessReadinessAcyclic(
  processes: readonly { readonly nodeId: string; readonly dependencyNodeIds: readonly string[] }[],
  code = 'LOCAL_RUNTIME_WORKLOAD_DEPENDENCY_CYCLE',
): void {
  const pending = new Set(processes.map(process => process.nodeId)), completed = new Set<string>();
  while (pending.size) {
    const ready = processes.filter(process => pending.has(process.nodeId)
      && process.dependencyNodeIds.every(id => !pending.has(id) || completed.has(id)));
    if (!ready.length) throw new Error(code);
    for (const process of ready) { pending.delete(process.nodeId); completed.add(process.nodeId); }
  }
}
