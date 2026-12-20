import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { types } from 'node:util';
import type { ApplicationSerializedCallbackContract, JsonObject } from '@archimancy/core';
import { parse } from 'acorn';
import { normalizeBundledImportAccess } from './application-callback-source-equivalence.js';
import { applicationProviderGraphNodeId, kubernetesNameSegment } from './application-identifiers.js';
import { applicationCompiledRuntime } from './application-compiled-runtime.js';
import {
  applicationRouteModuleTransformIdentity,
  escapeRegExp,
  matchingDelimiter,
  splitTopLevelArguments,
  transpileApplicationCallbackExpression,
  transpileApplicationRouteModuleForDependencies,
  transpileApplicationRouteModuleWithOutcome,
  unique,
} from './application-route-source-utilities.js';
import {
  type ApplicationRouteTopLevelBinding,
  type ApplicationRouteProviderSetup,
  routeMemberCalls,
  routeMethodAliases,
  routeFunctionCalls,
  routeFreeIdentifiers,
  applicationRouteTopLevelBindings,
  topLevelSourcePosition,
  topLevelDeclarationBindingAt,
  routeKeywords,
  stripCommentsAndStrings,
  declaredRouteIdentifiers,
} from './application-route-bindings.js';


export { matchingDelimiter, normalizeSerializableFunctionSource, splitTopLevelArguments, transpileApplicationCallbackExpression } from './application-route-source-utilities.js';
export interface ApplicationRouteSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface ApplicationRouteSourceRoute {
  readonly id: string;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly handlerSource: string;
  readonly handlerSourceKind?: 'source' | 'functionToString';
  readonly handlerSourceLocation?: ApplicationRouteSourceLocation;
  readonly functionNative?: {
    readonly publicInvocation?: import('@archimancy/core/admission').ApplicationPublicInvocationDeclarationV2;
    readonly workflowOrigins?: Readonly<Record<string, string>>;
    readonly idempotency?: 'required' | 'optional';
    readonly input: JsonObject;
    readonly output: JsonObject;
    readonly transaction?: unknown;
  };
}

export interface SerializedApplicationServerRouteWithDependencies extends ApplicationRouteSourceRoute {
  readonly handlerDependencySource?: string;
  readonly handlerDependencyResolveDir?: string;
}

export interface ApplicationServerRouteSourceAnalysis {
  readonly strippedSource: string;
  readonly declaredIdentifiers: ReadonlySet<string>;
  readonly memberCalls: readonly ApplicationServerMemberCall[];
  readonly methodAliases: readonly ApplicationServerMethodAlias[];
  readonly functionCalls: ReadonlySet<string>;
  readonly freeIdentifiers: readonly string[];
}

export interface ApplicationServerMemberCall {
  readonly objectName: string;
  readonly methodName: string;
}

export interface ApplicationServerMethodAlias {
  readonly aliasName: string;
  readonly objectName: string;
  readonly methodName: string;
}

export interface ApplicationRouteSourceDependencies {
  readonly source: string;
  /**
   * Executable helper declarations that belong to the callback itself.
   *
   * Framework handle registrations are omitted here because their callbacks
   * are admitted and validated independently when the handle is registered.
   * Consumers performing closure-safety analysis must use this source instead
   * of rescanning the complete module materialization source.
   */
  readonly analysisSource: string;
  readonly resolveDir: string;
  /** @internal Pure-resolution input key; caller descriptors cannot install a replay table. */
  readonly preparationKey?: string;
  /** @internal Ordered pure resolver inputs, independently re-proven before replay. */
  readonly preparationInput?: {
    readonly bindingNames: readonly string[];
    readonly providerNodeIds: readonly string[];
  };
}

export interface ApplicationCommandSourceViolation {
  readonly name: string;
  readonly reason: 'ambientIo' | 'nondeterminism' | 'dynamicCode';
}

/**
 * Command handlers execute while the authoritative model transaction is open.
 * Keep their supported closure deliberately smaller than normal server/operator
 * callbacks: no ambient I/O, wall clock, random source, dynamic code, or route
 * to the Node global object is admitted. Strings and comments have already been
 * removed by the shared lexical scanner, so diagnostics are based on executable
 * source rather than keyword text.
 */
export function applicationCommandSourceViolations(source: string, kind: 'key' | 'idempotencyKey' | 'initialize' | 'handler'): readonly ApplicationCommandSourceViolation[] {
  const analysis = analyzeApplicationServerRouteSource(source);
  const violations = new Map<string, ApplicationCommandSourceViolation>();
  const add = (name: string, reason: ApplicationCommandSourceViolation['reason']) => violations.set(`${reason}:${name}`, { name, reason });
  const free = new Set(analysis.freeIdentifiers);

  const nondeterministicGlobals = ['Date', 'performance', 'crypto'];
  for (const name of nondeterministicGlobals) {
    if (free.has(name)) add(name, 'nondeterminism');
  }
  // Constructor calls are not ordinary function-call tokens in the lightweight
  // route analyzer, so reject the ambient Date constructor explicitly unless a
  // handler-local binding deliberately shadows it.
  if (!analysis.declaredIdentifiers.has('Date') && /\b(?:new\s+Date\s*\(|Date\s*\.)/.test(analysis.strippedSource)) add('Date', 'nondeterminism');
  if (analysis.memberCalls.some((call) => call.objectName === 'Math' && call.methodName === 'random')) add('Math.random', 'nondeterminism');

  if (kind === 'handler' || kind === 'initialize') {
    const ambientGlobals = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'navigator', 'process', 'require', 'module', 'global', 'globalThis', 'Bun', 'Deno'];
    for (const name of ambientGlobals) {
      if (free.has(name)) add(name, 'ambientIo');
    }
    for (const name of ['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask']) {
      if (free.has(name)) add(name, 'ambientIo');
    }
  }

  for (const name of ['eval', 'Function', 'AsyncFunction', 'WebAssembly']) {
    if (free.has(name)) add(name, 'dynamicCode');
  }
  if (/\bimport\s*\(/.test(analysis.strippedSource)) add('import()', 'dynamicCode');
  if (/\bthis\b/.test(analysis.strippedSource)) add('this', 'dynamicCode');
  if (/\.\s*(?:constructor|__proto__|prototype)\b/.test(analysis.strippedSource)) add('.constructor/prototype', 'dynamicCode');

  return [...violations.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function analyzeApplicationServerRouteSource(source: string): ApplicationServerRouteSourceAnalysis {
  // Vite's SSR loader rewrites imported bindings through generated namespace
  // objects. Those names are bundler implementation details, not authored
  // closure captures. Normalize them before dependency analysis so source-tree
  // tests and production compilation see the same callback.
  const normalizedSource = normalizeBundledImportAccess(source);
  const strippedSource = stripCommentsAndStrings(normalizedSource);
  const declaredIdentifiers = declaredRouteIdentifiers(strippedSource, normalizedSource);
  const functionCalls = routeFunctionCalls(strippedSource);
  const memberCalls = routeMemberCalls(strippedSource);
  const methodAliases = routeMethodAliases(strippedSource);
  const freeIdentifiers = routeFreeIdentifiers(strippedSource, declaredIdentifiers, normalizedSource);
  return { strippedSource, declaredIdentifiers, memberCalls, methodAliases, functionCalls, freeIdentifiers };
}

/**
 * Conservatively identifies a statically named privileged method reference.
 * Acorn handles ordinary JavaScript syntax; the maintained TypeScript
 * transform supplies the supported fallback for authored callback types.
 */
export function applicationRouteSourceReferencesMethod(source: string, methodName: string): boolean {
  let tree: unknown;
  const parseCandidate = (candidate: string): boolean => {
    try {
      tree = parse(candidate, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        allowAwaitOutsideFunction: true,
        allowReturnOutsideFunction: true,
      });
      return true;
    } catch {
      return false;
    }
  };
  for (const candidate of [source, `(${source})`]) {
    if (parseCandidate(candidate)) break;
  }
  if (!tree) {
    try {
      parseCandidate(transpileApplicationRouteModuleForDependencies(source, 'callback.ts'));
    } catch { /* The source may be a callback expression instead of a module. */ }
  }
  if (!tree) {
    try {
      parseCandidate(`(${transpileApplicationCallbackExpression(source)})`);
    } catch { /* Unsupported callback source remains uninferred and later fails materialization. */ }
  }
  if (!tree) return false;

  let found = false;
  const staticPropertyName = (node: unknown): string | undefined => {
    if (!node || typeof node !== 'object') return undefined;
    if (Reflect.get(node, 'type') === 'Identifier') return Reflect.get(node, 'name');
    if (Reflect.get(node, 'type') === 'Literal' && typeof Reflect.get(node, 'value') === 'string') {
      return Reflect.get(node, 'value');
    }
    if (Reflect.get(node, 'type') === 'TemplateLiteral'
      && Array.isArray(Reflect.get(node, 'expressions'))
      && Reflect.get(node, 'expressions').length === 0
      && Array.isArray(Reflect.get(node, 'quasis'))
      && Reflect.get(node, 'quasis').length === 1) {
      return Reflect.get(Reflect.get(node, 'quasis')[0], 'value')?.cooked;
    }
    return undefined;
  };
  const visit = (node: unknown, parent?: unknown): void => {
    if (found || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, parent);
      return;
    }
    if (Reflect.get(node, 'type') === 'MemberExpression'
      && staticPropertyName(Reflect.get(node, 'property')) === methodName) {
      found = true;
      return;
    }
    if (Reflect.get(node, 'type') === 'Property'
      && parent !== undefined
      && parent !== null
      && typeof parent === 'object'
      && Reflect.get(parent, 'type') === 'ObjectPattern'
      && staticPropertyName(Reflect.get(node, 'key')) === methodName) {
      found = true;
      return;
    }
    for (const key of Object.keys(node)) visit(Reflect.get(node, key), node);
  };
  visit(tree);
  return found;
}

export function routeAnalysisCallsMethod(analysis: ApplicationServerRouteSourceAnalysis, bindingName: string, methodName: string): boolean {
  return analysis.memberCalls.some((call) => call.objectName === bindingName && call.methodName === methodName) || analysis.methodAliases.some((alias) => alias.objectName === bindingName && alias.methodName === methodName && analysis.functionCalls.has(alias.aliasName));
}

/** Match a complete JavaScript identifier, including dollar characters. */
function applicationRouteIdentifierPattern(name: string): string {
  return `(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`;
}

export function routeDynamicBindingAccesses(analysis: ApplicationServerRouteSourceAnalysis, bindingNames: ReadonlySet<string>): readonly string[] {
  const dynamicAccesses = new Set<string>();
  for (const bindingName of bindingNames) {
    if (new RegExp(`${applicationRouteIdentifierPattern(bindingName)}\\s*(?:\\?\\.\\s*)?\\[`).test(analysis.strippedSource)) {
      dynamicAccesses.add(bindingName);
    }
  }
  return [...dynamicAccesses].sort();
}

// Globals supplied directly by every generated runtime. Keep the intrinsics
// handled by applicationRouteIntrinsicBindings out of this list so authored
// declarations and lexical shadows take precedence over globalThis.
const standardRuntimeGlobals = [
  'ArrayBuffer', 'Atomics', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'Blob', 'DataView',
  'DOMException', 'Float32Array', 'Float64Array', 'FormData', 'Infinity', 'Int16Array', 'Int32Array',
  'Int8Array', 'Intl', 'Iterator', 'NaN', 'Proxy', 'ReadableStream', 'Request',
  'SharedArrayBuffer', 'TransformStream', 'Uint16Array', 'Uint32Array',
  'Uint8ClampedArray', 'WeakRef', 'WritableStream', 'atob', 'btoa', 'clearImmediate', 'clearInterval', 'decodeURI',
  'encodeURI', 'isFinite', 'isNaN', 'performance', 'queueMicrotask', 'setImmediate', 'setInterval',
] as const;

export function unsupportedRouteFreeIdentifiers(analysis: ApplicationServerRouteSourceAnalysis, bindingNames: ReadonlySet<string>): readonly string[] {
  const allowed = new Set([
    'Buffer',
    ...standardRuntimeGlobals,
    ...bindingNames,
    ...analysis.declaredIdentifiers,
    'Array',
    'AbortController',
    'AbortSignal',
    'Boolean',
    'Date',
    'Error',
    'Headers',
    'JSON',
    'Map',
    'Math',
    'Number',
    'Object',
    'Promise',
    'RegExp',
    'Reflect',
    'Response',
    'Set',
    'String',
		'Symbol',
		'TextDecoder',
		'TextEncoder',
		'Uint8Array',
    'WeakMap',
    'WeakSet',
    'any',
    'boolean',
    'URL',
    'URLSearchParams',
    'clearTimeout',
    'console',
    'decodeURIComponent',
    'encodeURIComponent',
    'fetch',
    'crypto',
    'globalThis',
    'parseFloat',
    'parseInt',
    'process',
    'setTimeout',
    'string',
    'undefined',
    'unknown',
    'void',
  ]);
  return analysis.freeIdentifiers.filter((name) => !allowed.has(name) && !routeKeywords.has(name));
}

/** A captured callback names identifiers no module scope declares. */
export class ApplicationCallbackClosureError extends Error {
  constructor(message: string, readonly unresolved: readonly string[]) {
    super(message);
    this.name = 'ApplicationCallbackClosureError';
  }
}

export function serializedCallbackClosureMessage(options: {
  readonly label: string;
  readonly identifiers: readonly string[];
  readonly route?: Pick<ApplicationRouteSourceRoute, 'method' | 'path'>;
  readonly sourceLocation?: ApplicationRouteSourceLocation;
  readonly guidance?: string;
}): string {
  const route = options.route ? ` route ${options.route.method} ${options.route.path}` : '';
  const location = options.sourceLocation ? ` at ${options.sourceLocation.file}:${options.sourceLocation.line}:${options.sourceLocation.column}` : '';
  const guidance = options.guidance ?? 'Bind framework objects through app.http/app.server resources, models, indexes, or captures; keep plain constants inside the callback; or move reusable helpers to module scope so archimancy can include their declarations/imports.';
  return `${options.label}${route}${location} references module-scope identifier(s) that are not available inside the generated runtime: ${options.identifiers.join(', ')}. ${guidance}`;
}

export function applicationRouteSourceDependencies(
  route: ApplicationRouteSourceRoute,
  unsupported: readonly string[],
  bindingNames: ReadonlySet<string>,
  providerNodeIds: readonly string[] = [],
): ApplicationRouteSourceDependencies | undefined {
  if (unsupported.length === 0) {
    return undefined;
  }
  if (!route.handlerSourceLocation || route.handlerSourceKind !== 'source') {
    return undefined;
  }
  // A compiled runtime runs admitted callbacks through generated factories;
  // it has no authoring tree to resolve from (applicationCompiledRuntime).
  if (applicationCompiledRuntime) return undefined;
  const discoveryEntrypoint = Reflect.get(globalThis, Symbol.for('archimancy.discovery.entrypoint'));
  const candidateFiles = unique([
    route.handlerSourceLocation.file,
    ...(typeof discoveryEntrypoint === 'string' && existsSync(discoveryEntrypoint) ? [discoveryEntrypoint] : []),
  ]);
  // Name only what no candidate file declares, not every captured identifier.
  let unresolved: readonly string[] | undefined;
  for (const candidateFile of candidateFiles) {
    const missing: string[] = [];
    const resolved = resolveApplicationRouteSourceDependencies(
      candidateFile,
      route.handlerSource,
      unsupported,
      bindingNames,
      providerNodeIds,
      undefined,
      missing,
    );
    if (resolved) return resolved;
    unresolved = unresolved === undefined ? missing : unresolved.filter((name) => missing.includes(name));
  }
  const identifiers = unresolved?.length ? unresolved : unsupported;
  throw new ApplicationCallbackClosureError(serializedCallbackClosureMessage({ label: 'app.server', route, identifiers, sourceLocation: route.handlerSourceLocation }), identifiers);
}

function applicationRouteDependencyPreparationKey(file: string, fileSource: string, handlerSource: string,
  unsupported: readonly string[], bindingNames: ReadonlySet<string>, providerNodeIds: readonly string[]): string {
  // Preserve all input iteration order: factory specialization can observe
  // previously included declarations. A source hash is syntax identity only.
  return createHash('sha256').update(JSON.stringify(['archimancy.callbackDependencyPreparation/v1alpha1', file,
    createHash('sha256').update(fileSource).digest('hex'), applicationRouteModuleTransformIdentity(file), handlerSource, unsupported, [...bindingNames], providerNodeIds])).digest('hex');
}

/** @internal Pure compiler preparation with an explicit unresolved result:
 * a warm body edit must never treat no dependencies and unresolved captures
 * alike. This is data only, not callback origin, selected binding or execution
 * authority. */
export function inspectApplicationCallbackDependencyPreparation(source: string, file: string,
  preparationInput?: ApplicationRouteSourceDependencies['preparationInput']):
  Readonly<{ kind: 'no-dependencies' }> | Readonly<{ kind: 'unresolved' }>
  | Readonly<{ kind: 'resolved'; dependencies: ApplicationRouteSourceDependencies }> {
  // Reuse only the captured resolver context. These names are syntax inputs,
  // not selected handles, provider rights, or a callback/admission receipt.
  const input = preparationInput === undefined
    ? Object.freeze({ bindingNames: Object.freeze([]), providerNodeIds: Object.freeze([]) })
    : copyApplicationRoutePreparationInput(preparationInput);
  if (!input) return Object.freeze({ kind: 'unresolved' });
  const bindings = new Set(input.bindingNames);
  const unsupported = unsupportedRouteFreeIdentifiers(analyzeApplicationServerRouteSource(source), bindings);
  if (!unsupported.length) return Object.freeze({ kind: 'no-dependencies' });
  const dependencies = resolveApplicationRouteSourceDependencies(file, source, unsupported, bindings, input.providerNodeIds);
  return dependencies ? Object.freeze({ kind: 'resolved', dependencies }) : Object.freeze({ kind: 'unresolved' });
}

/**
 * @internal Compiler-only verification through the real source resolver. A
 * captured plan authenticates selection, not a mutable dependency/key pair.
 * Retained binding/provider names are pure resolver inputs; metadata cannot
 * grant a binding, callback, selected profile or execution right.
 */
export function verifyApplicationCallbackDependencyPreparation(
  callback: ApplicationSerializedCallbackContract,
): ApplicationRouteSourceDependencies | undefined {
  const candidate = callback.dependencies;
  const key = candidate?.preparationKey;
  if (!key || !/^[a-f0-9]{64}$/u.test(key) || !callback.location || callback.unresolved?.length) return undefined;
  const input = candidate.preparationInput === undefined
    ? Object.freeze({ bindingNames: Object.freeze([]), providerNodeIds: Object.freeze([]) })
    : copyApplicationRoutePreparationInput(candidate.preparationInput);
  if (!input) return undefined;
  const bindings = new Set(input.bindingNames);
  const unsupported = unsupportedRouteFreeIdentifiers(analyzeApplicationServerRouteSource(callback.source), bindings);
  if (unsupported.length === 0) return undefined;
  let source: string;
  try { source = readFileSync(callback.location.file, 'utf8'); }
  catch { return undefined; } // Portable/unavailable origins are not cache authority.
  if (applicationRouteDependencyPreparationKey(callback.location.file, source, callback.source, unsupported, bindings, input.providerNodeIds) !== key) return undefined;
  let verified: ApplicationRouteSourceDependencies | undefined;
  try {
    verified = resolveApplicationRouteSourceDependencies(callback.location.file, callback.source, unsupported, bindings, input.providerNodeIds, source);
  } catch { throw new Error('APPLICATION_CALLBACK_DEPENDENCY_PREPARATION_INVALID'); }
  if (!verified || candidate.source !== verified.source || candidate.analysisSource !== verified.analysisSource
    || candidate.resolveDir !== verified.resolveDir || key !== verified.preparationKey) {
    throw new Error('APPLICATION_CALLBACK_DEPENDENCY_PREPARATION_INVALID');
  }
  // Only JavaScript materialization is emitted. Unsupported/helper-emitting
  // syntax keeps its previous compile/runtime path instead of a new bypass.
  try {
    for (const text of [verified.source, verified.analysisSource]) {
      parse(text, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true });
    }
  } catch { return undefined; }
  return verified;
}


// Read only dense own-data arrays. A hostile descriptor is not a source of
// compiler resolver input, and accessors/proxies must not run during reproof.
function copyApplicationRoutePreparationInput(value: unknown): ApplicationRouteSourceDependencies['preparationInput'] {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return undefined;
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).length !== 2) return undefined;
  const copyNames = (field: PropertyDescriptor | undefined): readonly string[] | undefined => {
    if (!field || !Object.hasOwn(field, 'value') || !field.enumerable) return undefined;
    const names: unknown = field.value;
    if (!Array.isArray(names) || types.isProxy(names) || Object.getPrototypeOf(names) !== Array.prototype) return undefined;
    const own = Object.getOwnPropertyDescriptors(names);
    if (Reflect.ownKeys(own).length !== names.length + 1) return undefined;
    const result: string[] = [];
    for (let index = 0; index < names.length; index++) {
      const descriptor = own[String(index)];
      if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable
        || typeof descriptor.value !== 'string' || !descriptor.value) return undefined;
      result.push(descriptor.value);
    }
    if (new Set(result).size !== result.length) return undefined;
    return Object.freeze(result);
  };
  const bindingNames = copyNames(fields.bindingNames), providerNodeIds = copyNames(fields.providerNodeIds);
  return bindingNames && providerNodeIds ? Object.freeze({ bindingNames, providerNodeIds }) : undefined;
}

function resolveApplicationRouteSourceDependencies(
  file: string,
  handlerSource: string,
  unsupported: readonly string[],
  bindingNames: ReadonlySet<string>,
  providerNodeIds: readonly string[],
  verifiedFileSource?: string,
  unresolvedOut?: string[],
): ApplicationRouteSourceDependencies | undefined {
  const fileSource = verifiedFileSource ?? readFileSync(file, 'utf8');
  const preparationKey = applicationRouteDependencyPreparationKey(file, fileSource, handlerSource, unsupported, bindingNames, providerNodeIds);
  const topLevel = applicationRouteTopLevelBindings(
    fileSource,
    bindingNames,
    file,
  );
  const visibleBindings = applicationRouteVisibleBindings(
    fileSource,
    file,
    routeHandlerName(handlerSource),
    bindingNames,
    topLevel.bindings,
  );
  const topLevelBindings = applicationRouteIntrinsicBindings(fileSource, file, visibleBindings);
  const included = new Map<string, ApplicationRouteTopLevelBinding>();
  const unresolved = new Set<string>();
  const queue = [...unsupported];
  // The captured identifier each queued helper dependency was reached from.
  const capturedFrom = new Map<string, string>();
  for (let index = 0; index < queue.length; index += 1) {
    const name = queue[index] ?? '';
    if (!name || bindingNames.has(name) || included.has(name) || routeKeywords.has(name) || unresolved.has(name)) {
      continue;
    }
    const discoveredBinding = topLevelBindings.get(name);
    const requiresFactorySpecialization = discoveredBinding
      && !topLevel.bindings.has(name)
      && applicationRouteFactoryBindingRequiresSpecialization(
        discoveredBinding,
        [handlerSource, ...included.values()].map((candidate) =>
          typeof candidate === 'string' ? candidate : candidate.analysisSource).join('\n'),
      );
    const binding = discoveredBinding && requiresFactorySpecialization
      ? specializedApplicationRouteFactoryBinding(
          discoveredBinding,
          topLevelBindings,
          [handlerSource, ...included.values()].map((candidate) =>
            typeof candidate === 'string' ? candidate : candidate.analysisSource).join('\n'),
        )
      : discoveredBinding;
    if (!binding) {
      unresolved.add(name);
      continue;
    }
    included.set(name, binding);
    if (binding.kind === 'declaration') {
      // Maintained modules are promoted through application.include(...).
      // Replaying only the selected module handle is not equivalent to the
      // authored module when its application profile/database binding is a
      // sibling declaration. Discover the provider selection from its value
      // expression rather than a conventional local identifier: `db`,
      // `primaryStore`, and `database` are semantically equivalent here.
      if (/\.\s*include\s*\(/.test(binding.analysisSource)) {
        for (const prerequisite of topLevelBindings.values()) {
          if (
            prerequisite.kind === 'declaration'
            && applicationDatabaseProviderPrerequisite(
              prerequisite.analysisSource,
            )
            && !included.has(prerequisite.name)
          ) {
            queue.push(prerequisite.name);
            if (!capturedFrom.has(prerequisite.name)) capturedFrom.set(prerequisite.name, capturedFrom.get(name) ?? name);
          }
        }
      }
      const nested = unsupportedRouteFreeIdentifiers(analyzeApplicationServerRouteSource(binding.analysisSource), new Set([...bindingNames, ...included.keys()]));
      for (const nestedName of nested) {
        if (!included.has(nestedName) && !unresolved.has(nestedName)) {
          queue.push(nestedName);
          if (!capturedFrom.has(nestedName)) capturedFrom.set(nestedName, capturedFrom.get(name) ?? name);
        }
      }
    }
  }
  if (unresolved.size > 0) {
    // @environment user ARCHIMANCY_DEBUG_CALLBACK_DEPENDENCIES
    if (process.env.ARCHIMANCY_DEBUG_CALLBACK_DEPENDENCIES === '1') {
      console.error(JSON.stringify({ component: 'application-callback-dependencies', file, unsupported, bindings: [...topLevelBindings.keys()], included: [...included.keys()], unresolved: [...unresolved] }));
    }
    // Name the captured identifier first, then the helper dependency it lacks.
    unresolvedOut?.push(...unique([...[...unresolved].map((name) => capturedFrom.get(name) ?? name).sort(), ...[...unresolved].sort()]));
    return undefined;
  }
  const providerSetups = selectedApplicationProviderSetups(
    topLevel.providerSetups,
    topLevelBindings,
    providerNodeIds,
  );
  for (const setup of providerSetups) {
    const nested = unsupportedRouteFreeIdentifiers(
      analyzeApplicationServerRouteSource(setup.analysisSource),
      bindingNames,
    );
    for (const name of nested) {
      includeApplicationRouteBinding(
        name,
        topLevelBindings,
        included,
        unresolved,
        bindingNames,
      );
    }
  }
  if (unresolved.size > 0) {
    if (process.env.ARCHIMANCY_DEBUG_CALLBACK_DEPENDENCIES === '1') {
      console.error(JSON.stringify({
        component: 'application-provider-setup-dependencies',
        file,
        providerNodeIds,
        setups: providerSetups.map((setup) => setup.source),
        unresolved: [...unresolved],
      }));
    }
    unresolvedOut?.push(...[...unresolved].sort());
    return undefined;
  }
  const ordered = [...new Map([...included.values()].map((binding) => [`${binding.kind}:${binding.position}:${binding.source}`, binding])).values()].sort((left, right) => left.position - right.position);
  const imports = ordered.filter((binding) => binding.kind === 'import').map((binding) => binding.source);
  const setupPrerequisites = applicationRouteSetupPrerequisites(
    providerSetups,
    topLevelBindings,
    included,
    bindingNames,
  );
  const prerequisiteNames = new Set(setupPrerequisites.map((binding) => binding.name));
  const declarations = [
    ...setupPrerequisites.map((binding) => binding.source),
    ...providerSetups
      .sort((left, right) => left.position - right.position)
      .map((setup) => setup.source),
    ...ordered
      .filter(
        (binding) =>
          binding.kind === 'declaration'
          && !prerequisiteNames.has(binding.name),
      )
      .map((binding) => binding.source),
  ];
  const analysisDeclarations = applicationRouteAnalysisBindings(
    unsupported,
    bindingNames,
    topLevelBindings,
    included,
  ).map((binding) => binding.source);
  return Object.freeze({
    preparationKey,
    preparationInput: Object.freeze({ bindingNames: Object.freeze([...bindingNames]), providerNodeIds: Object.freeze([...providerNodeIds]) }),
    source: [...imports, ...declarations].join('\n\n'),
    analysisSource: analysisDeclarations.join('\n\n'),
    resolveDir: dirname(file),
  });
}

/**
 * A maintained module may register a named callback inside its installation
 * factory. Its immutable sibling declarations are ordinary callback source,
 * but factory parameters and nested mutable state are authoring-time values and
 * must never be guessed or snapshotted. Add only direct const/function/class
 * declarations from the callback's unique lexical ancestors; ordinary
 * dependency traversal below still proves every reachable declaration and
 * fails closed when one reaches an unsafe parameter or mutable binding.
 */
function applicationRouteVisibleBindings(
  source: string,
  file: string,
  callbackName: string | undefined,
  bindingNames: ReadonlySet<string>,
  moduleBindings: ReadonlyMap<string, ApplicationRouteTopLevelBinding>,
): ReadonlyMap<string, ApplicationRouteTopLevelBinding> {
  if (!callbackName) return moduleBindings;
  const transpiled = transpileApplicationRouteModuleForDependencies(source, file);
  const callbackDeclarations = functionDeclarationRanges(transpiled)
    .filter((declaration) => declaration.name === callbackName);
  if (callbackDeclarations.length !== 1) return moduleBindings;
  const callback = callbackDeclarations[0];
  if (!callback) return moduleBindings;
  const ancestors = [
    ...functionDeclarationRanges(transpiled),
    ...arrowFunctionRanges(transpiled),
  ]
    .filter((declaration) =>
      declaration.open < callback.position
      && declaration.close > callback.close)
    .sort((left, right) =>
      (right.close - right.open) - (left.close - left.open));
  if (ancestors.length === 0) return moduleBindings;
  const visible = new Map(moduleBindings);
  for (const ancestor of ancestors) {
    const bodyStart = ancestor.open + 1;
    const body = transpiled.slice(bodyStart, ancestor.close);
    const lexicalBindings = applicationRouteLexicalBindings(
      body,
      bindingNames,
    );
    for (const binding of lexicalBindings.values()) {
      if (
        binding.kind !== 'declaration'
        || !/^(?:async\s+)?function\b|^class\b|^const\b/.test(binding.source)
      ) continue;
      visible.set(binding.name, {
        ...binding,
        position: bodyStart + binding.position,
      });
    }
  }
  return visible;
}

function arrowFunctionRanges(
  source: string,
): readonly ApplicationRouteFunctionDeclarationRange[] {
  const lexical = stripCommentsAndStrings(source);
  const ranges: ApplicationRouteFunctionDeclarationRange[] = [];
  for (const match of lexical.matchAll(/=>\s*\{/g)) {
    const position = match.index ?? 0;
    const open = source.indexOf('{', position);
    const close = open >= 0
      ? matchingDelimiter(source, open, '{', '}')
      : undefined;
    if (open < 0 || close === undefined) continue;
    ranges.push({ name: `<arrow:${position}>`, position, open, close });
  }
  return ranges;
}

function applicationRouteLexicalBindings(
  source: string,
  bindingNames: ReadonlySet<string>,
): ReadonlyMap<string, ApplicationRouteTopLevelBinding> {
  const lexical = stripCommentsAndStrings(source);
  const bindings = new Map<string, ApplicationRouteTopLevelBinding>();
  for (const match of lexical.matchAll(
    /(^|[^\w$])((?:async\s+)?function\s+[A-Za-z_$][\w$]*(?![\w$])|class\s+[A-Za-z_$][\w$]*(?![\w$])|const(?![\w$]))/gm,
  )) {
    const position = (match.index ?? 0) + (match[1]?.length ?? 0);
    if (!topLevelSourcePosition(source, position)) continue;
    const declaration = topLevelDeclarationBindingAt(
      source,
      position,
      bindingNames,
    );
    if (!declaration) continue;
    for (const name of declaration.names) {
      bindings.set(name, {
        name,
        source: declaration.source,
        analysisSource: declaration.source,
        kind: 'declaration',
        position,
      });
    }
  }
  return bindings;
}

/** New runtime intrinsics remain source-resolved dependencies, rather than
 * unconditional allowed names. An authored import/declaration wins; ambiguous
 * or mutable lexical shadows refuse instead of silently selecting the global.
 * No source module or intrinsic constructor is evaluated while serializing. */
const routeModuleFailureTransforms: readonly string[] = Object.freeze([
  'js:javascript:complete',
  'ts:node-typescript:complete',
  'ts:node-typescript:fallback',
  'ts:esbuild:complete',
  'ts:esbuild:fallback',
  'tsx:esbuild:complete',
  'tsx:esbuild:fallback',
  'jsx:esbuild:complete',
  'jsx:esbuild:fallback',
]);

function applicationRouteIntrinsicBindings(
  source: string,
  file: string,
  visible: ReadonlyMap<string, ApplicationRouteTopLevelBinding>,
): ReadonlyMap<string, ApplicationRouteTopLevelBinding> {
  const transformed = transpileApplicationRouteModuleWithOutcome(source, file);
  const transpiled = transformed.source;
  // This is a whole module: callback-expression declaration heuristics can
  // mistake strings/templates or object keys for lexical bindings. Inspect
  // actual binding positions in the same erased JavaScript AST instead.
  const declared = new Set<string>();
  const binding = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const kind = Reflect.get(node, 'type');
    if (kind === 'Identifier') { declared.add(Reflect.get(node, 'name')); return; }
    if (kind === 'RestElement') binding(Reflect.get(node, 'argument'));
    if (kind === 'AssignmentPattern') binding(Reflect.get(node, 'left'));
    if (kind === 'ArrayPattern') for (const item of Reflect.get(node, 'elements')) binding(item);
    if (kind === 'ObjectPattern') for (const item of Reflect.get(node, 'properties')) {
      binding(Reflect.get(item, Reflect.get(item, 'type') === 'RestElement' ? 'argument' : 'value'));
    }
  };
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) visit(child); return; }
    const kind = Reflect.get(node, 'type');
    if (kind === 'VariableDeclarator' || kind === 'ClassDeclaration' || kind === 'ClassExpression') binding(Reflect.get(node, 'id'));
    if (kind === 'FunctionDeclaration' || kind === 'FunctionExpression' || kind === 'ArrowFunctionExpression') {
      binding(Reflect.get(node, 'id'));
      for (const parameter of Reflect.get(node, 'params')) binding(parameter);
    }
    if (kind === 'CatchClause') binding(Reflect.get(node, 'param'));
    if (kind === 'ImportSpecifier' || kind === 'ImportDefaultSpecifier' || kind === 'ImportNamespaceSpecifier') binding(Reflect.get(node, 'local'));
    for (const key of Object.keys(node)) visit(Reflect.get(node, key));
  };
  let tree: unknown;
  try { tree = parse(transpiled, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true }); }
  catch {
    // Only fixed labels, byte counts and exact-byte hashes cross the existing
    // error channel. No filename, module text, parser/transform exception or
    // cause is retained. Hashes associate a passive local source observation;
    // they cannot grant dependency, principal or compiler-unit authority.
    const hash = (value: string) => createHash('sha256').update(value).digest('hex');
    const diagnostic = Object.freeze({
      phase: 'module-intrinsics', loader: transformed.loader, transformer: transformed.transformer,
      transformOutcome: transformed.outcome, fileSha256: hash(file), sourceSha256: hash(source),
      transformedSha256: hash(transpiled), sourceBytes: Buffer.byteLength(source),
      transformedBytes: Buffer.byteLength(transpiled),
    });
    const error = new SyntaxError(`APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED phase=module-intrinsics loader=${diagnostic.loader} transformer=${diagnostic.transformer} outcome=${diagnostic.transformOutcome} file=${diagnostic.fileSha256} source=${diagnostic.sourceSha256} transformed=${diagnostic.transformedSha256} bytes=${diagnostic.sourceBytes}/${diagnostic.transformedBytes}`);
    // Separate explicit public finite label; private diagnostics stay opaque.
    const label = [transformed.loader, transformed.transformer, transformed.outcome].join(':');
    const routeTransform = routeModuleFailureTransforms.find(known => known === label);
    Object.defineProperties(error, {
      code: { value: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED' },
      ...(routeTransform ? { routeTransform: { value: routeTransform } } : {}),
      ...(transformed.transformer === 'esbuild' && transformed.outcome === 'fallback' && transformed.failurePhase
        ? { routeTransformFailure: { value: transformed.failurePhase } } : {}),
      diagnostic: { value: diagnostic },
    });
    throw error;
  }
  visit(tree);
  if (declared.has('globalThis') || visible.has('globalThis')) return visible;
  const bindings = new Map(visible);
  for (const name of ['structuredClone', 'TypeError', 'RangeError', 'EvalError',
    'ReferenceError', 'SyntaxError', 'URIError', 'AggregateError']) {
    if (bindings.has(name) || declared.has(name)) continue;
    const declaration = `const ${name} = globalThis.${name};`;
    bindings.set(name, { name, kind: 'declaration', position: -1,
      source: declaration, analysisSource: declaration });
  }
  return bindings;
}

interface ApplicationRouteFunctionDeclarationRange {
  readonly name: string;
  readonly position: number;
  readonly open: number;
  readonly close: number;
}

function functionDeclarationRanges(
  source: string,
): readonly ApplicationRouteFunctionDeclarationRange[] {
  const lexical = stripCommentsAndStrings(source);
  const declarations: ApplicationRouteFunctionDeclarationRange[] = [];
  for (const match of lexical.matchAll(
    /(^|[^.$\w])((?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\()/gm,
  )) {
    const name = match[3];
    const position = (match.index ?? 0) + (match[1]?.length ?? 0);
    const parameterOpen = source.indexOf('(', position);
    const parameterClose = parameterOpen >= 0
      ? matchingDelimiter(source, parameterOpen, '(', ')')
      : undefined;
    const open = parameterClose === undefined
      ? -1
      : source.indexOf('{', parameterClose + 1);
    const close = open >= 0
      ? matchingDelimiter(source, open, '{', '}')
      : undefined;
    if (!name || open < 0 || close === undefined) continue;
    declarations.push({ name, position, open, close });
  }
  return declarations;
}

function routeHandlerName(source: string): string | undefined {
  return source.trim().match(
    /^\(?\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)(?![\w$])/,
  )?.[1];
}

/**
 * Retain only statically referenced members of an immutable factory result.
 * This prevents an otherwise valid callback from inheriting unrelated factory
 * branches (and their authoring-only state), while dynamic or ambiguous uses
 * continue through the ordinary fail-closed dependency walk.
 */
function specializedApplicationRouteFactoryBinding(
  binding: ApplicationRouteTopLevelBinding,
  bindings: ReadonlyMap<string, ApplicationRouteTopLevelBinding>,
  referenceSource: string,
): ApplicationRouteTopLevelBinding | undefined {
  if (binding.kind !== 'declaration') return undefined;
  const declaration = binding.source.trim();
  const initializer = declaration.match(
    /^const\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*\(/,
  );
  const instanceName = initializer?.[1];
  const factoryName = initializer?.[2];
  if (!instanceName || !factoryName) return undefined;
  const members = staticallyReferencedApplicationRouteMembers(
    referenceSource,
    instanceName,
  );
  if (!members || members.length === 0) return undefined;
  const factory = bindings.get(factoryName);
  if (factory?.kind !== 'declaration') return undefined;
  const factoryMatch = factory.source.match(
    /^(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/,
  );
  const factoryParameter = factoryMatch?.[1];
  if (!factoryParameter) return undefined;
  const callOpen = declaration.indexOf('(', initializer[0].length - 1);
  const callClose = callOpen >= 0
    ? matchingDelimiter(declaration, callOpen, '(', ')')
    : undefined;
  if (callClose === undefined) return undefined;
  const callArguments = splitTopLevelArguments(
    declaration.slice(callOpen + 1, callClose),
  );
  if (callArguments.length !== 1) return undefined;
  const argumentProperties = applicationRouteObjectLiteralProperties(
    callArguments[0] ?? '',
  );
  if (!argumentProperties) return undefined;
  const resultObject = applicationRouteReturnedFactoryObject(
    factory.source,
    members,
  );
  if (!resultObject) return undefined;
  const selected: string[] = [];
  const missing = new Set(members);
  for (const property of splitTopLevelArguments(resultObject)) {
    const memberName = property.trim().match(
      /^(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*(?:\(|:)/,
    )?.[1];
    if (!memberName || !missing.has(memberName)) continue;
    let source = property.trim();
    for (const [name, value] of argumentProperties) {
      source = source.replace(
        new RegExp(`${applicationRouteIdentifierPattern(factoryParameter)}\\s*\\.\\s*${applicationRouteIdentifierPattern(name)}`, 'g'),
        `(${value})`,
      );
    }
    if (new RegExp(applicationRouteIdentifierPattern(factoryParameter)).test(
      stripCommentsAndStrings(source),
    )) return undefined;
    if (applicationRouteSourceContainsThis(source)) {
      return undefined;
    }
    selected.push(source);
    missing.delete(memberName);
  }
  if (missing.size > 0) return undefined;
  const source = `const ${instanceName} = Object.freeze({\n${selected.join(',\n')}\n});`;
  return { ...binding, source, analysisSource: source };
}

function applicationRouteSourceContainsThis(source: string): boolean {
  let tree: unknown;
  try {
    tree = parse(`({${source}})`, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowAwaitOutsideFunction: true,
    });
  } catch {
    // A selected object member came from already-transpiled valid module
    // syntax. If it cannot be parsed in isolation, do not guess whether its
    // receiver semantics are safe to reconstruct.
    return true;
  }
  let found = false;
  const visit = (node: unknown): void => {
    if (found || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (Reflect.get(node, 'type') === 'ThisExpression') {
      found = true;
      return;
    }
    for (const key of Object.keys(node)) visit(Reflect.get(node, key));
  };
  visit(tree);
  return found;
}

function applicationRouteFactoryBindingRequiresSpecialization(
  binding: ApplicationRouteTopLevelBinding,
  referenceSource: string,
): boolean {
  if (binding.kind !== 'declaration') return false;
  const instanceName = binding.source.trim().match(
    /^const\s+([A-Za-z_$][\w$]*)\s*=\s*[A-Za-z_$][\w$]*\s*\(/,
  )?.[1];
  if (!instanceName) return false;
  const members = staticallyReferencedApplicationRouteMembers(
    referenceSource,
    instanceName,
  );
  return Boolean(members && members.length > 0);
}

function staticallyReferencedApplicationRouteMembers(
  source: string,
  identifier: string,
): readonly string[] | undefined {
  const lexical = stripCommentsAndStrings(source);
  const members = new Set<string>();
  const expression = new RegExp(applicationRouteIdentifierPattern(identifier), 'g');
  for (const match of lexical.matchAll(expression)) {
    let cursor = (match.index ?? 0) + identifier.length;
    while (/\s/.test(lexical[cursor] ?? '')) cursor += 1;
    if (lexical[cursor] !== '.') return undefined;
    cursor += 1;
    while (/\s/.test(lexical[cursor] ?? '')) cursor += 1;
    const member = lexical.slice(cursor).match(/^([A-Za-z_$][\w$]*)/)?.[1];
    if (!member) return undefined;
    members.add(member);
  }
  return [...members].sort();
}

function applicationRouteObjectLiteralProperties(
  source: string,
): ReadonlyMap<string, string> | undefined {
  const trimmed = source.trim();
  if (!trimmed.startsWith('{')) return undefined;
  const close = matchingDelimiter(trimmed, 0, '{', '}');
  if (close !== trimmed.length - 1) return undefined;
  const properties = new Map<string, string>();
  for (const property of splitTopLevelArguments(trimmed.slice(1, -1))) {
    const candidate = property.trim();
    const explicit = candidate.match(/^([A-Za-z_$][\w$]*)\s*:\s*([\s\S]+)$/);
    const shorthand = candidate.match(/^([A-Za-z_$][\w$]*)$/);
    const name = explicit?.[1] ?? shorthand?.[1];
    const value = explicit?.[2] ?? shorthand?.[1];
    if (!name || !value || properties.has(name)) return undefined;
    properties.set(name, value);
  }
  return properties;
}

function applicationRouteReturnedFactoryObject(
  factorySource: string,
  requiredMembers: readonly string[],
): string | undefined {
  const lexical = stripCommentsAndStrings(factorySource);
  const returned = [...lexical.matchAll(
    /(?<![\w$])return(?![\w$])\s+Object\s*\.\s*freeze\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*;/g,
  )];
  const candidates = returned.flatMap((statement) => {
    const resultName = statement[1];
    if (!resultName) return [];
    const declaration = new RegExp(
      `${applicationRouteIdentifierPattern('const')}\\s+${applicationRouteIdentifierPattern(resultName)}\\s*=\\s*\\{`,
      'g',
    );
    const matches = [...lexical.matchAll(declaration)];
    return matches.length === 1 ? [{ resultName, match: matches[0] }] : [];
  });
  const objects = candidates.flatMap((candidate) => {
    const open = factorySource.indexOf(
      '{',
      (candidate.match?.index ?? 0) + (candidate.match?.[0].length ?? 1) - 1,
    );
    const close = open >= 0
      ? matchingDelimiter(factorySource, open, '{', '}')
      : undefined;
    if (close === undefined) return [];
    const source = factorySource.slice(open + 1, close);
    const names = splitTopLevelArguments(source).flatMap((property) => {
      const name = property.trim().match(
        /^(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*(?:\(|:)/,
      )?.[1];
      return name ? [name] : [];
    });
    return requiredMembers.every((member) => names.includes(member))
      ? [source]
      : [];
  });
  return objects.length === 1 ? objects[0] : undefined;
}

function includeApplicationRouteBinding(
  name: string,
  topLevelBindings: ReadonlyMap<string, ApplicationRouteTopLevelBinding>,
  included: Map<string, ApplicationRouteTopLevelBinding>,
  unresolved: Set<string>,
  bindingNames: ReadonlySet<string>,
): void {
  if (
    !name
    || bindingNames.has(name)
    || included.has(name)
    || routeKeywords.has(name)
    || unresolved.has(name)
  ) return;
  const binding = topLevelBindings.get(name);
  if (!binding) {
    unresolved.add(name);
    return;
  }
  included.set(name, binding);
  if (binding.kind !== 'declaration') return;
  const nested = unsupportedRouteFreeIdentifiers(
    analyzeApplicationServerRouteSource(binding.analysisSource),
    new Set([...bindingNames, ...included.keys()]),
  );
  for (const nestedName of nested) {
    includeApplicationRouteBinding(
      nestedName,
      topLevelBindings,
      included,
      unresolved,
      bindingNames,
    );
  }
}

function selectedApplicationProviderSetups(
  setups: readonly ApplicationRouteProviderSetup[],
  bindings: ReadonlyMap<string, ApplicationRouteTopLevelBinding>,
  providerNodeIds: readonly string[],
): ApplicationRouteProviderSetup[] {
  if (providerNodeIds.length === 0) return [];
  const selected = setups.filter((setup) => {
    const candidates = applicationProviderSetupNodeIds(setup, bindings);
    return candidates.some((candidate) => providerNodeIds.includes(candidate))
      || providerNodeIds.some((nodeId) =>
        candidates.some((candidate) => nodeId.startsWith(`${candidate}.`)));
  });
  if (selected.length > 0) return selected;
  // An imported provider token does not necessarily expose its version and
  // qualification in the application source. A single setup remains
  // unambiguous and is safer to replay than silently constructing an injected
  // handle without its exhaustive profile authority.
  return setups.length === 1 ? [...setups] : [];
}

function applicationProviderSetupNodeIds(
  setup: ApplicationRouteProviderSetup,
  bindings: ReadonlyMap<string, ApplicationRouteTopLevelBinding>,
): readonly string[] {
  const binding = bindings.get(setup.providerIdentifier);
  const source = binding?.source ?? '';
  const providerInterface = source.match(/\binterface\s*:\s*['"]([A-Z][A-Za-z0-9]*)['"]/)?.[1]
    ?? importedProviderInterface(source, setup.providerIdentifier)
    ?? (/Provider$/.test(setup.providerIdentifier)
      ? setup.providerIdentifier
      : undefined);
  if (!providerInterface) return [];
  const compatibilityRevision = source.match(/\bversion\s*:\s*['"](v[0-9][A-Za-z0-9]*)['"]/)?.[1];
  const qualification = source.match(/\.\s*named\s*\(\s*['"]([^'"]+)['"]\s*\)/)?.[1];
  if (compatibilityRevision && qualification) {
    return [applicationProviderGraphNodeId(providerInterface, {
      compatibilityRevision,
      name: qualification,
    })];
  }
  return [`provider.${kubernetesNameSegment(providerInterface)}`];
}

function importedProviderInterface(
  source: string,
  localName: string,
): string | undefined {
  const named = source.match(/\{([^}]*)\}/)?.[1];
  if (!named) return undefined;
  for (const entry of named.split(',')) {
    const match = entry.trim().match(
      /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/,
    );
    if (!match) continue;
    const imported = match[1];
    const local = match[2] ?? imported;
    if (local === localName && imported?.endsWith('Provider')) return imported;
  }
  return undefined;
}

function applicationRouteSetupPrerequisites(
  setups: readonly ApplicationRouteProviderSetup[],
  bindings: ReadonlyMap<string, ApplicationRouteTopLevelBinding>,
  included: ReadonlyMap<string, ApplicationRouteTopLevelBinding>,
  bindingNames: ReadonlySet<string>,
): ApplicationRouteTopLevelBinding[] {
  const ordered: ApplicationRouteTopLevelBinding[] = [];
  const emitted = new Set<string>();
  const visiting = new Set<string>();
  const visit = (name: string): void => {
    if (emitted.has(name) || visiting.has(name) || bindingNames.has(name)) return;
    const binding = bindings.get(name);
    if (binding?.kind !== 'declaration' || !included.has(name)) return;
    visiting.add(name);
    const nested = unsupportedRouteFreeIdentifiers(
      analyzeApplicationServerRouteSource(binding.analysisSource),
      new Set([...bindingNames, name]),
    );
    for (const dependency of nested) visit(dependency);
    visiting.delete(name);
    emitted.add(name);
    ordered.push(binding);
  };
  for (const setup of setups) {
    const nested = unsupportedRouteFreeIdentifiers(
      analyzeApplicationServerRouteSource(setup.analysisSource),
      bindingNames,
    );
    for (const dependency of nested) visit(dependency);
  }
  return ordered;
}

function applicationRouteAnalysisBindings(
  roots: readonly string[],
  bindingNames: ReadonlySet<string>,
  topLevelBindings: ReadonlyMap<string, ApplicationRouteTopLevelBinding>,
  resolvedBindings: ReadonlyMap<string, ApplicationRouteTopLevelBinding> = new Map(),
): readonly ApplicationRouteTopLevelBinding[] {
  const included = new Map<string, ApplicationRouteTopLevelBinding>();
  const queue = [...roots];
  for (let index = 0; index < queue.length; index += 1) {
    const name = queue[index] ?? '';
    if (!name || bindingNames.has(name) || included.has(name)) continue;
    const binding = resolvedBindings.get(name) ?? topLevelBindings.get(name);
    if (!binding || binding.kind === 'import') continue;
    // A referenced durable handle is executable setup, but its callback owns
    // an independent purity/admission check. Re-scanning that implementation
    // as part of the caller would reject the ordinary function-native pattern
    // where orchestration calls an effect workflow or emits a typed signal.
    if (isDirectApplicationWorkflowHandleRegistration(binding.source)
      || isDirectApplicationSignalHandleRegistration(binding.source)) {
      continue;
    }
    included.set(name, binding);
    const nested = unsupportedRouteFreeIdentifiers(
      analyzeApplicationServerRouteSource(binding.analysisSource),
      new Set([...bindingNames, ...included.keys()]),
    );
    for (const nestedName of nested) {
      if (!included.has(nestedName)) queue.push(nestedName);
    }
  }
  return [...included.values()].sort(
    (left, right) => left.position - right.position,
  );
}

function applicationDatabaseProviderPrerequisite(source: string): boolean {
  const analysis = analyzeApplicationServerRouteSource(source);
  return analysis.memberCalls.some(
    (call) => call.methodName === 'database',
  ) || /\.\s*database\s*(?:;|$)/.test(analysis.strippedSource);
}

/**
 * A direct `const effect = application.workflow(...)` declaration is a typed
 * durable handle, not executable orchestration. Its implementation callback is
 * validated through its own registration path (task rules for a single-step
 * workflow, orchestration rules for a durable workflow). Rescanning the whole
 * declaration while validating a caller would incorrectly reject legal
 * coordinator-to-effect calls.
 *
 * The recognition is intentionally narrow and fail-closed: one identifier,
 * one direct member call, and no second declarator or trailing expression.
 */
function isDirectApplicationWorkflowHandleRegistration(source: string): boolean {
  const stripped = stripCommentsAndStrings(source);
  const match = stripped.match(
    /^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:workflow|[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*\.\s*workflow)\s*\(/,
  );
  if (!match) return false;
  const open = stripped.lastIndexOf('(', match[0].length - 1);
  if (open < 0) return false;
  const close = matchingDelimiter(stripped, open, '(', ')');
  if (close === undefined) return false;
  return /^;?\s*$/.test(stripped.slice(close + 1));
}

function isDirectApplicationSignalHandleRegistration(source: string): boolean {
  const stripped = stripCommentsAndStrings(source);
  const match = stripped.match(
    /^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*\.\s*signal\s*\(/,
  );
  if (!match) return false;
  const open = stripped.lastIndexOf('(', match[0].length - 1);
  if (open < 0) return false;
  const close = matchingDelimiter(stripped, open, '(', ')');
  if (close === undefined) return false;
  return /^;?\s*$/.test(stripped.slice(close + 1));
}

const applicationRouteSourceModulePath = fileURLToPath(import.meta.url);
const applicationDslModulePath = applicationRouteSourceModulePath.replace(/application-route-source(\.[cm]?[jt]sx?)$/, 'application$1');

export function extractApplicationRouteHandlerSource(
  method: ApplicationRouteSourceRoute['method'],
  handlerArgumentIndex: 1 | 2 = 1,
): { readonly source: string; readonly location: ApplicationRouteSourceLocation } | undefined {
  return extractApplicationCallArgumentSource(method.toLowerCase(), handlerArgumentIndex, true);
}

export function extractApplicationCallArgumentSource(methodName: string, argumentIndex: number, requireLiteralFirstArgument = false): { readonly source: string; readonly location: ApplicationRouteSourceLocation } | undefined {
  const previousStackTraceLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = Math.max(previousStackTraceLimit, 50);
  const stack = new Error().stack;
  Error.stackTraceLimit = previousStackTraceLimit;
  const locations = applicationRouteCallsiteLocations(stack);
  if (locations.length === 0) {
    debugRouteSourceExtraction('no callsite location');
    return undefined;
  }
  for (const location of locations) {
    try {
      const fileSource = readFileSync(location.file, 'utf8');
      const expression = callArgumentExpressionAtLocation(fileSource, location, methodName, argumentIndex, requireLiteralFirstArgument);
      if (!expression) {
        debugRouteSourceExtraction(`no route expression at ${location.file}:${location.line}:${location.column}`);
        continue;
      }
      return { source: transpileApplicationCallbackExpression(expression), location };
    } catch (error) {
      debugRouteSourceExtraction(error instanceof Error ? error.message : String(error));
    }
  }
  return undefined;
}

/** Extracts a function-valued property from an object literal passed to an app registrar. */
export function extractApplicationCallObjectFunctionSource(methodName: string, argumentIndex: number, property: string): { readonly source: string; readonly location: ApplicationRouteSourceLocation } | undefined {
  const previousStackTraceLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = Math.max(previousStackTraceLimit, 50);
  const stack = new Error().stack;
  Error.stackTraceLimit = previousStackTraceLimit;
  const locations = applicationRouteCallsiteLocations(stack);
  if (locations.length === 0) debugRouteSourceExtraction(`no ${methodName}.${property} callsite location`);
  for (const location of locations) {
    try {
      const fileSource = readFileSync(location.file, 'utf8');
      const methodNames = methodName === 'app.http' ? [methodName, 'post'] : [methodName];
      for (const candidateMethodName of methodNames) {
        const objectSource = callArgumentRawAtLocation(fileSource, location, candidateMethodName, argumentIndex);
        const expression = objectSource ? objectLiteralFunctionProperty(objectSource, property) : undefined;
        if (expression) {
          const identifier = expression.match(/^[A-Za-z_$][\w$]*$/u)?.[0];
          const declaration = identifier
            ? applicationRouteTopLevelBindings(fileSource, new Set(), location.file).bindings.get(identifier)
            : undefined;
          const callbackSource = declaration?.kind === 'declaration'
            && /^(?:async\s+)?function\s/.test(declaration.source)
            ? declaration.source
            : expression;
          return { source: transpileApplicationCallbackExpression(callbackSource), location };
        }
      }
      debugRouteSourceExtraction(`no ${methodName}.${property} expression at ${location.file}:${location.line}:${location.column}`);
    } catch (error) {
      debugRouteSourceExtraction(error instanceof Error ? error.message : String(error));
    }
  }
  return undefined;
}

function debugRouteSourceExtraction(message: string): void {
  // @environment user ARCHIMANCY_DEBUG_ROUTE_SOURCE: Set to `1` to print each fallback the compiler takes while
  //   extracting a route handler's source.
  if (process.env.ARCHIMANCY_DEBUG_ROUTE_SOURCE === '1') {
    console.error(`[archimancy] route source extraction fallback: ${message}`);
  }
}

/**
 * Installed dependencies are never callback sources, except maintained
 * Archimancy packages: they declare provider constructors on an application's
 * behalf, exactly as their workspace sources do. The compiler instruments the
 * same set (`applicationCallbackModuleIsInstrumentable`); a host that loads them
 * untransformed (a plain test run) must still find their callsites.
 */
function isUntrustedDependencyFrame(file: string): boolean {
  const marker = '/node_modules/';
  const dependency = file.lastIndexOf(marker);
  return dependency !== -1 && !file.slice(dependency + marker.length).startsWith('@archimancy/');
}

/** @internal Exported for the callsite regression. */
export function applicationRouteCallsiteLocations(stack: string | undefined): readonly ApplicationRouteSourceLocation[] {
  if (!stack) {
    return [];
  }
  const locations: ApplicationRouteSourceLocation[] = [];
  for (const line of stack.split('\n')) {
    const match = line.match(/\(?((?:file:\/\/)?\/[^():]+):(\d+):(\d+)\)?$/);
    if (!match) {
      continue;
    }
    const rawFile = match[1] ?? '';
    const normalizedRawFile = rawFile.replace(/[?#].*$/, '');
    const file = normalizedRawFile.startsWith('file://') ? fileURLToPath(normalizedRawFile) : normalizedRawFile;
    if (!file || isApplicationRouteInternalStackFrame(line, file) || isUntrustedDependencyFrame(file) || !existsSync(file) || !/\.[cm]?[jt]sx?$/.test(file)) {
      continue;
    }
    locations.push({ file, line: Number(match[2]), column: Number(match[3]) });
  }
  return locations;
}

function isApplicationRouteInternalStackFrame(line: string, file: string): boolean {
  if (file === applicationRouteSourceModulePath || file === applicationDslModulePath) {
    return true;
  }
  return /\bat (?:extractApplicationRouteHandlerSource|extractApplicationCallArgumentSource|extractApplicationCallObjectFunctionSource|applicationRouteCallsiteLocations?|record|Object\.(?:get|post))\b/.test(line);
}

function callArgumentExpressionAtLocation(source: string, location: ApplicationRouteSourceLocation, methodName: string, argumentIndex: number, requireLiteralFirstArgument: boolean): string | undefined {
  const args = callArgumentsAtLocation(source, location, methodName);
  const firstArgument = args?.[0]?.trim() ?? '';
  const handlerSource = args?.[argumentIndex]?.trim();
  if (!handlerSource || (argumentIndex >= 1 && !/(?:=>|^\s*(?:async\s+)?function\b)/.test(handlerSource)) || (requireLiteralFirstArgument && !/^['"`]/.test(firstArgument))) return undefined;
  return handlerSource;
}

function callArgumentRawAtLocation(source: string, location: ApplicationRouteSourceLocation, methodName: string, argumentIndex: number): string | undefined {
  return callArgumentsAtLocation(source, location, methodName)?.[argumentIndex]?.trim();
}

function callArgumentsAtLocation(source: string, location: ApplicationRouteSourceLocation, methodName: string): readonly string[] | undefined {
  const position = sourceOffsetForLineColumn(source, location.line, location.column);
  const searchStart = Math.max(0, position - 4000);
  const searchEnd = Math.min(source.length, position + 8000);
  const windowSource = source.slice(searchStart, searchEnd);
  const calls: { readonly openParen: number; readonly closeParen: number; readonly distance: number; readonly args: readonly string[] }[] = [];
  const callPattern = new RegExp(
    `${applicationRouteIdentifierPattern(methodName)}\\s*\\(`,
    'g',
  );
  for (const match of windowSource.matchAll(callPattern)) {
    const openParen = searchStart + (match.index ?? 0) + match[0].lastIndexOf('(');
    const closeParen = matchingDelimiter(source, openParen, '(', ')');
    if (closeParen === undefined) {
      continue;
    }
    const args = splitTopLevelArguments(source.slice(openParen + 1, closeParen));
    calls.push({ openParen, closeParen, distance: position >= openParen && position <= closeParen ? 0 : Math.abs(openParen - position), args });
  }
  const call = calls.sort((left, right) => left.distance - right.distance)[0];
  if (!call) {
    return undefined;
  }
  return call.args;
}

function objectLiteralFunctionProperty(source: string, property: string): string | undefined {
  const path = property.split('.');
  if (path.some((segment) => !/^[$A-Z_a-z][$\w]*$/.test(segment))) return undefined;
  let owner = source;
  for (const segment of path.slice(0, -1)) {
    const nested = objectLiteralPropertyValue(owner, segment);
    if (!nested) return undefined;
    owner = nested;
  }
  return objectLiteralDirectFunctionProperty(owner, path.at(-1) ?? '');
}

function objectLiteralPropertyValue(source: string, property: string): string | undefined {
  const trimmed = source.trim();
  if (!trimmed.startsWith('{')) return undefined;
  const close = matchingDelimiter(trimmed, 0, '{', '}');
  if (close === undefined) return undefined;
  for (const entry of splitTopLevelArguments(trimmed.slice(1, close))) {
    const candidate = entry.trim();
    const assignment = candidate.match(new RegExp(`^(?:['"]${escapeRegExp(property)}['"]|${escapeRegExp(property)})\\s*:\\s*([\\s\\S]+)$`));
    if (assignment?.[1]) return assignment[1].trim();
  }
  return undefined;
}

function objectLiteralDirectFunctionProperty(source: string, property: string): string | undefined {
  const trimmed = source.trim();
  if (!trimmed.startsWith('{')) return undefined;
  const close = matchingDelimiter(trimmed, 0, '{', '}');
  if (close === undefined) return undefined;
  for (const entry of splitTopLevelArguments(trimmed.slice(1, close))) {
    const candidate = entry.trim();
    const assignment = candidate.match(new RegExp(`^(?:['"]${escapeRegExp(property)}['"]|${escapeRegExp(property)})\\s*:\\s*([\\s\\S]+)$`));
    if (assignment?.[1]) return assignment[1].trim();
    const method = candidate.match(new RegExp(`^(async\\s+)?${escapeRegExp(property)}\\s*(\\([^)]*\\)\\s*\\{[\\s\\S]*\\})$`));
    if (method?.[2]) return `${method[1] ?? ''}function ${property}${method[2]}`;
  }
  return undefined;
}

function sourceOffsetForLineColumn(source: string, line: number, column: number): number {
  let currentLine = 1;
  let offset = 0;
  while (currentLine < line && offset < source.length) {
    if (source[offset] === '\n') {
      currentLine += 1;
    }
    offset += 1;
  }
  return Math.min(source.length, offset + Math.max(0, column - 1));
}
