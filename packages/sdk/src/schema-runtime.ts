// typecast-file-boundary: emitted JSON Schema is recursively validated before conversion to ArkType's runtime schema vocabulary.
import type {
  ArchimancyError,
  ArkTypeSchemaSource,
  CustomSchemaSource,
  Diagnostic,
  JsonObject,
  JsonSchemaSource,
  JsonValue,
  Result,
  RuntimeSchema,
  SchemaContract,
  SchemaContractDiscrepancy,
} from '@archimancy/core';
import type { Type } from 'arktype';
import { stableArkTypeSchemaReferences } from './arktype-schema-reference-identity.js';
import type { SchemaInput } from './interfaces.js';
import { JsonSchemaKeywordWork } from './json-schema-keyword-work.js';
import { type JsonValidationMeasurement, jsonSchemaKeywordBudget, jsonSchemaValidationBudget, jsonSchemaValidationWorkPolicy, measureJsonValidationInput } from './json-schema-validation-budget.js';

type RuntimeSchemaSource<T extends object, TScope extends object = {}> = (ArkTypeSchemaSource<T> | JsonSchemaSource<T> | CustomSchemaSource<T>) & { readonly arktype?: Type<T, TScope> };
type ArkTypeRuntimeSchemaSource<T extends object, TScope extends object = {}> = RuntimeSchemaSource<T, TScope> & { readonly kind: 'arktype'; readonly arktype: Type<T, TScope> };

/**
 * Emits the portable structural portion of an ArkType contract.
 *
 * Predicates, including `Type.narrow(...)`, remain authoritative at runtime
 * but cannot be represented by JSON Schema. Their already-constrained base is
 * safe to publish as the wire shape. Morphs and every other unsupported
 * construct continue to fail closed through ArkType's default policy.
 */
export function emitArkTypeStructuralJsonSchema<TValue, TScope extends object>(
  schema: Type<TValue, TScope>,
): JsonObject {
  try {
    // typecast: ArkType's emitted value is JSON-compatible and is subsequently
    // validated by the shared schema diagnostics boundary.
    return stableArkTypeSchemaReferences(schema.toJsonSchema({
      fallback: {
        predicate: (context) => context.base,
      },
    }) as JsonObject, arkTypeDefinitionNames(schema));
  } catch (error) {
    // ArkType 2.2.1 can reject a root object when one property is a recursive
    // reference and another is a nullable reference to the same scope member.
    // Recompose that object from its independently serializable properties so
    // the recursive `$ref`/`$defs` graph remains intact. Any shape outside this
    // narrow structural case continues to fail closed with the original error.
    const recovered = recoverSchemaNode(schema);
    if (recovered) return stableArkTypeSchemaReferences(recovered, arkTypeDefinitionNames(schema));
    throw error;
  }
}

function arkTypeDefinitionNames(schema: object): ReadonlySet<string> {
  const references: unknown = Reflect.get(schema, 'referencesById');
  return new Set(references && typeof references === 'object' ? Object.keys(references) : []);
}

function recoverSchemaNode<TValue, TScope extends object>(schema: Type<TValue, TScope>, seen = new Set<object>()): JsonObject | undefined {
  if (!schema || (typeof schema !== 'object' && typeof schema !== 'function') || seen.has(schema as object)) return undefined;
  seen.add(schema as object);
  const kind = Reflect.get(schema, 'kind');
  try {
    if (kind === 'union') return recoverUnionSchema(schema, seen);
    if ((Reflect.get(schema, 'json') as { proto?: string } | undefined)?.proto === 'Array') return recoverArraySchema(schema, seen);
    return recoverObjectSchema(schema, seen);
  } finally {
    seen.delete(schema as object);
  }
}

function recoverArraySchema<TValue, TScope extends object>(schema: Type<TValue, TScope>, seen: Set<object>): JsonObject | undefined {
  const children = Reflect.get(schema, 'children');
  const sequence = Array.isArray(children)
    ? children.find((child: unknown) => child && (typeof child === 'object' || typeof child === 'function') && Reflect.get(child, 'kind') === 'structure')
    : undefined;
  const sequenceChildren = sequence && (typeof sequence === 'object' || typeof sequence === 'function') ? Reflect.get(sequence, 'children') : undefined;
  const sequenceNode = Array.isArray(sequenceChildren)
    ? sequenceChildren.find((child: unknown) => child && (typeof child === 'object' || typeof child === 'function') && Reflect.get(child, 'kind') === 'sequence') ?? sequenceChildren[0]
    : undefined;
  if (!sequenceNode || (typeof sequenceNode !== 'object' && typeof sequenceNode !== 'function')) return undefined;
  const prefix = Reflect.get(sequenceNode, 'prefix');
  const variadic = Reflect.get(sequenceNode, 'variadic');
  const emitChild = (child: unknown): JsonObject | undefined => {
    if (!child || (typeof child !== 'object' && typeof child !== 'function') || typeof Reflect.get(child, 'toJsonSchema') !== 'function') return undefined;
    try {
      const emitted = (child as Type<unknown>).toJsonSchema({
        fallback: { predicate: (context) => context.base as JsonObject },
      }) as JsonObject;
      const { $schema: _schema, ...childSchema } = emitted;
      return childSchema;
    } catch {
      return recoverSchemaNode(child as Type<unknown>, seen);
    }
  };
  const prefixItems = Array.isArray(prefix) ? prefix.map(emitChild) : [];
  if (prefixItems.some((item): item is undefined => item === undefined)) return undefined;
  const json = Reflect.get(schema, 'json') as { exactLength?: number; minLength?: number } | undefined;
  const result: Record<string, unknown> = {
    type: 'array',
    ...(json?.exactLength !== undefined ? { minItems: json.exactLength } : json?.minLength !== undefined ? { minItems: json.minLength } : {}),
    ...(prefixItems.length > 0 ? { prefixItems } : {}),
  };
  if (variadic !== undefined) {
    const itemSchema = emitChild(variadic);
    if (itemSchema) result.items = itemSchema;
    else {
      const references = Reflect.get(variadic, 'referencesById');
      const candidates = references && typeof references === 'object' ? Object.values(references) : [];
      const recovered = candidates.find((candidate): candidate is Type<unknown> => {
        if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function')) return false;
        return emitChild(candidate) !== undefined;
      });
      const candidateSchema = recovered ? emitChild(recovered) : undefined;
      if (!candidateSchema) return undefined;
      result.items = candidateSchema;
    }
  } else if (prefixItems.length > 0) {
    result.items = false;
  } else {
    return undefined;
  }
  return result as JsonObject;
}

function recoverUnionSchema<TValue, TScope extends object>(schema: Type<TValue, TScope>, seen: Set<object>): JsonObject | undefined {
  if (Reflect.get(schema, 'kind') !== 'union') return undefined;
  const branches = Reflect.get(schema, 'branches');
  if (!Array.isArray(branches) || branches.length === 0) return undefined;

  const definitions: Record<string, JsonObject> = {};
  const recoveredBranches: JsonObject[] = [];
  for (const branch of branches) {
    if (!branch || typeof branch.toJsonSchema !== 'function') return undefined;
    let emitted: JsonObject;
    try {
      emitted = branch.toJsonSchema({
        fallback: { predicate: (context: { base: JsonObject }) => context.base },
      }) as JsonObject;
    } catch {
      const recovered = recoverSchemaNode(branch, seen);
      if (!recovered) return undefined;
      emitted = recovered;
    }
    const { $schema: _schema, $defs, ...branchSchema } = emitted;
    if (isJsonObject($defs)) {
      for (const [name, value] of Object.entries($defs)) {
        if (!isJsonObject(value)) return undefined;
        const existing = definitions[name];
        if (existing && JSON.stringify(existing) !== JSON.stringify(value)) return undefined;
        definitions[name] = value;
      }
    }
    recoveredBranches.push(branchSchema);
  }

  const anyOf = recoveredBranches.map((branch) => canonicalizeSchemaReferences(branch, definitions));
  return {
    anyOf,
    ...(Object.keys(definitions).length > 0 ? { $defs: definitions } : {}),
  } as JsonObject;
}

function recoverObjectSchema<TValue, TScope extends object>(schema: Type<TValue, TScope>, seen: Set<object>): JsonObject | undefined {
  const structure = Reflect.get(schema, 'structure');
  if (!structure) return undefined;
  const props = Reflect.get(structure, 'props');
  if (!Array.isArray(props) || props.length === 0) return undefined;

  const properties: Record<string, JsonObject> = {};
  const required: string[] = [];
  const definitions: Record<string, JsonObject> = {};
  const emittedProperties: Array<{ readonly key: string; readonly schema: JsonObject }> = [];
  for (const prop of props) {
    if (typeof prop?.key !== 'string' || !prop.value || typeof prop.value.toJsonSchema !== 'function') return undefined;
    let emitted: JsonObject;
    try {
      emitted = prop.value.toJsonSchema({
        fallback: { predicate: (context: { base: JsonObject }) => context.base },
      }) as JsonObject;
    } catch {
      const recovered = recoverSchemaNode(prop.value, seen);
      if (!recovered) return undefined;
      emitted = recovered;
    }
    const { $schema: _schema, $defs, ...propertySchema } = emitted;
    emittedProperties.push({ key: prop.key, schema: propertySchema });
    if (prop.optional !== true) required.push(prop.key);
    if (isJsonObject($defs)) {
      for (const [name, value] of Object.entries($defs)) {
        if (!isJsonObject(value)) return undefined;
        const existing = definitions[name];
        if (existing && JSON.stringify(existing) !== JSON.stringify(value)) return undefined;
        definitions[name] = value;
      }
    }
  }

  for (const { key, schema: propertySchema } of emittedProperties) {
    properties[key] = canonicalizeSchemaReferences(propertySchema, definitions);
  }

  const result: Record<string, unknown> = {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
  if (Reflect.get(structure, 'undeclared') === 'reject') result.additionalProperties = false;
  if (Object.keys(definitions).length > 0) result.$defs = definitions;
  return result as JsonObject;
}

const conditionalSchemaKeywords = ['if', 'then', 'else'];
const singleChildSchemaKeywords = ['not', ...conditionalSchemaKeywords];

function canonicalizeSchemaReferences(
  schema: JsonObject,
  definitions: Readonly<Record<string, JsonObject>>,
): JsonObject {
  const canonicalName = Object.entries(definitions).find(([, definition]) =>
    JSON.stringify(definition) === JSON.stringify(schema),
  )?.[0];
  if (canonicalName) return { $ref: `#/$defs/${canonicalName}` };

  const result: Record<string, unknown> = { ...schema };
  for (const keyword of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(result[keyword])) {
      result[keyword] = result[keyword].map((branch) =>
        isJsonObject(branch) ? canonicalizeSchemaReferences(branch, definitions) : branch,
      );
    }
  }
  if (isJsonObject(result.properties)) {
    result.properties = Object.fromEntries(Object.entries(result.properties).map(([key, value]) => [
      key,
      isJsonObject(value) ? canonicalizeSchemaReferences(value, definitions) : value,
    ]));
  }
  for (const keyword of ['items', 'additionalProperties', ...singleChildSchemaKeywords]) {
    const child = result[keyword];
    if (isJsonObject(child)) {
      result[keyword] = canonicalizeSchemaReferences(child, definitions);
    }
  }
  if (Array.isArray(result.prefixItems)) {
    result.prefixItems = result.prefixItems.map((child) => isJsonObject(child) ? canonicalizeSchemaReferences(child, definitions) : child);
  }
  return result as JsonObject;
}

/** @internal Semantic compatibility of the structural validator and throwing callable adapters; never operation authority. */
export const jsonSchemaCallableValidationProtocol = "archimancy.jsonSchemaCallable/v4+sha256:f849295c4ffa9dc8e33a7fdb8f59ff508ead0e1b7ae052773fa39ec2e8a8de7f" as const; // typecast: Maintainer-generated source-fingerprint protocol literal.

export function normalizeSchema<T extends object>(input: SchemaInput<T>, name: string): RuntimeSchema<T> {
  if (isRuntimeSchema(input)) {
    return input;
  }
  if (isSchemaSource<T>(input)) {
    return toRuntimeSchema(input);
  }
  return toRuntimeSchema({ kind: 'arktype', ref: { kind: 'arktype', exportName: name }, arktype: input });
}

export function toRuntimeSchema<T extends object, TScope extends object = {}>(source: RuntimeSchemaSource<T, TScope>): RuntimeSchema<T> {
  // Compile and normalize schemas lazily on first use so worker boot does not
  // traverse, clone, or emit JSON Schema contracts for unused handlers/models.
  let cachedNormalizedSource: RuntimeSchemaSource<T, TScope> | undefined;
  const getNormalizedSource = (): RuntimeSchemaSource<T, TScope> => {
    if (cachedNormalizedSource === undefined) {
      // Compiler-discovered ArkType schemas arrive as structural JSON Schema. Run
      // that representation through the same nullable/literal normalization as a
      // live ArkType schema so generated gateways do not reject their own schema.
      cachedNormalizedSource = source.kind === 'jsonSchema'
        ? { ...source, schema: toDraft7Subset(source.schema) }
        : source;
    }
    return cachedNormalizedSource;
  };
  let cachedContract: SchemaContract<T> | undefined;
  const getContract = (): SchemaContract<T> => {
    if (cachedContract === undefined) {
      const normalized = getNormalizedSource();
      const cachedEmitted = normalized.kind === 'arktype' && hasArkType(normalized)
        ? getArktypeSchema(normalized)
        : undefined;
      cachedContract = schemaContract(normalized, cachedEmitted);
    }
    return cachedContract;
  };
  let cachedArktypeSchema: Result<JsonObject> | undefined;
  let cachedArktypeDiagnostics: readonly Diagnostic[] | undefined;
  const getArktypeSchema = (normalizedSource: ArkTypeRuntimeSchemaSource<T, TScope>): Result<JsonObject> => {
    if (cachedArktypeSchema === undefined) {
      cachedArktypeSchema = arktypeJsonSchema(normalizedSource);
    }
    return cachedArktypeSchema;
  };
  let cachedJsonValidationPrep:
    | { readonly ok: false; readonly failure: Result<never> }
    | { readonly ok: true; readonly schemaSize: { readonly nodes: number; readonly bytes: number } }
    | undefined;
  const getJsonValidationPrep = (jsonSchema: JsonObject) => {
    if (cachedJsonValidationPrep === undefined) {
      const schemaSize = measureJsonValidationInput(jsonSchema);
      if (!schemaSize.ok) {
        cachedJsonValidationPrep = { ok: false, failure: jsonMeasurementRefusal(schemaSize, 'schema-sizing') };
      } else {
        const diagnostics = unsupportedJsonSchemaDiagnostics(jsonSchema, '$');
        if (diagnostics.length > 0) {
          cachedJsonValidationPrep = {
            ok: false,
            failure: err('SCHEMA_UNSUPPORTED', diagnostics[0]?.message ?? 'JSON Schema uses unsupported validation keywords.'),
          };
        } else {
          cachedJsonValidationPrep = { ok: true, schemaSize };
        }
      }
    }
    return cachedJsonValidationPrep;
  };
  return {
    get source() {
      return getNormalizedSource();
    },
    get contract() {
      return getContract();
    },
    validate(value) {
      const normalizedSource = getNormalizedSource();
      if (normalizedSource.kind === 'arktype') {
        if (!hasArkType(normalizedSource)) {
          return unsupportedSchemaResult(normalizedSource, 'runtime validation');
        }
        const schema = getArktypeSchema(normalizedSource);
        if (!schema.ok) {
          return schema;
        }
        if (cachedArktypeDiagnostics === undefined) {
          cachedArktypeDiagnostics = unsupportedJsonSchemaDiagnostics(schema.value, '$');
        }
        if (cachedArktypeDiagnostics.length > 0) {
          return err('SCHEMA_UNSUPPORTED', cachedArktypeDiagnostics[0]?.message ?? 'ArkType schema emits unsupported JSON Schema keywords.');
        }
        if (typeof normalizedSource.arktype !== 'function') {
          return unsupportedSchemaResult(normalizedSource, 'runtime validation');
        }
        const result = normalizedSource.arktype(value);
        if (isArkTypeErrors(result)) {
          return err('SCHEMA_INVALID', String(result));
        }
        // typecast: ArkType has accepted the value, establishing the runtime T contract for supported structural schemas.
        return ok(result as T);
      }
      if (normalizedSource.kind === 'jsonSchema') {
        const prep = getJsonValidationPrep(normalizedSource.schema);
        if (!prep.ok) return prep.failure;
        const { schemaSize } = prep;
        const valueSize = measureJsonValidationInput(value);
        if (!valueSize.ok) return jsonMeasurementRefusal(valueSize, 'value-sizing');
        const maximumCalls = jsonSchemaValidationBudget(valueSize.nodes, schemaSize.nodes);
        const keywordWork = new JsonSchemaKeywordWork(jsonSchemaKeywordBudget(valueSize.nodes, schemaSize.nodes, valueSize.bytes, schemaSize.bytes));
        const state: JsonSchemaValidationState = { calls: 0, depth: 0, maximumCalls, keywordWork };
        const errors = validateJsonValue(value, normalizedSource.schema, '$', normalizedSource.schema, state);
        if (state.exhaustedAt !== undefined) {
          return err('SCHEMA_VALIDATION_BUDGET_EXHAUSTED', `${state.exhaustedAt} exceeds the bounded JSON Schema validation budget; evaluations=${state.calls} maximum=${maximumCalls} valueNodes=${valueSize.nodes} valueBytes=${valueSize.bytes} keywordWork=${keywordWork.units} maximumKeywordWork=${keywordWork.maximumUnits}.`,
            { schemaValidation: { phase: 'validation', reason: state.exhaustionReason ?? 'evaluations', evaluations: state.calls, maximumEvaluations: maximumCalls,
              maximumEvaluationDepth: jsonSchemaValidationWorkPolicy.maximumEvaluationDepth,
              keywordWork: keywordWork.units, maximumKeywordWork: keywordWork.maximumUnits,
              valueNodes: valueSize.nodes, valueBytes: valueSize.bytes, schemaNodes: schemaSize.nodes, measurementComplete: true } });
        }
        if (errors.length > 0) {
          return err('SCHEMA_INVALID', errors[0] ?? 'Value does not match JSON Schema.');
        }
        // typecast: JSON Schema validation establishes the public T contract for the supported schema subset.
        return ok(value as T);
      }

      return unsupportedSchemaResult(normalizedSource, 'runtime validation');
    },
    emitOpenApiSchema() {
      const normalizedSource = getNormalizedSource();
      if (normalizedSource.kind === 'arktype') {
        if (!hasArkType(normalizedSource)) {
          return unsupportedSchemaResult(normalizedSource, 'Kubernetes OpenAPI emission');
        }
        const schema = getArktypeSchema(normalizedSource);
        return schema.ok
          ? ok({ kind: 'kubernetesOpenApi', source: source.ref, schema: cloneJson(schema.value), diagnostics: kubernetesOpenApiDiagnostics(schema.value) })
          : schema;
      }
      if (normalizedSource.kind === 'jsonSchema') {
        return ok({ kind: 'kubernetesOpenApi', source: normalizedSource.ref, schema: cloneJson(normalizedSource.schema), diagnostics: kubernetesOpenApiDiagnostics(normalizedSource.schema) });
      }
      return unsupportedSchemaResult(normalizedSource, 'Kubernetes OpenAPI emission');
    },
    emitJsonSchema() {
      const normalizedSource = getNormalizedSource();
      if (normalizedSource.kind === 'arktype') {
        if (!hasArkType(normalizedSource)) {
          return unsupportedSchemaResult(normalizedSource, 'JSON Schema emission');
        }
        const schema = getArktypeSchema(normalizedSource);
        return schema.ok
          ? ok({ kind: 'jsonSchema', source: source.ref, schema: cloneJson(schema.value), diagnostics: unsupportedJsonSchemaDiagnostics(schema.value, '$') })
          : schema;
      }
      if (normalizedSource.kind === 'jsonSchema') {
        return ok({ kind: 'jsonSchema', source: normalizedSource.ref, schema: cloneJson(normalizedSource.schema), diagnostics: unsupportedJsonSchemaDiagnostics(normalizedSource.schema, '$') });
      }
      return unsupportedSchemaResult(normalizedSource, 'JSON Schema emission');
    },
  };
}

function schemaContract<T extends object, TScope extends object>(
  source: RuntimeSchemaSource<T, TScope>,
  precomputedArktypeSchema?: Result<JsonObject>,
): SchemaContract<T> {
  const emittedSchema = source.kind === 'jsonSchema'
    ? ok(source.schema)
    : source.kind === 'arktype' && hasArkType(source)
      ? (precomputedArktypeSchema ?? arktypeJsonSchema(source))
      : undefined;
  const kubernetesOnly: Diagnostic[] = [];
  const diagnostics = emittedSchema
    ? emittedSchema.ok ? unsupportedJsonSchemaDiagnostics(emittedSchema.value, '$', kubernetesOnly) : [schemaDiagnostic(emittedSchema.error.message)]
    : [schemaDiagnostic(`${source.kind} schemas require an explicit structural schema adapter before runtime validation or CRD emission.`)];
  const checked = source.kind === 'jsonSchema' || source.kind === 'arktype';
  const aligned = checked && diagnostics.length === 0;
  const kubernetes = kubernetesOnly.length ? [...diagnostics, ...kubernetesOnly] : diagnostics;
  const runtimeOpenApiAligned = aligned && kubernetesOnly.length === 0;

  return {
    source: source.ref,
    typeScript: {
      representation: source.inferredType === undefined ? 'declared' : 'inferred',
      ...(source.inferredType === undefined ? {} : { inferredType: source.inferredType }),
    },
    runtimeValidation: {
      mode: source.kind === 'jsonSchema' || source.kind === 'arktype' ? 'structuralSubset' : source.kind === 'custom' ? 'externalCustom' : 'objectOnly',
      validatesUnknownFields: emittedSchema?.ok === true && emittedSchema.value.additionalProperties === false,
      diagnostics,
    },
    kubernetesOpenApi: {
      mode: source.kind === 'jsonSchema' || source.kind === 'arktype' ? 'structuralSubset' : source.kind === 'custom' ? 'externalCustom' : 'broadObjectFallback',
      structural: { checked, valid: runtimeOpenApiAligned, diagnostics: kubernetes },
      diagnostics: kubernetes,
    },
    jsonSchema: {
      mode: source.kind === 'jsonSchema' || source.kind === 'arktype' ? 'structuralSubset' : source.kind === 'custom' ? 'externalCustom' : 'broadObjectFallback',
      structural: { checked, valid: aligned, diagnostics },
      diagnostics,
    },
    equivalence: {
      typeScriptRuntimeAligned: aligned,
      runtimeOpenApiAligned,
      openApiJsonSchemaAligned: checked && kubernetesOnly.length === 0,
      discrepancies: [
        ...diagnostics.map(({ severity, code, message }): SchemaContractDiscrepancy => ({
          layer: source.kind === 'jsonSchema' ? 'kubernetesOpenApi' : 'runtimeValidation',
          severity, code, message,
        })),
        ...kubernetesOnly.map(({ severity, code, message }): SchemaContractDiscrepancy => ({
          layer: 'kubernetesOpenApi', severity, code, message,
        })),
      ],
    },
  };
}

function hasArkType<T extends object, TScope extends object>(source: RuntimeSchemaSource<T, TScope> & { readonly kind: 'arktype' }): source is ArkTypeRuntimeSchemaSource<T, TScope> {
  return typeof source.arktype === 'function' || Boolean(source.arktype && typeof source.arktype === 'object');
}

function arktypeJsonSchema<T extends object, TScope extends object>(source: ArkTypeRuntimeSchemaSource<T, TScope>): Result<JsonObject> {
  const emitter = Reflect.get(source.arktype, 'toJsonSchema');
  if (typeof emitter !== 'function') {
    return unsupportedSchemaResult(source, 'JSON Schema emission');
  }
  const emitted = emitArkTypeStructuralJsonSchema(source.arktype);
  if (!isJsonObject(emitted)) {
    return err('SCHEMA_UNSUPPORTED', `ArkType schema ${schemaRefName(source.ref)} did not emit a JSON object schema.`);
  }
  return ok(toDraft7Subset(emitted));
}

function toDraft7Subset(schema: JsonObject): JsonObject {
  const normalized: Record<string, unknown> = { ...schema };
  delete normalized.$schema;

  const nullableSchema = nullableAnyOfSchema(normalized.anyOf);
  // A sibling enum constrains the whole union. Turning its null branch into
  // OpenAPI nullable would incorrectly bypass that enum during validation.
  if (nullableSchema && normalized.enum === undefined) {
    const { anyOf: _anyOf, ...metadata } = normalized;
    return toDraft7Subset({ ...nullableSchema, ...metadata, nullable: true });
  }

  if ('const' in normalized) {
    const constValue = normalized.const;
    if (isScalarJsonValue(constValue)) {
      delete normalized.const;
      normalized.enum = [constValue];
    }
  }

  if (isJsonObject(normalized.properties)) {
    normalized.properties = Object.fromEntries(Object.entries(normalized.properties).map(([key, value]) => [key, isJsonObject(value) ? toDraft7Subset(value) : value]));
  }
  for (const keyword of ['$defs', 'definitions'] as const) {
    if (isJsonObject(normalized[keyword])) {
      normalized[keyword] = Object.fromEntries(
        Object.entries(normalized[keyword]).map(([key, value]) => [
          key,
          isJsonObject(value) ? toDraft7Subset(value) : value,
        ]),
      );
    }
  }
  if (isJsonObject(normalized.items)) {
    normalized.items = toDraft7Subset(normalized.items);
  }
  if (Array.isArray(normalized.prefixItems)) {
    normalized.prefixItems = normalized.prefixItems.map((child) => isJsonObject(child) ? toDraft7Subset(child) : child);
  }
  if (isJsonObject(normalized.additionalProperties)) {
    normalized.additionalProperties = toDraft7Subset(normalized.additionalProperties);
  }
  for (const keyword of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(normalized[keyword])) {
      normalized[keyword] = normalized[keyword].map((branch) =>
        isJsonObject(branch) ? toDraft7Subset(branch) : branch
      );
    }
  }
  for (const keyword of singleChildSchemaKeywords) {
    const child = normalized[keyword];
    if (isJsonObject(child)) normalized[keyword] = toDraft7Subset(child);
  }
  if (normalized.type === undefined) {
    const enumType = scalarEnumType(normalized.enum);
    if (enumType) {
      normalized.type = enumType;
    }
  }
  // typecast: normalization preserves the JSON object shape while removing/rewriting only schema metadata fields.
  return normalized as JsonObject;
}

function nullableAnyOfSchema(value: unknown): JsonObject | undefined {
  if (!Array.isArray(value) || value.length !== 2) {
    return undefined;
  }
  const [left, right] = value;
  if (isNullSchema(left) && isJsonObject(right)) {
    return right;
  }
  if (isNullSchema(right) && isJsonObject(left)) {
    return left;
  }
  return undefined;
}

function isNullSchema(value: unknown): boolean {
  return isJsonObject(value) && value.type === 'null';
}

function scalarEnumType(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const nonNullValues = value.filter((item) => item !== null);
  if (nonNullValues.length === 0) {
    return undefined;
  }
  if (nonNullValues.every((item) => typeof item === 'string')) {
    return 'string';
  }
  if (nonNullValues.every((item) => typeof item === 'boolean')) {
    return 'boolean';
  }
  if (nonNullValues.every((item) => typeof item === 'number')) {
    return nonNullValues.every((item) => Number.isInteger(item)) ? 'integer' : 'number';
  }
  return undefined;
}

function isScalarJsonValue(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** @internal Shared ArkType result classification; not a domain-field sentinel. */
export function isArkTypeErrors(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, ' arkKind') === 'errors');
}

function unsupportedSchemaResult(source: { readonly kind: RuntimeSchemaSource<object>['kind']; readonly ref: RuntimeSchemaSource<object>['ref'] }, boundary: string): Result<never> {
  return err(
    'SCHEMA_UNSUPPORTED',
    `${source.kind} schema ${schemaRefName(source.ref)} cannot be used for ${boundary} until it has an explicit structural schema adapter.`
  );
}

function schemaRefName(ref: RuntimeSchemaSource<object>['ref']): string {
  return ref.exportName ?? ref.moduleSpecifier ?? ref.kind;
}

function jsonMeasurementRefusal(size: Extract<JsonValidationMeasurement, { ok: false }>,
  phase: 'schema-sizing' | 'value-sizing'): Result<never> {
  return err(size.budget ? 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED' : phase === 'schema-sizing' ? 'SCHEMA_UNSUPPORTED' : 'SCHEMA_INVALID',
    `${size.path} ${size.budget ? 'exceeds the bounded JSON Schema measurement budget.' : size.reason}`,
    { schemaValidation: { phase, reason: size.budget ? size.reason : 'invalid-json', nodesObserved: size.nodesObserved, bytesObserved: size.bytesObserved,
      measurementWork: size.work, maximumMeasurementWork: jsonSchemaValidationWorkPolicy.maximumMeasurementWork,
      maximumDataDepth: jsonSchemaValidationWorkPolicy.maximumDataDepth, measurementComplete: false } });
}

interface JsonSchemaValidationState {
  calls: number;
  depth: number;
  readonly maximumCalls: number;
  exhaustedAt?: string;
  readonly keywordWork: JsonSchemaKeywordWork;
  exhaustionReason?: 'evaluations' | 'evaluation-depth' | 'keyword-work';
}

function validateJsonValue(
  value: JsonValue,
  schema: JsonObject,
  path: string,
  root: JsonObject,
  state: JsonSchemaValidationState,
  ancestors: ReadonlySet<object> = new Set<object>(),
  referenceTrail: ReadonlySet<string> = new Set<string>(),
): readonly string[] {
  if (state.exhaustedAt !== undefined) return [`${state.exhaustedAt} exceeds the bounded JSON Schema validation budget.`];
  state.calls += 1;
  if (state.calls > state.maximumCalls || state.depth >= jsonSchemaValidationWorkPolicy.maximumEvaluationDepth) {
    state.exhaustedAt ??= path;
    state.exhaustionReason = state.calls > state.maximumCalls ? 'evaluations' : 'evaluation-depth';
    return [`${path} exceeds the bounded JSON Schema validation budget.`];
  }
  state.depth++;
  try {
    const errors = validateJsonValueWithinBudget(value, schema, path, root, state, ancestors, referenceTrail);
    if (state.keywordWork.exhausted) {
      state.exhaustedAt ??= path;
      state.exhaustionReason ??= 'keyword-work';
    }
    return errors;
  }
  finally { state.depth--; }
}

function validateJsonValueWithinBudget(value: JsonValue, schema: JsonObject, path: string, root: JsonObject,
  state: JsonSchemaValidationState, ancestors: ReadonlySet<object>, referenceTrail: ReadonlySet<string>): readonly string[] {
  if (value === undefined) return [`${path} must not be undefined.`];
  if (typeof value === 'number' && !Number.isFinite(value)) return [`${path} must be a finite JSON number.`];
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
    return [`${path} must be a JSON value.`];
  }
  if (value && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
      return [`${path} must be a plain JSON object.`];
    }
    if (Object.getOwnPropertySymbols(value).length > 0) return [`${path} must not contain symbol keys.`];
    if (ancestors.has(value)) return [`${path} must not contain a cyclic JSON value.`];
  }

  // OpenAPI-compatible nullable is a sibling constraint. Preserve it before
  // following a local reference so `{ $ref, nullable: true }` accepts null.
  if (value === null && schema.nullable === true) return [];
  const reference = readString(schema, '$ref');
  if (reference) {
    if (referenceTrail.has(reference)) {
      return [`${path} contains a circular JSON Schema reference without descending through data: ${reference}.`];
    }
    const resolved = resolveLocalJsonSchemaReference(root, reference);
    if (!resolved) return [`${path} references unresolved local JSON Schema ${reference}.`];
    const nextTrail = new Set(referenceTrail);
    nextTrail.add(reference);
    const resolvedErrors = validateJsonValue(value, resolved, path, root, state, ancestors, nextTrail);
    if (resolvedErrors.length > 0) return resolvedErrors;
    const { $ref: _reference, ...siblings } = schema;
    return Object.keys(siblings).length === 0
      ? []
      : validateJsonValue(value, siblings, path, root, state, ancestors, referenceTrail);
  }

  // An explicit type mismatch cannot satisfy this branch. Prune it before
  // descending through composition; do not spend recursive work on impossible
  // branches of a structural JSON union.
  const type = readString(schema, 'type');
  if (type && !matchesJsonSchemaType(value, type)) return [`${path} must be ${type}.`];
  const branchMatches = (branch: JsonObject) => {
    const branchType = readString(branch, 'type');
    if (branch.nullable !== true && branchType && !matchesJsonSchemaType(value, branchType)) return false;
    return validateJsonValue(value, branch, path, root, state, ancestors, referenceTrail).length === 0;
  };
  const anyOf = readSchemaArray(schema, 'anyOf');
  if (anyOf && !anyOf.some(branchMatches)) return [`${path} must match at least one anyOf branch.`];

  const oneOf = readSchemaArray(schema, 'oneOf');
  if (oneOf) {
    let matches = 0;
    for (const branch of oneOf) {
      if (branchMatches(branch)) matches += 1;
      // Two matches already disprove exact-one semantics.
      if (matches > 1 || state.exhaustedAt !== undefined) break;
    }
    if (matches !== 1) return [`${path} must match exactly one oneOf branch; matched ${matches > 1 ? 'at least 2' : matches}.`];
  }

  const allOf = readSchemaArray(schema, 'allOf');
  if (allOf) {
    for (const branch of allOf) {
      const errors = validateJsonValue(value, branch, path, root, state, ancestors, referenceTrail);
      if (errors.length > 0) return errors;
    }
  }

  const condition = readSchema(schema, 'if');
  const thenSchema = readSchema(schema, 'then');
  const elseSchema = readSchema(schema, 'else');
  if (condition && (thenSchema || elseSchema)) {
    const matches = branchMatches(condition);
    // Failure to finish the condition is not evidence for the else branch.
    if (state.exhaustedAt !== undefined) return [];
    const selected = matches ? thenSchema : elseSchema;
    if (selected) {
      const errors = validateJsonValue(value, selected, path, root, state, ancestors, referenceTrail);
      if (errors.length > 0) return errors;
    }
  }

  const excluded = readSchema(schema, 'not');
  if (excluded && validateJsonValue(value, excluded, path, root, state, ancestors, referenceTrail).length === 0) {
    return [`${path} must not match the excluded schema.`];
  }

  const enumValues = readArray(schema, 'enum');
  if (enumValues) {
    const matched = state.keywordWork.matchEnum(enumValues, value);
    if (matched === undefined) return [];
    if (!matched) return [`${path} must match an enumerated value.`];
  }
  // Annotation-only schemas (including $defs beside a resolved $ref) impose
  // no null prohibition. Type, enum and composition constraints above still do.
  if (value === null) return [];

  const pattern = readString(schema, 'pattern');
  if (pattern && typeof value === 'string') {
    const matches = state.keywordWork.pattern(pattern, value);
    if (matches === undefined) return [];
    if (!matches) return [`${path} must match pattern.`];
  }

  const format = readString(schema, 'format');
  if (format) {
    if (typeof value === 'string' && !state.keywordWork.charge(1 + value.length)) return [];
    const formatError = validateJsonSchemaFormat(value, format, path);
    if (formatError) return [formatError];
  }

  if (typeof value === 'number') {
    const minimum = readNumber(schema, 'minimum');
    if (minimum !== undefined && value < minimum) return [`${path} must be greater than or equal to ${minimum}.`];
    const maximum = readNumber(schema, 'maximum');
    if (maximum !== undefined && value > maximum) return [`${path} must be less than or equal to ${maximum}.`];
    const exclusiveMinimum = readNumber(schema, 'exclusiveMinimum');
    if (exclusiveMinimum !== undefined && value <= exclusiveMinimum) return [`${path} must be greater than ${exclusiveMinimum}.`];
    const exclusiveMaximum = readNumber(schema, 'exclusiveMaximum');
    if (exclusiveMaximum !== undefined && value >= exclusiveMaximum) return [`${path} must be less than ${exclusiveMaximum}.`];
    const multipleOf = readNumber(schema, 'multipleOf');
    if (multipleOf !== undefined && multipleOf > 0 && !isJsonSchemaMultiple(value, multipleOf)) return [`${path} must be a multiple of ${multipleOf}.`];
  }

  if (typeof value === 'string') {
    const minLength = readNonNegativeInteger(schema, 'minLength');
    const maxLength = readNonNegativeInteger(schema, 'maxLength');
    const length = minLength !== undefined || maxLength !== undefined ? state.keywordWork.length(value) : 0;
    if (length === undefined) return [];
    if (minLength !== undefined && length < minLength) return [`${path} must contain at least ${minLength} characters.`];
    if (maxLength !== undefined && length > maxLength) return [`${path} must contain at most ${maxLength} characters.`];
  }

  if (isJsonObject(value) && (type === 'object' || schema.properties !== undefined
    || schema.required !== undefined || schema.additionalProperties !== undefined)) {
    const required = readStringArray(schema, 'required') ?? [];
    for (const key of required) {
      if (!Object.hasOwn(value, key)) {
        return [`${path}.${key} is required.`];
      }
    }

    const properties = readSchemaMap(schema, 'properties');
    const descendantAncestors = new Set(ancestors);
    descendantAncestors.add(value);
    if (properties) {
      for (const [key, propertySchema] of Object.entries(properties)) {
        if (Object.hasOwn(value, key)) {
          const errors = validateJsonValue(
            value[key] as JsonValue,
            propertySchema,
            `${path}.${key}`,
            root,
            state,
            descendantAncestors,
            new Set<string>(),
          );
          if (errors.length > 0) {
            return errors;
          }
        }
      }
    }

    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(properties ?? {}));
      const extra = Object.keys(value).find((key) => !allowed.has(key));
      if (extra !== undefined) {
        return [`${path}.${extra} is not allowed by additionalProperties: false.`];
      }
    }

    const additionalPropertiesSchema = readSchema(schema, 'additionalProperties');
    if (additionalPropertiesSchema) {
      const allowed = new Set(Object.keys(properties ?? {}));
      for (const [key, propertyValue] of Object.entries(value)) {
        if (!allowed.has(key)) {
          const errors = validateJsonValue(
            propertyValue as JsonValue,
            additionalPropertiesSchema,
            `${path}.${key}`,
            root,
            state,
            descendantAncestors,
            new Set<string>(),
          );
          if (errors.length > 0) {
            return errors;
          }
        }
      }
    }
  }

  if (Array.isArray(value)) {
    const minItems = readNonNegativeInteger(schema, 'minItems');
    if (minItems !== undefined && value.length < minItems) return [`${path} must contain at least ${minItems} items.`];
    const maxItems = readNonNegativeInteger(schema, 'maxItems');
    if (maxItems !== undefined && value.length > maxItems) return [`${path} must contain at most ${maxItems} items.`];
    if (schema.uniqueItems === true) {
      const unique = state.keywordWork.unique(value);
      if (unique === undefined) return [];
      if (!unique) return [`${path} must contain unique items.`];
    }

    // JSON Schema 2020-12 tuples: prefixItems[i] checks item i, and items checks the rest (false: no more items).
    const prefixSchemas = readSchemaList(schema, 'prefixItems') ?? [];
    if (prefixSchemas.length > 0) {
      const descendantAncestors = new Set(ancestors);
      descendantAncestors.add(value);
      for (const [index, prefixSchema] of prefixSchemas.entries()) {
        if (index >= value.length) break;
        const errors = validateJsonValue(value[index], prefixSchema, `${path}[${index}]`, root, state, descendantAncestors, new Set<string>());
        if (errors.length > 0) return errors;
      }
      if (schema.items === false && value.length > prefixSchemas.length) return [`${path} must contain at most ${prefixSchemas.length} items.`];
    }
    const itemSchema = readSchema(schema, 'items');
    if (itemSchema) {
      const descendantAncestors = new Set(ancestors);
      descendantAncestors.add(value);
      for (const [index, item] of value.entries()) {
        if (index < prefixSchemas.length) continue;
        const errors = validateJsonValue(
          item,
          itemSchema,
          `${path}[${index}]`,
          root,
          state,
          descendantAncestors,
          new Set<string>(),
        );
        if (errors.length > 0) {
          return errors;
        }
      }
    }
  }

  return [];
}

function kubernetesOpenApiDiagnostics(schema: JsonObject): Diagnostic[] {
  const kubernetesOnly: Diagnostic[] = [];
  const diagnostics = unsupportedJsonSchemaDiagnostics(schema, '$', kubernetesOnly);
  return [...diagnostics, ...kubernetesOnly];
}

function unsupportedJsonSchemaDiagnostics(
  schema: JsonObject,
  path: string,
  kubernetesOnly?: Diagnostic[],
  root: JsonObject = schema,
  visitedReferences: Set<string> = new Set<string>(),
) {
  const diagnostics: Diagnostic[] = [];
  const supportedKeywords = new Set(['type', 'required', 'properties', 'items', 'enum', 'nullable', 'additionalProperties', 'description', 'title', 'default', 'examples', 'deprecated', '$schema', '$ref', '$defs', 'definitions', 'pattern', 'format', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems', 'prefixItems', 'oneOf', 'anyOf', 'allOf', 'not', 'xKubernetesValidations']);
  for (const keyword of conditionalSchemaKeywords) supportedKeywords.add(keyword);
  if ('$id' in schema) {
    const identifier = schema.$id;
    let absolute = false;
    if (typeof identifier === 'string' && identifier.length > 0
      && !/\s/.test(identifier) && !identifier.includes('#')) {
      try { new URL(identifier); absolute = true; } catch { /* No retrieval URI is available for relative identifiers. */ }
    }
    if (schema !== root || !absolute) {
      diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED',
        message: `${path}.$id requires an absolute fragment-free root schema identifier; embedded schema resources are unsupported.` });
    }
  }
  for (const key of Object.keys(schema)) {
    if (key !== '$id' && !supportedKeywords.has(key)) {
      diagnostics.push(schemaDiagnostic(`${path} uses unsupported JSON Schema keyword ${key}.`));
    }
    if (kubernetesOnly && (conditionalSchemaKeywords.includes(key) || key === 'prefixItems')) {
      kubernetesOnly.push(schemaDiagnostic(`${path} uses unsupported JSON Schema keyword ${key}.`));
    }
  }

  if ('$ref' in schema) {
    const reference = readString(schema, '$ref');
    const resolved = reference ? resolveLocalJsonSchemaReference(root, reference) : undefined;
    if (!reference?.startsWith('#/') || !resolved) {
      diagnostics.push({
        severity: 'warning',
        code: 'SCHEMA_UNSUPPORTED',
        message: `${path}.$ref must resolve to a local JSON Schema object.`,
      });
    } else if (!visitedReferences.has(reference)) {
      visitedReferences.add(reference);
      diagnostics.push(...unsupportedJsonSchemaDiagnostics(
        resolved,
        `${path}.$ref(${reference})`,
        kubernetesOnly,
        root,
        visitedReferences,
      ));
    }
  }

  for (const keyword of ['$defs', 'definitions'] as const) {
    if (keyword in schema && readSchemaMap(schema, keyword) === undefined) {
      diagnostics.push({
        severity: 'warning',
        code: 'SCHEMA_UNSUPPORTED',
        message: `${path}.${keyword} must be an object whose values are schemas.`,
      });
    }
  }

  for (const keyword of ['oneOf', 'anyOf', 'allOf'] as const) {
    if (keyword in schema && readSchemaArray(schema, keyword) === undefined) {
      diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.${keyword} must be a non-empty array of schema objects.` });
    }
  }
  for (const keyword of singleChildSchemaKeywords) {
    if (keyword in schema && readSchema(schema, keyword) === undefined) {
      diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.${keyword} must be a schema object.` });
    }
  }

  const type = schema.type;
  if (type !== undefined && (typeof type !== 'string' || !isSupportedJsonSchemaType(type))) {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.type must be one of object, array, string, number, integer, or boolean.` });
  }

  if ('required' in schema && readStringArray(schema, 'required') === undefined) {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.required must be an array of strings.` });
  }

  if ('properties' in schema && readSchemaMap(schema, 'properties') === undefined) {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.properties must be an object whose values are schemas.` });
  }

  if ('items' in schema && readSchema(schema, 'items') === undefined && !(schema.items === false && 'prefixItems' in schema)) {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.items must be a schema object, or false after prefixItems.` });
  }
  if ('prefixItems' in schema && readSchemaList(schema, 'prefixItems') === undefined) {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.prefixItems must be an array of schema objects.` });
  }

  if ('additionalProperties' in schema && typeof schema.additionalProperties !== 'boolean' && !isJsonObject(schema.additionalProperties)) {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.additionalProperties must be boolean or a schema object.` });
  }

  if ('enum' in schema && readArray(schema, 'enum') === undefined) {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.enum must be an array.` });
  }

  if ('nullable' in schema && typeof schema.nullable !== 'boolean') {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.nullable must be boolean.` });
  }

  if ('pattern' in schema) {
    if (typeof schema.pattern !== 'string') {
      diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.pattern must be a string.` });
    } else {
      try { new RegExp(schema.pattern); } catch {
        diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.pattern must be a valid JavaScript regular expression.` });
      }
    }
  }

  if ('format' in schema) {
    const format = readString(schema, 'format');
    if (!format || !supportedRuntimeJsonSchemaFormats.has(format)) {
      diagnostics.push({
        severity: 'warning',
        code: 'SCHEMA_UNSUPPORTED',
        message: `${path}.format ${JSON.stringify(format ?? schema.format)} must be one of ${[...supportedRuntimeJsonSchemaFormats].join(', ')}.`,
      });
    }
  }

  for (const keyword of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'] as const) {
    if (keyword in schema && readNumber(schema, keyword) === undefined) {
      diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.${keyword} must be a finite number.` });
    }
  }
  if ('multipleOf' in schema && (readNumber(schema, 'multipleOf') ?? 0) <= 0) {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.multipleOf must be greater than zero.` });
  }
  for (const keyword of ['minLength', 'maxLength', 'minItems', 'maxItems'] as const) {
    if (keyword in schema && readNonNegativeInteger(schema, keyword) === undefined) {
      diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.${keyword} must be a non-negative integer.` });
    }
  }
  if ('uniqueItems' in schema && typeof schema.uniqueItems !== 'boolean') {
    diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.uniqueItems must be boolean.` });
  }
  if ('xKubernetesValidations' in schema) {
    const validations = schema.xKubernetesValidations;
    if (!Array.isArray(validations) || validations.length === 0 || validations.some((validation) =>
      !isJsonObject(validation)
      || typeof validation.rule !== 'string'
      || validation.rule.trim().length === 0
      || (validation.message !== undefined && typeof validation.message !== 'string')
    )) {
      diagnostics.push({ severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message: `${path}.xKubernetesValidations must be a non-empty array of CEL rule objects.` });
    }
  }

  const properties = readSchemaMap(schema, 'properties');
  if (properties) {
    for (const [key, propertySchema] of Object.entries(properties)) {
      diagnostics.push(...unsupportedJsonSchemaDiagnostics(propertySchema, `${path}.${key}`, kubernetesOnly, root, visitedReferences));
    }
  }

  for (const keyword of ['$defs', 'definitions'] as const) {
    const definitions = readSchemaMap(schema, keyword);
    if (!definitions) continue;
    for (const [key, definition] of Object.entries(definitions)) {
      diagnostics.push(...unsupportedJsonSchemaDiagnostics(
        definition,
        `${path}.${keyword}.${key}`,
        kubernetesOnly,
        root,
        visitedReferences,
      ));
    }
  }

  const itemSchema = readSchema(schema, 'items');
  if (itemSchema) {
    diagnostics.push(...unsupportedJsonSchemaDiagnostics(itemSchema, `${path}[]`, kubernetesOnly, root, visitedReferences));
  }
  for (const [index, prefixSchema] of (readSchemaList(schema, 'prefixItems') ?? []).entries()) {
    diagnostics.push(...unsupportedJsonSchemaDiagnostics(prefixSchema, `${path}[${index}]`, kubernetesOnly, root, visitedReferences));
  }

  const additionalPropertiesSchema = readSchema(schema, 'additionalProperties');
  if (additionalPropertiesSchema) {
    diagnostics.push(...unsupportedJsonSchemaDiagnostics(additionalPropertiesSchema, `${path}.*`, kubernetesOnly, root, visitedReferences));
  }
  for (const keyword of ['oneOf', 'anyOf', 'allOf'] as const) {
    const branches = readSchemaArray(schema, keyword);
    if (branches) {
      for (const [index, branch] of branches.entries()) {
        diagnostics.push(...unsupportedJsonSchemaDiagnostics(branch, `${path}.${keyword}[${index}]`, kubernetesOnly, root, visitedReferences));
      }
    }
  }
  for (const keyword of singleChildSchemaKeywords) {
    const child = readSchema(schema, keyword);
    if (child) diagnostics.push(...unsupportedJsonSchemaDiagnostics(child, `${path}.${keyword}`, kubernetesOnly, root, visitedReferences));
  }

  return diagnostics;
}

function resolveLocalJsonSchemaReference(
  root: JsonObject,
  reference: string,
): JsonObject | undefined {
  if (!reference.startsWith('#/')) return undefined;
  let current: JsonValue = root;
  for (const encoded of reference.slice(2).split('/')) {
    if (!isJsonObject(current)) return undefined;
    const segment = encoded.replaceAll('~1', '/').replaceAll('~0', '~');
    const next: JsonValue | undefined = current[segment];
    if (next === undefined) return undefined;
    current = next;
  }
  return isJsonObject(current) ? current : undefined;
}

function schemaDiagnostic(message: string): Diagnostic {
  return { severity: 'warning', code: 'SCHEMA_UNSUPPORTED', message };
}

const supportedRuntimeJsonSchemaFormats = new Set([
  'uuid',
  'uri',
  'date-time',
  'email',
  'int32',
  'int64',
]);

function validateJsonSchemaFormat(
  value: JsonValue,
  format: string,
  path: string,
): string | undefined {
  if (format === 'uuid' && typeof value === 'string') {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value)
      ? undefined
      : `${path} must be a UUID.`;
  }
  // ArkType 2.2.1 string.url emits format:uri and uses this same predicate.
  // This supported structural subset is WHATWG URL parsing without a base,
  // not URL fetching, protocol authorization or full RFC-3986 validation.
  if (format === 'uri' && typeof value === 'string') {
    return URL.canParse(value) ? undefined : `${path} must be a URL string.`;
  }
  // ArkType 2.2.1 string.email emits format:email beside this same pattern.
  if (format === 'email' && typeof value === 'string') {
    return /^[\w%+.-]+@[\d.A-Za-z-]+\.[A-Za-z]{2,}$/u.test(value) ? undefined : `${path} must be an email address.`;
  }
  if (format === 'date-time' && typeof value === 'string') {
    return isRfc3339DateTime(value)
      ? undefined
      : `${path} must be an RFC 3339 date-time.`;
  }
  if (format === 'int32' && typeof value === 'number') {
    return Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647
      ? undefined
      : `${path} must be a signed 32-bit integer.`;
  }
  if (format === 'int64' && typeof value === 'number') {
    return Number.isSafeInteger(value)
      ? undefined
      : `${path} must be a JSON-safe integer for the int64 format.`;
  }
  return undefined;
}

function isRfc3339DateTime(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/u.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const offsetHour = offsetHourText === undefined ? 0 : Number(offsetHourText);
  const offsetMinute = offsetMinuteText === undefined ? 0 : Number(offsetMinuteText);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) {
    return false;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day >= 1 && day <= daysInMonth && Number.isFinite(Date.parse(value));
}

function matchesJsonSchemaType(value: JsonValue, type: string): boolean {
  if (type === 'null') return value === null;
  switch (type) {
    case 'object':
      return isJsonObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    default:
      return false;
  }
}

function isSupportedJsonSchemaType(type: string): boolean {
  return type === 'object' || type === 'array' || type === 'string' || type === 'number' || type === 'integer' || type === 'boolean' || type === 'null';
}

function readString(schema: JsonObject, key: string): string | undefined {
  const value = schema[key];
  return typeof value === 'string' ? value : undefined;
}

function readNumber(schema: JsonObject, key: string): number | undefined {
  const value = schema[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readNonNegativeInteger(schema: JsonObject, key: string): number | undefined {
  const value = readNumber(schema, key);
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function isJsonSchemaMultiple(value: number, multipleOf: number): boolean {
  const quotient = value / multipleOf;
  return Math.abs(quotient - Math.round(quotient)) <= Number.EPSILON * Math.max(1, Math.abs(quotient)) * 8;
}

function readArray(schema: JsonObject, key: string): readonly JsonValue[] | undefined {
  const value = schema[key];
  return Array.isArray(value) ? value : undefined;
}

function readStringArray(schema: JsonObject, key: string): readonly string[] | undefined {
  const value = readArray(schema, key);
  return value?.every((item) => typeof item === 'string') ? value : undefined;
}

function readSchema(schema: JsonObject, key: string): JsonObject | undefined {
  const value = schema[key];
  return isJsonObject(value) ? value : undefined;
}

function readSchemaList(schema: JsonObject, key: 'prefixItems'): readonly JsonObject[] | undefined {
  const value = schema[key];
  return Array.isArray(value) && value.every(isJsonObject) ? value : undefined;
}

function readSchemaArray(
  schema: JsonObject,
  key: 'oneOf' | 'anyOf' | 'allOf',
): readonly JsonObject[] | undefined {
  const value = schema[key];
  return Array.isArray(value) && value.length > 0 && value.every(isJsonObject)
    ? value
    : undefined;
}

function readSchemaMap(schema: JsonObject, key: string): Readonly<Record<string, JsonObject>> | undefined {
  const value = schema[key];
  if (!isJsonObject(value)) {
    return undefined;
  }

  const entries = Object.entries(value);
  if (!entries.every(([, candidate]) => isJsonObject(candidate))) {
    return undefined;
  }

  // typecast: every value was checked to be a JSON object schema.
  return value as Readonly<Record<string, JsonObject>>;
}

function isJsonObject(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function cloneJson<T extends JsonValue>(value: T): T {
  // typecast: JSON parse/stringify preserves the JsonValue shape while detaching references.
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRuntimeSchema<T extends object>(input: SchemaInput<T>): input is RuntimeSchema<T> {
  return Boolean(input && typeof input === 'object' && 'validate' in input && 'emitOpenApiSchema' in input && 'emitJsonSchema' in input);
}

function isSchemaSource<T extends object>(input: SchemaInput<T>): input is ArkTypeSchemaSource<T> | JsonSchemaSource<T> | CustomSchemaSource<T> {
  return Boolean(input && typeof input === 'object' && 'kind' in input && 'ref' in input);
}

function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

function err(code: ArchimancyError['code'], message: string, context: ArchimancyError['context'] = {}): Result<never> {
  return { ok: false, error: { code, message, severity: 'error', context } };
}
