// typecast-file-boundary: this exact-native-type facade validates the unknown
// option/context object shape before passing it through to TanStack chat().
import { type ChatMiddleware, chat } from '@tanstack/ai';
import {
  adaptApplicationTanStackSchema,
  adaptApplicationTanStackToolSchemas,
} from './schema-adapter.js';

/** Runtime-only context supplied by Archimancy application composition. */
export interface ApplicationTanStackPersistenceMiddlewareContext {
  readonly archimancy: {
    readonly persistenceMiddleware: ChatMiddleware;
  };
}

/**
 * Invoke native TanStack chat() with framework-bound persistence installed
 * before application middleware. The public callable type remains exactly
 * TanStack's, so Archimancy does not invent a second agent API.
 */
export const ArchimancyTanStackAgent: typeof chat = ((options: unknown) => {
  const nativeOptions = objectValue(options, 'TanStack chat options');
  const context = objectValue(
    Reflect.get(nativeOptions, 'context'),
    'TanStack runtime context',
  );
  const archimancy = objectValue(
    Reflect.get(context, 'archimancy'),
    'Archimancy TanStack runtime context',
  );
  const persistenceMiddleware = Reflect.get(archimancy, 'persistenceMiddleware');
  if (!persistenceMiddleware || typeof persistenceMiddleware !== 'object') {
    throw new TypeError('Archimancy persistence middleware is required.');
  }
  const authoredMiddleware = Reflect.get(nativeOptions, 'middleware');
  if (authoredMiddleware !== undefined && !Array.isArray(authoredMiddleware)) {
    throw new TypeError('TanStack chat middleware must be an array when supplied.');
  }
  const authoredOutputSchema = Reflect.get(nativeOptions, 'outputSchema');
  const adaptedOutputSchema = isAdaptableStandardSchema(authoredOutputSchema)
    ? adaptApplicationTanStackSchema(authoredOutputSchema)
    : authoredOutputSchema;
  const authoredTools = Reflect.get(nativeOptions, 'tools');
  const adaptedTools = Array.isArray(authoredTools)
    ? authoredTools.map((tool) => adaptApplicationTanStackToolSchemas(tool))
    : authoredTools;
  return chat({
    ...nativeOptions,
    ...(authoredOutputSchema !== undefined ? { outputSchema: adaptedOutputSchema } : {}),
    ...(authoredTools !== undefined ? { tools: adaptedTools } : {}),
    middleware: [
      persistenceMiddleware,
      ...(authoredMiddleware ?? []),
    ],
  } as never);
}) as typeof chat;

function isAdaptableStandardSchema(
  value: unknown,
): value is import('@standard-schema/spec').StandardSchemaV1<unknown, unknown> {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false;
  const standard = Reflect.get(value, '~standard');
  if (typeof standard !== 'object' || standard === null || Array.isArray(standard)) return false;
  if (Reflect.get(standard, 'version') !== 1 || typeof Reflect.get(standard, 'validate') !== 'function') {
    return false;
  }
  if (typeof Reflect.get(value, 'toJsonSchema') === 'function') return true;
  const jsonSchema = Reflect.get(standard, 'jsonSchema');
  return typeof jsonSchema === 'object' && jsonSchema !== null
    && typeof Reflect.get(jsonSchema, 'input') === 'function'
    && typeof Reflect.get(jsonSchema, 'output') === 'function';
}

function objectValue(value: unknown, label: string): Record<PropertyKey, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} is required.`);
  }
  return value as Record<PropertyKey, unknown>;
}
