// typecast-file-boundary: The reference encoder and adversarial fixtures handle arbitrary unknown values on purpose.
import {
  CanonicalJsonV1Error,
  type CanonicalJsonV1Policy,
  canonicalJsonCompatibleV1Policy,
  canonicalJsonStrictV1Policy,
  canonicalJsonV1String,
  canonicalJsonV1Value,
} from '@archimancy/core';
import { describe, expect, it } from 'vitest';

// The two-pass encoding the one-pass writer replaces: normalize to a copy, then
// encode the copy with lexical keys. The writer must give the same text and the
// same refusal (code and path) for every input.
const omitted = Symbol('omitted');
function referenceNormalize(value: unknown, path: string, policy: CanonicalJsonV1Policy, ancestors: WeakSet<object>,
  position: 'root' | 'object' | 'array'): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new CanonicalJsonV1Error('CANONICAL_JSON_NON_FINITE_NUMBER', path, policy.name, 'x');
    return Object.is(value, -0) ? 0 : value;
  }
  if (value === undefined) {
    const behavior = position === 'object' ? policy.objectUndefined : position === 'array' ? policy.arrayUndefined : policy.rootUndefined;
    if (behavior === 'omit') return omitted;
    if (behavior === 'null') return null;
    throw new CanonicalJsonV1Error('CANONICAL_JSON_UNDEFINED', path, policy.name, 'x');
  }
  if (typeof value !== 'object') throw new CanonicalJsonV1Error('CANONICAL_JSON_UNSUPPORTED_VALUE', path, policy.name, 'x');
  if (ancestors.has(value)) throw new CanonicalJsonV1Error('CANONICAL_JSON_CYCLE', path, policy.name, 'x');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return Array.from({ length: value.length }, (_entry, index) => {
        const normalized = referenceNormalize(value[index], `${path}[${index}]`, policy, ancestors, 'array');
        return normalized === omitted ? null : normalized;
      });
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new CanonicalJsonV1Error('CANONICAL_JSON_UNSUPPORTED_VALUE', path, policy.name, 'x');
    }
    const normalized: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const segment = /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
      const entry = referenceNormalize(Reflect.get(value, key), `${path}${segment}`, policy, ancestors, 'object');
      if (entry !== omitted) Object.defineProperty(normalized, key, { value: entry, enumerable: true, configurable: true, writable: true });
    }
    return normalized;
  } finally { ancestors.delete(value); }
}
function referenceSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(referenceSerialize).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${referenceSerialize(object[key])}`).join(',')}}`;
}
function reference(value: unknown, policy: CanonicalJsonV1Policy): { text?: string; code?: string; path?: string } {
  try {
    const normalized = referenceNormalize(value, '$', policy, new WeakSet(), 'root');
    if (normalized === omitted) return { code: 'CANONICAL_JSON_UNDEFINED', path: '$' };
    return { text: referenceSerialize(normalized) };
  } catch (cause) {
    const error = cause as CanonicalJsonV1Error;
    return { code: error.code, path: error.path };
  }
}
function actual(encode: () => string): { text?: string; code?: string; path?: string } {
  try { return { text: encode() }; } catch (cause) {
    expect(cause).toBeInstanceOf(CanonicalJsonV1Error);
    const error = cause as CanonicalJsonV1Error;
    return { code: error.code, path: error.path };
  }
}

// A deterministic generator of nested JSON-like values with the awkward cases mixed in.
function corpus(seed: number, count: number): unknown[] {
  let state = seed;
  const next = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  const keys = ['a', 'b', 'z', '10', '9', '__proto__', 'constructor', 'with space', 'ünïcode', '', 'a-b', '$x', '_y', '0'];
  const leaf = (): unknown => {
    const pick = Math.floor(next() * 12);
    return [null, true, false, 0, -0, 1.5, -42, 'text', 'quote"\\\n ', '\ud800', undefined, 1e21][pick];
  };
  const make = (depth: number): unknown => {
    if (depth > 4 || next() < 0.3) return leaf();
    if (next() < 0.4) {
      const array: unknown[] = new Array(Math.floor(next() * 5));
      for (let index = 0; index < array.length; index++) if (next() < 0.9) array[index] = make(depth + 1);
      return array;
    }
    const object: Record<string, unknown> = next() < 0.1 ? Object.create(null) : {};
    const size = Math.floor(next() * 6);
    for (let index = 0; index < size; index++) {
      Object.defineProperty(object, keys[Math.floor(next() * keys.length)]!, {
        value: make(depth + 1), enumerable: true, configurable: true, writable: true,
      });
    }
    return object;
  };
  return Array.from({ length: count }, () => make(0));
}

describe('Canonical JSON v1 one-pass writer', () => {
  it('matches the two-pass encoding, text and refusal, for every generated value and policy', () => {
    const values = corpus(7, 2_000);
    for (const policy of [canonicalJsonStrictV1Policy, canonicalJsonCompatibleV1Policy]) {
      for (const value of values) {
        expect(actual(() => canonicalJsonV1String(value, policy))).toEqual(reference(value, policy));
        const expected = reference(value, policy);
        if (expected.text !== undefined) expect(referenceSerialize(canonicalJsonV1Value(value, policy))).toBe(expected.text);
      }
    }
  });

  it('matches the two-pass encoding for unsupported values, cycles and shared references at their exact paths', () => {
    const shared = { id: 1 };
    const cycle: Record<string, unknown> = { list: [] };
    (cycle.list as unknown[]).push({ back: cycle });
    const cases: unknown[] = [
      { 'odd key': { inner: [1, new Date(0)] } },
      { a: [{ b: Number.POSITIVE_INFINITY }] },
      { first: shared, second: [shared, shared] },
      { nested: cycle },
      [() => 1],
      { 'x.y': [[Symbol('s')]] },
      { big: [1n] },
      new Map(),
      undefined,
      [undefined, { missing: undefined }],
    ];
    for (const policy of [canonicalJsonStrictV1Policy, canonicalJsonCompatibleV1Policy]) {
      for (const value of cases) expect(actual(() => canonicalJsonV1String(value, policy))).toEqual(reference(value, policy));
    }
  });

  it('reads each own property once, in the same lexical order, so getters see the same traversal', () => {
    const reads = (encode: (value: unknown) => unknown) => {
      const log: string[] = [];
      const value = {};
      for (const key of ['c', 'a', 'b']) {
        Object.defineProperty(value, key, { enumerable: true, get: () => { log.push(key); return { [key]: [key] }; } });
      }
      encode(value);
      return log;
    };
    const expected = reads(value => reference(value, canonicalJsonStrictV1Policy));
    expect(expected).toEqual(['a', 'b', 'c']);
    expect(reads(value => canonicalJsonV1String(value))).toEqual(expected);
    expect(reads(value => canonicalJsonV1Value(value))).toEqual(expected);
  });

  it('encodes a large graph-shaped value identically', () => {
    const nodes = Array.from({ length: 5_000 }, (_entry, index) => ({
      id: `node-${index}`, kind: index % 3 ? 'query' : 'model', config: { budgets: { maxRows: index, timeoutMs: 2_000 }, tags: ['x', 'y'] },
      schema: { type: 'object', properties: { [`field${index % 17}`]: { type: 'string' } }, required: [] },
    }));
    const value = { apiVersion: 'v1', nodes, edges: nodes.map((node, index) => ({ from: node.id, to: `node-${(index * 7) % nodes.length}` })) };
    expect(canonicalJsonV1String(value)).toBe(reference(value, canonicalJsonStrictV1Policy).text);
  });
});
