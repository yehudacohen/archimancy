import { canonicalJsonV1String } from '@archimancy/core';
import { isArkTypeErrors, normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { createApplicationSchemaValidationFailure } from './application-schema-validation-failure.js';
import type { ApplicationPostgresRlsPolicy, ApplicationTrustedContext } from './trusted-context.js';

// Live handles are registered only after the authoring factory validates an
// original ArkType declaration and freezes its supported portable contract.
const declaredTrustedContextValidators = new WeakMap<object, ReturnType<typeof normalizeSchema>>();

/** @internal Authenticate the original frozen authoring handle. */
export function assertDeclaredTrustedContext(context: unknown): asserts context is ApplicationTrustedContext<unknown> {
  if (!context || typeof context !== 'object' || !declaredTrustedContextValidators.has(context)
    || !('schema' in context)) {
    throw new TypeError('Trusted-context schema requires an original ArkType declaration.');
  }
}

/** @internal Called only by the authoring factory after its ArkType checks. */
export function registerDeclaredTrustedContext(context: ApplicationTrustedContext<unknown>, validator: ReturnType<typeof normalizeSchema>): void {
  declaredTrustedContextValidators.set(context, validator);
}

export interface ApplicationDatabaseAccessHolder {
  readonly name: string;
  readonly access?: ApplicationPostgresRlsPolicy;
  readonly modelAccess?: readonly ApplicationPostgresRlsPolicy[];
}

const databaseModelAccessRegistry = new WeakMap<
  object,
  ApplicationPostgresRlsPolicy[]
>();

/** @internal Read explicit and registered per-model strict RLS policies for a database binding. */
export function applicationDatabaseModelAccessPolicies(
  database: ApplicationDatabaseAccessHolder,
): readonly ApplicationPostgresRlsPolicy[] {
  const explicit = database.modelAccess ?? [];
  const registered = databaseModelAccessRegistry.get(database) ?? [];
  if (explicit.length === 0 && registered.length === 0) return [];
  const unique: ApplicationPostgresRlsPolicy[] = [];
  const seen = new Set<string>();
  for (const policy of [...explicit, ...registered]) {
    const key = canonicalJsonV1String({
      context: policy.context.name,
      contextSchema: policy.context.contract.jsonSchema,
      column: policy.column,
      setting: policy.setting,
      default: policy.default,
    });
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(policy);
  }
  return unique;
}

/** @internal Register one validated per-model strict RLS policy on its owning database binding. */
export function registerApplicationDatabaseModelAccessPolicy(
  database: ApplicationDatabaseAccessHolder,
  policy: ApplicationPostgresRlsPolicy,
): void {
  const settingLower = policy.setting.toLowerCase();
  if (
    settingLower === 'archimancy.principal.id'
    || settingLower === 'archimancy.principal.causal_id'
  ) {
    throw new Error(
      'Application relational access context cannot replace a reserved actor attribution setting.',
    );
  }
  const existing = [
    ...(database.access ? [database.access] : []),
    ...applicationDatabaseModelAccessPolicies(database),
  ];
  for (const candidate of existing) {
    if (candidate.setting.toLowerCase() !== settingLower) continue;
    if (
      candidate.context.name !== policy.context.name
      || canonicalJsonV1String(candidate.context.contract.jsonSchema)
        !== canonicalJsonV1String(policy.context.contract.jsonSchema)
    ) {
      throw new Error(
        `Database ${database.name} cannot bind PostgreSQL RLS setting ${policy.setting} to incompatible trusted contexts ${candidate.context.name} and ${policy.context.name}.`,
      );
    }
  }
  if (
    database.access
    && database.access.default === 'required'
    && database.access.setting === policy.setting
    && database.access.context.name === policy.context.name
    && database.access.column === policy.column
    && canonicalJsonV1String(database.access.context.contract.jsonSchema)
      === canonicalJsonV1String(policy.context.contract.jsonSchema)
  ) {
    return;
  }
  const strictPolicy = policy.default === 'required'
    ? policy
    : Object.freeze({ ...policy, default: 'required' as const });
  const bucket = databaseModelAccessRegistry.get(database) ?? [];
  const policyIdentity = canonicalJsonV1String({
    context: strictPolicy.context.name,
    contextSchema: strictPolicy.context.contract.jsonSchema,
    column: strictPolicy.column,
    setting: strictPolicy.setting,
  });
  const alreadyPresent = bucket.some(
    (candidate) =>
      canonicalJsonV1String({
        context: candidate.context.name,
        contextSchema: candidate.context.contract.jsonSchema,
        column: candidate.column,
        setting: candidate.setting,
      }) === policyIdentity,
  );
  if (!alreadyPresent) {
    bucket.push(strictPolicy);
    databaseModelAccessRegistry.set(database, bucket);
  }
}

export function validateTrustedContextValue<TValue>(context: ApplicationTrustedContext<TValue>, value: unknown): TValue {
  if (typeof context.schema === 'function') assertDeclaredTrustedContext(context);
  // Capture one admitted JSON identity before authoring parsers can mutate or
  // substitute a value; the portable validator runs on that separate snapshot.
  const admittedCanonical = canonicalTrustedContextJson(value);
  const admittedValue: unknown = JSON.parse(admittedCanonical);
  validatePortableTrustedContextValue(context, admittedValue);
  if (typeof context.schema === 'function') {
    const result = context.schema(admittedValue);
    if (Array.isArray(result) && isArkTypeErrors(result)) {
      throw new Error(`Trusted context ${context.name} failed runtime validation: ${String(Reflect.get(result, 'summary'))}`);
    }
    validatePortableTrustedContextValue(context, result);
    if (canonicalJsonV1String(result) !== admittedCanonical) {
      throw new Error(`Trusted context ${context.name} parser altered admitted trusted context identity.`);
    }
  }
  // typecast: successful portable runtime validation establishes TValue.
  return admittedValue as TValue;
}

/** @internal Capture JSON semantics without allowing a caller's `toJSON` to replace authority. */
export function canonicalTrustedContextJson(value: unknown): string {
  const canonical = canonicalJsonV1String(value);
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined || canonicalJsonV1String(JSON.parse(serialized)) !== canonical) {
      throw new TypeError('JSON serialization differs from admitted context.');
    }
  } catch {
    throw new TypeError('Trusted context serialization altered admitted trusted context identity.');
  }
  return canonical;
}

export function validatePortableTrustedContextValue(context: Pick<ApplicationTrustedContext<unknown>, 'name' | 'contract'>, value: unknown): void {
  const validator = declaredTrustedContextValidators.get(context) ?? normalizeSchema({
    kind: 'jsonSchema',
    ref: { kind: 'jsonSchema', exportName: `${context.name}.trusted-context` },
    schema: context.contract.jsonSchema,
  }, `${context.name}.trusted-context`);
  const result = validator.validate(
    // typecast: normalizeSchema owns input validation; its generic never input is an internal schema-runtime artifact.
    value as never,
  );
  if (!result.ok) {
    throw createApplicationSchemaValidationFailure(`Trusted context ${context.name} failed runtime validation: ${result.error.message}`, result.error);
  }
}
