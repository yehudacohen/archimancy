// Anonymous intake commands (an append-only model create declared
// `.public({ anonymous: true })`): what they may read and append, from the
// graph alone, for every emitter that runs one and for workload grants.
import type { ApplicationGraph, ApplicationGraphNode } from '@archimancy/core';

type CommandHandlerNode = Extract<ApplicationGraphNode, { kind: 'commandHandler' }>;

/**
 * Model node ids an anonymous public query of the application reads. Only
 * these are readable by an anonymous intake command; every other model is
 * private to it.
 */
export function applicationAnonymouslyReadableModelIds(graph: ApplicationGraph): ReadonlySet<string> {
  const readable = new Set<string>();
  for (const node of graph.nodes) {
    if (node.kind !== 'query' || node.authority?.anonymousAccess !== true || node.authority.classification !== 'public') continue;
    for (const read of node.reads) readable.add(read.model.nodeId);
  }
  return readable;
}

/**
 * The kernel restriction of one command handler when its model's create is
 * declared `.public({ anonymous: true })`: the participants it may read.
 * Graph-only, so every emitter that runs the command (processor, function-native
 * route, workflow) applies the same restriction.
 */
export function applicationAnonymousIntakeAppendOnly(graph: ApplicationGraph, handler: CommandHandlerNode): { readonly readable: readonly string[] } | undefined {
  const nodes = new Map<string, ApplicationGraphNode>(graph.nodes.map(node => [node.id, node]));
  const model = nodes.get(handler.model.nodeId);
  const command = nodes.get(handler.command.nodeId);
  if (model?.kind !== 'model' || command?.kind !== 'command') return undefined;
  const anonymous = (model.common?.operations ?? []).some(operation => operation.authority?.anonymousAccess === true
    && operation.publicId === command.name);
  if (!anonymous) return undefined;
  const readableIds = applicationAnonymouslyReadableModelIds(graph);
  const readable = handler.transaction.models.flatMap(participant => {
    const participantModel = nodes.get(participant.nodeId);
    return participant.nodeId !== handler.model.nodeId && participantModel?.kind === 'model' && readableIds.has(participant.nodeId)
      ? [participantModel.name] : [];
  });
  return Object.freeze({ readable: Object.freeze(readable.sort()) });
}

