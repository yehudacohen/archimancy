import { canonicalJsonV1String } from '@archimancy/core';

export type SignalActionBindingMap = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** Validated immutable metadata, retained with the issuance rather than the caller. */
export function normalizeSignalActionBindings(value: unknown, actions: readonly string[]): SignalActionBindingMap {
  if (value === undefined) return Object.freeze({});
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Signal action bindings must be an object.');
  const result: Record<string, Readonly<Record<string, string>>> = Object.create(null);
  for (const [action, mapping] of Object.entries(value)) {
    if (!actions.includes(action) || !mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
      throw new Error('Signal action bindings must name a declared action and a field map.');
    }
    const fields: Record<string, string> = Object.create(null);
    for (const [field, source] of Object.entries(mapping)) {
      if (!field || typeof source !== 'string' || !source) throw new Error('Signal action binding fields must be non-empty strings.');
      fields[field] = source;
    }
    result[action] = Object.freeze(fields);
  }
  return Object.freeze(result);
}

/** Only own retained issuance fields may supply a bound action value. */
export function signalActionBindingsMatch(bindings: SignalActionBindingMap, action: string, issuance: object, input: object): boolean {
  for (const [field, source] of Object.entries(bindings[action] ?? {})) {
    if (!Object.hasOwn(issuance, source) || !Object.hasOwn(input, field)) return false;
    try {
      if (canonicalJsonV1String(Reflect.get(issuance, source)) !== canonicalJsonV1String(Reflect.get(input, field))) return false;
    } catch {
      return false;
    }
  }
  return true;
}
