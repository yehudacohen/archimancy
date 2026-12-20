// Maintained callable JSON-Schema adapter. Validation authority remains the
// shared SDK normalizer; the callable shape preserves existing runtime clients.
import type { JsonObject } from '@archimancy/core';
import { jsonSchemaCallableValidationProtocol, normalizeSchema } from '@archimancy/sdk/schema-runtime';
import type { Type } from 'arktype';
import { createApplicationSchemaValidationFailure } from './application-schema-validation-failure.js';

const validationProtocol = Symbol.for('archimancy.jsonSchemaCallable.validationProtocol');
const compatible = new WeakSet<object>();
const incompatible = () => new Error('APPLICATION_QUERY_SCHEMA_ARTIFACT_VERSION_UNSUPPORTED');

/** @internal Compatibility only, never callable/operation authority. Old generated
 * adapters returned in-band summary objects; refuse them before invoking anything.
 * Symbol.for permits independently bundled current adapters to interoperate.
 * ArkType root data is a compatibility shape, not a constructor/authority check;
 * distinct bundles need not share one prototype identity. */
export function assertApplicationRuntimeSchemaCompatibility(schema: unknown): void {
  if (typeof schema !== 'function' || compatible.has(schema)) return;
  try {
    const marker = Object.getOwnPropertyDescriptor(schema, validationProtocol);
    if (marker) {
      if (!Object.hasOwn(marker, 'value') || marker.value !== jsonSchemaCallableValidationProtocol
        || marker.writable || marker.configurable) throw incompatible();
    } else if (Object.getOwnPropertyDescriptor(schema, ' arkKind')?.value !== 'root'
      || !Object.hasOwn(Object.getOwnPropertyDescriptor(schema, '$') ?? {}, 'value')
      || typeof Object.getOwnPropertyDescriptor(schema, 'rootApply')?.value !== 'function') throw incompatible();
    compatible.add(schema);
  } catch { throw incompatible(); }
}

const failures = new WeakMap<object, ReturnType<typeof createApplicationSchemaValidationFailure>>();
/** @internal Only a failure from this adapter receives the query prefix. */
export function applicationRuntimeSchemaFailure(value: unknown): ReturnType<typeof createApplicationSchemaValidationFailure> | undefined {
  return value && typeof value === 'object' ? failures.get(value) : undefined;
}

/** @internal Compiler/search runtime adapter; not an ArkType authoring handle. */
export function createApplicationRuntimeJsonSchemaValidator<TValue>(json: JsonObject, name: string): Type<TValue> {
  const normalized = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: name }, schema: json }, name);
  const validate = (value: unknown): TValue => {
    // typecast: The shared schema normalizer validates unknown input itself.
    const result = normalized.validate(value as never);
    if (!result.ok) {
      const failure = createApplicationSchemaValidationFailure(result.error.message, result.error);
      failures.set(failure, failure);
      throw failure;
    }
    // typecast: The same structural JSON-Schema validator accepted this result.
    return result.value as TValue;
  };
  Object.defineProperty(validate, validationProtocol, { value: jsonSchemaCallableValidationProtocol });
  Reflect.set(validate, 'assert', validate);
  Reflect.set(validate, 'toJsonSchema', () => json);
  // typecast: Existing runtime clients consume this callable validation shape; it does not mint a nominal ArkType declaration.
  return validate as unknown as Type<TValue>;
}
