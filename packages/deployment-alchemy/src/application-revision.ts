/** An already lowered revision. Digests describe desired content, never live authority. */
export interface ApplicationRevisionNode {
  readonly id: string;
  readonly digest: string;
  readonly prerequisites: readonly string[];
  readonly replacementOnly?: 'schema-migration';
}

export interface ApplicationRevisionChange {
  readonly id: string;
  readonly action: 'add' | 'update' | 'remove';
  readonly replacementOnly?: ApplicationRevisionNode['replacementOnly'];
}

/** External prerequisites are owned and ordered by the enclosing provider graph. */
export function orderApplicationRevisionNodes<T extends Pick<ApplicationRevisionNode, 'id' | 'prerequisites'>>(
  nodes: readonly T[],
): readonly T[] {
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (byId.size !== nodes.length) throw new Error('APPLICATION_REVISION_DUPLICATE_NODE');
  const pending = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  let ready: string[] = [];
  for (const node of nodes) {
    const prerequisites = new Set(node.prerequisites.filter(id => byId.has(id)));
    pending.set(node.id, prerequisites.size);
    if (prerequisites.size === 0) ready.push(node.id);
    for (const id of prerequisites) {
      const list = dependents.get(id) ?? [];
      list.push(node.id);
      dependents.set(id, list);
    }
  }
  const ordered: T[] = [];
  while (ready.length) {
    const next: string[] = [];
    for (const id of ready.sort()) {
      const node = byId.get(id);
      if (node) ordered.push(node);
      for (const dependent of dependents.get(id) ?? []) {
        const remaining = (pending.get(dependent) ?? 0) - 1;
        pending.set(dependent, remaining);
        if (remaining === 0) next.push(dependent);
      }
    }
    ready = next;
  }
  if (ordered.length !== nodes.length) throw new Error('APPLICATION_REVISION_DEPENDENCY_CYCLE');
  return ordered;
}

export function diffApplicationRevisions(
  serving: readonly ApplicationRevisionNode[],
  candidate: readonly ApplicationRevisionNode[],
): readonly ApplicationRevisionChange[] {
  const before = new Map(serving.map(node => [node.id, node]));
  const after = new Set(candidate.map(node => node.id));
  const changes: ApplicationRevisionChange[] = [];
  for (const next of orderApplicationRevisionNodes(candidate)) {
    const previous = before.get(next.id);
    const prerequisites = new Set(previous?.prerequisites);
    if (previous?.digest === next.digest && previous.replacementOnly === next.replacementOnly
      && prerequisites.size === new Set(next.prerequisites).size
      && next.prerequisites.every(id => prerequisites.has(id))) continue;
    const replacementOnly = next.replacementOnly ?? previous?.replacementOnly;
    changes.push({ id: next.id, action: previous ? 'update' : 'add', ...(replacementOnly ? { replacementOnly } : {}) });
  }
  for (const previous of [...orderApplicationRevisionNodes(serving)].reverse()) {
    if (!after.has(previous.id)) {
      changes.push({ id: previous.id, action: 'remove', ...(previous.replacementOnly ? { replacementOnly: previous.replacementOnly } : {}) });
    }
  }
  return changes;
}
