// typecast-file-boundary: adapts unknown Standard Schema / ArkType schema objects into StandardJSONSchemaV1 contracts while delegating runtime validation to the original schema.
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';

export const defaultApplicationTanStackStrippedJsonSchemaKeywords = Object.freeze([
  'minItems',
  'maxItems',
  'uniqueItems',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minProperties',
  'maxProperties',
  'propertyNames',
  'unevaluatedProperties',
] as const);

export interface SanitizeApplicationTanStackJsonSchemaOptions {
  /**
   * JSON Schema constraint keywords stripped for strict provider compatibility.
   * Defaults to `defaultApplicationTanStackStrippedJsonSchemaKeywords`.
   */
  readonly stripKeywords?: readonly string[];
  /**
   * Whether stripped constraint keywords are appended as concise hints to the
   * node's `description` field. Defaults to `true`.
   */
  readonly foldConstraintsIntoDescription?: boolean;
}

export interface AdaptApplicationTanStackSchemaOptions {
  /**
   * Sanitize emitted JSON Schema for strict provider compatibility (strips
   * unsupported constraint keywords and folds them into `description`).
   * Defaults to `true`.
   */
  readonly sanitize?: boolean | SanitizeApplicationTanStackJsonSchemaOptions;
}

const adaptedSchemaMarker = Symbol.for('archimancy.aiTanStackAdaptedSchema');

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStandardSchemaObject(value: unknown): value is StandardSchemaV1<unknown, unknown> {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false;
  const standard = Reflect.get(value, '~standard');
  return isPlainRecord(standard)
    && standard.version === 1
    && typeof standard.validate === 'function';
}

function isStandardJsonSchemaObject(
  value: unknown,
): value is StandardSchemaV1<unknown, unknown> & StandardJSONSchemaV1<unknown, unknown> {
  if (!isStandardSchemaObject(value)) return false;
  const standard = Reflect.get(value, '~standard');
  if (!isPlainRecord(standard)) return false;
  const jsonSchema = standard.jsonSchema;
  return isPlainRecord(jsonSchema)
    && typeof jsonSchema.input === 'function'
    && typeof jsonSchema.output === 'function';
}

function hasArkTypeToJsonSchema(value: unknown): boolean {
  return ((typeof value === 'object' || typeof value === 'function') && value !== null)
    && typeof Reflect.get(value, 'toJsonSchema') === 'function';
}

function formatStrippedConstraintHint(keyword: string, value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return `${keyword}=${String(value)}`;
  }
  return `${keyword}=${JSON.stringify(value)}`;
}

function sanitizeJsonSchemaNode(
  node: unknown,
  stripSet: ReadonlySet<string>,
  foldIntoDescription: boolean,
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeJsonSchemaNode(item, stripSet, foldIntoDescription));
  }
  if (!isPlainRecord(node)) {
    return node;
  }
  const result: Record<string, unknown> = {};
  const strippedHints: string[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (stripSet.has(key)) {
      if (foldIntoDescription) {
        strippedHints.push(formatStrippedConstraintHint(key, value));
      }
      continue;
    }
    if (key === 'properties' || key === '$defs' || key === 'definitions') {
      if (isPlainRecord(value)) {
        const mapped: Record<string, unknown> = {};
        for (const [childKey, childValue] of Object.entries(value)) {
          mapped[childKey] = sanitizeJsonSchemaNode(childValue, stripSet, foldIntoDescription);
        }
        result[key] = mapped;
      } else {
        result[key] = value;
      }
      continue;
    }
    if (key === 'items' || key === 'not' || (key === 'additionalProperties' && isPlainRecord(value))) {
      result[key] = sanitizeJsonSchemaNode(value, stripSet, foldIntoDescription);
      continue;
    }
    if (key === 'prefixItems' || key === 'anyOf' || key === 'oneOf' || key === 'allOf') {
      result[key] = Array.isArray(value)
        ? value.map((item) => sanitizeJsonSchemaNode(item, stripSet, foldIntoDescription))
        : value;
      continue;
    }
    result[key] = structuredClone(value);
  }
  if (foldIntoDescription && strippedHints.length > 0) {
    const hintText = `Constraints: ${strippedHints.join(', ')}.`;
    const existing = typeof result.description === 'string' ? result.description.trim() : '';
    result.description = existing ? `${existing} (${hintText})` : hintText;
  }
  return result;
}

/**
 * Recursively strips provider-unsupported strict JSON Schema constraint
 * keywords (such as `minItems`, `maxItems`, `uniqueItems`) without mutating
 * the input schema, folding stripped constraints into `description` hints by
 * default so models still observe them.
 */
export function sanitizeApplicationTanStackJsonSchema(
  schema: Readonly<Record<string, unknown>>,
  options: SanitizeApplicationTanStackJsonSchemaOptions = {},
): Record<string, unknown> {
  const stripSet = new Set<string>(
    options.stripKeywords ?? defaultApplicationTanStackStrippedJsonSchemaKeywords,
  );
  const foldIntoDescription = options.foldConstraintsIntoDescription !== false;
  const sanitized = sanitizeJsonSchemaNode(schema, stripSet, foldIntoDescription);
  return isPlainRecord(sanitized) ? sanitized : {};
}

function emitRawJsonSchema(
  schema: StandardSchemaV1<unknown, unknown>,
  direction: 'input' | 'output',
  options: StandardJSONSchemaV1.Options,
): Record<string, unknown> {
  if (hasArkTypeToJsonSchema(schema)) {
    const toJsonSchema = Reflect.get(schema, 'toJsonSchema');
    if (typeof toJsonSchema === 'function') {
      const emitted: unknown = Reflect.apply(toJsonSchema, schema, [{
        fallback: {
          predicate: (context: { readonly base: Record<string, unknown> }) => context.base,
        },
      }]);
      if (isPlainRecord(emitted)) {
        const cloned = structuredClone(emitted);
        if (options.target === 'draft-07' && typeof cloned.$schema === 'string') {
          cloned.$schema = 'http://json-schema.org/draft-07/schema#';
        }
        return cloned;
      }
    }
  }
  if (isStandardJsonSchemaObject(schema)) {
    const standard = schema['~standard'];
    const emitted = direction === 'input'
      ? standard.jsonSchema.input(options)
      : standard.jsonSchema.output(options);
    if (isPlainRecord(emitted)) {
      return structuredClone(emitted);
    }
  }
  throw new TypeError(
    'TanStack schema adapter requires a Standard JSON Schema or ArkType schema capable of emitting JSON Schema.',
  );
}

/**
 * Returns true when an ArkType schema fails default Standard JSON Schema
 * emission because of a `.narrow(...)` / predicate constraint and requires
 * fallback adaptation.
 */
export function requiresApplicationTanStackPredicateFallback(schema: unknown): boolean {
  if (!hasArkTypeToJsonSchema(schema) || !isStandardJsonSchemaObject(schema)) return false;
  try {
    schema['~standard'].jsonSchema.input({ target: 'draft-07' });
    return false;
  } catch {
    try {
      emitRawJsonSchema(schema, 'input', { target: 'draft-07' });
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Adapts a Standard Schema (including ArkType schemas using `.narrow(...)`)
 * into a provider-compatible `StandardSchemaV1 & StandardJSONSchemaV1`:
 * - Uses ArkType's `toJsonSchema({ fallback: { predicate: (ctx) => ctx.base } })`
 *   so `.narrow(...)` predicates publish their structural base schema instead
 *   of throwing `ToJsonSchemaError`.
 * - Sanitizes provider-unsupported strict JSON Schema constraint keywords and
 *   folds them into `description` hints (unless `options.sanitize === false`).
 * - Delegates `'~standard'.validate(...)` directly to the original schema so
 *   every `.narrow(...)` predicate and constraint remains authoritative at runtime.
 */
export function adaptApplicationTanStackSchema<TInput, TOutput = TInput>(
  schema: StandardSchemaV1<TInput, TOutput>,
  options: AdaptApplicationTanStackSchemaOptions = {},
): StandardSchemaV1<TInput, TOutput> & StandardJSONSchemaV1<TInput, TOutput> {
  if (!isStandardSchemaObject(schema)) {
    throw new TypeError('adaptApplicationTanStackSchema requires a Standard Schema value.');
  }
  if (Reflect.get(schema, adaptedSchemaMarker) === true && options.sanitize === undefined) {
    return schema as StandardSchemaV1<TInput, TOutput> & StandardJSONSchemaV1<TInput, TOutput>;
  }
  const sanitizeOption = options.sanitize ?? true;
  const sanitizeOptions = typeof sanitizeOption === 'object' ? sanitizeOption : undefined;
  const emit = (direction: 'input' | 'output', jsonOptions: StandardJSONSchemaV1.Options): Record<string, unknown> => {
    const raw = emitRawJsonSchema(schema, direction, jsonOptions);
    return sanitizeOption === false
      ? raw
      : sanitizeApplicationTanStackJsonSchema(raw, sanitizeOptions);
  };
  const originalStandard = schema['~standard'];
  const adapted: StandardSchemaV1<TInput, TOutput> & StandardJSONSchemaV1<TInput, TOutput> = {
    '~standard': {
      version: 1,
      vendor: originalStandard.vendor,
      validate(value: unknown) {
        return originalStandard.validate(value);
      },
      jsonSchema: {
        input(jsonOptions) {
          return emit('input', jsonOptions);
        },
        output(jsonOptions) {
          return emit('output', jsonOptions);
        },
      },
    },
  };
  Object.defineProperty(adapted, adaptedSchemaMarker, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return Object.freeze(adapted);
}

/**
 * Adapts a TanStack tool object's `inputSchema` / `outputSchema` (when present
 * as Standard Schemas) without mutating the original tool object.
 */
export function adaptApplicationTanStackToolSchemas<TTool>(
  tool: TTool,
  options: AdaptApplicationTanStackSchemaOptions = {},
): TTool {
  if (!isPlainRecord(tool)) return tool;
  const inputSchema = Reflect.get(tool, 'inputSchema');
  const outputSchema = Reflect.get(tool, 'outputSchema');
  const hasInput = isStandardSchemaObject(inputSchema)
    && (hasArkTypeToJsonSchema(inputSchema) || isStandardJsonSchemaObject(inputSchema));
  const hasOutput = isStandardSchemaObject(outputSchema)
    && (hasArkTypeToJsonSchema(outputSchema) || isStandardJsonSchemaObject(outputSchema));
  if (!hasInput && !hasOutput) return tool;
  return {
    ...tool,
    ...(hasInput ? { inputSchema: adaptApplicationTanStackSchema(inputSchema, options) } : {}),
    ...(hasOutput ? { outputSchema: adaptApplicationTanStackSchema(outputSchema, options) } : {}),
  } as TTool;
}
