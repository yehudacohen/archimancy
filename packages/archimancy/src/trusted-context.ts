import { canonicalJsonV1String, type JsonObject } from '@archimancy/core';
import {
  emitArkTypeStructuralJsonSchema,
  normalizeSchema,
} from '@archimancy/sdk/schema-runtime';
import { Type } from 'arktype';
import { assertDeclaredTrustedContext, registerDeclaredTrustedContext } from './trusted-context-runtime.js';

export { assertDeclaredTrustedContext, canonicalTrustedContextJson, validateTrustedContextValue } from './trusted-context-runtime.js';

// A callable, its prototype and its self-reported schema are caller-controlled.
// The factory mints live handles, but every value must independently satisfy
// the frozen supported portable contract, even after the callable parses it.
const arkTypeSchemaEmitter = Type.prototype.toJsonSchema;

function freezeTrustedContextSchema<T extends object>(schema: T): T {
  for (const value of Object.values(schema)) {
    if (value && typeof value === 'object') freezeTrustedContextSchema(value);
  }
  return Object.freeze(schema);
}

export interface ApplicationTrustedContext<TValue> {
  readonly kind: 'applicationTrustedContext';
  readonly name: string;
  readonly schema: Type<TValue>;
  readonly contract: {
    readonly source: 'identity-provider' | 'application-provider';
    readonly trust: 'server-admitted';
    readonly jsonSchema: JsonObject;
  };
  readonly __value?: TValue;
}

export interface ApplicationTrustedContextOptions<TValue> {
  readonly schema: Type<TValue>;
  readonly source?: 'identity-provider' | 'application-provider';
}

/**
 * Declares a typed value established by an identity or application provider.
 * It deliberately does not define users, tenants, organizations, membership,
 * or authorization policy.
 */
export function trustedContext<TValue>(name: string, options: ApplicationTrustedContextOptions<TValue>): ApplicationTrustedContext<TValue> {
  if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(`Trusted context name ${JSON.stringify(name)} must be a stable identifier.`);
  }
  if (!(options.schema instanceof Type)) {
    throw new TypeError('Trusted-context schema requires a genuine ArkType declaration.');
  }
  // Bypass an own `toJsonSchema` method: setting Type.prototype on a foreign
  // function must not authenticate a parser with a forged schema report.
  let intrinsicSchema: JsonObject | undefined;
  try {
    // typecast: ArkType's intrinsic emitter returns a JSON object, checked against the supported portable runtime below.
    intrinsicSchema = Reflect.apply(arkTypeSchemaEmitter, options.schema, [
      { fallback: { predicate: (context: { base: JsonObject }) => context.base } },
    ]) as JsonObject;
  } catch {
    // ArkType has a narrowly supported recursive root whose intrinsic emitter
    // throws while the shared structural emitter recovers its child graph.
    // Keep that real parser path, but not a function with only a borrowed
    // prototype and self-reported schema. Portable validation remains required.
    if (!Object.hasOwn(options.schema, ' arkKind') || !Object.hasOwn(options.schema, '$')
      || !Object.hasOwn(options.schema, 'rootApply')) {
      throw new TypeError('Trusted-context schema requires an ArkType parser declaration.');
    }
  }
  const jsonSchema = freezeTrustedContextSchema(structuredClone(emitArkTypeStructuralJsonSchema(options.schema)));
  if (intrinsicSchema && canonicalJsonV1String(intrinsicSchema) !== canonicalJsonV1String(jsonSchema)) {
    throw new TypeError('Trusted-context schema differs from its ArkType parser declaration.');
  }
  const portable = normalizeSchema({
    kind: 'jsonSchema',
    ref: { kind: 'jsonSchema', exportName: `${name}.trusted-context` },
    schema: jsonSchema,
  }, `${name}.trusted-context`);
  if (portable.contract.runtimeValidation.diagnostics.length > 0) {
    throw new TypeError(`Trusted-context schema ${name} must have a supported portable validation contract.`);
  }
  const context = Object.freeze({
    kind: 'applicationTrustedContext',
    name,
    schema: options.schema,
    contract: Object.freeze({
      source: options.source ?? 'identity-provider',
      // typecast: Object.freeze otherwise widens this nested literal despite the declared trusted-context return contract.
      trust: 'server-admitted' as const,
      jsonSchema,
    }),
  });
  registerDeclaredTrustedContext(context, portable);
  return context;
}

export interface ApplicationPostgresRlsPolicy<TValue = unknown> {
  readonly kind: 'postgresRls';
  readonly context: ApplicationTrustedContext<TValue>;
  readonly column: string;
  readonly default: 'required' | 'global';
  readonly setting: string;
}

export interface ApplicationPostgresRlsOptions<TValue> {
  readonly context: ApplicationTrustedContext<TValue>;
  readonly column: string;
  readonly default?: 'required' | 'global';
  readonly setting?: string;
}

export const postgres = Object.freeze({
  rls<TValue>(options: ApplicationPostgresRlsOptions<TValue>): ApplicationPostgresRlsPolicy<TValue> {
    assertDeclaredTrustedContext(options.context);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(options.column)) {
      throw new Error(`PostgreSQL RLS context column ${JSON.stringify(options.column)} must be a stable Drizzle property name.`);
    }
    const setting = options.setting ?? `archimancy.context.${options.context.name}`;
    if (!/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(setting)) {
      throw new Error(`PostgreSQL RLS setting ${JSON.stringify(setting)} is invalid.`);
    }
    return Object.freeze({ kind: 'postgresRls', context: options.context, column: options.column, default: options.default ?? 'required', setting });
  },
});
