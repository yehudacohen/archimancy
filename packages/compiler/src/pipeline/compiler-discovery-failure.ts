import { isNativeError, isProxy } from 'node:util/types';
import { publicDiagnosticRecords } from '../diagnostics/public-diagnostic-registry.js';

/** Closed negative diagnostic only. No path, text, value, identity or authority. */
export type CompilerDiscoveryFailureStage =
  | 'entrypoint-setup' | 'entrypoint-bundle' | 'entrypoint-digest'
  | 'entrypoint-evaluation' | 'entrypoint-footprint' | 'entrypoint-exports'
  | 'composition-selection' | 'profile-plan' | 'profile-materialization'
  | 'application-graph' | 'worker-timeout';

export const applicationDiscoveryWorkerSteps = Object.freeze([
  'startup', 'discovering', 'bundling', 'evaluating', 'after-evaluation', 'reply',
] as const);
export type ApplicationDiscoveryWorkerStep = typeof applicationDiscoveryWorkerSteps[number];
export type CompilerDiscoveryNativeKind = 'error' | 'type-error' | 'reference-error' | 'range-error' | 'syntax-error' | 'other-native';
export interface LocalRuntimeCompilerDiscoveryFailure {
  readonly stage: CompilerDiscoveryFailureStage;
  /** Last correlated progress before a Worker deadline, not a stack or cause. */
  readonly workerStep?: ApplicationDiscoveryWorkerStep;
  readonly nativeKind?: CompilerDiscoveryNativeKind;
  /** Fixed known Source/Node code observation; never a unique-cause proof. */
  readonly observedCode?: string;
  readonly observedCodeSource?: 'own-code' | 'message-prefix';
  /** Fixed public producer label; no private diagnostic/hashes/paths/values. */
  readonly routeTransform?:
    'js:javascript:complete'
    | 'ts:node-typescript:complete'
    | 'ts:node-typescript:fallback'
    | 'ts:esbuild:complete'
    | 'ts:esbuild:fallback'
    | 'tsx:esbuild:complete'
    | 'tsx:esbuild:fallback'
    | 'jsx:esbuild:complete'
    | 'jsx:esbuild:fallback';
  /** Exact authoring facade catch frontier; never an exception text/cause. */
  readonly routeTransformFailure?: 'module-load' | 'api-shape' | 'transform-call';
}
const stages: readonly CompilerDiscoveryFailureStage[] = Object.freeze([
  'entrypoint-setup', 'entrypoint-bundle', 'entrypoint-digest',
  'entrypoint-evaluation', 'entrypoint-footprint', 'entrypoint-exports',
  'composition-selection', 'profile-plan', 'profile-materialization', 'application-graph', 'worker-timeout',
]);
// Existing public supplier inventory plus explicitly fixed Source/Node refusal
// names. No arbitrary Error.code/name/message token enters a snapshot.
const observedCodes = new Set<string>([...publicDiagnosticRecords.map(row => row.code),
  'LOCAL_PRIVATE_CONFIGURATION_SOURCE_UNRESOLVED',
  'LOCAL_NATIVE_COMPILER_COHORT_UNSUPPORTED', 'LOCAL_NATIVE_COMPILER_COHORT_INCOMPLETE',
  'LOCAL_NATIVE_COMPILER_CONFIGURATION_SOURCE_INVALID', 'LOCAL_NATIVE_COMPILER_CONFIGURATION_SOURCE_UNRESOLVED',
  'LOCAL_NATIVE_COMPILER_MANAGED_HOST_ARTIFACT_UNRESOLVED', 'LOCAL_NATIVE_COMPILER_REQUIREMENTS_INCOMPLETE',
  'LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED', 'LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE',
  'LOCAL_RUNTIME_DISCOVERY_ROOT_UNISSUED', 'COMPILER_MODULE_LOAD_WITNESS_UNAVAILABLE',
  'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_PACKAGE_IMPORT_NOT_DEFINED',
  'ERR_REQUIRE_ESM', 'ERR_REQUIRE_ASYNC_MODULE', 'ERR_UNKNOWN_FILE_EXTENSION',
  'ERR_UNSUPPORTED_DIR_IMPORT', 'ERR_DLOPEN_FAILED',
  // Existing callback-source parser label; observation only, not callsite proof.
  'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED',
]);
const nativePrototypes: readonly Readonly<{ prototype: object; kind: CompilerDiscoveryNativeKind }>[] = Object.freeze([
  {prototype:Error.prototype,kind:'error'}, {prototype:TypeError.prototype,kind:'type-error'},
  {prototype:ReferenceError.prototype,kind:'reference-error'}, {prototype:RangeError.prototype,kind:'range-error'},
  {prototype:SyntaxError.prototype,kind:'syntax-error'},
]);
const nativeKinds: readonly CompilerDiscoveryNativeKind[] = Object.freeze(['error','type-error','reference-error','range-error','syntax-error','other-native']);
const routeTransforms: readonly NonNullable<LocalRuntimeCompilerDiscoveryFailure['routeTransform']>[] = Object.freeze([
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
const routeTransformFailures = Object.freeze(['module-load', 'api-shape', 'transform-call'] as const);
function observedNativeFailure(cause: unknown): Readonly<Omit<LocalRuntimeCompilerDiscoveryFailure, 'stage'>> | undefined {
  if (!isNativeError(cause) || isProxy(cause)) return;
  const prototype = Object.getPrototypeOf(cause);
  const nativeKind = nativePrototypes.find(row => row.prototype === prototype)?.kind ?? 'other-native';
  const code = Object.getOwnPropertyDescriptor(cause, 'code');
  const ownCode = code && Object.hasOwn(code,'value') && typeof code.value==='string' && code.value.length<=128 && observedCodes.has(code.value) ? code.value : undefined;
  let coded: {observedCode:string;observedCodeSource:'own-code'|'message-prefix'} | undefined;
  if (ownCode) coded={observedCode:ownCode,observedCodeSource:'own-code'};
  else {
    const message = Object.getOwnPropertyDescriptor(cause, 'message');
    const candidate = message && Object.hasOwn(message,'value') && typeof message.value === 'string'
      ? /^([A-Z][A-Z0-9_]{0,127})(?=[:\s]|$)/u.exec(message.value)?.[1] : undefined;
    if(candidate && observedCodes.has(candidate))coded={observedCode:candidate,observedCodeSource:'message-prefix'};
  }
  // Only the fixed public own-code route may carry this finite label.
  // Never inspect the existing private diagnostic object or extra Error data.
  const field = ownCode === 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED'
    ? Object.getOwnPropertyDescriptor(cause, 'routeTransform') : undefined;
  const routeTransform = field && Object.hasOwn(field, 'value')
    ? routeTransforms.find(known => known === field.value) : undefined;
  const failureField = routeTransform?.endsWith(':esbuild:fallback')
    ? Object.getOwnPropertyDescriptor(cause, 'routeTransformFailure') : undefined;
  const routeTransformFailure = failureField && Object.hasOwn(failureField, 'value')
    ? routeTransformFailures.find(known => known === failureField.value) : undefined;
  return Object.freeze({nativeKind,...coded,...(routeTransform ? {routeTransform} : {}),
    ...(routeTransformFailure ? {routeTransformFailure} : {})});
}
/** @internal A registered compiler code from ordinary Error data only. */
export function nativeCompilerDiagnosticCode(cause: unknown): string | undefined {
  return observedNativeFailure(cause)?.observedCode;
}
const results = new WeakMap<object, Readonly<LocalRuntimeCompilerDiscoveryFailure>>();
const localCauses = new WeakMap<object, Error>();
const errors = new WeakMap<object, Readonly<LocalRuntimeCompilerDiscoveryFailure>>();
const objectKey = (value: unknown): value is object => value !== null && (typeof value === 'object' || typeof value === 'function');

/** @internal Exact Source-owned false Result identity; no Result.error/value reads.
 * Diagnostic refusal never replaces or mutates the original Result. */
export function recordCompilerDiscoveryResultFailure<T>(result: T, stage: CompilerDiscoveryFailureStage, cause?: unknown,
  workerStep?: ApplicationDiscoveryWorkerStep): T {
  if (!objectKey(result) || isProxy(result) || !stages.some(known => known === stage)) return result;
  if (stage === 'worker-timeout' ? !applicationDiscoveryWorkerSteps.some(step => step === workerStep) : workerStep !== undefined) return result;
  const ok = Object.getOwnPropertyDescriptor(result, 'ok');
  if (ok && Object.hasOwn(ok, 'value') && ok.value === false && !results.has(result)) {
    const observed = observedNativeFailure(cause);
    if (isNativeError(cause) && !isProxy(cause)) localCauses.set(result, cause);
    results.set(result, Object.freeze({ stage, ...observed, ...(workerStep ? { workerStep } : {}) }));
  }
  return result;
}
/** @internal Only local reproof may recover the original exception. A Worker
 * reply registers diagnostic DATA but cannot reconstruct this cause. */
export function localCompilerDiscoveryResultCause(value: unknown): Error | undefined {
  return objectKey(value) ? localCauses.get(value) : undefined;
}
/** @internal Copies, fields, decoded DTOs and lookalike errors do not issue. */
export function issuedCompilerDiscoveryResultFailure(value: unknown): Readonly<LocalRuntimeCompilerDiscoveryFailure> | undefined {
  return objectKey(value) ? results.get(value) : undefined;
}
/** @internal Strict closed DATA decoder. It never issues Result/Error provenance. */
export function readCompilerDiscoveryFailure(value: unknown): Readonly<LocalRuntimeCompilerDiscoveryFailure> | undefined {
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)) return;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return;
  const keys = Reflect.ownKeys(value);
  if (keys.length < 1 || keys.length > 7 || keys.some(key => key !== 'stage' && key !== 'nativeKind' && key !== 'observedCode' && key !== 'observedCodeSource' && key !== 'routeTransform' && key !== 'routeTransformFailure' && key !== 'workerStep')) return;
  const field = Object.getOwnPropertyDescriptor(value, 'stage');
  if (!field?.enumerable || !Object.hasOwn(field, 'value')) return;
  const stage = stages.find(known => known === field.value);
  if (!stage) return;
  const own = (key: string): unknown => {
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    return descriptor?.enumerable && Object.hasOwn(descriptor,'value') ? descriptor.value : undefined;
  };
  const workerStep = applicationDiscoveryWorkerSteps.find(step => step === own('workerStep'));
  if (stage === 'worker-timeout' ? !workerStep : Object.hasOwn(value, 'workerStep')) return;
  const nativeKind=nativeKinds.find(kind => kind===own('nativeKind'));
  if (Object.hasOwn(value,'nativeKind') && !nativeKind) return;
  const observed=own('observedCode'), codeSource=own('observedCodeSource');
  if (Object.hasOwn(value,'observedCode') && (!nativeKind || typeof observed!=='string' || observed.length>128 || !observedCodes.has(observed) || (codeSource!=='own-code' && codeSource!=='message-prefix'))) return;
  if (Object.hasOwn(value,'observedCodeSource') && typeof observed!=='string') return;
  const coded: Pick<LocalRuntimeCompilerDiscoveryFailure,'observedCode'|'observedCodeSource'> | undefined = typeof observed==='string' && (codeSource==='own-code'||codeSource==='message-prefix') ? {observedCode:observed,observedCodeSource:codeSource} : undefined;
  const routeTransform = routeTransforms.find(known => known === own('routeTransform'));
  if (Object.hasOwn(value, 'routeTransform')
    && (!routeTransform || observed !== 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED' || codeSource !== 'own-code')) return;
  const routeTransformFailure = routeTransformFailures.find(known => known === own('routeTransformFailure'));
  if (Object.hasOwn(value, 'routeTransformFailure')
    && (!routeTransformFailure || !routeTransform?.endsWith(':esbuild:fallback'))) return;
  return Object.freeze({ stage, ...(workerStep ? { workerStep } : {}), ...(nativeKind ? {nativeKind} : {}), ...coded,
    ...(routeTransform ? {routeTransform} : {}), ...(routeTransformFailure ? {routeTransformFailure} : {}) });
}
/** @internal Paired discovery Worker decoder only. The DATA stays negative;
 * no graph, callback, request or runtime authority is issued here. */
export function recordCompilerDiscoveryResultFailureData(result: unknown, value: unknown): void {
  if (!objectKey(result) || isProxy(result) || results.has(result)) return;
  const ok = Object.getOwnPropertyDescriptor(result, 'ok');
  if (!ok || !Object.hasOwn(ok, 'value') || ok.value !== false) return;
  const failure = readCompilerDiscoveryFailure(value);
  if (failure) results.set(result, failure);
}

/** @internal Version-matched owning server bridge. Only already-issued identities
 * may supply the closed observation; copies/fields/decoded DTOs never do.
 * The finite operation list is Source-provided, never a cause/error traversal. */
export function inheritLocalRuntimeCompilerDiscoveryFailure<T>(target: T, operation: readonly unknown[]): T {
  if (!isNativeError(target) || isProxy(target) || errors.has(target)
    || !Array.isArray(operation) || isProxy(operation)) return target;
  const length = Object.getOwnPropertyDescriptor(operation, 'length');
  if (!length || !Object.hasOwn(length, 'value') || !Number.isSafeInteger(length.value) || length.value < 0) return target;
  for (let index = 0; index < Math.min(length.value, 16); index++) {
    const field = Object.getOwnPropertyDescriptor(operation, String(index));
    if (!field || !Object.hasOwn(field, 'value')) return target;
    const source = field.value;
    if (!objectKey(source) || isProxy(source)) continue;
    const observation = errors.get(source) ?? results.get(source);
    if (observation) { errors.set(target, observation); break; }
  }
  return target;
}

/** @internal Called only by the exact failed-discovery bridge or the owning
 * parent after strict nonce/binding-bound failed-reply decoding. No success proof. */
export function recordCompilerDiscoveryFailureError(error: unknown, value: unknown): void {
  if (!isNativeError(error) || isProxy(error) || errors.has(error)) return;
  const failure = readCompilerDiscoveryFailure(value);
  if (failure) errors.set(error, failure);
}
/** Historical Source-issued stage/native-prototype/public-prefix observation for this exact caught Error only.
 * No property/getter reads or provenance from copies; no unique-cause, current
 * request, launch, credential, retention or process-custody authority. */
export function localRuntimeCompilerDiscoveryFailure(error: unknown): Readonly<LocalRuntimeCompilerDiscoveryFailure> | undefined {
  return objectKey(error) ? errors.get(error) : undefined;
}
