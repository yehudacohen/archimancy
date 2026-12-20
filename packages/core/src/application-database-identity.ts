import type { ApplicationGraph, ApplicationGraphNode, ApplicationProviderNode } from './application-graph-contract.js';
import { applicationProviderGraphNodeId } from './application-provider-identifiers.js';

type GraphNodes = ApplicationGraph | readonly ApplicationGraphNode[] | ReadonlyMap<string, ApplicationGraphNode>;

/**
 * The ids that stand for "the application's default TransactionalDatabase" rather than a named binding: the
 * unqualified provider node (`app.provide(TransactionalDatabase, ...)` or `app.defaults({ database })`) and the
 * historical literal that framework schedules and stores were authored with.
 */
const applicationDefaultTransactionalDatabaseNodeIds: readonly string[] = Object.freeze([
  applicationProviderGraphNodeId('TransactionalDatabase'),
  'provider.TransactionalDatabase',
]);

/**
 * The one identity of a TransactionalDatabase reference. Every compiler and runtime site that compares or groups
 * database node ids resolves them here first, so an alias and its target are never two databases.
 *
 * 1. An explicit binding: a TransactionalDatabase provider node in the graph, followed through its aliases.
 * 2. The application default (an unqualified default id): the unqualified provider node, followed through its alias.
 * 3. The provider default: the one unqualified TransactionalDatabase, else the only one, else the one every model
 *    uses.
 *
 * Returns undefined for a default reference when the graph binds no TransactionalDatabase or several without a
 * default (the caller refuses or provisions one), and the requested id unchanged for a named reference the graph
 * does not bind (the caller decides whether that is a refusal).
 */
export function applicationTransactionalDatabaseNodeId(graph: GraphNodes, requested: string): string | undefined {
  const nodes = graphNodeMap(graph);
  const explicit = nodes.get(requested);
  if (isTransactionalDatabase(explicit)) return followAliases(nodes, explicit.id);
  if (!applicationDefaultTransactionalDatabaseNodeIds.includes(requested)) return requested;
  for (const id of applicationDefaultTransactionalDatabaseNodeIds) {
    if (isTransactionalDatabase(nodes.get(id))) return followAliases(nodes, id);
  }
  const databases = [...nodes.values()].filter(isTransactionalDatabase);
  const unqualified = databases.filter((provider) => !qualificationName(provider));
  const [onlyUnqualified] = unqualified;
  if (unqualified.length === 1 && onlyUnqualified) return followAliases(nodes, onlyUnqualified.id);
  const canonical = new Set(databases.map((provider) => followAliases(nodes, provider.id)));
  if (canonical.size === 1) return [...canonical][0];
  const modelDatabases = new Set([...nodes.values()].flatMap((node) =>
    node.kind === 'model' && node.database && isTransactionalDatabase(nodes.get(node.database.nodeId))
      ? [followAliases(nodes, node.database.nodeId)]
      : []));
  return modelDatabases.size === 1 ? [...modelDatabases][0] : undefined;
}

/** Whether two TransactionalDatabase references name the same database (two absent references are the same). */
export function sameApplicationTransactionalDatabase(graph: GraphNodes, left: string | undefined, right: string | undefined): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  const nodes = graphNodeMap(graph);
  return applicationTransactionalDatabaseNodeId(nodes, left) === applicationTransactionalDatabaseNodeId(nodes, right);
}

function followAliases(nodes: ReadonlyMap<string, ApplicationGraphNode>, nodeId: string): string {
  const visited = new Set<string>();
  let current = nodeId;
  for (;;) {
    visited.add(current);
    const node = nodes.get(current);
    const alias = isTransactionalDatabase(node) ? node.config?.aliasOf : undefined;
    if (typeof alias !== 'string' || visited.has(alias) || !isTransactionalDatabase(nodes.get(alias))) return current;
    current = alias;
  }
}

function isTransactionalDatabase(node: ApplicationGraphNode | undefined): node is ApplicationProviderNode<'TransactionalDatabase'> {
  return node?.kind === 'provider' && node.interface === 'TransactionalDatabase';
}

function qualificationName(provider: ApplicationProviderNode): string | undefined {
  const qualification = provider.config?.qualification;
  const name = qualification && typeof qualification === 'object' ? Reflect.get(qualification, 'name') : undefined;
  return typeof name === 'string' && name ? name : undefined;
}

// An ApplicationGraph's node list is immutable, so its index is reused across the many lookups of one emission.
const graphIndexes = new WeakMap<readonly ApplicationGraphNode[], ReadonlyMap<string, ApplicationGraphNode>>();

function graphNodeMap(graph: GraphNodes): ReadonlyMap<string, ApplicationGraphNode> {
  if (graph instanceof Map) return graph;
  if (Array.isArray(graph)) return new Map(graph.map((node: ApplicationGraphNode) => [node.id, node]));
  if (!('nodes' in graph)) return new Map();
  const cached = graphIndexes.get(graph.nodes);
  if (cached) return cached;
  const index = new Map(graph.nodes.map((node) => [node.id, node]));
  graphIndexes.set(graph.nodes, index);
  return index;
}
