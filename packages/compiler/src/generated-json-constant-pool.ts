/**
 * Per-module constant JSON deduplication for generated worker modules.
 *
 * Generated workers emit the same declarative JSON Schemas, operation/query
 * bindings, and contract descriptors across many tasks, workflows, routes and
 * handlers. This pool performs O(nodes) bottom-up structural interning across
 * all emitted JSON literals in a generated module, hoisting every repeated
 * object or array subtree (>= minBytes, referenced >= 2 times) once into a
 * top-level `const` declaration in bottom-up topological order.
 *
 * Semantics match `JSON.stringify(value)` identically (including `toJSON`,
 * undefined property omission, non-finite number -> null, and key order) and
 * output is 100% deterministic.
 */

type PrimitiveNode = {
  readonly kind: 'primitive';
  readonly id: number;
  readonly literal: string;
  readonly bytes: number;
};

type ArrayNode = {
  readonly kind: 'array';
  readonly id: number;
  readonly items: readonly number[];
  readonly bytes: number;
};

type ObjectNode = {
  readonly kind: 'object';
  readonly id: number;
  readonly entries: readonly (readonly [string, number])[];
  readonly bytes: number;
};

type InternedNode = PrimitiveNode | ArrayNode | ObjectNode;

export interface GeneratedJsonConstantPool {
  /** Place once at module top-level (after static imports) where hoisted
   * `const` declarations should be inserted by `finalize`. */
  readonly declarationsPlaceholder: string;
  /** Emit an expression for a constant JSON value. Small primitives/literals
   * below `minBytes` are returned inline immediately; larger objects/arrays
   * participate in module-wide structural deduplication during `finalize`. */
  emit(value: unknown): string;
  /** Resolve all placeholders and insert hoisted `const` declarations. */
  finalize(source: string): string;
}

const declarationsMarker = '/*__ARCHIMANCY_JSON_POOL_DECLS__*/';
const refPrefix = '/*__ARCHIMANCY_JSON_POOL_REF:';
const refSuffix = '__*/';

function normalizeToJson(value: unknown, key: string): unknown {
  if (value !== null && typeof value === 'object') {
    const toJson = Reflect.get(value, 'toJSON');
    if (typeof toJson === 'function') {
      return Reflect.apply(toJson, value, [key]);
    }
  }
  return value;
}

export function createGeneratedJsonConstantPool(options?: {
  readonly prefix?: string;
  readonly minBytes?: number;
}): GeneratedJsonConstantPool {
  const prefix = options?.prefix ?? '__archimancyJson';
  const minBytes = options?.minBytes ?? 96;
  const nodes: InternedNode[] = [];
  const bySignature = new Map<string, number>();
  const roots: number[] = [];

  const nodeAt = (id: number): InternedNode => {
    const node = nodes[id];
    if (!node) throw new Error(`Generated JSON constant pool missing node ${id}.`);
    return node;
  };

  const internPrimitive = (literal: string): number => {
    const sig = `p:${literal}`;
    const existing = bySignature.get(sig);
    if (existing !== undefined) return existing;
    const id = nodes.length;
    nodes.push({ kind: 'primitive', id, literal, bytes: literal.length });
    bySignature.set(sig, id);
    return id;
  };

  const internValue = (raw: unknown, key: string, visiting: Set<object>): number | undefined => {
    const value = normalizeToJson(raw, key);
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return undefined;
    if (value === null) return internPrimitive('null');
    if (typeof value === 'boolean') return internPrimitive(value ? 'true' : 'false');
    if (typeof value === 'number') return internPrimitive(Number.isFinite(value) ? String(value) : 'null');
    if (typeof value === 'string') return internPrimitive(JSON.stringify(value));
    if (typeof value === 'bigint') throw new TypeError('Do not know how to serialize a BigInt');
    if (typeof value !== 'object') return undefined;
    if (visiting.has(value)) throw new TypeError('Converting circular structure to JSON');
    visiting.add(value);
    try {
      if (Array.isArray(value)) {
        const items: number[] = [];
        let bytes = 2; // []
        for (let i = 0; i < value.length; i++) {
          const child = internValue(value[i], String(i), visiting) ?? internPrimitive('null');
          if (i > 0) bytes += 1;
          bytes += nodeAt(child).bytes;
          items.push(child);
        }
        const sig = `a:${items.join(',')}`;
        const existing = bySignature.get(sig);
        if (existing !== undefined) return existing;
        const id = nodes.length;
        nodes.push({ kind: 'array', id, items, bytes });
        bySignature.set(sig, id);
        return id;
      }
      const entries: (readonly [string, number])[] = [];
      let bytes = 2; // {}
      const sigParts: string[] = [];
      for (const prop of Object.keys(value)) {
        const child = internValue(Reflect.get(value, prop), prop, visiting);
        if (child === undefined) continue;
        const encodedKey = JSON.stringify(prop);
        if (entries.length > 0) bytes += 1;
        bytes += encodedKey.length + 1 + nodeAt(child).bytes;
        entries.push([encodedKey, child]);
        sigParts.push(`${encodedKey}:${child}`);
      }
      const sig = `o:${sigParts.join(',')}`;
      const existing = bySignature.get(sig);
      if (existing !== undefined) return existing;
      const id = nodes.length;
      nodes.push({ kind: 'object', id, entries, bytes });
      bySignature.set(sig, id);
      return id;
    } finally {
      visiting.delete(value);
    }
  };

  return Object.freeze({
    declarationsPlaceholder: declarationsMarker,
    emit(value: unknown): string {
      if (value === null || typeof value !== 'object') {
        const encoded = JSON.stringify(value);
        return encoded === undefined ? 'undefined' : encoded;
      }
      const visiting = new Set<object>();
      const rootId = internValue(value, '', visiting);
      if (rootId === undefined) return 'undefined';
      const node = nodeAt(rootId);
      if (node.bytes < minBytes) {
        const encoded = JSON.stringify(value);
        return encoded === undefined ? 'undefined' : encoded;
      }
      const index = roots.length;
      roots.push(rootId);
      return `${refPrefix}${index}${refSuffix}`;
    },
    finalize(source: string): string {
      if (roots.length === 0) {
        return source.replace(declarationsMarker, '');
      }
      // Count parent references per distinct interned node. Because nodes are
      // hash-consed, a child that only appears inside one shared parent has
      // refCount === 1 (not duplicated), while a child shared across distinct
      // parents or multiple roots has refCount >= 2 and is hoisted first.
      const refCounts = new Int32Array(nodes.length);
      const reachable = new Uint8Array(nodes.length);
      const mark = (id: number): void => {
        refCounts[id] = (refCounts[id] ?? 0) + 1;
        if (reachable[id]) return;
        reachable[id] = 1;
        const node = nodeAt(id);
        if (node.kind === 'array') {
          for (const item of node.items) mark(item);
        } else if (node.kind === 'object') {
          for (const [, child] of node.entries) mark(child);
        }
      };
      for (const rootId of roots) mark(rootId);

      // Assign hoisted identifiers in bottom-up topological order (node IDs
      // are already post-order: every child has id < parent.id).
      const hoistedNames = new Map<number, string>();
      const declarations: string[] = [];
      const renderNode = (id: number, asDeclaration: boolean): string => {
        if (!asDeclaration) {
          const name = hoistedNames.get(id);
          if (name !== undefined) return name;
        }
        const node = nodeAt(id);
        if (node.kind === 'primitive') return node.literal;
        if (node.kind === 'array') {
          return `[${node.items.map(item => renderNode(item, false)).join(',')}]`;
        }
        return `{${node.entries.map(([encodedKey, child]) => `${encodedKey}:${renderNode(child, false)}`).join(',')}}`;
      };

      for (let id = 0; id < nodes.length; id++) {
        if (!reachable[id]) continue;
        const node = nodeAt(id);
        if (node.kind === 'primitive') continue;
        const count = refCounts[id] ?? 0;
        if (count < 2 || node.bytes < minBytes) continue;
        const name = `${prefix}${declarations.length}`;
        const rhs = renderNode(id, true);
        // Only hoist when the declaration plus its identifier references
        // strictly shrinks the generated module compared to inlining.
        if ((count - 1) * rhs.length <= (count + 1) * name.length + 10) continue;
        declarations.push(`const ${name} = ${rhs};`);
        hoistedNames.set(id, name);
      }

      const renderedRoots = roots.map(rootId => renderNode(rootId, false));
      const declBlock = declarations.length > 0 ? declarations.join('\n') : '';
      const replaceRefs = (part: string): string =>
        part.replace(/\/\*__ARCHIMANCY_JSON_POOL_REF:(\d+)__\*\//gu, (match, rawIndex: string) => {
          const rendered = renderedRoots[Number(rawIndex)];
          return rendered !== undefined ? rendered : match;
        });
      const declIndex = source.indexOf(declarationsMarker);
      if (declIndex === -1) {
        if (declarations.length > 0) {
          throw new Error('Generated JSON constant pool finalize() called without declarationsPlaceholder in source.');
        }
        return replaceRefs(source);
      }

      // Replace value refs on the two halves around declarationsMarker so
      // neither declaration strings nor embedded user strings can collide with
      // the declarations placeholder.
      const before = replaceRefs(source.slice(0, declIndex));
      const after = replaceRefs(source.slice(declIndex + declarationsMarker.length));
      return `${before}${declBlock}${after}`;
    },
  });
}
