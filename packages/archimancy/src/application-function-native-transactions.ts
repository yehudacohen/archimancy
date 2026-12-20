// typecast-file-boundary: compiler-owned callback metadata is discriminant-checked before its erased model/event leaves are restored to their graph contracts.
import type {
  ApplicationFunctionNativeTransactionContract,
} from '@archimancy/core';
import type {
  expandApplicationCallbackDependencies,
} from './application-callback.js';
import type { ApplicationGraphState } from './application-graph-state.js';
import {
  addApplicationGraphNode,
} from './application-graph-state.js';
import { kubernetesNameSegment } from './application-identifiers.js';
import { declaredSchema } from './application-workflow-serialization.js';
import { applicationEventDefinitionFor } from './dsl.js';
import {
  applicationNativeModelMethodDependencyFor,
} from './native-model-execution.js';
import {
  applicationModelForDeleteOperation,
  nativeApplicationModelBindingFor,
} from './native-models.js';

type ExpandedApplicationCallbackDependencies = ReturnType<
  typeof expandApplicationCallbackDependencies
>;

/**
 * Interprets compiler-captured callback leaves as one atomic model
 * transaction. The trigger family owns the durable identity while the
 * application keeps ordinary Model.edit/require and Event.emit calls.
 *
 * @internal Shared registration lowering; not an application authoring API.
 */
export function inferApplicationFunctionNativeTransaction(
  /** Absent for an exported top-level construct: the compiler checks its models when it attaches the node. */
  state: ApplicationGraphState | undefined,
  label: string,
  dependencies: ExpandedApplicationCallbackDependencies,
  idempotency: ApplicationFunctionNativeTransactionContract['idempotency'],
  options: {
    /**
     * Bind a captured `Model.delete`/`Model.deleteMany` as a write of its model, run through the model handle
     * (feed pages and agent tools). Routes, workflow tasks and stream processors bind it as an operation instead.
     */
    readonly modelDeletes?: boolean;
  } = {},
): ApplicationFunctionNativeTransactionContract | undefined {
  const argumentBindings = new Set(dependencies.argumentBindings);
  const importedNestedBindings = new Set(dependencies.importedNestedBindings ?? []);
  const modelDependencies = Object.entries(dependencies.bindings)
    .flatMap(([identifier, value]): ApplicationModelBindingEntry[] => {
      const deleted = options.modelDeletes ? applicationModelForDeleteOperation(value) : undefined;
      const deletedModel = deleted ? nativeApplicationModelBindingFor(deleted) : undefined;
      if (deleted && deletedModel) {
        return [{ identifier, model: deletedModel, dependency: { kind: 'applicationNativeModelMethod', model: deleted, modelName: deletedModel.name,
          method: identifier.endsWith('.deleteMany') ? 'deleteMany' : 'delete', access: 'write' } }];
      }
      const dependency = applicationNativeModelMethodDependencyFor(value);
      const model = dependency
        ? nativeApplicationModelBindingFor(dependency.model)
        : value !== null && typeof value === 'object'
          ? nativeApplicationModelBindingFor(value)
          : undefined;
      if (!model) {
        if (!dependency) return capturedModelRecordDependencies(label, identifier, value, importedNestedBindings.has(identifier));
        throw new Error(
          `${label} reaches ${dependency.modelName}.${dependency.method} before that promoted model is registered through app.model(...).`,
        );
      }
      return [{
        identifier,
        // A model handed bare to a helper the analysis cannot follow may be written there, as one held in a
        // captured record is. A model captured as the root of its own calls reads unless a method above writes.
        dependency: dependency ?? (argumentBindings.has(identifier)
          ? { kind: 'applicationNativeModelMethod' as const, model: value as object, modelName: model.name, method: 'insert' as const, access: 'write' as const }
          : { kind: 'applicationNativeModelMethod' as const, model: value as object, modelName: model.name, method: 'get' as const, access: 'read' as const }),
        model,
      }];
    })
    .filter(
      (entry, index, entries) =>
        entries.findIndex(
          (candidate) =>
            candidate.identifier === entry.identifier
            && candidate.model.name === entry.model.name
            && candidate.dependency.method === entry.dependency.method,
        ) === index,
    );
  const writes = modelDependencies.filter(
    ({ dependency }) => dependency.access === 'write',
  );
  const writeModels = [...new Map(
    writes.map(({ model }) => [model.name, model] as const),
  ).values()];
  // Capture order can put a participant insert before the actual edit. A
  // unique edited model owns the boundary; ambiguous edits retain the
  // existing first-write behavior and same-authority validation below.
  const editModels = [...new Map(writes.filter(({ dependency }) => dependency.method === 'edit')
    .map(({ model }) => [model.name, model] as const)).values()];
  const primaryWrite = editModels.length === 1 ? editModels[0] : writeModels[0];
  const primaryRuntime = primaryWrite?.runtime;
  if (writeModels.length > 1 && (primaryWrite?.backend.transactions !== 'required'
    || writeModels.some(model => model.backend.transactions !== 'required'
      || model.runtime.provider !== primaryRuntime?.provider
      || model.runtime.database !== primaryRuntime?.database
      || model.runtime.connectionEnvName !== primaryRuntime?.connectionEnvName))) {
    throw new Error(
      `${label} reaches Model.edit(...) across multiple transaction authorities (${writeModels.map((model) => model.name).sort().join(', ')}). Multi-model edits require one shared transactional database provider.`,
    );
  }
  const models = [...new Map(
    modelDependencies.map(({ model }) => [model.name, model] as const),
  ).values()];
  if (state) for (const model of models) {
    if (!state.graphNodes.some(
      (node) => node.kind === 'model' && node.name === model.name,
    )) {
      throw new Error(
        `${label} reaches model ${model.name}, but that model is absent from the application graph.`,
      );
    }
  }
  const events = [...new Map(
    [
      ...dependencies.calls,
      ...Object.values(dependencies.bindings),
    ].flatMap((value) => {
      const event = applicationEventDefinitionFor(value);
      return event ? [[event.id, event] as const] : [];
    }),
  ).values()];
  const eventBindings = Object.entries(dependencies.bindings)
    .flatMap(([identifier, value]) => {
      const event = applicationEventDefinitionFor(value);
      return event ? [{ identifier, event }] : [];
    })
    .filter(
      (entry, index, entries) =>
        !/^generatedCall\d+$/.test(entry.identifier)
        && entries.findIndex(
          (candidate) =>
            candidate.identifier === entry.identifier
            && candidate.event.id === entry.event.id,
        ) === index,
    );
  if (!state && events.length > 0) {
    throw new Error(`${label} emits ${events.map(event => event.id).sort().join(', ')}, but an exported top-level construct cannot declare events yet. Emit from a model lifecycle callback instead.`);
  }
  if (state) for (const event of events) {
    addApplicationGraphNode(state, {
      id: functionNativeNodeId('event', event.id),
      kind: 'event',
      name: event.id,
      stability: 'stable',
      contract: {
        name: event.name,
        version: event.version,
        payload: declaredSchema(() => event.payload, `${event.id}.payload`),
      },
    });
  }
  const primary = primaryWrite ?? models[0];
  if (!primary) return undefined;
  return {
    mode: writeModels.length > 0 ? 'write' : 'read',
    primaryModel: { nodeId: functionNativeNodeId('model', primary.name) },
    models: models
      .map((model) => ({ nodeId: functionNativeNodeId('model', model.name) }))
      .sort((left, right) => left.nodeId.localeCompare(right.nodeId)),
    modelBindings: modelDependencies
      .filter(
        ({ identifier }) => !/^generatedCall\d+$/.test(identifier),
      )
      .map(({ identifier, model, dependency }) => ({
        identifier,
        model: { nodeId: functionNativeNodeId('model', model.name) },
        access: dependency.access,
        ...(dependency.access === 'write'
          ? { writeMode: dependency.method === 'insert' && !argumentBindings.has(identifier) ? 'create' as const : 'mutate' as const }
          : {}),
      }))
      .sort((left, right) =>
        `${left.identifier}:${left.model.nodeId}`.localeCompare(
          `${right.identifier}:${right.model.nodeId}`,
        )),
    ...(eventBindings.length > 0
      ? {
          eventBindings: eventBindings
            .map(({ identifier, event }) => ({
              identifier,
              event: { nodeId: functionNativeNodeId('event', event.id) },
            }))
            .sort((left, right) =>
              `${left.identifier}:${left.event.nodeId}`.localeCompare(
                `${right.identifier}:${right.event.nodeId}`,
              )),
        }
      : {}),
    outbox: events
      .map((event) => ({ nodeId: functionNativeNodeId('event', event.id) }))
      .sort((left, right) => left.nodeId.localeCompare(right.nodeId)),
    idempotency,
  };
}

type ApplicationModelBindingEntry = {
  readonly identifier: string;
  readonly dependency: {
    readonly kind: 'applicationNativeModelMethod';
    readonly model: object;
    readonly modelName: string;
    readonly method: 'get' | 'find' | 'findPage' | 'count' | 'aggregate' | 'require' | 'edit' | 'insert' | 'delete' | 'deleteMany';
    readonly access: 'read' | 'write';
  };
  readonly model: NonNullable<ReturnType<typeof nativeApplicationModelBindingFor>>;
};

const capturedModelRecordDepth = 4;
const relationalModelDeclaration = Symbol.for('archimancy.relationalModelDeclaration');
const bindingPathSegment = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
// A binding path ending in one of these is read as a model method, not a model at that key.
const modelMethodNames = new Set(['get', 'find', 'findPage', 'count', 'aggregate', 'require', 'edit', 'insert', 'delete', 'deleteMany']);

/** A compile-time refusal: a transaction callback reaches a model the generated worker cannot bind. */
export class ApplicationTransactionModelBindingError extends Error {
  readonly code: 'APPLICATION_TRANSACTION_MODEL_BINDING_UNRESOLVED' = 'APPLICATION_TRANSACTION_MODEL_BINDING_UNRESOLVED';
  constructor(readonly label: string, readonly binding: string, reason: string) {
    super(`APPLICATION_TRANSACTION_MODEL_BINDING_UNRESOLVED: ${label} reaches a model through ${binding}, but ${reason}. Capture the model itself, or a plain record whose values are models (nested records are fine), so the generated worker can bind each one.`);
    this.name = 'ApplicationTransactionModelBindingError';
  }
}

/**
 * A plain record the application built. Framework handles (signals, events, feeds, commands) are plain frozen
 * objects too, but carry a string `kind` discriminant and may hold models in their own definitions; they are
 * bound by their own registrars, never walked as model records.
 */
function plainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return typeof Object.getOwnPropertyDescriptor(value, 'kind')?.value !== 'string';
}

/** A framework handle (signal, event, feed, command, ...): an object with its own string `kind` discriminant. */
function frameworkHandle(value: object): boolean {
  try { return typeof Object.getOwnPropertyDescriptor(value, 'kind')?.value === 'string'; } catch { return false; }
}

/** `an instance of EntryPort`, for a refusal that names what the authored value is. */
function applicationValueDescription(value: object): string {
  const name = Object.getPrototypeOf(value)?.constructor?.name;
  return typeof name === 'string' && name ? `an instance of ${name}` : 'an object with a custom prototype';
}

/** A registered model, or an unregistered model-shaped value (its methods carry model metadata). */
function modelLike(value: unknown): { readonly model?: ApplicationModelBindingEntry['model']; readonly name?: string } | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const model = nativeApplicationModelBindingFor(value);
  if (model) return { model };
  // A relational model declaration (`model(...)` from the Drizzle entry) that no database or module schema promoted.
  if (Reflect.get(value, relationalModelDeclaration) === true) return { name: 'a declared relational model' };
  for (const method of ['get', 'find', 'edit', 'insert'] as const) {
    let candidate: unknown;
    try { candidate = Reflect.get(value, method); } catch { candidate = undefined; }
    const dependency = applicationNativeModelMethodDependencyFor(candidate);
    if (dependency) return { name: dependency.modelName };
  }
  return undefined;
}

/** Whether `member` is one of `owner`'s own enumerable property values. */
function ownMemberOf(owner: object, member: object): boolean {
  try {
    return Object.values(Object.getOwnPropertyDescriptors(owner)).some(descriptor => descriptor.enumerable && 'value' in descriptor && descriptor.value === member);
  } catch {
    return false;
  }
}

/**
 * Models reached through a captured plain record (`apply(models, item)` with `models = { Entry, Other }`), which
 * helpers use dynamically (`models.Entry.findPage(...)`, `findAll(models[name])`). Each model is bound at its own
 * path in the record, as if captured directly, with write access because the callback may call any of its
 * methods. A record the generated worker cannot rebuild exactly (a non-model value beside the models, an array,
 * Map, Set or class instance holding a model, a key that is not an identifier, a model method as a value, nesting
 * beyond a few levels) is refused here rather than emitted with no models.
 */
function capturedModelRecordDependencies(label: string, identifier: string, value: unknown, importedNested = false): ApplicationModelBindingEntry[] {
  if (value === null || typeof value !== 'object') return [];
  const entries: ApplicationModelBindingEntry[] = [];
  const others: string[] = [];
  const unresolved: { readonly path: string; readonly reason: string }[] = [];
  // `member` is the value that reached `candidate`. A model's own member (a column of its table) refers back to the
  // model that holds it; that reference is the member's schema, not a model the member holds.
  const containsModel = (candidate: unknown, depth: number, seen: Set<unknown>, member?: object): boolean => {
    if (modelLike(candidate) || applicationNativeModelMethodDependencyFor(candidate)) {
      return !(member && candidate !== null && typeof candidate === 'object' && ownMemberOf(candidate, member));
    }
    if (candidate === null || typeof candidate !== 'object' || seen.has(candidate) || depth > capturedModelRecordDepth) return false;
    seen.add(candidate);
    const values = candidate instanceof Map ? [...candidate.values()]
      : candidate instanceof Set ? [...candidate]
        : !frameworkHandle(candidate)
          ? Object.values(Object.getOwnPropertyDescriptors(candidate)).flatMap(descriptor => 'value' in descriptor && descriptor.enumerable ? [descriptor.value] : [])
          : [];
    return values.some(entry => containsModel(entry, depth + 1, seen, candidate));
  };
  if (!plainRecord(value) && !Array.isArray(value) && !(value instanceof Map) && !(value instanceof Set)
    && (frameworkHandle(value) || modelLike(value) || !containsModel(value, 0, new Set()))) return [];
  const visit = (path: string, candidate: unknown, depth: number, seen: Set<unknown>): void => {
    const found = modelLike(candidate);
    if (found?.model) {
      entries.push({
        identifier: path,
        dependency: { kind: 'applicationNativeModelMethod', model: candidate as object, modelName: found.model.name, method: 'insert', access: 'write' },
        model: found.model,
      });
      return;
    }
    if (found) {
      throw new Error(`${label} reaches ${found.name ?? 'a model'} through ${path} before that promoted model is registered through app.model(...).`);
    }
    if (applicationNativeModelMethodDependencyFor(candidate)) {
      unresolved.push({ path, reason: 'a model method held as a record value has no model to bind' });
      return;
    }
    if (Array.isArray(candidate) || candidate instanceof Map || candidate instanceof Set) {
      if (containsModel(candidate, depth, new Set())) unresolved.push({ path, reason: 'an array, Map or Set holding models has no bindable path' });
      else others.push(path);
      return;
    }
    if (!plainRecord(candidate)) {
      if (candidate !== null && typeof candidate === 'object' && !frameworkHandle(candidate)
        && containsModel(candidate, depth, new Set())) {
        unresolved.push({ path, reason: `it is ${applicationValueDescription(candidate)} holding models, which the generated worker cannot rebuild around the transaction's model handles` });
      } else others.push(path);
      return;
    }
    if (seen.has(candidate) || depth >= capturedModelRecordDepth) {
      if (containsModel(candidate, depth, new Set())) unresolved.push({ path, reason: `the record nests models more than ${capturedModelRecordDepth} levels deep or cyclically` });
      else others.push(path);
      return;
    }
    seen.add(candidate);
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(candidate))) {
      if (!descriptor.enumerable) continue;
      const child = `${path}.${key}`;
      if (!('value' in descriptor)) {
        others.push(child);
        continue;
      }
      if (!bindingPathSegment.test(key) || modelMethodNames.has(key)) {
        if (containsModel(descriptor.value, depth + 1, new Set())) unresolved.push({ path: child, reason: `its key ${JSON.stringify(key)} is not an identifier or is a model method name` });
        else others.push(child);
        continue;
      }
      visit(child, descriptor.value, depth + 1, seen);
    }
    seen.delete(candidate);
  };
  visit(identifier, value, 0, new Set());
  const [first] = unresolved;
  if (first) throw new ApplicationTransactionModelBindingError(label, first.path, first.reason);
  // STOPGAP: an imported record that also holds other values (a module facade such as an included module's instance)
  // handed on inside a literal argument keeps its authored value, so its models are not rebound or refused here; they
  // are transaction participants only through calls the analysis sees. Real fix: the dependency preparation keeps
  // the import and the generated handler merges the model handles into it, as it does for an import used through
  // unbound paths; then bind these entries.
  if (entries.length > 0 && others.length > 0 && importedNested) return [];
  if (entries.length > 0 && others.length > 0) {
    throw new ApplicationTransactionModelBindingError(label, identifier,
      `it also holds ${others.slice(0, 3).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}, which the generated worker would not keep`);
  }
  return entries;
}

function functionNativeNodeId(kind: string, name: string): string {
  return `${kind}.${kubernetesNameSegment(name)}`;
}
