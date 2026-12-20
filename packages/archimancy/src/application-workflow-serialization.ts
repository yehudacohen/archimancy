// typecast-file-boundary: Workflow schema and callback serialization converts validated authoring-time contracts into portable graph metadata.
import type { ApplicationExpressionContract, ApplicationMessageContractSchema } from '@archimancy/core';
import type { SchemaInput } from '@archimancy/sdk';
import { lookupAdmittedApplicationDurableHandler } from './application-admitted-durable-handlers.js';
import { durableApplicationCallbackLocation, instrumentedApplicationCallbackSource } from './application-callback.js';
import { applicationCallbackSourceMatchesRuntime } from './application-callback-source-equivalence.js';
import { applicationCompiledRuntime } from './application-compiled-runtime.js';
import {
  analyzeApplicationServerRouteSource,
  applicationRouteSourceDependencies,
  extractApplicationCallArgumentSource,
  normalizeSerializableFunctionSource,
  serializedCallbackClosureMessage,
  transpileApplicationCallbackExpression,
  unsupportedRouteFreeIdentifiers,
} from './application-route-source.js';
import type { ApplicationWorkflowTaskDefinition as TaskDefinition } from './application-workflow-internal.js';
import type { WorkflowDefinition } from './dsl.js';
import { declaredSchema } from './application-schema-runtime.js';
export { declaredSchema, validateMessage } from './application-schema-runtime.js';

const workflowHandlerSerializationCache = new WeakMap<(...args: never[]) => unknown, Map<string, {
	readonly source: string;
	readonly dependencies?: { readonly source: string; readonly resolveDir: string };
	readonly location?: { readonly file: string; readonly line: number; readonly column: number };
}>>();

export function durableContract<TInput extends object, TOutput extends object>(
  definition: TaskDefinition<TInput, TOutput> | WorkflowDefinition<TInput, TOutput>,
): {
  readonly name: string;
  readonly version: string;
  readonly input: ApplicationMessageContractSchema;
  readonly output: ApplicationMessageContractSchema;
  readonly errors: readonly { readonly name: string; readonly schema: ApplicationMessageContractSchema }[];
} {
  return {
    name: definition.name,
    version: definition.version,
    input: declaredSchema(() => definition.input, `${definition.id}.input`),
    output: declaredSchema(() => definition.output, `${definition.id}.output`),
    errors: Object.keys(definition.errors).sort().map((name) => ({ name, schema: declaredSchema(() => requiredSchema(schemaRecord(definition.errors), name, `${definition.id}.errors`), `${definition.id}.errors.${name}`) })),
  };
}

export function workflowHandlerSerialization(
  kind: 'task' | 'workflow',
  id: string,
  handler: (...args: never[]) => unknown,
  orchestrationOnly: boolean,
  options: {
    readonly extractCallsite?: boolean;
    readonly injectedIdentifiers?: readonly string[];
    readonly callsiteRegistrar?: 'task' | 'workflow';
    readonly callsiteArgumentIndexes?: readonly number[];
    /** The graph identity of the handler node this registration records. */
    readonly handlerNodeId?: string;
  } = {},
): {
  readonly source: string;
  readonly dependencies?: { readonly source: string; readonly resolveDir: string };
  readonly location?: { readonly file: string; readonly line: number; readonly column: number };
} {
	const cacheKey = `${kind}:${id}:${orchestrationOnly ? 'orchestration' : 'task'}:${options.extractCallsite === false ? 'generated' : 'authored'}:${[...(options.injectedIdentifiers ?? [])].sort().join(',')}`;
	const cached = workflowHandlerSerializationCache.get(handler)?.get(cacheKey);
	if (cached) return cached;
	// Inside a generated runtime the compiler has already admitted this handler.
	const admitted = options.handlerNodeId === undefined ? undefined : lookupAdmittedApplicationDurableHandler(options.handlerNodeId);
	if (admitted) return admitted;
  const runtimeSource = Function.prototype.toString.call(handler);
  const instrumented = options.extractCallsite === false ? undefined : instrumentedApplicationCallbackSource(handler);
  const extractedCandidates = options.extractCallsite === false || instrumented
    ? []
    : (options.callsiteArgumentIndexes ?? [2])
      .map((argumentIndex) => extractApplicationCallArgumentSource(
        options.callsiteRegistrar ?? kind,
        argumentIndex,
      ))
      .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== undefined);
  const candidate = instrumented
    ? { source: instrumented.source ? transpileApplicationCallbackExpression(instrumented.source) : Function.prototype.toString.call(handler), location: { file: instrumented.file, line: instrumented.line, column: instrumented.column } }
    : extractedCandidates.find((candidate) =>
      applicationCallbackSourceMatchesRuntime(candidate.source, runtimeSource, candidate.location.file)
    );
  const extracted = candidate && (
    instrumented
    || applicationCallbackSourceMatchesRuntime(candidate.source, runtimeSource, candidate.location.file)
  )
    ? candidate
    : undefined;
  const source = serializableHandlerSource(kind, id, extracted?.source ?? runtimeSource, orchestrationOnly);
  const injectedIdentifiers = new Set(options.injectedIdentifiers ?? []);
  const unsupported = unsupportedRouteFreeIdentifiers(analyzeApplicationServerRouteSource(source), injectedIdentifiers);
  const dependencies = applicationRouteSourceDependencies({ id, method: 'POST', path: `/${kind}/${id}`, handlerSource: source, handlerSourceKind: extracted ? 'source' : 'functionToString', ...(extracted ? { handlerSourceLocation: extracted.location } : {}) }, unsupported, injectedIdentifiers);
  // A compiled runtime bundle's compiler already admitted this closure.
  if (unsupported.length > 0 && !dependencies && !applicationCompiledRuntime) {
    throw new Error(serializedCallbackClosureMessage({ label: `app.${kind} ${id}`, identifiers: unsupported, ...(extracted ? { sourceLocation: extracted.location } : {}), guidance: 'Move reusable helpers and imports to module scope so Archimancy can include them in the generated worker, or pass dynamic data through the task/workflow input.' }));
  }
  if (orchestrationOnly && dependencies?.analysisSource) {
    assertWorkflowOrchestrationSource(id, dependencies.analysisSource);
  }
  if (kind === 'task' && !orchestrationOnly && dependencies?.analysisSource) {
    assertTaskHandlerSource(id, dependencies.analysisSource);
  }
	const location = extracted ? durableApplicationCallbackLocation(extracted.location) : undefined;
	const serialized = { source, ...(dependencies ? { dependencies } : {}), ...(location ? { location } : {}) };
	const entries = workflowHandlerSerializationCache.get(handler) ?? new Map();
	entries.set(cacheKey, serialized);
	workflowHandlerSerializationCache.set(handler, entries);
	return serialized;
}

function serializableHandlerSource(kind: 'task' | 'workflow', id: string, rawSource: string, orchestrationOnly: boolean): string {
  const source = normalizeSerializableFunctionSource(rawSource.trim());
  if (!source || source.includes('[native code]')) throw new Error(`${kind} ${id} handler must be a serializable JavaScript function.`);
  try {
    Function(`return (${source});`);
  } catch (cause) {
    throw new Error(`${kind} ${id} handler cannot be serialized: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (orchestrationOnly) assertWorkflowOrchestrationSource(id, source);
  else if (kind === 'task') assertTaskHandlerSource(id, source);
  return source;
}

const RAW_DATABASE_TASK_METHODS = new Set(['execute', 'select', 'insert', 'update', 'delete']);

function assertTaskHandlerSource(id: string, source: string): void {
  const analysis = analyzeApplicationServerRouteSource(source);
  const directCalls = analysis.memberCalls
    .filter((call) => call.objectName === 'database' && RAW_DATABASE_TASK_METHODS.has(call.methodName))
    .map((call) => `database.${call.methodName}(...)`);
  const chainedCalls = [...analysis.strippedSource.matchAll(/\bdatabase\s*\.\s*(execute|select|insert|update|delete)\s*\(/gu)]
    .map((match) => `database.${match[1]}(...)`);
  const violations = [...new Set([...directCalls, ...chainedCalls])].sort();
  if (violations.length > 0) {
    throw new Error(
      `task ${id} directly calls raw ${violations.join(', ')}. `
      + 'Workflow tasks must read and mutate relational state through Model.get/Model.edit, '
      + 'declared model operations (options.authority), or declared queries instead of raw database handles.',
    );
  }
}

function assertWorkflowOrchestrationSource(id: string, source: string): void {
  const stripped = analyzeApplicationServerRouteSource(source).strippedSource;
  if (/(?:^|[^\w$])(?:[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\.\s*start\s*\(/u.test(stripped)) {
    throw new Error(
      `workflow ${id} orchestration calls Workflow.start(...) directly, which is not a replay-safe durable orchestration call. `
      + 'Use context.workflow(...) / context.child(...) (or await the workflow handle directly as a durable child), '
      + 'or move fire-and-forget Workflow.start(...) calls into a task step.',
    );
  }
  const forbidden = [
    ['fetch', /\bfetch\s*\(/], ['database clients', /\b(?:postgres|drizzle|database|db)\b/], ['Kubernetes clients', /\b(?:KubeConfig|kubernetes|kubectl)\b/],
    ['filesystem access', /\b(?:readFile|writeFile|node:fs)\b/], ['process state', /\bprocess\s*\./], ['wall clock', /\b(?:new\s+Date|Date\s*\.|Date\s*\()/],
    ['randomness', /\b(?:Math\.random|crypto\.randomUUID)\s*\(/], ['ambient timers', /\bsetTimeout\s*\(/],
  ] as const;
  const violations = forbidden.filter(([, pattern]) => pattern.test(source)).map(([name]) => name);
  if (violations.length > 0) throw new Error(
    `workflow ${id} orchestration uses ${violations.join(', ')}, which is not durable orchestration. `
    + 'Move external effects into context.step(...) or use the single-step workflow overload, '
    + 'and use context.now()/context.sleep() for history-backed time.',
  );
}

export function functionExpression(fn: (...args: never[]) => unknown, name: string): ApplicationExpressionContract {
  const source = Function.prototype.toString.call(fn).trim();
  if (!source || source.includes('[native code]')) throw new Error(`${name} must be serializable.`);
  return { kind: 'function', source };
}

export function schemaRecord(value: object): Readonly<Record<string, SchemaInput<object>>> {
  // typecast: mapped schema records are erased to their common schema-input value for deterministic graph serialization.
  return value as Readonly<Record<string, SchemaInput<object>>>;
}

export function requiredSchema(record: Readonly<Record<string, SchemaInput<object>>>, key: string, name: string): SchemaInput<object> {
  const schema = record[key];
  if (!schema) throw new Error(`Missing declared schema ${name}.${key}.`);
  return schema;
}
