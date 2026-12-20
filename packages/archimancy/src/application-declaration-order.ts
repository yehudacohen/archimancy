import type { ApplicationGraph } from '@archimancy/core';

/**
 * A composition holds the declarations made before it was read. The builder
 * stays open, so a later read includes later declarations, but a composition
 * taken earlier (typically `export const composition = application.composition`
 * followed by more declarations) would hand the compiler a graph without them.
 * Such a composition is refused when its graph is read, naming what changed.
 */
export class ApplicationDeclaredAfterCompositionError extends Error {
  readonly code = 'APPLICATION_DECLARED_AFTER_COMPOSITION';

  constructor(
    readonly application: string,
    readonly declarations: readonly string[],
  ) {
    super(
      `Application ${application} was changed after its composition was taken: ${declarations.join(', ')}. `
      + 'A composition holds only the declarations made before it is read, so these would not be served. '
      + 'Declare them before `export const composition = application.composition`.',
    );
    this.name = 'ApplicationDeclaredAfterCompositionError';
  }
}

type GraphNode = ApplicationGraph['nodes'][number];
type GraphEdge = ApplicationGraph['edges'][number];

/**
 * Names the declarations present in `current` that `taken` lacks: added nodes,
 * nodes whose declared fields changed (with the added entries named), and,
 * when no node changed, added edges. Empty when both graphs declare the same.
 */
export function applicationDeclarationsAfter(
  taken: ApplicationGraph,
  current: ApplicationGraph,
): readonly string[] {
  const declarations: string[] = [];
  const takenNodes = new Map(taken.nodes.map((node) => [String(node.id), node]));
  for (const node of current.nodes) {
    const before = takenNodes.get(String(node.id));
    if (!before) {
      declarations.push(String(node.id));
      continue;
    }
    if (graphText(before) === graphText(node)) continue;
    const changed = changedFields(before, node);
    declarations.push(`${node.id}${changed.length > 0 ? ` (${changed.join('; ')})` : ''}`);
  }
  const currentIds = new Set(current.nodes.map((node) => String(node.id)));
  for (const node of taken.nodes) {
    if (!currentIds.has(String(node.id))) declarations.push(`${node.id} (removed)`);
  }
  if (declarations.length > 0) return declarations;
  const takenEdges = new Set(taken.edges.map(edgeText));
  for (const edge of current.edges) {
    if (!takenEdges.has(edgeText(edge))) {
      declarations.push(`${edge.from.nodeId} ${edge.relationship} ${edge.to.nodeId}`);
    }
  }
  if (declarations.length > 0) return declarations;
  return graphText(taken) === graphText(current) ? [] : ['application graph metadata'];
}

function changedFields(before: GraphNode, after: GraphNode): string[] {
  const fields: string[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const previous: unknown = Reflect.get(before, key);
    const next: unknown = Reflect.get(after, key);
    if (graphText(previous) === graphText(next)) continue;
    if (Array.isArray(next)) {
      const existing = new Set(Array.isArray(previous) ? previous.map(graphText) : []);
      const added = next.filter((entry) => !existing.has(graphText(entry))).map(entryLabel).filter((label) => label !== undefined);
      fields.push(added.length > 0 ? `${key}: ${added.join(', ')}` : key);
      continue;
    }
    fields.push(key);
  }
  return fields;
}

function entryLabel(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry;
  if (typeof entry !== 'object' || entry === null) return undefined;
  for (const key of ['name', 'id', 'path']) {
    const value: unknown = Reflect.get(entry, key);
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

function edgeText(edge: GraphEdge): string {
  return graphText(edge);
}

function graphText(value: unknown): string {
  return JSON.stringify(value) ?? 'undefined';
}
