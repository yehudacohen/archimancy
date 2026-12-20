// typecast-file-boundary: Canonical JSON recursively validates supported values before restoring the closed JSON algebra at this serialization boundary.
import type { JsonValue } from './common.js';

export const canonicalJsonVersion = 'archimancy.canonical-json/v1' as const;

export type CanonicalJsonUndefinedPolicy = 'reject' | 'omit' | 'null';

export interface CanonicalJsonV1Policy {
  readonly version: typeof canonicalJsonVersion;
  readonly name: string;
  readonly objectUndefined: Exclude<CanonicalJsonUndefinedPolicy, 'null'>;
  readonly arrayUndefined: Exclude<CanonicalJsonUndefinedPolicy, 'omit'>;
  readonly rootUndefined: 'reject';
}

export const canonicalJsonStrictV1Policy: CanonicalJsonV1Policy = Object.freeze({
  version: canonicalJsonVersion,
  name: 'strict',
  objectUndefined: 'reject',
  arrayUndefined: 'reject',
  rootUndefined: 'reject',
});

export const canonicalJsonCompatibleV1Policy: CanonicalJsonV1Policy = Object.freeze({
  version: canonicalJsonVersion,
  name: 'json-compatible',
  objectUndefined: 'omit',
  arrayUndefined: 'null',
  rootUndefined: 'reject',
});

export type CanonicalJsonV1ErrorCode =
  | 'CANONICAL_JSON_CYCLE'
  | 'CANONICAL_JSON_NON_FINITE_NUMBER'
  | 'CANONICAL_JSON_UNDEFINED'
  | 'CANONICAL_JSON_UNSUPPORTED_VALUE';

export class CanonicalJsonV1Error extends TypeError {
  readonly version = canonicalJsonVersion;

  constructor(
    readonly code: CanonicalJsonV1ErrorCode,
    readonly path: string,
    readonly policy: string,
    message: string,
  ) {
    super(`${message} at ${path} under ${policy}.`);
    this.name = 'CanonicalJsonV1Error';
  }
}

/**
 * Converts a runtime value into the platform-neutral Canonical JSON v1
 * algebra. Adapters must translate provider/compiler reference values before
 * they cross this boundary.
 */
export function canonicalJsonV1Value(
  value: unknown,
  policy: CanonicalJsonV1Policy = canonicalJsonStrictV1Policy,
): JsonValue {
  validatePolicy(policy);
  const normalized = normalize(value, new Traversal(policy, false), 'root');
  if (normalized === omitted) {
    throw new CanonicalJsonV1Error(
      'CANONICAL_JSON_UNDEFINED',
      '$',
      policy.name,
      'Canonical JSON cannot represent undefined',
    );
  }
  return normalized;
}

/**
 * The canonical text of `value`: `canonicalJsonV1Value` encoded with lexical
 * keys. The validated copy is built with its keys already in lexical order, so
 * the engine's own JSON encoder writes it, unless an object has an
 * integer-like key (engines list those first); that copy is encoded key by key.
 */
export function canonicalJsonV1String(
  value: unknown,
  policy: CanonicalJsonV1Policy = canonicalJsonStrictV1Policy,
): string {
  validatePolicy(policy);
  const traversal = new Traversal(policy, true);
  const normalized = normalize(value, traversal, 'root');
  if (normalized === omitted) {
    throw new CanonicalJsonV1Error(
      'CANONICAL_JSON_UNDEFINED',
      '$',
      policy.name,
      'Canonical JSON cannot represent undefined',
    );
  }
  return traversal.insertionOrdered ? JSON.stringify(normalized) : serialize(normalized);
}

export function canonicalJsonV1Bytes(
  value: unknown,
  policy: CanonicalJsonV1Policy = canonicalJsonStrictV1Policy,
): Uint8Array {
  return new TextEncoder().encode(canonicalJsonV1String(value, policy));
}

const omitted = Symbol('canonical-json-omitted');
const integerLikeKey = /^(?:0|[1-9][0-9]*)$/u;

/** The open ancestors (cycle check) and the current path, both kept as stacks
 * along the traversal: the path text is built only when an error names it. A
 * refusal abandons the traversal, so nothing is unwound on a throw. */
class Traversal {
  readonly ancestors: object[] = [];
  readonly segments: (string | number)[] = [];
  /** Whether every copied object lists its keys in lexical order. */
  insertionOrdered = true;
  constructor(readonly policy: CanonicalJsonV1Policy, readonly forText: boolean) {}
  path(): string {
    let path = '$';
    for (const segment of this.segments) path += typeof segment === 'number' ? `[${segment}]` : propertyPath(segment);
    return path;
  }
}

function normalize(
  value: unknown,
  traversal: Traversal,
  position: 'root' | 'object' | 'array',
): JsonValue | typeof omitted {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  const { policy, ancestors, segments } = traversal;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new CanonicalJsonV1Error(
        'CANONICAL_JSON_NON_FINITE_NUMBER',
        traversal.path(),
        policy.name,
        'Canonical JSON requires a finite number',
      );
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (value === undefined) {
    const behavior = position === 'object'
      ? policy.objectUndefined
      : position === 'array'
        ? policy.arrayUndefined
        : policy.rootUndefined;
    if (behavior === 'omit') return omitted;
    if (behavior === 'null') return null;
    throw new CanonicalJsonV1Error(
      'CANONICAL_JSON_UNDEFINED',
      traversal.path(),
      policy.name,
      'Canonical JSON cannot represent undefined',
    );
  }
  if (typeof value !== 'object') {
    throw unsupported(traversal.path(), policy, value);
  }
  if (ancestors.includes(value)) {
    throw new CanonicalJsonV1Error(
      'CANONICAL_JSON_CYCLE',
      traversal.path(),
      policy.name,
      'Canonical JSON cannot represent a cycle',
    );
  }
  ancestors.push(value);
  let result: JsonValue;
  if (Array.isArray(value)) {
    const length = value.length;
    const items: JsonValue[] = new Array(length);
    for (let index = 0; index < length; index++) {
      segments.push(index);
      const normalized = normalize(value[index], traversal, 'array');
      segments.pop();
      items[index] = normalized === omitted ? null : normalized;
    }
    result = items;
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw unsupported(traversal.path(), policy, value);
    }
    const normalized: Record<string, JsonValue> = {};
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const keyCount = keys.length;
    if (keyCount > 1) {
      let sorted = true;
      for (let index = 1; index < keyCount; index++) {
        if ((keys[index - 1] as string) > (keys[index] as string)) {
          sorted = false;
          break;
        }
      }
      if (!sorted) keys.sort();
    }
    for (let index = 0; index < keyCount; index++) {
      const key = keys[index] as string;
      segments.push(key);
      const entry = normalize(record[key], traversal, 'object');
      segments.pop();
      if (entry === omitted) continue;
      if (traversal.forText && key !== '__proto__') {
        const firstCode = key.charCodeAt(0);
        if (firstCode >= 48 && firstCode <= 57 && integerLikeKey.test(key)) traversal.insertionOrdered = false;
        normalized[key] = entry;
      } else {
        // Own JSON data named __proto__ must not invoke Object.prototype's
        // legacy setter or disappear from the canonical value.
        Object.defineProperty(normalized, key, {
          value: entry, enumerable: true, configurable: true, writable: true,
        });
      }
    }
    result = normalized;
  }
  ancestors.pop();
  return result;
}

/** Key-by-key encoding with lexical keys, for a copy whose insertion order an
 * engine would not keep (integer-like keys). */
function serialize(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(serialize).join(',')}]`;
  const object = value as Readonly<Record<string, JsonValue>>;
  return `{${Object.keys(object).sort().map((key) =>
    `${JSON.stringify(key)}:${serialize(object[key] as JsonValue)}`).join(',')}}`;
}

function propertyPath(key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key)
    ? `.${key}`
    : `[${JSON.stringify(key)}]`;
}

function unsupported(
  path: string,
  policy: CanonicalJsonV1Policy,
  value: unknown,
): CanonicalJsonV1Error {
  const kind = value === null
    ? 'null'
    : typeof value === 'object'
      ? Object.prototype.toString.call(value)
      : typeof value;
  return new CanonicalJsonV1Error(
    'CANONICAL_JSON_UNSUPPORTED_VALUE',
    path,
    policy.name,
    `Canonical JSON cannot represent ${kind}`,
  );
}

function validatePolicy(policy: CanonicalJsonV1Policy): void {
  if (policy.version !== canonicalJsonVersion || !policy.name.trim()) {
    throw new TypeError('Canonical JSON policy must name the v1 contract.');
  }
}
