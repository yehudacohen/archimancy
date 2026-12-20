import type { JsonObject, JsonValue } from '@archimancy/core';

const shortPatternInputLimit = 256;

type JsonPrimitive = string | number | boolean | null;

function isJsonPrimitive(value: JsonValue): value is JsonPrimitive {
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** Private per-validation accounting. Units bound estimated copying/comparison
 * work, not engine instructions or RegExp backtracking. No cross-call cache. */
export class JsonSchemaKeywordWork {
  units = 0;
  exhausted = false;
  readonly #keys = new WeakMap<object, string>();
  readonly #patterns = new Map<string, RegExp>();
  readonly #primitiveEnums = new WeakMap<readonly JsonValue[], ReadonlySet<JsonPrimitive> | null>();
  constructor(readonly maximumUnits: number) {}

  charge(amount: number): boolean {
    if (this.exhausted) return false;
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > this.maximumUnits - this.units) {
      // Saturated refusal observation, not a measurement of work performed.
      this.units = this.maximumUnits + 1;
      this.exhausted = true;
      return false;
    }
    this.units += amount;
    return true;
  }

  key(value: JsonValue): string | undefined {
    if (!this.charge(1)) return undefined;
    if (value !== null && typeof value === 'object') {
      const cached = this.#keys.get(value);
      if (cached !== undefined) return cached;
    }
    const result = this.#encode(value);
    if (result !== undefined && value !== null && typeof value === 'object') this.#keys.set(value, result);
    return result;
  }

  equal(left: JsonValue, right: JsonValue): boolean | undefined {
    const a = this.key(left), b = this.key(right);
    if (a === undefined || b === undefined || !this.charge(1 + Math.min(a.length, b.length))) return undefined;
    return a === b;
  }

  unique(values: readonly JsonValue[]): boolean | undefined {
    const seen = new Set<string>();
    for (const value of values) {
      const key = this.key(value);
      // Charge string hashing/comparison before entering the native Set.
      if (key === undefined || !this.charge(1 + key.length)) return undefined;
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  }

  matchEnum(enumValues: readonly JsonValue[], value: JsonValue): boolean | undefined {
    let primitiveSet = this.#primitiveEnums.get(enumValues);
    if (primitiveSet === undefined) {
      if (enumValues.every(isJsonPrimitive)) {
        let indexCost = 1;
        for (const candidate of enumValues) {
          indexCost += typeof candidate === 'string' ? 1 + candidate.length : 1;
        }
        if (!this.charge(indexCost)) return undefined;
        primitiveSet = new Set<JsonPrimitive>(enumValues);
      } else {
        primitiveSet = null;
      }
      this.#primitiveEnums.set(enumValues, primitiveSet);
    }
    if (primitiveSet !== null) {
      if (!isJsonPrimitive(value)) {
        return this.charge(1) ? false : undefined;
      }
      if (!this.charge(typeof value === 'string' ? 1 + value.length : 1)) return undefined;
      return primitiveSet.has(value);
    }
    for (const candidate of enumValues) {
      const equal = this.equal(candidate, value);
      if (equal === undefined) return undefined;
      if (equal) return true;
    }
    return false;
  }

  pattern(pattern: string, value: string): boolean | undefined {
    // Charge pattern compilation once per unseen regex. Short strings (such as
    // timestamps, identifiers, and JSON pointers) pay linear match cost once
    // compiled; long strings keep the conservative operand-product estimate
    // before regex compilation or execution. Isolation remains separate.
    let compiled = this.#patterns.get(pattern);
    const compileCost = compiled ? 0 : pattern.length + 1;
    const matchCost = value.length <= shortPatternInputLimit
      ? 1 + value.length
      : (pattern.length + 1) * (value.length + 1);
    if (!this.charge(compileCost + matchCost)) return undefined;
    if (!compiled) { compiled = new RegExp(pattern); this.#patterns.set(pattern, compiled); }
    return compiled.test(value);
  }

  length(value: string): number | undefined {
    if (!this.charge(1 + value.length)) return undefined;
    let count = 0;
    for (const _character of value) count++;
    return count;
  }

  #text(value: string): string | undefined {
    if (!this.charge(1 + value.length)) return undefined;
    return `s${value.length}:${value}`;
  }

  #encode(value: JsonValue): string | undefined {
    if (!this.charge(1)) return undefined;
    if (typeof value === 'string') return this.#text(value);
    if (value === null) return 'z';
    if (typeof value === 'number') return `n${value === 0 ? 0 : value};`;
    if (typeof value === 'boolean') return value ? 'b1' : 'b0';
    const parts: string[] = [];
    if (Array.isArray(value)) {
      for (const item of value) {
        const encoded = this.#encode(item);
        if (encoded === undefined) return undefined;
        parts.push(encoded);
      }
    } else {
      const keys: string[] = [];
      for (const key in value) if (Object.hasOwn(value, key)) {
        if (!this.charge(1 + key.length)) return undefined;
        keys.push(key);
      }
      // Account for comparison work before sorting. Equality ignores object
      // insertion order, as JSON Schema requires. Input was already sized and
      // checked as accessor-free JSON before this private helper is called.
      const keyUnits = keys.reduce((sum, key) => sum + key.length + 1, 0);
      if (!this.charge(keyUnits * (1 + Math.ceil(Math.log2(keys.length + 1))))) return undefined;
      keys.sort();
      // typecast: Array.isArray was excluded and sizing proved a JSON object.
      const object = value as JsonObject;
      for (const key of keys) {
        // typecast: values of a JSON object are JSON.
        const name = this.#text(key), encoded = this.#encode(object[key] as JsonValue);
        if (name === undefined || encoded === undefined) return undefined;
        parts.push(name, encoded);
      }
    }
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    if (!this.charge(length + 16)) return undefined;
    return `${Array.isArray(value) ? 'a' : 'o'}${parts.length}:[${parts.join('')}]`;
  }
}
