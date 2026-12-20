import type { ApplicationGraph } from '@archimancy/core';

/**
 * A public query is a customer read: it must answer from the read model
 * (models, views, projections and indexes over committed rows), so it keeps
 * answering while the actor or workflow engine is away. A public query whose
 * callback calls an actor or observes a workflow run would put that engine on
 * the customer read path, so compilation refuses it.
 */
export function assertApplicationPublicReadsUseReadModel(graph: ApplicationGraph): void {
  for (const query of graph.nodes) {
    if (query.kind !== 'query' || query.authority?.classification !== 'public') continue;
    const engines = [
      ...(query.actorBindings ?? []).map((binding) => `actor ${binding.actor.nodeId.replace(/^actor\./u, '')}.${binding.member}`),
      ...(query.workflowObservationBindings ?? []).map((binding) => `workflow ${binding.workflow.nodeId.replace(/^workflow\./u, '')}`),
    ];
    if (engines.length === 0) continue;
    throw new Error(`APPLICATION_PUBLIC_READ_ENGINE_DEPENDENCY: public query ${query.publicId ?? `${query.name}.${query.version}`} calls ${[...new Set(engines)].sort().join(', ')}. A public read must answer from the read model so it keeps serving while the engine is unavailable: write what it needs into a model or projection from a workflow, job or stream handler and read that here, or keep the query non-public.`);
  }
}
