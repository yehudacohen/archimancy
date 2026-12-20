import { canonicalJsonV1String } from '@archimancy/core';

export interface NativeIdentityField {
  readonly property: string;
  readonly column: string;
  readonly valueType: NativeIdentityValueType;
}
/** Physical column codecs a tuple identity may contain. Integers are logical numbers (int2/int4) or bigints (int8). */
export type NativeIdentityValueType = 'text' | 'uuid' | 'int2' | 'int4' | 'int8';
/** Scalar shape remains the released ABI; tuple consumers must use these helpers. */
export interface NativeIdentityContract {
  readonly property: string;
  readonly column: string;
  readonly tuple?: {
    readonly apiVersion: 'archimancy.nativeIdentityTuple/v1alpha1';
    readonly fields: readonly NativeIdentityField[];
  };
}
function quote(column: string): string { return `"${column.replaceAll('"', '""')}"`; }
const prefix = 'archimancy.native-tuple.v1:';
const uuid = /^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/u;
const decimal = /^(?:0|-?[1-9][0-9]*)$/u;
const integerBits = { int2: 15n, int4: 31n, int8: 63n } as const;
const valueTypes: readonly string[] = ['text', 'uuid', 'int2', 'int4', 'int8'];
/** Which identity rule a value broke. */
export type NativeIdentityRule =
  /** An identity object without exactly the model's key properties. */
  | 'key set'
  /** A key property whose value is not the key column's type or range. */
  | 'type'
  /** A row (one being inserted, or read back) without one of its key properties. */
  | 'row key'
  /** An encoded key longer than 8192 bytes. */
  | 'size'
  /** A stored or wire key that is not this model's canonical encoding. */
  | 'encoding'
  /** A tuple identity declaration the framework cannot use. */
  | 'contract';
/** The model and the operation an identity was checked for. */
export interface NativeIdentitySubject {
  readonly model: string;
  readonly operation: string;
}
/**
 * An identity that breaks a rule. The message names the model, the operation, the rule and the key properties
 * involved, never their values: an identity may carry personal or secret data.
 */
export class NativeIdentityInvalidError extends Error {
  readonly code = 'archimancy-native-identity-invalid';
  constructor(
    readonly rule: NativeIdentityRule,
    readonly keys: readonly string[],
    readonly subject?: NativeIdentitySubject,
  ) {
    super(`archimancy-native-identity-invalid: ${subject ? `${subject.model} ${subject.operation}: ` : ''}${nativeIdentityRuleText(rule, keys)}`);
    this.name = 'NativeIdentityInvalidError';
  }
}
function nativeIdentityRuleText(rule: NativeIdentityRule, keys: readonly string[]): string {
  const named = keys.length > 0 ? ` (${keys.join(', ')})` : '';
  switch (rule) {
    case 'key set': return `key set: the identity must have exactly the key properties${named}`;
    case 'type': return `type: a key property is not its column's type or range${named}`;
    case 'row key': return `row key: the row does not carry its key properties${named}`;
    case 'size': return `size: the encoded key is longer than 8192 bytes${named}`;
    case 'encoding': return `encoding: the key is not this model's canonical encoding${named}`;
    case 'contract': return `contract: the tuple identity declaration is invalid${named}`;
  }
}
function invalid(rule: NativeIdentityRule, keys: readonly string[] = []): never {
  throw new NativeIdentityInvalidError(rule, keys);
}
/** Runs an identity step for a model operation, naming both in an identity refusal. */
export function withNativeIdentitySubject<T>(model: string, operation: string, step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof NativeIdentityInvalidError && !error.subject) {
      throw new NativeIdentityInvalidError(error.rule, error.keys, { model, operation });
    }
    throw error;
  }
}
export function nativeIdentityFields(identity: NativeIdentityContract): readonly NativeIdentityField[] {
  if (!identity.tuple) return [{ property: identity.property, column: identity.column, valueType: 'text' }];
  const fields = identity.tuple.fields;
  if (identity.tuple.apiVersion !== 'archimancy.nativeIdentityTuple/v1alpha1' || fields.length < 2
    || new Set(fields.map(field => field.property)).size !== fields.length
    || new Set(fields.map(field => field.column)).size !== fields.length
    || fields.some(field => !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(field.property)
      || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(field.column)
      || !valueTypes.includes(field.valueType))) invalid('contract', fields.map(field => field.property));
  return [...fields].sort((left, right) => left.column < right.column ? -1 : left.column > right.column ? 1 : 0);
}
function inRange(type: keyof typeof integerBits, value: bigint): boolean {
  const bits = integerBits[type];
  return value >= -(2n ** bits) && value < 2n ** bits;
}
/** Logical value: lowercase uuid, safe-integer number for int2/int4, bigint for int8 (never a lossy number). */
function value(field: NativeIdentityField, input: unknown): string | number | bigint {
  if (field.valueType === 'int8') {
    if (typeof input !== 'bigint' || !inRange('int8', input)) invalid(input === undefined ? 'row key' : 'type', [`${field.property}: int8`]);
    return input;
  }
  if (field.valueType === 'int2' || field.valueType === 'int4') {
    if (typeof input !== 'number' || !Number.isSafeInteger(input) || !inRange(field.valueType, BigInt(input))) {
      invalid(input === undefined ? 'row key' : 'type', [`${field.property}: ${field.valueType}`]);
    }
    return input === 0 ? 0 : input;
  }
  if (typeof input !== 'string' || (field.valueType === 'uuid' && !uuid.test(input))) {
    invalid(input === undefined ? 'row key' : 'type', [`${field.property}: ${field.valueType}`]);
  }
  return field.valueType === 'uuid' ? input.toLowerCase() : input;
}
/** Canonical wire text: integers are base-10 without sign or leading zeros beyond `-`. */
function wire(logical: string | number | bigint): string {
  return typeof logical === 'string' ? logical : String(logical);
}
function fromWire(field: NativeIdentityField, text: unknown): string | number | bigint {
  if (typeof text !== 'string') invalid('encoding', [field.property]);
  if (field.valueType === 'text' || field.valueType === 'uuid') return value(field, text);
  if (!decimal.test(text)) invalid('encoding', [field.property]);
  const parsed = BigInt(text);
  return value(field, field.valueType === 'int8' ? parsed : Number(parsed));
}
export function nativeIdentityFromRow(identity: NativeIdentityContract, row: object): unknown {
  if (!identity.tuple) return Reflect.get(row, identity.property);
  return Object.freeze(Object.fromEntries(nativeIdentityFields(identity).map(field =>
    [field.property, value(field, Reflect.get(row, field.property))])));
}
export function encodeNativeIdentity(identity: NativeIdentityContract, input: unknown): string {
  if (!identity.tuple) return String(input);
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) {
    invalid('key set', nativeIdentityFields(identity).map(field => field.property));
  }
  const fields = nativeIdentityFields(identity);
  const keys = Reflect.ownKeys(input);
  if (keys.length !== fields.length || keys.some(key => typeof key !== 'string' || !fields.some(field => field.property === key))) {
    invalid('key set', nativeIdentityKeySetDifference(fields, keys));
  }
  const tuple = fields.map(field => {
    const descriptor = Object.getOwnPropertyDescriptor(input, field.property);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalid('key set', [`missing ${field.property}`]);
    return [field.column, field.valueType, wire(value(field, descriptor.value))];
  });
  const encoded = prefix + canonicalJsonV1String(tuple);
  if (new TextEncoder().encode(encoded).byteLength > 8192) invalid('size', fields.map(field => field.property));
  return encoded;
}
/** The key names an identity object is missing or has extra; symbols and non-key names are named, not valued. */
function nativeIdentityKeySetDifference(fields: readonly NativeIdentityField[], keys: readonly (string | symbol)[]): readonly string[] {
  const missing = fields.filter(field => !keys.includes(field.property)).map(field => `missing ${field.property}`);
  const unexpected = keys.filter(key => typeof key !== 'string' || !fields.some(field => field.property === key))
    .map(key => `unexpected ${typeof key === 'string' ? key : 'symbol'}`);
  return [...missing, ...unexpected];
}
export function decodeNativeIdentity(identity: NativeIdentityContract, key: string): readonly unknown[] {
  if (!identity.tuple) return [key];
  const fields = nativeIdentityFields(identity);
  const properties = fields.map(field => field.property);
  if (!key.startsWith(prefix)) invalid('encoding', properties);
  if (new TextEncoder().encode(key).byteLength > 8192) invalid('size', properties);
  let tuple: unknown;
  try { tuple = JSON.parse(key.slice(prefix.length)); } catch { invalid('encoding', properties); }
  if (!Array.isArray(tuple) || tuple.length !== fields.length) invalid('encoding', properties);
  const logical = Object.fromEntries(fields.map((field, index) => {
    const entry = tuple[index];
    if (!Array.isArray(entry) || entry.length !== 3 || entry[0] !== field.column || entry[1] !== field.valueType) invalid('encoding', [field.property]);
    return [field.property, fromWire(field, entry[2])];
  }));
  if (encodeNativeIdentity(identity, logical) !== key) invalid('encoding', properties);
  return fields.map(field => Reflect.get(logical, field.property));
}
export function nativeIdentityPredicate(identity: NativeIdentityContract, key: string, offset = 0) {
  const fields = nativeIdentityFields(identity), parameters = decodeNativeIdentity(identity, key);
  return { sql: fields.map((field, index) => `${quote(field.column)} = $${offset + index + 1}`).join(' AND '), parameters };
}
export function nativeIdentityProjection(identity: NativeIdentityContract): string {
  return nativeIdentityFields(identity).map(field => quote(field.column)).join(', ');
}
export function assertNativeIdentityUnchanged(identity: NativeIdentityContract, before: object, after: object): void {
  if (!identity.tuple) return;
  if (encodeNativeIdentity(identity, nativeIdentityFromRow(identity, before))
    !== encodeNativeIdentity(identity, nativeIdentityFromRow(identity, after))) throw new Error('archimancy-native-identity-mutation-forbidden');
}
export function assertScalarNativeIdentity(identity: NativeIdentityContract, surface: string): void {
  if (identity.tuple) throw new Error(`archimancy-native-tuple-surface-unqualified: ${surface}`);
}

/**
 * Literal generated key callback; no vendor/module path or caller-selected codec. A refusal names the model, the
 * operation, the rule and the key properties, never their values.
 */
export function nativeTupleKeySource(identity: NativeIdentityContract, rowInput: boolean, subject: NativeIdentitySubject): string {
  if (!identity.tuple) throw new Error('archimancy-native-tuple-required');
  const fields = nativeIdentityFields(identity);
  const refusal = `archimancy-native-identity-invalid: ${subject.model} ${subject.operation}: `;
  return `(input) => {
  const fields = ${JSON.stringify(fields)};
  const refuse = (rule, keys) => { throw new Error(${JSON.stringify(refusal)} + rule + (keys.length > 0 ? " (" + keys.join(", ") + ")" : "")); };
  const source = ${rowInput ? 'input' : 'input.identity'};
  if (!source || typeof source !== 'object' || Array.isArray(source)
    || (Object.getPrototypeOf(source) !== Object.getPrototypeOf({}) && Object.getPrototypeOf(source) !== null)) refuse(${rowInput ? '"row key"' : '"key set"'}, fields.map(field => field.property));
  ${rowInput ? '' : `{
    const keys = Reflect.ownKeys(source);
    if (keys.length !== fields.length || keys.some(key => typeof key !== 'string' || !fields.some(field => field.property === key))) {
      refuse("key set", [...fields.filter(field => !keys.includes(field.property)).map(field => "missing " + field.property),
        ...keys.filter(key => typeof key !== 'string' || !fields.some(field => field.property === key)).map(key => "unexpected " + (typeof key === 'string' ? key : "symbol"))]);
    }
  }`}
  const tuple = fields.map(field => {
    const descriptor = Object.getOwnPropertyDescriptor(source, field.property);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) refuse(${rowInput ? '"row key"' : '"key set"'}, ["missing " + field.property]);
    const value = descriptor.value;
    if (field.valueType === 'int2' || field.valueType === 'int4' || field.valueType === 'int8') {
      const bits = field.valueType === 'int2' ? 15n : field.valueType === 'int4' ? 31n : 63n;
      if (field.valueType === 'int8' ? typeof value !== 'bigint' : typeof value !== 'number' || !Number.isSafeInteger(value)) refuse(value === undefined ? "row key" : "type", [field.property + ": " + field.valueType]);
      const integer = BigInt(value);
      if (integer < -(2n ** bits) || integer >= 2n ** bits) refuse("type", [field.property + ": " + field.valueType]);
      return [field.column, field.valueType, String(integer)];
    }
    if (typeof value !== 'string'
      || (field.valueType === 'uuid' && !/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/.test(value))) refuse(value === undefined ? "row key" : "type", [field.property + ": " + field.valueType]);
    return [field.column, field.valueType, field.valueType === 'uuid' ? value.toLowerCase() : value];
  });
  const key = 'archimancy.native-tuple.v1:' + JSON.stringify(tuple);
  if (new TextEncoder().encode(key).byteLength > 8192) refuse("size", fields.map(field => field.property));
  return key;
}`;
}

/** Logical identity expression used by typed lifecycle and policy callbacks. */
export function nativeTupleIdentityExpression(identity: NativeIdentityContract, source: string): string {
  if (!identity.tuple) throw new Error('archimancy-native-tuple-required');
  return `Object.freeze(Object.fromEntries(${JSON.stringify(nativeIdentityFields(identity))}.map(field => [field.property, field.valueType === 'uuid' ? ${source}[field.property].toLowerCase() : ${source}[field.property]])))`;
}
