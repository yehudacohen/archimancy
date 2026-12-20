import type { JsonObject, JsonValue } from '@archimancy/core';

const maps = new Set(['properties', 'patternProperties', 'dependentSchemas', 'dependencies', '$defs', 'definitions']);
const lists = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
const singles = new Set(['items', 'additionalItems', 'additionalProperties', 'contains', 'not', 'if', 'then', 'else', 'propertyNames', 'unevaluatedProperties', 'unevaluatedItems']);
const record = (value: JsonValue | undefined): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value);
const escapePointerName = (name: string) => name.replace(/~/g, '~0').replace(/\//g, '~1');
const unescapePointerName = (name: string) => name.replace(/~1/g, '/').replace(/~0/g, '~');

/** ArkType's recursive definition IDs are allocation counters. Rename reachable
 * generated local definitions by deterministic first-reference traversal. This
 * applies only to ArkType emission, never authored JSON Schema. Preserve root
 * IDs, constraints, annotation data, authored unreachable definitions and nested resource
 * scopes. It changes reference spelling, not what any reference resolves to. */
export function stableArkTypeSchemaReferences(schema: JsonObject, generatedNames: ReadonlySet<string>): JsonObject {
  const buckets = ['$defs', 'definitions'];
  if (!buckets.some(key => record(schema[key]))) return schema;
  const assigned = new Map<string, number>();
  const decode = (ref: JsonValue | undefined) => {
    if (typeof ref !== 'string') return undefined;
    const match = /^#\/(\$defs|definitions)\/([^/]+)(.*)$/u.exec(ref);
    if (!match?.[1] || !match[2]) return undefined;
    const bucket = schema[match[1]], name = unescapePointerName(match[2]);
    if (!record(bucket) || !Object.hasOwn(bucket, name) || !generatedNames.has(name)) return undefined;
    return { bucket: match[1], name, tail: match[3] ?? '', key: JSON.stringify([match[1], name]) };
  };
  const visit = (value: JsonValue | undefined, operation: (node: JsonObject) => void, root = false): void => {
    if (!record(value) || (!root && typeof value.$id === 'string')) return;
    operation(value);
    for (const key of Object.keys(value).sort()) {
      if (root && buckets.includes(key)) continue;
      const child = value[key];
      if (maps.has(key) && record(child)) for (const name of Object.keys(child).sort()) visit(child[name], operation);
      else if (lists.has(key) && Array.isArray(child)) for (const member of child) visit(member, operation);
      else if (singles.has(key)) {
        if (Array.isArray(child)) for (const member of child) visit(member, operation);
        else if (child !== undefined) visit(child, operation);
      }
    }
  };
  const discover = (node: JsonObject) => {
    const ref = decode(node.$ref);
    if (!ref || assigned.has(ref.key)) return;
    assigned.set(ref.key, assigned.size);
    const bucket = schema[ref.bucket];
    if (record(bucket)) visit(bucket[ref.name], discover);
  };
  visit(schema, discover, true);
  // A narrowed/delegated schema can leave an unused original root in $defs.
  // Its body still belongs to the actual emitter registry. Order such leaves
  // by structural content, using only already-canonical reference targets.
  // Do not guess names, drop definitions, or label disconnected cycles/chains.
  const canonicalData = (value: JsonValue | undefined): JsonValue | undefined => {
    if (Array.isArray(value)) return value.map(item => canonicalData(item) ?? null);
    if (!record(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().flatMap(key => {
      const child = canonicalData(value[key]);
      return child === undefined ? [] : [[key, child]];
    }));
  };
  const unused: { key: string; signature: string }[] = [];
  for (const bucketName of buckets) {
    const bucket = schema[bucketName];
    if (!record(bucket)) continue;
    for (const name of Object.keys(bucket)) {
      const key = JSON.stringify([bucketName, name]);
      if (!generatedNames.has(name) || assigned.has(key)) continue;
      let eligible = true;
      const signatureSchema = (value: JsonValue | undefined): JsonValue | undefined => {
        if (!record(value) || typeof value.$id === 'string') return value;
        const result: Record<string, JsonValue> = { ...value };
        const ref = decode(value.$ref);
        if (ref) {
          const index = assigned.get(ref.key);
          if (index === undefined) eligible = false;
          // Valid JSON Schema refs are strings; this private signature tuple
          // cannot collide with an unchanged external ref string.
          else result.$ref = [ref.bucket, index, ref.tail];
        }
        for (const field of Object.keys(value)) {
          const child = value[field];
          if (maps.has(field) && record(child)) result[field] = Object.fromEntries(Object.keys(child).flatMap(key => {
            const nested = signatureSchema(child[key]);
            return nested === undefined ? [] : [[key, nested]];
          }));
          else if (lists.has(field) && Array.isArray(child)) result[field] = child.map(item => signatureSchema(item) ?? null);
          else if (singles.has(field) && child !== undefined) {
            const nested = Array.isArray(child) ? child.map(item => signatureSchema(item) ?? null) : signatureSchema(child);
            if (nested !== undefined) result[field] = nested;
          }
        }
        return result;
      };
      const signature = JSON.stringify(canonicalData(signatureSchema(bucket[name])));
      if (eligible && signature !== undefined) unused.push({ key, signature });
    }
  }
  unused.sort((a, b) => a.signature < b.signature ? -1 : a.signature > b.signature ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  // Equal signatures describe identical bodies with no unresolved generated
  // references. Their tie order cannot change emitted content; no merging.
  for (const entry of unused) assigned.set(entry.key, assigned.size);
  if (!assigned.size) return schema;
  const names = new Map<string, string>();
  for (const bucketName of buckets) {
    const bucket = schema[bucketName];
    if (!record(bucket)) continue;
    const reserved = new Set(Object.keys(bucket).filter(name => !assigned.has(JSON.stringify([bucketName, name]))));
    let index = 0;
    for (const [key] of [...assigned].sort((a, b) => a[1] - b[1])) {
      const [group] = JSON.parse(key);
      if (group !== bucketName) continue;
      while (reserved.has(`archimancyDefinition${index}`)) index++;
      names.set(key, `archimancyDefinition${index++}`);
    }
  }
  const rewrite = (value: JsonValue, root = false): JsonValue => {
    if (!record(value) || (!root && typeof value.$id === 'string')) return value;
    const result: Record<string, JsonValue> = { ...value };
    const ref = decode(value.$ref), name = ref ? names.get(ref.key) : undefined;
    if (ref && name) result.$ref = `#/${ref.bucket}/${escapePointerName(name)}${ref.tail}`;
    for (const key of Object.keys(value).sort()) {
      const child = value[key];
      if (root && buckets.includes(key) && record(child)) {
        const bucket: Record<string, JsonValue> = {};
        for (const original of Object.keys(child)) {
          const value = child[original];
          if (value !== undefined) bucket[names.get(JSON.stringify([key, original])) ?? original] = rewrite(value);
        }
        result[key] = Object.fromEntries(Object.entries(bucket).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
      } else if (maps.has(key) && record(child)) result[key] = Object.fromEntries(Object.keys(child).sort().flatMap(name => {
        const value = child[name];
        return value === undefined ? [] : [[name, rewrite(value)]];
      }));
      else if (lists.has(key) && Array.isArray(child)) result[key] = child.map(member => rewrite(member));
      else if (singles.has(key) && child !== undefined) result[key] = Array.isArray(child) ? child.map(member => rewrite(member)) : rewrite(child);
    }
    return result;
  };
  // typecast: schema-root rewrite preserves the object shape and every non-reference field.
  return rewrite(schema, true) as JsonObject;
}
