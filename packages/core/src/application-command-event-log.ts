import type { ApplicationGraphNode, ApplicationProviderNode } from './application-graph-contract.js';

/** Resolve the publisher authority shared by generated command callers and target adapters. */
export function applicationCommandEventLogProvider(
  nodes: readonly ApplicationGraphNode[],
  handlerIds: ReadonlySet<string>,
  owner: string,
): ApplicationProviderNode {
  const selected = new Set(nodes.flatMap((node) =>
    node.kind === 'processor' && node.eventLog
      && node.handlers.some(({ nodeId }) => handlerIds.has(nodeId))
      ? [node.eventLog.nodeId] : []));
  const candidates = nodes.filter((node): node is ApplicationProviderNode =>
    node.kind === 'provider' && node.interface === 'EventLog'
      && (selected.size === 0 || selected.has(node.id)));
  const provider = candidates[0];
  if (!provider || candidates.length !== 1 || selected.size > 1) {
    throw new Error(`Generated command caller ${owner} requires exactly one EventLog authority; selected ${selected.size}, resolved ${candidates.length}.`);
  }
  return provider;
}
