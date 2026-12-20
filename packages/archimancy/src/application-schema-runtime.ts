import type { ApplicationMessageContractSchema, JsonObject } from '@archimancy/core';
import { deferredValue } from '@archimancy/core';
import { normalizeSchema, type SchemaInput } from '@archimancy/sdk';
import { validateRuntimeMessage } from './runtime-schema-validation.js';

const deferredDeclaredSchemaTokens = new WeakMap<object, number>();
let deferredDeclaredSchemaCount = 0;

/**
 * A declared graph contract schema whose JSON Schema is emitted on first read
 * (graph serialization), not when the contract is recorded. Recording a
 * contract therefore never builds or forces its schema; an unsupported schema
 * is refused when the graph is serialized. The contract and its emitted JSON
 * Schema are immutable, so the contract's identity fixes its content.
 */
export function deferredDeclaredSchema(emit: () => JsonObject): ApplicationMessageContractSchema {
  const jsonSchema = deferredValue(() => deepFrozenJson(structuredClone(emit())));
  const declared: ApplicationMessageContractSchema = {
    kind: 'declared',
    runtime: 'arktype',
    get jsonSchema() { return jsonSchema(); },
  };
  Object.freeze(declared);
  deferredDeclaredSchemaCount += 1;
  deferredDeclaredSchemaTokens.set(declared, deferredDeclaredSchemaCount);
  return declared;
}

/**
 * The process-local identity of a deferred declared schema, or undefined for
 * any other value. Equal identities mean equal content, emitted or not.
 */
export function deferredDeclaredSchemaIdentity(value: unknown): number | undefined {
  return typeof value === 'object' && value !== null ? deferredDeclaredSchemaTokens.get(value) : undefined;
}

function deepFrozenJson<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const member of Object.values(value)) deepFrozenJson(member);
    Object.freeze(value);
  }
  return value;
}

/** Focused schema normalization used by generated runtimes without authoring/compiler imports. */
export function declaredSchema<T extends object>(input: () => SchemaInput<T>, name: string): ApplicationMessageContractSchema {
  return deferredDeclaredSchema(() => {
    const emitted = normalizeSchema(input(), name).emitJsonSchema();
    if (!emitted.ok) throw new Error(`archimancy-workflow-schema-unsupported: ${name}: ${emitted.error.message}`);
    return emitted.value.schema;
  });
}

export function validateMessage<T extends object>(schema: SchemaInput<T>, value: unknown, name: string): T {
  return validateRuntimeMessage(schema, value, name);
}
