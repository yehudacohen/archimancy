import { encodeNativeIdentity, decodeNativeIdentity, nativeIdentityFromRow, nativeIdentityFields, type NativeIdentityContract, withNativeIdentitySubject } from './native-model-identity.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { applicationNativeModelReadMethods, type ApplicationNativeModelMethod, type ApplicationNativeModelReadMethod } from '@archimancy/core';
import { createApplicationExecutionContractError } from './application-execution-contract-error.js';
import type {
  ApplicationModelAggregateGroup,
  ApplicationModelAggregateOptions,
  ApplicationModelCommandParticipantClient,
  ApplicationModelCountOptions,
  ApplicationModelObject,
  ApplicationModelFindPage,
  ApplicationModelFindPageOptions,
  ApplicationModelParticipantReadOptions,
  ApplicationModelQueryOptions,
  ApplicationModelQueryPage,
} from './application-models.js';

const nativeResultLookupPolicy = new AsyncLocalStorage<Readonly<{ allowed: () => boolean; denied?: (error: Error) => void }>>();
const nativeModelReadOnlyPolicy = new AsyncLocalStorage<boolean>();

/** Authorize hooks may read only the compiler-installed transaction clients. */
export function withApplicationNativeModelReadOnlyPolicy<TResult>(run: () => TResult): TResult {
  return nativeModelReadOnlyPolicy.run(true, run);
}

/** Compiler-owned outer native-edit continuation; no model client before writer admission. */
export function withApplicationNativeModelLookupPolicy<TResult>(writerAllowed: () => boolean, run: () => TResult, denied?: (error: Error) => void): TResult {
  return nativeResultLookupPolicy.run({ allowed: writerAllowed, ...(denied ? { denied } : {}) }, run);
}
function rejectNativeModelLookup(policy: NonNullable<ReturnType<typeof nativeResultLookupPolicy.getStore>>): never {
  // Before a new write is admitted (a retried request replays the retained result instead), the
  // route may only return what Model.edit returns; any other model read could show current data
  // to a caller who may only read the original result.
  const error = Object.assign(new Error('archimancy-command-lookup-only: a model was read outside Model.edit before a new write was admitted, '
    + 'for example after a retried request replayed its retained result. Return the value from inside Model.edit, '
    + 'and return that edit result from the route without reading models after it.'), { code: 'archimancy-command-lookup-only' });
  policy.denied?.(error);
  throw error;
}

const applicationNativeModelClients =
  new AsyncLocalStorage<Readonly<Record<string, ApplicationModelCommandParticipantClient>>>();
/** The readers installed around one managed callback, and that callback's lifetime. */
interface ApplicationNativeModelReadScope {
  readonly clients: Readonly<Record<string, ApplicationModelCommandParticipantClient>>;
  active: boolean;
}
const applicationNativeModelReadScope = new AsyncLocalStorage<ApplicationNativeModelReadScope>();
const applicationNativeModelReadClients = Object.freeze({
  getStore: () => applicationNativeModelReadScope.getStore()?.clients,
});
const applicationNativeModelTransactionRuntime =
  new AsyncLocalStorage<ApplicationNativeModelTransactionRuntime>();
const applicationNativeModelEditContext =
  new AsyncLocalStorage<ApplicationNativeModelEditContext>();

const applicationNativeModelMethodSymbol = Symbol.for(
  'archimancy.applicationNativeModelMethod',
);

export interface ApplicationNativeModelMethodDependency {
  readonly kind: 'applicationNativeModelMethod';
  readonly model: object;
  readonly modelName: string;
  readonly method: 'get' | 'find' | 'findPage' | 'count' | 'aggregate' | 'require' | 'edit' | 'insert' | 'delete' | 'deleteMany';
  readonly access: 'read' | 'write';
}

export interface ApplicationNativeModelEditWriteScope {
  readonly editModels: readonly string[];
  readonly createOnlyModels?: readonly string[];
}

const nativeModelEditWriteScopeSymbol = Symbol.for('archimancy.nativeModelEditWriteScope');

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/** @internal Reads compiler-attached per-edit write-model metadata from a Model.edit handler. */
export function readApplicationNativeModelEditWriteScope(
  handler: unknown,
): ApplicationNativeModelEditWriteScope | undefined {
  if (typeof handler !== 'function') return undefined;
  const raw: unknown = Reflect.get(handler, nativeModelEditWriteScopeSymbol);
  if (!raw || typeof raw !== 'object') return undefined;
  const editModels: unknown = Reflect.get(raw, 'editModels');
  if (!isStringArray(editModels)) return undefined;
  const rawCreateOnly: unknown = Reflect.get(raw, 'createOnlyModels');
  const createOnlyModels = isStringArray(rawCreateOnly) ? rawCreateOnly : undefined;
  return {
    editModels: [...editModels],
    ...(createOnlyModels ? { createOnlyModels: [...createOnlyModels] } : {}),
  };
}

export interface ApplicationNativeModelTransactionRequest<
  TValue extends object = object,
  TIdentity = unknown,
  TResult = unknown,
> {
  readonly model: string;
  readonly identity: TIdentity;
  /** @internal Snapshot of the existing Model.edit database-clock option. */
  readonly protectedRecordingTime?: boolean;
  /** Snapshotted override of the owning business attempt, not transport delivery. */
  readonly idempotencyKey?: string;
  /** @internal Per-edit write scope attached by the compiler so unrelated handler-level writeModels stay shared. */
  readonly editWriteScope?: ApplicationNativeModelEditWriteScope;
  readonly handler: (
    target: TValue & ApplicationNativeModelEditTarget<TValue, TIdentity>,
    context: ApplicationNativeModelEditContext,
  ) => TResult | Promise<TResult>;
}

/**
 * Runtime-owned identity and evaluation time for one durable native edit.
 *
 * `now` is the command envelope's recorded time, captured before transaction
 * retries. Application payloads cannot override this context.
 */
export interface ApplicationNativeModelEditContext {
  readonly commandId: string;
  /** Immutable owning edit key; legacy injected contexts may omit it. */
  readonly idempotencyKey?: string;
  readonly attempt: number;
  readonly now: string;
  /** Immutable fact of the owning edit boundary; omitted legacy contexts are unprotected. */
  readonly protectedRecordingTime?: boolean;
  /** Protected SQL millisecond clock; seals the settled business-lock phase. */
  recordingTime(): Promise<string>;
  id(scope?: string): string;
}

/**
 * Trigger-owned runtime lowering for an inferred Model.edit(...) boundary.
 * Implementations must enter the framework's durable command transaction;
 * this is deliberately not a public application authoring abstraction.
 */
export interface ApplicationNativeModelTransactionRuntime {
  /** A `Model.insert` outside a Model.edit: one durable create command of the trigger. */
  insert?(request: { readonly model: string; readonly id: string; readonly spec: object }): Promise<ApplicationModelObject<object, object>>;
  /** A `Model.delete` or `Model.deleteMany` (its input): the model's delete command, run by the trigger. */
  delete?(request: { readonly model: string; readonly input: object }): Promise<object>;
  edit<TValue extends object, TIdentity, TResult>(
    request: ApplicationNativeModelTransactionRequest<
      TValue,
      TIdentity,
      TResult
    >,
  ): Promise<TResult>;
}

/**
 * Framework-owned semantic metadata attached to promoted-model methods.
 *
 * The compiler follows ordinary helper calls and eventually reaches these
 * leaves. Keeping the model object here lets every registration family infer
 * the exact application binding without asking authors to repeat participant
 * arrays or model names.
 */
export function bindApplicationNativeModelMethod(
  method: (...args: never[]) => unknown,
  dependency: ApplicationNativeModelMethodDependency,
): void {
  Object.defineProperty(method, applicationNativeModelMethodSymbol, {
    value: Object.freeze(dependency),
    enumerable: false,
    configurable: false,
    writable: false,
  });
}

export function applicationNativeModelMethodDependencyFor(
  value: unknown,
): ApplicationNativeModelMethodDependency | undefined {
  if (typeof value !== 'function') return undefined;
  const dependency = Reflect.get(value, applicationNativeModelMethodSymbol);
  if (
    !dependency
    || typeof dependency !== 'object'
    || Reflect.get(dependency, 'kind') !== 'applicationNativeModelMethod'
  ) {
    return undefined;
  }
  // typecast: the private symbol and stable discriminant prove the immutable compiler-owned metadata shape.
  return dependency as ApplicationNativeModelMethodDependency;
}

/** Installs the transaction-scoped clients behind direct promoted-model reads. */
export function withApplicationNativeModelClients<TResult>(
  clients: Readonly<Record<string, ApplicationModelCommandParticipantClient>>,
  operation: () => TResult,
): TResult {
  return applicationNativeModelClients.run(clients, operation);
}

/**
 * Installs the lock-free model readers of one managed callback (a route, a
 * feed page, a stream processor, a workflow task, an agent tool). The callback
 * owns the readers' lifetime: a `findPage` continuation they issue belongs to
 * this one invocation and is refused once the callback has settled.
 */
export function withApplicationNativeModelReadClients<TResult>(
  clients: Readonly<Record<string, ApplicationModelCommandParticipantClient>>,
  operation: () => TResult,
): TResult {
  const scope: ApplicationNativeModelReadScope = { clients, active: true };
  return applicationNativeModelReadScope.run(scope, () => {
    let result: TResult;
    try { result = operation(); } catch (error) { scope.active = false; throw error; }
    if (result !== null && typeof result === 'object' && typeof Reflect.get(result, 'then') === 'function') {
      // typecast: a thenable result settles to the same value; only the readers' lifetime ends with it.
      return Promise.resolve(result).finally(() => { scope.active = false; }) as TResult;
    }
    scope.active = false;
    return result;
  });
}

/**
 * @internal The invocation that installed `client` as the reader of `model`, while its callback runs. A framework
 * reader pages only inside it, so its continuations never outlive the callback or cross into another invocation.
 */
export function activeApplicationNativeModelReadScope(model: string, client: ApplicationModelCommandParticipantClient): object | undefined {
  const scope = applicationNativeModelReadScope.getStore();
  return scope?.active && scope.clients[model] === client ? scope : undefined;
}

/** Installs one trigger-scoped lowering behind direct Model.edit(...) calls. */
export function withApplicationNativeModelTransactionRuntime<TResult>(
  runtime: ApplicationNativeModelTransactionRuntime,
  operation: () => TResult,
): TResult {
  return applicationNativeModelTransactionRuntime.run(runtime, operation);
}

/** Installs the durable command identity/time behind native edit closures. */
export function withApplicationNativeModelEditContext<TResult>(
  context: ApplicationNativeModelEditContext,
  operation: () => TResult,
): TResult {
  return applicationNativeModelEditContext.run(
    Object.freeze({ ...context }),
    operation,
  );
}

export async function getApplicationNativeModelObject(
  model: string,
  identity: unknown,
  options?: { readonly forEdit?: boolean },
): Promise<ApplicationModelObject<object, object> | undefined> {
  const client = requiredClient(model);
  return client.get({ id: nativeModelTransportIdentity(client, identity, model, 'get') }, options);
}

export async function findApplicationNativeModelObjects(
  model: string,
  options: ApplicationModelQueryOptions<object> & { readonly limit: number },
): Promise<ApplicationModelQueryPage<object, object>> {
  return requiredClient(model).query(options);
}

export async function countApplicationNativeModelObjects(
  model: string,
  options?: ApplicationModelCountOptions<object>,
): Promise<number> {
  const client = requiredClient(model);
  if (typeof client.count !== 'function') {
    throw new Error(
      `archimancy-command-participant-count-unsupported: Model ${model} client does not support count(...).`,
    );
  }
  return client.count(options);
}

export async function aggregateApplicationNativeModelObjects(
  model: string,
  options?: ApplicationModelAggregateOptions<object, string, string>,
): Promise<readonly ApplicationModelAggregateGroup<object, string, string>[]> {
  const client = requiredClient(model);
  if (typeof client.aggregate !== 'function') {
    throw new Error(
      `archimancy-command-participant-aggregate-unsupported: Model ${model} client does not support aggregate(...).`,
    );
  }
  return client.aggregate(options);
}

const applicationNativeModelTransactionReaders = new WeakSet<ApplicationModelCommandParticipantClient>();
/** @internal Only the framework's reader constructor marks its readers; they page inside the installing invocation. */
export function bindApplicationNativeModelTransactionReader<T extends ApplicationModelCommandParticipantClient>(client: T): T {
  applicationNativeModelTransactionReaders.add(client);
  return client;
}

/**
 * Framework-bound paging only. A command participant pages; so does a reader
 * the framework constructed for the running invocation (its own transaction
 * for a feed page, a short read transaction per page otherwise). Any other
 * read client refuses, whatever methods it carries.
 */
export async function findPageApplicationNativeModelObjects(
  model: string,
  options: ApplicationModelFindPageOptions<object>,
): Promise<ApplicationModelFindPage<ApplicationModelObject<object, object>>> {
  const lookup = nativeResultLookupPolicy.getStore();
  if (lookup && !lookup.allowed() && !nativeModelReadOnlyPolicy.getStore()) rejectNativeModelLookup(lookup);
  const reader = applicationNativeModelReadClients.getStore()?.[model];
  const client = nativeModelReadOnlyPolicy.getStore() ? undefined
    : applicationNativeModelClients.getStore()?.[model] ?? (reader && applicationNativeModelTransactionReaders.has(reader) ? reader : undefined);
  if (!client || typeof client.findPage !== 'function') throw createApplicationExecutionContractError(
    'COMMAND_PARTICIPANT_PAGE_TRANSACTION_REQUIRED',
    'archimancy-command-participant-page-transaction-required: Native participant paging requires an active command transaction.',
  );
  return client.findPage(options);
}

export async function insertApplicationNativeModelObject<
  TValue extends object,
  TIdentity,
>(
  model: string,
  value: TValue,
  logicalIdentity?: TIdentity,
  transportIdentity?: string,
): Promise<{ readonly identity: TIdentity; readonly value: TValue; readonly revision?: string }> {
  if (nativeModelReadOnlyPolicy.getStore()) throw new Error('archimancy-model-policy-write-forbidden');
  const client = requiredClient(model);
  const metadata = nativeIdentityRuntime.get(client);
  const logical = logicalIdentity
    ?? (metadata ? withNativeIdentitySubject(model, 'create', () => nativeIdentityFromRow(metadata.identity, value)) : Reflect.get(value, 'id'));
  const identity = transportIdentity ?? (metadata ? nativeModelTransportIdentity(client, logical, model, 'create') : Reflect.get(value, 'id'));
  if (typeof identity !== 'string' || !identity.length) {
    throw new Error(`Application model ${model} transaction insert requires a non-empty id.`);
  }
  // Inside a Model.edit the participant inserts in its transaction; otherwise the trigger's runtime runs a durable create.
  const runtime = applicationNativeModelClients.getStore()?.[model] ? undefined : applicationNativeModelTransactionRuntime.getStore();
  const created = runtime?.insert
    ? await runtime.insert(Object.freeze({ model, id: identity, spec: value }))
    : await client.create({ id: identity, spec: value });
  return {
    // typecast: the model handle's generic identity and value are the declared model schema's types, validated by the native write.
    identity: (logicalIdentity ?? nativeModelLogicalIdentity(client, created)) as TIdentity,
    // typecast: the created spec is the declared model value, validated by the native write.
    value: created.spec as TValue,
    ...(created.revision ? { revision: created.revision } : {}),
  };
}

/**
 * `Model.delete({ identity })` or `Model.deleteMany({ identities })` through a compiler-bound model handle: the
 * model's own delete command, run by the trigger's transaction runtime. Inside a Model.edit, delete the edited
 * row with `target.delete()`; another row is deleted after the edit.
 */
export async function deleteApplicationNativeModelObjects(model: string, input: object): Promise<object> {
  if (nativeModelReadOnlyPolicy.getStore()) throw new Error('archimancy-model-policy-write-forbidden');
  if (applicationNativeModelClients.getStore()?.[model]) {
    throw new Error(`archimancy-model-delete-inside-edit: ${model}.delete(...) was called inside a Model.edit. Delete the edited row with target.delete(), or call ${model}.delete(...) after the edit.`);
  }
  const runtime = applicationNativeModelTransactionRuntime.getStore();
  if (!runtime?.delete) throw unavailableApplicationNativeModel(model);
  return runtime.delete(Object.freeze({ model, input }));
}

export interface ApplicationNativeModelEditTarget<
  TValue extends object,
  TIdentity,
> {
  readonly identity: TIdentity;
  readonly revision?: string;
  readonly value: TValue;
  update(patch: import('./application-model-update-contract.js').ApplicationModelUpdatePatch<TValue>): Promise<void>;
  delete(): Promise<void>;
}

export type ApplicationNativeModelEditMethod<
  TValue extends object,
  TIdentity,
> = <TResult>(
  identity: TIdentity,
  handler: (
    target: TValue & ApplicationNativeModelEditTarget<TValue, TIdentity>,
    context: ApplicationNativeModelEditContext,
  ) => TResult | Promise<TResult>,
  options?: ApplicationNativeModelEditOptions,
) => Promise<TResult>;

/**
 * Opens one explicit native-model transaction and proves every declared
 * participant is bound to that same runtime transaction before the handler
 * can mutate anything. Maintained modules use this boundary when one durable
 * invariant spans rows in more than one promoted model.
 */
export function atomicApplicationNativeModelEdit<
  TValue extends object,
  TIdentity,
  TResult,
>(
  primary: ApplicationNativeModelEditMethod<TValue, TIdentity>,
  identity: TIdentity,
  participants: readonly ((...args: never[]) => unknown)[],
  handler: (
    target: TValue & ApplicationNativeModelEditTarget<TValue, TIdentity>,
    context: ApplicationNativeModelEditContext,
  ) => TResult | Promise<TResult>,
): Promise<TResult> {
  const primaryDependency = applicationNativeModelMethodDependencyFor(primary);
  if (primaryDependency?.method !== 'edit' || primaryDependency.access !== 'write') {
    throw new Error('Application atomic model edit requires a promoted Model.edit method as its primary transaction authority.');
  }
  const participantDependencies = participants.map((participant) => {
    const dependency = applicationNativeModelMethodDependencyFor(participant);
    if (!dependency) {
      throw new Error('Application atomic model edit participants must be promoted model methods.');
    }
    return dependency;
  });
  return primary(identity, async (target, context) => {
    const clients = applicationNativeModelClients.getStore();
    if (!clients?.[primaryDependency.modelName]) {
      throw new Error(`Application atomic model edit primary ${primaryDependency.modelName} is not bound to the active transaction.`);
    }
    for (const dependency of participantDependencies) {
      if (!clients[dependency.modelName]) {
        throw new Error(`Application atomic model edit participant ${dependency.modelName} is not bound to the active transaction.`);
      }
    }
    return handler(target, context);
  });
}

export async function requireApplicationNativeModelObject<
  TValue extends object,
  TIdentity,
>(
  model: string,
  identity: TIdentity,
  options?: ApplicationModelParticipantReadOptions,
): Promise<ApplicationModelObject<TValue, object>> {
  const client = requiredClient(model);
  const value = await client.get({ id: nativeModelTransportIdentity(client, identity, model, 'require') }, options);
  if (!value) {
    throw new Error(
      `Application model ${model} has no object with identity ${JSON.stringify(identity)}.`,
    );
  }
  // typecast: the matching promoted-model client erases only this binding's value generic.
  return value as ApplicationModelObject<TValue, object>;
}

export async function editApplicationNativeModelObject<
  TValue extends object,
  TIdentity,
  TResult,
>(
  model: string,
  identity: TIdentity,
  handler: (
    target: TValue & ApplicationNativeModelEditTarget<TValue, TIdentity>,
    context: ApplicationNativeModelEditContext,
  ) => TResult | Promise<TResult>,
  transportIdentity?: string,
  protectedRecordingTime = false,
  options?: ApplicationNativeModelEditOptions,
): Promise<TResult> {
  const selected = snapshotNativeModelEditOptions(options);
  protectedRecordingTime ||= selected.protectedRecordingTime;
  const idempotencyKey = selected.idempotencyKey;
  if (nativeModelReadOnlyPolicy.getStore()) throw new Error('archimancy-model-policy-write-forbidden');
  const client = applicationNativeModelClients.getStore()?.[model];
  if (!client) {
    const runtime = applicationNativeModelTransactionRuntime.getStore();
    if (!runtime) {
      throw unavailableApplicationNativeModel(model);
    }
    const editWriteScope = readApplicationNativeModelEditWriteScope(handler);
    return runtime.edit(Object.freeze({ model, identity, handler, ...(protectedRecordingTime ? { protectedRecordingTime: true } : {}),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...(editWriteScope ? { editWriteScope } : {}) }));
  }
  if (idempotencyKey !== undefined && idempotencyKey !== applicationNativeModelEditContext.getStore()?.idempotencyKey) {
    throw new Error('archimancy-model-edit-idempotency-key-boundary-mismatch');
  }
  // An active participant edit borrows the outer policy. A nested option
  // cannot retroactively protect earlier effects in a legacy boundary.
  if (protectedRecordingTime && applicationNativeModelEditContext.getStore()?.protectedRecordingTime !== true) {
    throw new Error('archimancy-recording-clock-protected-boundary-required');
  }
  const pointIdentity = nativeModelTransportIdentity(client, transportIdentity ?? identity, model, 'edit');
  // The edit reads its own target for edit, so its update or delete never upgrades a shared read.
  const current = await requireApplicationNativeModelObject<TValue, string>(model, pointIdentity, { forEdit: true });
  // typecast: the preceding model-bound require restored TValue before this enumerable copy.
  let value = { ...current.spec } as TValue;
  let revision = current.revision;
  let deleted = false;
  // typecast: the spread supplies TValue and defineProperties installs all edit capabilities before escape.
  const target = { ...value } as TValue &
    ApplicationNativeModelEditTarget<TValue, TIdentity>;
  Object.defineProperties(target, {
    identity: { value: nativeIdentityRuntime.has(client) ? nativeModelLogicalIdentity(client, current) : identity, enumerable: false },
    revision: { get: () => revision, enumerable: false },
    value: { get: () => value, enumerable: false },
    update: {
      enumerable: false,
      value: async (patch: Partial<TValue>) => {
        if (deleted) {
          throw new Error(
            `Application model ${model} object ${JSON.stringify(identity)} was already deleted in this transaction.`,
          );
        }
        const updated = await client.patch(
          { id: pointIdentity },
          { spec: patch },
        );
        // typecast: this model-bound participant returns TValue after its transaction write.
        value = { ...updated.spec } as TValue;
        revision = updated.revision;
        for (const [key, next] of Object.entries(value)) {
          Reflect.set(target, key, next);
        }
      },
    },
    delete: {
      enumerable: false,
      value: async () => {
        if (deleted) return;
        await client.delete({ id: pointIdentity });
        deleted = true;
      },
    },
  });
  return handler(target, currentApplicationNativeModelEditContext());
}

export function currentApplicationNativeModelEditContext(): ApplicationNativeModelEditContext {
  const context = applicationNativeModelEditContext.getStore();
  if (context) return context;
  return unavailableApplicationNativeModelEditContext;
}

const unavailableApplicationNativeModelEditContext: ApplicationNativeModelEditContext = Object.freeze({
  get commandId(): string {
    throw unavailableApplicationNativeModelEditContextError();
  },
  get attempt(): number {
    throw unavailableApplicationNativeModelEditContextError();
  },
  get now(): string {
    throw unavailableApplicationNativeModelEditContextError();
  },
  async recordingTime(): Promise<string> {
    throw unavailableApplicationNativeModelEditContextError();
  },
  id(): string {
    throw unavailableApplicationNativeModelEditContextError();
  },
});

function unavailableApplicationNativeModelEditContextError(): Error {
  return new Error(
    'Application native model edit context is available only inside a managed durable operation.',
  );
}

function requiredClient(model: string): ApplicationModelCommandParticipantClient {
  const lookup = nativeResultLookupPolicy.getStore();
  if (lookup && !lookup.allowed() && !nativeModelReadOnlyPolicy.getStore()) rejectNativeModelLookup(lookup);
  const client = nativeModelReadOnlyPolicy.getStore()
    ? applicationNativeModelReadClients.getStore()?.[model]
    : applicationNativeModelClients.getStore()?.[model] ?? applicationNativeModelReadClients.getStore()?.[model];
  if (!client) {
    throw unavailableApplicationNativeModel(model);
  }
  return client;
}

function unavailableApplicationNativeModel(model: string): Error {
  return new Error(
    `Application model ${model} is not available in this managed transaction. `
    + 'Call the promoted model directly inside the authored handler so the compiler can infer it.',
  );
}

/** Existing Model.edit third options; values are captured once before dispatch. */
export interface ApplicationNativeModelEditOptions {
  readonly recordingTime?: 'database';
  readonly idempotencyKey?: string;
}
/** @internal Kernel validates a request snapshot before computing lookup scope. */
export function validateNativeModelEditIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 256 || value !== value.trim() || /[\0\r\n]/u.test(value)) {
    throw new Error('archimancy-model-edit-idempotency-key-option-invalid');
  }
  return value;
}
function snapshotNativeModelEditOptions(options: ApplicationNativeModelEditOptions | undefined) {
  if (options === undefined) return { protectedRecordingTime: false, idempotencyKey: undefined };
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('archimancy-model-edit-recording-time-option-invalid');
  const keys = Reflect.ownKeys(options);
  if (!keys.length || keys.some(key => key !== 'recordingTime' && key !== 'idempotencyKey')) throw new Error('archimancy-model-edit-recording-time-option-invalid');
  const recordingTime = keys.includes('recordingTime') ? options.recordingTime : undefined;
  const key = keys.includes('idempotencyKey') ? options.idempotencyKey : undefined;
  if (keys.includes('recordingTime') && recordingTime !== 'database') throw new Error('archimancy-model-edit-recording-time-option-invalid');
  return { protectedRecordingTime: recordingTime === 'database',
    idempotencyKey: keys.includes('idempotencyKey') ? validateNativeModelEditIdempotencyKey(key) : undefined };
}
const nativeIdentityRuntime = new WeakMap<ApplicationModelCommandParticipantClient, {
  readonly identity: NativeIdentityContract; readonly logicalType?: string;
}>();
/** @internal Only owning runtime client constructors bind this metadata. */
export function bindApplicationNativeModelIdentity<T extends ApplicationModelCommandParticipantClient>(
  client: T, identity: NativeIdentityContract, logicalType?: string,
): T {
  const snapshot = structuredClone(identity);
  if (snapshot.tuple) nativeIdentityFields(snapshot);
  const existing = nativeIdentityRuntime.get(client);
  if (existing) {
    if (JSON.stringify(existing.identity) !== JSON.stringify(snapshot) || existing.logicalType !== logicalType) throw new Error('archimancy-native-client-identity-conflict');
    return client;
  }
  nativeIdentityRuntime.set(client, Object.freeze({ identity: snapshot, ...(logicalType === undefined ? {} : { logicalType }) }));
  return client;
}
function nativeModelTransportIdentity(
  client: ApplicationModelCommandParticipantClient,
  identity: unknown,
  model: string,
  operation: string,
): string {
  const metadata = nativeIdentityRuntime.get(client);
  if (!metadata) return String(identity);
  return withNativeIdentitySubject(model, operation, () => {
    if (metadata.identity.tuple && typeof identity === 'string') {
      // Compatibility for public wrappers that already passed an encoded key.
      // Only the exact declared codec may recognize it; untagged strings refuse.
      decodeNativeIdentity(metadata.identity, identity); return identity;
    }
    return encodeNativeIdentity(metadata.identity, identity);
  });
}
function nativeModelLogicalIdentity(client: ApplicationModelCommandParticipantClient, value: ApplicationModelObject<object, object>): unknown {
  const metadata = nativeIdentityRuntime.get(client);
  if (!metadata) return value.id;
  const logical = nativeIdentityFromRow(metadata.identity, value.spec);
  if (logical === undefined || encodeNativeIdentity(metadata.identity, logical) !== value.id
    || (!metadata.identity.tuple && ((metadata.logicalType === 'number' && (typeof logical !== 'number' || !Number.isFinite(logical)))
      || (metadata.logicalType === 'string' && typeof logical !== 'string')))) throw new Error('archimancy-native-model-snapshot-identity-mismatch');
  return logical;
}
function presentNativeModelSnapshot(
  name: string,
  value: ApplicationModelObject<object, object>,
) {
  const spec = value.spec;
  const revision = value.revision;
  const captured = { id: value.id, spec, ...(revision ? { revision } : {}) };
  return {
    identity: nativeModelLogicalIdentity(requiredClient(name), captured),
    value: spec,
    ...(revision ? { revision } : {}),
  };
}

function nativeModelSnapshot(
  name: string,
  value: ApplicationModelObject<object, object> | undefined,
) {
  return value ? presentNativeModelSnapshot(name, value) : undefined;
}

function buildApplicationNativeModelReadHandle(name: string) {
  const handle = Object.freeze({
    get: async (identity: unknown) =>
      nativeModelSnapshot(name, await getApplicationNativeModelObject(name, identity)),
    find: async (options: ApplicationModelQueryOptions<object> & { readonly limit: number }) =>
      (await findApplicationNativeModelObjects(name, options)).items.map(value => presentNativeModelSnapshot(name, value)),
    findPage: async (options: ApplicationModelFindPageOptions<object>) => {
      const page = await findPageApplicationNativeModelObjects(name, options);
      return {
        items: page.items.map(value => presentNativeModelSnapshot(name, value)),
        ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
      };
    },
    count: async (options?: ApplicationModelCountOptions<object>) =>
      countApplicationNativeModelObjects(name, options),
    aggregate: async (options?: ApplicationModelAggregateOptions<object, string, string>) =>
      aggregateApplicationNativeModelObjects(name, options),
    require: async (identity: unknown) =>
      presentNativeModelSnapshot(name, await requireApplicationNativeModelObject(name, identity)),
  } satisfies Record<ApplicationNativeModelReadMethod, unknown>);
  for (const method of applicationNativeModelReadMethods) {
    // typecast: bindApplicationNativeModelMethod attaches non-enumerable metadata without calling the method.
    bindApplicationNativeModelMethod(handle[method] as (...args: never[]) => unknown, {
      kind: 'applicationNativeModelMethod',
      model: handle,
      modelName: name,
      method,
      access: 'read',
    });
  }
  return handle;
}

const nativeModelReadHandleCache = new Map<string, ReturnType<typeof buildApplicationNativeModelReadHandle>>();

/** @internal Read-only native model facade (`get`, `find`, `findPage`, `count`, `aggregate`, `require`). */
export function createApplicationNativeModelReadHandle(name: string) {
  const existing = nativeModelReadHandleCache.get(name);
  if (existing) return existing;
  const handle = buildApplicationNativeModelReadHandle(name);
  nativeModelReadHandleCache.set(name, handle);
  return handle;
}

/**
 * @internal Attaches runtime-safe `$model` metadata and read-only native model
 * methods (`get`, `find`, `findPage`, `count`, `aggregate`, `require`) onto a Drizzle table copy
 * without mutating the source table or introducing enumerable properties.
 */
export function createApplicationQueryModelHandle<TTable extends object>(
  table: TTable,
  facet: Readonly<Record<string, unknown>>,
): TTable {
  const name = typeof facet.name === 'string' ? facet.name : undefined;
  const readHandle = name ? createApplicationNativeModelReadHandle(name) : undefined;
  const descriptors: PropertyDescriptorMap = {
    ...Object.getOwnPropertyDescriptors(table),
    $model: {
      value: Object.freeze(facet),
      enumerable: false,
      configurable: true,
      writable: false,
    },
  };
  if (readHandle) {
    for (const method of applicationNativeModelReadMethods) {
      const existing = descriptors[method];
      if (!existing || !existing.enumerable) {
        descriptors[method] = {
          value: readHandle[method],
          enumerable: false,
          configurable: true,
          writable: false,
        };
      }
    }
  }
  return Object.create(Object.getPrototypeOf(table), descriptors);
}

function buildApplicationNativeModelHandle(name: string) {
  const readHandle = createApplicationNativeModelReadHandle(name);
  const handle = Object.freeze({
    ...readHandle,
    insert: (value: object) => insertApplicationNativeModelObject(name, value),
    // Model.delete and Model.deleteMany are one delete command; the input selects one row or a bounded list.
    delete: (input: object) => deleteApplicationNativeModelObjects(name, input),
    deleteMany: (input: object) => deleteApplicationNativeModelObjects(name, input),
    edit: <TValue extends object, TIdentity, TResult>(identity: TIdentity,
      handler: (target: TValue & ApplicationNativeModelEditTarget<TValue, TIdentity>, context: ApplicationNativeModelEditContext) => TResult | Promise<TResult>,
      options?: ApplicationNativeModelEditOptions) => editApplicationNativeModelObject(name, identity, handler, undefined, false, options),
  } satisfies Record<ApplicationNativeModelMethod, unknown>);
  for (const method of ['insert', 'delete', 'deleteMany', 'edit'] as const) {
    // typecast: bindApplicationNativeModelMethod attaches non-enumerable metadata without calling the method.
    bindApplicationNativeModelMethod(handle[method] as (...args: never[]) => unknown, {
      kind: 'applicationNativeModelMethod',
      model: handle,
      modelName: name,
      method,
      access: 'write',
    });
  }
  return handle;
}

const nativeModelHandleCache = new Map<string, ReturnType<typeof buildApplicationNativeModelHandle>>();

/** @internal One emitted native facade; row.id remains the internal transport key. */
export function createApplicationNativeModelHandle(name: string) {
  const existing = nativeModelHandleCache.get(name);
  if (existing) return existing;
  const handle = buildApplicationNativeModelHandle(name);
  nativeModelHandleCache.set(name, handle);
  return handle;
}
