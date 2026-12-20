/** Supplier work policy, independent of any application payload shape. */
export const jsonSchemaValidationWorkPolicy = Object.freeze({
  evaluationsPerNode: 16, maximumEvaluations: 10_000_000,
  maximumKeywordWork: 4_000_000, keywordWorkPerInputUnit: 16,
  maximumMeasurementWork: 10_000_000, maximumDataDepth: 128, maximumEvaluationDepth: 512,
});
export function jsonSchemaValidationBudget(valueNodes: number, schemaNodes: number): number {
  return Math.min(jsonSchemaValidationWorkPolicy.maximumEvaluations,
    jsonSchemaValidationWorkPolicy.evaluationsPerNode * (valueNodes + schemaNodes));
}
export function jsonSchemaKeywordBudget(valueNodes: number, schemaNodes: number, valueBytes: number, schemaBytes: number): number {
  return Math.min(jsonSchemaValidationWorkPolicy.maximumKeywordWork,
    jsonSchemaValidationWorkPolicy.keywordWorkPerInputUnit * (valueNodes + schemaNodes + valueBytes + schemaBytes));
}
export type JsonValidationMeasurement =
  | { readonly ok: true; readonly nodes: number; readonly bytes: number; readonly work: number }
  | ({ readonly ok: false; readonly path: string; readonly nodesObserved: number; readonly bytesObserved: number; readonly work: number }
      & ({ readonly budget: true; readonly reason: 'measurement-work' | 'data-depth' | 'collection-length' }
        | { readonly budget: false; readonly reason: string }));

type Frame = { kind: 'visit'; value: unknown; path: string; depth: number }
  | { kind: 'array'; value: readonly unknown[]; path: string; depth: number; index: number }
  | { kind: 'object'; value: object; path: string; depth: number; keys: Iterator<string>; first: boolean }
  | { kind: 'exit'; value: object };
function* ownKeys(value: object) {
  for (const key in value) if (Object.hasOwn(value, key)) yield key;
}

/** Iterative sizing of JSON data without stringify copies or invoking accessors.
 * Counts repeated data locations separately; only ancestor cycles refuse. Work
 * and depth are independently bounded before recursive schema evaluation. */
export function measureJsonValidationInput(value: unknown): JsonValidationMeasurement {
  const policy = jsonSchemaValidationWorkPolicy;
  let nodes = 0, bytes = 0, work = 0;
  const active = new Set<object>();
  const stack: Frame[] = [{ kind: 'visit', value, path: '$', depth: 0 }];
  const invalid = (path: string, reason: string): JsonValidationMeasurement =>
    ({ ok: false, budget: false, path, reason, nodesObserved: nodes, bytesObserved: bytes, work });
  const limited = (path: string, reason: 'measurement-work' | 'data-depth' | 'collection-length'): JsonValidationMeasurement =>
    ({ ok: false, budget: true, path, reason, nodesObserved: nodes, bytesObserved: bytes, work });
  const spend = (amount = 1) => { work += amount; return work <= policy.maximumMeasurementWork; };
  const quotedBytes = (text: string): number | undefined => {
    let size = 2;
    for (let i = 0; i < text.length; i++) {
      if (!spend()) return undefined;
      const code = text.charCodeAt(i);
      if (code === 34 || code === 92) size += 2;
      else if (code < 32) size += [8, 9, 10, 12, 13].includes(code) ? 2 : 6;
      else if (code < 128) size += 1;
      else if (code < 2048) size += 2;
      else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length
        && text.charCodeAt(i + 1) >= 0xDC00 && text.charCodeAt(i + 1) <= 0xDFFF) {
        if (!spend()) return undefined;
        i++; size += 4;
      } else size += code >= 0xD800 && code <= 0xDFFF ? 6 : 3;
    }
    return size;
  };
  while (stack.length) {
    const frame = stack.pop(); if (!frame) break;
    if (frame.kind === 'exit') { active.delete(frame.value); continue; }
    if (frame.kind === 'array') {
      if (frame.index >= frame.value.length) continue;
      const index = frame.index++, path = `${frame.path}[${index}]`;
      const field = Object.getOwnPropertyDescriptor(frame.value, String(index));
      if (!field || !Object.hasOwn(field, 'value')) return invalid(path, 'must not contain missing or accessor array entries.');
      if (index) bytes++;
      stack.push(frame, { kind: 'visit', value: field.value, path, depth: frame.depth + 1 });
      continue;
    }
    if (frame.kind === 'object') {
      const key = frame.keys.next(); if (key.done) continue;
      const path = `${frame.path}.${key.value}`, field = Object.getOwnPropertyDescriptor(frame.value, key.value);
      if (!field?.enumerable || !Object.hasOwn(field, 'value')) return invalid(path, 'must not contain JSON accessor properties.');
      const size = quotedBytes(key.value);
      if (size === undefined) return limited(path, 'measurement-work');
      bytes += size + 1 + (frame.first ? 0 : 1); frame.first = false;
      stack.push(frame, { kind: 'visit', value: field.value, path, depth: frame.depth + 1 });
      continue;
    }
    if (!spend()) return limited(frame.path, 'measurement-work');
    if (frame.depth > policy.maximumDataDepth) return limited(frame.path, 'data-depth');
    nodes++;
    const item = frame.value;
    if (item === null) { bytes += 4; continue; }
    if (typeof item === 'string') {
      const size = quotedBytes(item); if (size === undefined) return limited(frame.path, 'measurement-work');
      bytes += size; continue;
    }
    if (typeof item === 'boolean') { bytes += item ? 4 : 5; continue; }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) return invalid(frame.path, 'must be a finite JSON number.');
      bytes += JSON.stringify(item).length; continue;
    }
    if (item === undefined) return invalid(frame.path, 'must not be undefined.');
    if (typeof item !== 'object') return invalid(frame.path, 'must be a JSON value.');
    if (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) return invalid(frame.path, 'must be a plain JSON object.');
    if (Object.getOwnPropertySymbols(item).length) return invalid(frame.path, 'must not contain symbol keys.');
    if (active.has(item)) return invalid(frame.path, 'must not contain a cyclic JSON value.');
    active.add(item); bytes += 2; stack.push({ kind: 'exit', value: item });
    if (Array.isArray(item)) {
      if (item.length > policy.maximumMeasurementWork) return limited(frame.path, 'collection-length');
      stack.push({ kind: 'array', value: item, path: frame.path, depth: frame.depth, index: 0 });
    } else stack.push({ kind: 'object', value: item, path: frame.path, depth: frame.depth, keys: ownKeys(item), first: true });
  }
  return { ok: true, nodes, bytes, work };
}
