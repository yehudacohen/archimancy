// typecast-file-boundary: Serialized callback metadata is reflected from user closures and validated at this compiler boundary.
import { canonicalJsonV1String, type ApplicationHandlerDependencies } from '@archimancy/core';
import { applicationCallbackRequiresFlatAlias } from './application-callback-alias.js';
import { applicationCallbackSourceMatchesRuntime } from './application-callback-source-equivalence.js';
import { applicationCompiledRuntime } from './application-compiled-runtime.js';
import { applicationFeedIdentityOf } from './application-feed-identity.js';
import {
  type ApplicationCallableProviderDependency,
  applicationCallableProviderDependencies,
  applicationCallableRuntimeFor,
  applicationProviderDependenciesFor,
} from './application-provider-dependencies.js';
import {
  type ApplicationRouteSourceLocation,
  analyzeApplicationServerRouteSource,
  ApplicationCallbackClosureError,
  applicationRouteSourceDependencies,
  extractApplicationCallArgumentSource,
  extractApplicationCallObjectFunctionSource,
  normalizeSerializableFunctionSource,
  serializedCallbackClosureMessage,
  transpileApplicationCallbackExpression,
  unsupportedRouteFreeIdentifiers,
} from './application-route-source.js';
import { applicationNativeModelMethodDependencyFor } from './native-model-execution.js';

export interface SerializedApplicationCallback {
  readonly source: string;
  readonly dependencies?: {
    readonly source: string;
    readonly analysisSource?: string;
    readonly resolveDir: string;
    readonly preparationKey?: string;
    readonly queryDatabaseCapture?: NonNullable<ApplicationHandlerDependencies['queryDatabaseCapture']>;
    readonly queryDatabaseModuleCapture?: NonNullable<ApplicationHandlerDependencies['queryDatabaseModuleCapture']>;
  /** @internal Ordered pure resolver inputs, independently re-proven before replay. */
  readonly preparationInput?: {
    readonly bindingNames: readonly string[];
    readonly providerNodeIds: readonly string[];
  };
  };
  readonly location?: ApplicationRouteSourceLocation;
  readonly unresolved?: readonly string[];
}

/** A closed callback can run from its source alone. Keep the locator whenever
 * the compiler still needs the originating file to resolve dependencies. */
export function portableClosedApplicationCallback(callback: SerializedApplicationCallback): SerializedApplicationCallback {
  if (!callback.location || callback.dependencies || callback.unresolved) return callback;
  const { location: _location, ...portable } = callback;
  return portable;
}

const callbackCache = new WeakMap<(...args: never[]) => unknown, Map<string, SerializedApplicationCallback>>();

export interface InstrumentedApplicationCallbackSource {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly name?: string;
  readonly source?: string;
  /** Framework-generated self-contained source that has already crossed the closure boundary. */
  readonly generated?: boolean;
  readonly registrar?: string;
  readonly property?: string;
  /** Compiler-owned getters for enclosing HTTP factory parameters. */
  readonly lexicalParameters?: Readonly<Record<string, unknown>>;
  /** Exact inline query callsite values, compared by identity and never serialized. */
  readonly queryDatabases?: Readonly<Record<string, unknown>>;
  /** Relative named import owned by the query source module. */
  readonly queryDatabaseImport?: Readonly<{ local: string; imported: string; specifier: string; value: unknown }>;
}

export interface InstrumentedApplicationCallbackDependency {
  readonly identifier: string;
  readonly value: unknown;
  readonly awaited: boolean;
  readonly returned: boolean;
  /** Exact object-store methods invoked through this dependency. */
  readonly objectOperations?: readonly ('put' | 'get' | 'head' | 'delete')[];
  /** A module value passed as a call argument; kept only when it is a framework handle or holds models
   * (see `retainedApplicationArgument`). */
  readonly argument?: boolean;
  /** Held only inside a literal argument, with an import of its module as its root. */
  readonly importedNested?: boolean;
}

const modelMethodNames = ['get', 'find', 'findPage', 'count', 'aggregate', 'require', 'edit', 'insert'] as const;

/**
 * Whether a captured argument value is, or contains through plain records, arrays, Maps, Sets or class instances,
 * a promoted model or model method. The transaction inference binds such a record model by model (or refuses it); any other
 * argument value is ordinary data and stays out of the dependency graph.
 */
function holdsApplicationModels(value: unknown, depth = 0, seen = new Set<unknown>()): boolean {
  if (applicationNativeModelMethodDependencyFor(value)) return true;
  if (value === null || typeof value !== 'object' || seen.has(value) || depth > 5) return false;
  seen.add(value);
  // An exotic value (a proxy, a getter that throws) is not a model container.
  const method = (name: string): unknown => { try { return Reflect.get(value, name); } catch { return undefined; } };
  if (modelMethodNames.some(name => applicationNativeModelMethodDependencyFor(method(name)))) return true;
  // A plain record, an array or an application class instance holds models through its own data fields (the
  // transaction inference refuses an instance: the generated worker cannot rebuild it around model handles).
  // A framework handle (a string `kind` discriminant) is classified by its own registrar, not as data.
  const values = value instanceof Map ? [...value.values()]
    : value instanceof Set ? [...value]
      : typeof Object.getOwnPropertyDescriptor(value, 'kind')?.value !== 'string'
        ? Object.values(Object.getOwnPropertyDescriptors(value)).flatMap(descriptor => 'value' in descriptor && descriptor.enumerable ? [descriptor.value] : [])
        : [];
  return values.some(entry => holdsApplicationModels(entry, depth + 1, seen));
}

/** A framework handle (feed, query, workflow, task, job, ...): an object or function with its own string `kind`
 * discriminant. Its registrar classifies it, exactly as when the callback calls the handle directly. */
function applicationFrameworkHandle(value: unknown): boolean {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  try { return typeof Object.getOwnPropertyDescriptor(value, 'kind')?.value === 'string'; } catch { return false; }
}

/**
 * Whether a value handed to a helper the analysis cannot follow stays a dependency. The helper may call a framework
 * handle it receives (`resync(Feed)` calling `feed.resync()`) or use the models a value holds; any other argument value
 * is ordinary data and stays out of the dependency graph.
 */
function retainedApplicationArgument(value: unknown): boolean {
  return applicationFrameworkHandle(value)
    || holdsApplicationModels(value)
    || applicationProviderDependenciesFor(value).length > 0;
}

export interface ExpandedApplicationCallbackDependencies {
  readonly calls: readonly unknown[];
  readonly bindings: Readonly<Record<string, unknown>>;
  /** Bindings captured only as a value handed to a helper the analysis cannot follow. */
  readonly argumentBindings: readonly string[];
  /** Argument bindings held only inside literal arguments, each an import of the capturing module. */
  readonly importedNestedBindings?: readonly string[];
  readonly awaited: Readonly<Record<string, unknown>>;
  readonly callables: readonly {
    readonly identifier: string;
    readonly runtime: 'notifications.request.v1' | 'notifications.status.v1';
    readonly dependencies: readonly string[];
  }[];
  /** Exact provider-operation aliases observed before helper expansion. */
  readonly providerBindings: readonly ApplicationCallableProviderDependency[];
  /** Exact object-store method authority preserved through helper expansion. */
  readonly objectOperations: Readonly<
    Record<string, readonly ('put' | 'get' | 'head' | 'delete')[]>
  >;
  readonly provenance: readonly {
    readonly identifier: string;
    readonly helperPath: readonly string[];
    readonly source?: InstrumentedApplicationCallbackSource;
  }[];
}

const applicationCallbackDependenciesSymbol = Symbol.for(
  'archimancy.applicationCallbackDependencies',
);

/**
 * Resolves compiler-instrumented helper call graphs to their application
 * capability leaves. Metadata stays attached to the authored functions, so an
 * imported callback can carry dependencies that are private to its module
 * without leaking aliases into the importing application.
 */
export function expandApplicationCallbackDependencies(options: {
  readonly calls?: readonly unknown[] | undefined;
  readonly bindings?: Readonly<Record<string, unknown>> | undefined;
  readonly awaited?: Readonly<Record<string, unknown>> | undefined;
  /** Bindings an earlier expansion found only as argument captures (its `argumentBindings`), kept so on replay. */
  readonly argumentBindings?: readonly string[] | undefined;
  /** Of those, the ones held only inside literal arguments as imports (its `importedNestedBindings`). */
  readonly importedNestedBindings?: readonly string[] | undefined;
}): ExpandedApplicationCallbackDependencies {
  const leaves: {
    readonly dependency: InstrumentedApplicationCallbackDependency;
    readonly lexicalOwner: unknown;
    readonly runtimeAliasRequired: boolean;
  }[] = [];
  const provenance: {
    readonly identifier: string;
    readonly helperPath: readonly string[];
    readonly source?: InstrumentedApplicationCallbackSource;
  }[] = [];
  const callables: {
    readonly identifier: string;
    readonly runtime: 'notifications.request.v1' | 'notifications.status.v1';
    readonly dependencies: readonly string[];
  }[] = [];
  const providerBindings: ApplicationCallableProviderDependency[] = [];
  const roots: InstrumentedApplicationCallbackDependency[] = [];
  const boundValues = new Set(Object.values(options.bindings ?? {}));
  const replayedArguments = new Set(options.argumentBindings ?? []);
  const replayedImportedNested = new Set(options.importedNestedBindings ?? []);
  for (const [identifier, value] of Object.entries(options.bindings ?? {})) {
    roots.push({
      identifier,
      value,
      awaited: Object.values(options.awaited ?? {}).includes(value),
      returned: false,
      ...(replayedArguments.has(identifier) ? { argument: true } : {}),
      ...(replayedArguments.has(identifier) && replayedImportedNested.has(identifier) ? { importedNested: true } : {}),
    });
  }
  for (const [identifier, value] of Object.entries(options.awaited ?? {})) {
    if (boundValues.has(value)) continue;
    roots.push({ identifier, value, awaited: true, returned: false });
    boundValues.add(value);
  }
  for (const [index, value] of (options.calls ?? []).entries()) {
    if (boundValues.has(value)) continue;
    roots.push({
      identifier: `generatedCall${index + 1}`,
      value,
      awaited: false,
      returned: false,
    });
  }

  const visiting = new Set<unknown>();
  const visit = (
    dependency: InstrumentedApplicationCallbackDependency,
    inheritedAwaited: boolean,
    helperPath: readonly string[],
    lexicalOwner?: unknown,
    runtimeAliasRequired = false,
  ): void => {
    if (dependency.argument && !retainedApplicationArgument(dependency.value)) return;
    const directProviderBindings = applicationCallableProviderDependencies({
      [dependency.identifier]: dependency.value,
    });
    providerBindings.push(...directProviderBindings);
    const declarationSource = instrumentedApplicationCallbackDeclarationSource(dependency.value);
    if (declarationSource) {
      provenance.push({
        identifier: dependency.identifier,
        helperPath,
        source: declarationSource,
      });
    }
    const metadata = instrumentedApplicationCallbackDependencies(
      dependency.value,
    );
    // A public provider operation is already the executable leaf. Its
    // callback metadata points back to the provider binding solely so the
    // operation can carry portable ownership metadata. Recursing into that
    // implementation detail both exposes a value the generated worker never
    // executes and aliases every provider's first dependency as
    // `providerDependency1`, making two ordinary provider calls collide.
    if (!metadata || directProviderBindings.some((binding) => binding.operation)) {
      leaves.push({
        dependency: {
          ...dependency,
          awaited: dependency.awaited || inheritedAwaited,
        },
        lexicalOwner,
        runtimeAliasRequired,
      });
      const source = declarationSource ?? ((typeof dependency.value === 'function')
        ? instrumentedApplicationCallbackSource(dependency.value as (...args: never[]) => unknown)
        : undefined);
      provenance.push({
        identifier: dependency.identifier,
        helperPath,
        ...(source ? { source } : {}),
      });
      return;
    }
    if (visiting.has(dependency.value)) {
      throw new Error(
        `Application callback dependency graph contains a cycle through ${dependency.identifier}.`,
      );
    }
    const runtime = applicationCallableRuntimeFor(dependency.value);
    if (runtime && !/^generatedCall\d+$/.test(dependency.identifier)) {
      callables.push({
        identifier: dependency.identifier,
        runtime: runtime.id,
        dependencies: metadata.map((nested) => nested.identifier),
      });
    }
    visiting.add(dependency.value);
    for (const nested of metadata) {
      visit(
        nested,
        nested.awaited || (inheritedAwaited && nested.returned),
        [...helperPath, nested.identifier],
        dependency.value,
        runtimeAliasRequired || runtime !== undefined,
      );
    }
    visiting.delete(dependency.value);
  };
  for (const root of roots) visit(root, root.awaited, [root.identifier]);

  const calls: unknown[] = [];
  const bindings: Record<string, unknown> = {};
  const argumentBindings = new Set<string>();
  const importedNestedBindings = new Set<string>();
  const awaited: Record<string, unknown> = {};
  const objectOperations = new Map<
    string,
    Set<'put' | 'get' | 'head' | 'delete'>
  >();
  const seenValues = new Set<unknown>();
  const byIdentifier = new Map<string, typeof leaves>();
  for (const leaf of leaves) {
    const { dependency } = leaf;
    if (!seenValues.has(dependency.value)) {
      calls.push(dependency.value);
      seenValues.add(dependency.value);
    }
    const entries = byIdentifier.get(dependency.identifier) ?? [];
    entries.push(leaf);
    byIdentifier.set(dependency.identifier, entries);
  }
  const reservedIdentifiers = new Set(byIdentifier.keys());
  let lexicalIndex = 0;
  for (const [identifier, entries] of byIdentifier) {
    const values = new Set(entries.map(({ dependency }) => dependency.value));
    if (values.size > 1) {
      const owners = new Map<unknown, typeof entries>();
      for (const entry of entries) {
        const { dependency, lexicalOwner, runtimeAliasRequired } = entry;
        // Only opaque ordinary calls can retain helper-local aliases here.
        // Runtime factories and capability-bearing/decorated values keep the
        // existing closed flat-alias contract. This is not a purity or
        // execution-authority classification.
        if (
          typeof lexicalOwner !== 'function'
          || runtimeAliasRequired
          || !unadornedLexicalCallbackCallable(dependency.value)
          || (dependency.objectOperations?.length ?? 0) > 0
          || (owners.has(lexicalOwner) && owners.get(lexicalOwner)?.[0]?.dependency.value !== dependency.value)
        ) {
          const tdzHint = values.has(undefined)
            ? ` (observed undefined alongside an initialized binding; this usually indicates a declaration-order / temporal dead zone (TDZ) capture — declare ${identifier} before every callback registration that references it)`
            : '';
          throw new Error(
            `Application callback dependency identifier ${identifier} resolves to multiple values${tdzHint}.`,
          );
        }
        const owned = owners.get(lexicalOwner) ?? [];
        owned.push(entry);
        owners.set(lexicalOwner, owned);
      }
      // A helper's source retains its authored lexical variables. These keys
      // distinguish graph observations only; no validator/function/source is
      // renamed or copied into another scope.
      for (const owned of owners.values()) {
        let scopedIdentifier: string;
        do {
          lexicalIndex += 1;
          scopedIdentifier = `__archimancyLexicalDependency${lexicalIndex}.${identifier}`;
        } while (reservedIdentifiers.has(scopedIdentifier));
        reservedIdentifiers.add(scopedIdentifier);
        retain(scopedIdentifier, owned);
      }
    } else {
      retain(identifier, entries);
    }
  }
  function retain(identifier: string, entries: typeof leaves): void {
    const dependency = entries[0]?.dependency;
    if (!dependency) return;
    // Defining own data properties also preserves legal source names such as
    // constructor/__proto__ without consulting or changing Object.prototype.
    Object.defineProperty(bindings, identifier, {
      value: dependency.value, enumerable: true, configurable: true, writable: true,
    });
    if (entries.every(entry => entry.dependency.argument)) argumentBindings.add(identifier);
    if (entries.every(entry => entry.dependency.argument && entry.dependency.importedNested)) importedNestedBindings.add(identifier);
    if (entries.some(entry => entry.dependency.awaited)) {
      Object.defineProperty(awaited, identifier, {
        value: dependency.value, enumerable: true, configurable: true, writable: true,
      });
    }
    for (const entry of entries) {
      if (!entry.dependency.objectOperations) continue;
      const operations = objectOperations.get(identifier) ?? new Set();
      for (const operation of entry.dependency.objectOperations) operations.add(operation);
      objectOperations.set(identifier, operations);
    }
  }
  return {
    calls: Object.freeze(calls),
    bindings: Object.freeze(bindings),
    argumentBindings: Object.freeze([...argumentBindings].sort()),
    ...(importedNestedBindings.size > 0 ? { importedNestedBindings: Object.freeze([...importedNestedBindings].sort()) } : {}),
    awaited: Object.freeze(awaited),
    callables: Object.freeze(
      callables.filter(
        (candidate, index, all) =>
          all.findIndex(
            (other) =>
              other.identifier === candidate.identifier
              && other.runtime === candidate.runtime,
          ) === index,
      ),
    ),
    providerBindings: Object.freeze(
      providerBindings.filter(
        (binding, index, bindings) =>
          bindings.findIndex(
            (candidate) =>
              candidate.identifier === binding.identifier
              && candidate.provider.nodeId === binding.provider.nodeId
              && candidate.placement === binding.placement
              && candidate.operation?.member === binding.operation?.member
              && candidate.operation?.runtime?.module
                === binding.operation?.runtime?.module
              && candidate.operation?.runtime?.export
                === binding.operation?.runtime?.export,
          ) === index,
      ),
    ),
    objectOperations: Object.freeze(
      Object.fromEntries(
        [...objectOperations.entries()].map(([identifier, operations]) => [
          identifier,
          Object.freeze([...operations].sort()),
        ]),
      ),
    ),
    provenance: Object.freeze(
      provenance
        .filter((entry, index, entries) =>
          entries.findIndex((candidate) =>
            candidate.identifier === entry.identifier
            && candidate.helperPath.join('\0') === entry.helperPath.join('\0')) === index)
        .sort((left, right) =>
          left.helperPath.join('\0').localeCompare(right.helperPath.join('\0'))),
    ),
  };
}

/**
 * Conservative shape for an opaque nonconstructable call. Declared framework
 * operations carry own metadata; prototype-decorated/custom callables are not
 * eligible. Provider dependency registration can be nominal-only, so inspect
 * that existing registry too. The callable body is never invoked here.
 */
function unadornedLexicalCallbackCallable(value: unknown): boolean {
  if (typeof value !== 'function' || applicationCallbackRequiresFlatAlias(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (
    prototype !== Function.prototype
    && prototype !== Object.getPrototypeOf(async () => undefined)
  ) return false;
  if (Reflect.ownKeys(value).some(key => key !== 'name' && key !== 'length')) return false;
  return applicationCallableProviderDependencies({ lexicalCall: value }).length === 0;
}

function instrumentedApplicationCallbackDeclarationSource(value: unknown): InstrumentedApplicationCallbackSource | undefined {
  if (typeof value !== 'function') return undefined;
  const metadata = Reflect.get(value, Symbol.for('archimancy.applicationCallbackDeclarationSource'));
  if (!metadata || typeof metadata !== 'object') return undefined;
  const file = Reflect.get(metadata, 'file');
  const line = Reflect.get(metadata, 'line');
  const column = Reflect.get(metadata, 'column');
  const name = Reflect.get(metadata, 'name');
  const queryDatabaseImport = instrumentedQueryDatabaseImport(Reflect.get(metadata, 'queryDatabaseImport'));
  if (typeof file !== 'string' || !Number.isSafeInteger(line) || !Number.isSafeInteger(column)) return undefined;
  return {
    file,
    line: Number(line),
    column: Number(column),
    ...(typeof name === 'string' ? { name } : {}),
    ...(queryDatabaseImport ? { queryDatabaseImport } : {}),
  };
}

/** The feeds a callback reaches through its captures, directly or through module helpers. */
function capturedApplicationFeeds(callback: unknown): readonly string[] {
  const feeds = new Set<string>();
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (seen.has(value)) return;
    seen.add(value);
    const feed = applicationFeedIdentityOf(value);
    if (feed) {
      feeds.add(feed);
      return;
    }
    for (const dependency of instrumentedApplicationCallbackDependencies(value) ?? []) visit(dependency.value);
  };
  visit(callback);
  return [...feeds].sort();
}

function instrumentedApplicationCallbackDependencies(
  value: unknown,
): readonly InstrumentedApplicationCallbackDependency[] | undefined {
  if (
    (typeof value !== 'object' && typeof value !== 'function')
    || value === null
  ) {
    return undefined;
  }
  const metadata = Reflect.get(value, applicationCallbackDependenciesSymbol);
  if (!Array.isArray(metadata)) return undefined;
  const dependencies: InstrumentedApplicationCallbackDependency[] = [];
  for (const candidate of metadata) {
    if (!candidate || typeof candidate !== 'object') return undefined;
    const identifier = Reflect.get(candidate, 'identifier');
    const dependency = Reflect.get(candidate, 'value');
    const awaited = Reflect.get(candidate, 'awaited');
    const returned = Reflect.get(candidate, 'returned');
    const objectOperations = Reflect.get(candidate, 'objectOperations');
    const argument = Reflect.get(candidate, 'argument');
    const importedNested = Reflect.get(candidate, 'importedNested');
    if (
      typeof identifier !== 'string'
      || (argument !== undefined && argument !== true)
      || (importedNested !== undefined && importedNested !== true)
      || typeof awaited !== 'boolean'
      || typeof returned !== 'boolean'
      || (
        objectOperations !== undefined
        && (
          !Array.isArray(objectOperations)
          || objectOperations.some(
            (operation) =>
              operation !== 'put'
              && operation !== 'get'
              && operation !== 'head'
              && operation !== 'delete',
          )
        )
      )
    ) {
      return undefined;
    }
    dependencies.push({
      identifier,
      value: dependency,
      awaited,
      returned,
      ...(argument === true ? { argument: true } : {}),
      ...(importedNested === true ? { importedNested: true } : {}),
      ...(objectOperations
        ? {
            objectOperations: Object.freeze(
              [...objectOperations] as ('put' | 'get' | 'head' | 'delete')[],
            ),
          }
        : {}),
    });
  }
  return dependencies;
}

/** Serializes one app-scoped callback and closes over reachable module-local declarations/imports. */
export function serializeApplicationCallback(options: {
  readonly registrar: string;
  readonly argumentIndex: number;
  readonly property: string;
  readonly label: string;
  readonly callback: (...args: never[]) => unknown;
  readonly allowDeferredResolution?: boolean;
  /** Internal wrapper paths can disable stack-based callsite guessing. */
  readonly extractCallsite?: boolean;
  /** Compiler-owned runtime bindings that are injected into the callback factory. */
  readonly injectedIdentifiers?: readonly string[];
  /** The owning query has already selected this concrete database. */
  readonly queryDatabase?: { readonly binding: unknown; readonly name: string };
  /**
   * The placement records the feed handles this callback captures and its generated worker injects a client of each
   * feed's worker for them. Any other placement refuses a feed capture here, at compile time, because its worker
   * would have no feed runtime.
   */
  readonly feedCaptures?: 'bound';
}): SerializedApplicationCallback {
  if (options.feedCaptures !== 'bound' && !applicationCompiledRuntime) {
    const feeds = capturedApplicationFeeds(options.callback);
    if (feeds.length > 0) {
      throw Object.assign(new Error(
        `APPLICATION_FEED_CAPTURE_UNBOUND: ${options.label} captures feed ${feeds.join(', ')}, but its worker cannot reach a feed worker, so the call would fail at runtime. `
        + 'Call the feed from an HTTP route, a schedule handler, or a workflow task: those workers bind a client of the feed worker.',
      ), { code: 'APPLICATION_FEED_CAPTURE_UNBOUND', feeds });
    }
  }
  const injectedIdentifiers = new Set(options.injectedIdentifiers ?? []);
  const instrumented = instrumentedApplicationCallbackSource(options.callback);
  const databaseNames = options.queryDatabase && instrumented?.queryDatabases
    ? Object.keys(instrumented.queryDatabases).filter(name =>
        /^[A-Za-z_$][\w$]*$/u.test(name)
        && instrumented.queryDatabases?.[name] === options.queryDatabase?.binding).sort()
    : [];
  const declaration = options.queryDatabase && instrumented?.property === 'run'
    && (instrumented.registrar === 'query' || instrumented.registrar === 'view')
    && !instrumented.queryDatabaseImport
    ? instrumentedApplicationCallbackDeclarationSource(options.callback) : undefined;
  const selectedImport = instrumented?.queryDatabaseImport
    ?? (declaration?.file === instrumented?.file ? declaration?.queryDatabaseImport : undefined);
  const queryDatabaseModuleCapture = options.queryDatabase && options.queryDatabase.binding !== undefined
    && selectedImport && selectedImport.value === options.queryDatabase.binding
    ? { name: options.queryDatabase.name, local: selectedImport.local, imported: selectedImport.imported, specifier: selectedImport.specifier }
    : undefined;
  const cacheKey =
    `${options.registrar}:${options.argumentIndex}:${options.property}:`
    + [...injectedIdentifiers].sort().join(',') + ':db:' + JSON.stringify([databaseNames, options.queryDatabase?.name, queryDatabaseModuleCapture]);
  const cached = callbackCache.get(options.callback)?.get(cacheKey);
  if (cached) return cached;
  const runtimeSource = Function.prototype.toString.call(options.callback);
  if (instrumented?.generated && instrumented.source) {
    const durableLocation = durableApplicationCallbackLocation({
      file: instrumented.file,
      line: instrumented.line,
      column: instrumented.column,
    });
    const serialized = {
      source: instrumented.source,
      ...(durableLocation ? { location: durableLocation } : {}),
    };
    const entries = callbackCache.get(options.callback) ?? new Map<string, SerializedApplicationCallback>();
    entries.set(cacheKey, serialized);
    callbackCache.set(options.callback, entries);
    return serialized;
  }
  const candidate = instrumented
    ? { source: instrumented.source ? transpileApplicationCallbackExpression(instrumented.source) : Function.prototype.toString.call(options.callback), location: { file: instrumented.file, line: instrumented.line, column: instrumented.column } }
    : options.extractCallsite === false
      ? undefined
      : extractApplicationCallObjectFunctionSource(options.registrar, options.argumentIndex, options.property)
        ?? extractApplicationCallArgumentSource(options.registrar, options.argumentIndex);
  const candidateMatchesRuntime = candidate && (
    instrumented
    || applicationCallbackSourceMatchesRuntime(candidate.source, runtimeSource, candidate.location.file)
  );
  const extracted = candidateMatchesRuntime ? candidate : undefined;
  const durableLocation = extracted
    ? durableApplicationCallbackLocation(extracted.location)
    : undefined;
  let source = normalizeSerializableFunctionSource((extracted?.source ?? runtimeSource).trim());
  if (!source || source.includes('[native code]')) throw new Error(`${options.label} must be a serializable JavaScript function.`);
  try {
    Function(`return (${source});`);
  } catch (cause) {
    throw new Error(`${options.label} cannot be serialized: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
  let queryDatabaseCapture: ApplicationHandlerDependencies['queryDatabaseCapture'];
  const originalFree = unsupportedRouteFreeIdentifiers(analyzeApplicationServerRouteSource(source), injectedIdentifiers);
  const capturedDatabases = databaseNames.filter(name => originalFree.includes(name));
  if (capturedDatabases.length && options.queryDatabase) {
    let identifier = '__archimancyQueryDatabase';
    while (new RegExp(`\\b${identifier}\\b`, 'u').test(source)) identifier += '_';
    // Scope only this callback. A helper's equally named module binding stays
    // independent and continues through ordinary dependency resolution.
    injectedIdentifiers.add(identifier);
    queryDatabaseCapture = { identifier, name: options.queryDatabase.name, bindings: capturedDatabases };
  }
  const free = unsupportedRouteFreeIdentifiers(
    analyzeApplicationServerRouteSource(source),
    injectedIdentifiers,
  );
  const lexicalNames: string[] = [];
  const lexicalValues: string[] = [];
  for (const identifier of free) {
    if (!instrumented?.lexicalParameters || !Object.hasOwn(instrumented.lexicalParameters, identifier)) continue;
    // Snapshot only referenced JSON values. Framework/provider handles retain
    // their existing injected-binding path and never cross this value boundary.
    const value = canonicalJsonV1String(instrumented.lexicalParameters[identifier]);
    lexicalNames.push(identifier);
    lexicalValues.push(`JSON.parse(${JSON.stringify(value)})`);
  }
  if (lexicalNames.length > 0) {
    // Factory parameters belong inside the callback's scope. A module helper
    // may independently refer to a module variable with the same name.
    source = `((${lexicalNames.join(', ')}) => (${source}))(${lexicalValues.join(', ')})`;
  }
  const dependencyCallbackSource = queryDatabaseCapture
    ? `((${queryDatabaseCapture.bindings.join(', ')}) => (${source}))(${queryDatabaseCapture.bindings.map(() => queryDatabaseCapture.identifier).join(', ')})`
    : source;
  const unsupported = unsupportedRouteFreeIdentifiers(analyzeApplicationServerRouteSource(dependencyCallbackSource), injectedIdentifiers);
  let dependencies: {
    readonly source: string;
    readonly analysisSource?: string;
    readonly resolveDir: string;
    readonly preparationKey?: string;
    readonly queryDatabaseCapture?: NonNullable<ApplicationHandlerDependencies['queryDatabaseCapture']>;
    readonly queryDatabaseModuleCapture?: NonNullable<ApplicationHandlerDependencies['queryDatabaseModuleCapture']>;
  /** @internal Ordered pure resolver inputs, independently re-proven before replay. */
  readonly preparationInput?: {
    readonly bindingNames: readonly string[];
    readonly providerNodeIds: readonly string[];
  };
  } | undefined;
  // Only the names no module declares; standard globals and helpers resolve.
  let unresolved: readonly string[] = unsupported;
  // A compiled runtime bundle's compiler already resolved and admitted this
  // closure; it runs the generated factory and has no authoring tree.
  const closureCompiled = applicationCompiledRuntime;
  if (!closureCompiled) try {
    dependencies = applicationRouteSourceDependencies({
      id: options.label,
      method: 'POST',
      path: `/${options.registrar}/${options.property}`,
      handlerSource: dependencyCallbackSource,
      handlerSourceKind: extracted ? 'source' : 'functionToString',
      ...(durableLocation ? { handlerSourceLocation: durableLocation } : {}),
    }, unsupported, injectedIdentifiers, applicationCallbackProviderNodeIds(
      options.callback,
    ));
  } catch (error) {
    // @environment user ARCHIMANCY_DEBUG_CALLBACK_DEPENDENCIES: Set to `1` to print why the compiler could not resolve
    //   the identifiers a handler or callback captures.
    if (process.env.ARCHIMANCY_DEBUG_CALLBACK_DEPENDENCIES === '1') {
      console.error(error);
    }
    if (!options.allowDeferredResolution) throw error;
    if (error instanceof ApplicationCallbackClosureError) unresolved = error.unresolved;
  }
  if (unsupported.length > 0 && !dependencies && !options.allowDeferredResolution && !closureCompiled) {
    throw new Error(serializedCallbackClosureMessage({
      label: options.label,
      identifiers: unresolved,
      ...(durableLocation ? { sourceLocation: durableLocation } : {}),
      guidance: 'Move referenced helpers, tables, and imports to module scope so Archimancy can include them in the generated runtime.',
    }));
  }
  // The selected database is injected, but every other free name still needs
  // its module declaration. If those failed to resolve, keep the refusal
  // rather than emitting a database-only closure that fails at request time.
  const closureUnresolved = !dependencies && unsupported.length > 0 && !closureCompiled;
  if (queryDatabaseCapture && !closureUnresolved) {
    dependencies = {
      ...dependencies,
      source: dependencies?.source ?? '',
      resolveDir: dependencies?.resolveDir ?? process.cwd(),
      queryDatabaseCapture,
    };
  }
  if (dependencies && queryDatabaseModuleCapture) dependencies = { ...dependencies, queryDatabaseModuleCapture };
  const serialized = { source, ...(dependencies ? { dependencies } : {}), ...(durableLocation ? { location: durableLocation } : {}), ...(closureUnresolved ? { unresolved } : {}) };
  const entries = callbackCache.get(options.callback) ?? new Map<string, SerializedApplicationCallback>();
  entries.set(cacheKey, serialized);
  callbackCache.set(options.callback, entries);
  return serialized;
}

function applicationCallbackProviderNodeIds(
  callback: (...args: never[]) => unknown,
): readonly string[] {
  const dependencies = expandApplicationCallbackDependencies({
    calls: [callback],
  });
  return [...new Set(
    applicationCallableProviderDependencies(dependencies.bindings)
      .map((dependency) => dependency.provider.nodeId),
  )].sort();
}

/**
 * Discovery bundles are compiler scratch space. Their process, timestamp, and
 * cache-busting query are intentionally unique on every compile, so persisting
 * them as callback provenance makes otherwise identical application graphs
 * nondeterministic. Authored module locations remain available for dependency
 * resolution and diagnostics; scratch-bundle locations carry neither value
 * once discovery has completed.
 */
/** @internal Shared provenance rule; dependency analysis keeps the original location.
 * Cold footprint discovery uses the same reserved six-character scratch suffix
 * under the selected source root; it carries no durable callback provenance. */
export function durableApplicationCallbackLocation(
  location: ApplicationRouteSourceLocation,
): ApplicationRouteSourceLocation | undefined {
  return /(?:^|\/)(?:\.archimancy-tmp\/(?:isolated-discovery-[^/]+\/)?discovery-[^/]+|\.archimancy-tmp-discovery-[A-Za-z0-9]{6})\/entrypoint\.mjs(?:\?.*)?$/u
    .test(location.file)
    ? undefined
    : location;
}

export function instrumentedApplicationCallbackSource(callback: (...args: never[]) => unknown): InstrumentedApplicationCallbackSource | undefined {
  const value = Reflect.get(callback, Symbol.for('archimancy.applicationCallbackSource'));
  if (!value || typeof value !== 'object') return undefined;
  const file = Reflect.get(value, 'file');
  const line = Reflect.get(value, 'line');
  const column = Reflect.get(value, 'column');
  const name = Reflect.get(value, 'name');
  const source = Reflect.get(value, 'source');
  const generated = Reflect.get(value, 'generated');
  const registrar = Reflect.get(value, 'registrar');
  const property = Reflect.get(value, 'property');
  const lexicalParameters = Reflect.get(value, 'lexicalParameters');
  const queryDatabases = Reflect.get(value, 'queryDatabases');
  const queryDatabaseImport = instrumentedQueryDatabaseImport(Reflect.get(value, 'queryDatabaseImport'));
  if (typeof file !== 'string' || !Number.isSafeInteger(line) || !Number.isSafeInteger(column)) return undefined;
  return {
    file,
    line: Number(line),
    column: Number(column),
    ...(typeof name === 'string' ? { name } : {}),
    ...(typeof source === 'string' ? { source } : {}),
    ...(generated === true ? { generated: true } : {}),
    ...(typeof registrar === 'string' ? { registrar } : {}),
    ...(typeof property === 'string' ? { property } : {}),
    ...(lexicalParameters && typeof lexicalParameters === 'object' && !Array.isArray(lexicalParameters) ? { lexicalParameters } : {}),
    ...(queryDatabases && typeof queryDatabases === 'object' && !Array.isArray(queryDatabases) ? { queryDatabases } : {}),
    ...(queryDatabaseImport ? { queryDatabaseImport } : {}),
  };
}

function instrumentedQueryDatabaseImport(value: unknown): InstrumentedApplicationCallbackSource['queryDatabaseImport'] {
  if (!value || typeof value !== 'object') return undefined;
  const local = Reflect.get(value, 'local');
  const imported = Reflect.get(value, 'imported');
  const specifier = Reflect.get(value, 'specifier');
  if (typeof local !== 'string' || !/^[A-Za-z_$][\w$]*$/u.test(local)
    || typeof imported !== 'string' || !/^[A-Za-z_$][\w$]*$/u.test(imported)
    || typeof specifier !== 'string' || !/^\.\.?\//u.test(specifier)) return undefined;
  return { local, imported, specifier, get value() { return Reflect.get(value, 'value'); } };
}
