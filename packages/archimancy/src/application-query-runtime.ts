import type { JsonValue, RuntimeSchema } from '@archimancy/core';
import { isArkTypeErrors } from '@archimancy/sdk/schema-runtime';
import type { Type } from 'arktype';
import type { ApplicationQueryBinding } from './application-queries.js';
import { applicationRuntimeSchemaFailure, assertApplicationRuntimeSchemaCompatibility } from './application-schema-validation.js';
import { createApplicationSchemaValidationFailure } from './application-schema-validation-failure.js';

/** @internal Refuse a mixed generated schema cohort before gateway registration. */
export function assertQuerySchemasCompatible(query: Pick<ApplicationQueryBinding<unknown, unknown>, 'input' | 'output'>): void {
  assertApplicationRuntimeSchemaCompatibility(query.input);
  assertApplicationRuntimeSchemaCompatibility(query.output);
}

export function validateQueryInput<TInput>(query: ApplicationQueryBinding<TInput>, value: unknown): TInput {
  return validateQuerySchema(query.id, 'input', query.input, value);
}

export function validateQueryOutput<TOutput>(query: ApplicationQueryBinding<unknown, TOutput>, value: unknown): TOutput {
  return validateQuerySchema(query.id, 'output', query.output, value);
}

// typecast-boundary: heterogeneous query catalogs erase their schema source;
// this function restores the phantom value type only after the corresponding
// ArkType or normalized runtime validator has accepted the value.
function validateQuerySchema<TValue>(
  query: string,
  direction: 'input' | 'output',
  schema: Type<TValue> | RuntimeSchema<object>,
  value: unknown,
): TValue {
  assertApplicationRuntimeSchemaCompatibility(schema);
  if (typeof schema === 'function') {
    let result: unknown;
    try { result = (schema as Type<TValue>)(value); }
    catch (cause) {
      const failure = applicationRuntimeSchemaFailure(cause);
      if (failure === undefined) throw cause;
      throw createApplicationSchemaValidationFailure(`Application query ${query} ${direction} validation failed: ${failure.message}`, failure);
    }
    // ArkType failures are branded error arrays. A summary field on ordinary
    // successful data, including strings/objects, is never a failure signal.
    if (Array.isArray(result) && isArkTypeErrors(result)) {
      throw new Error(`Application query ${query} ${direction} validation failed: ${String(Reflect.get(result, 'summary'))}`);
    }
    // typecast: The original callable validator accepted this value.
    return result as TValue;
  }
  const result = schema.validate(value as JsonValue);
  if (!result.ok) {
    throw createApplicationSchemaValidationFailure(`Application query ${query} ${direction} validation failed: ${result.error.message}`, result.error);
  }
  // typecast: the schema's phantom TValue and runtime validator describe the
  // same public contract; the erased binding widens only heterogeneous catalogs.
  return result.value as TValue;
}
