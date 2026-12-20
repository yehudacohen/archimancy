import { type ApplicationLocalProtectedCredentialReference, snapshotApplicationLocalProtectedCredentialReference } from '@archimancy/deployment-compiler/implementation-contributions';
import { retainRequiredColdGenerationOnFailure } from './local-runtime-private-generation-failure.js';
import {snapshotCompilerModuleRootRefusal,type CompilerModuleRootRefusal} from '../bundling/compiler-module-root-refusal.js';
import { type LocalRuntimeCompilerDiscoveryFailure, readCompilerDiscoveryFailure, recordCompilerDiscoveryFailureError } from './compiler-discovery-failure.js';
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect, types } from 'node:util';
import { readExecutionFileFinalizationDiagnostic } from '../application-containers/execution-file-diagnostic.js';
import { type DeclaredLocalWebArtifactRoot, snapshotDeclaredLocalWebArtifactRoot } from '../application-host/index.js';
import { type LocalDevWorkflowEmissionData, localDevWorkflowEmissionMatchesInput, localDevWorkflowQualificationWorkerId, snapshotLocalDevWorkflowEmissionData } from '../application-workflows/local-dev-emission-data.js';
import { type CompilationObservation, compilationPhaseNames } from './compilation-observation.js';
import { type CompilerEmissionFailure, readCompilerEmissionFailure } from './compiler-emission-failure.js';
import { type CompilerFailureCause, formatCompilerFailureCause } from './compiler-failure-cause.js';
import type { LocalDevQueryProcessFailurePhase } from './local-dev-query-failure-phases.js';
import { readLocalDevRuntimeWatchdogPacket, type LocalDevRuntimeWatchdogNotice } from './local-dev-runtime-watchdog-notice.js';
import { snapshotLocalRuntimeQueryCompilerHostFailure, type LocalRuntimeQueryCompilerHostFailure } from './local-query-compiler-initialization-failure.js';
import { localDevQuerySessionBudgetMs } from './local-dev-query-session-policy.js';
import { type LocalDevRuntimeFootprint, snapshotLocalDevRuntimeFootprint } from './local-dev-runtime-footprint-data.js';
import { readLocalRuntimeCompilerStartupDiagnostic } from './local-dev-runtime-footprint-refusal.js';
import { readLocalRuntimeCompilerMemoryDiagnostic } from './local-runtime-compiler-memory-diagnostic.js';
import { isLocalRuntimeGraphMismatch, type LocalRuntimeGraphFingerprint, type LocalRuntimeGraphMismatch, localRuntimeGraphMemberKinds, localRuntimeGraphPathClasses } from './local-runtime-graph-reproof.js';
import type { LocalRuntimePreflightInput } from './local-runtime-preflight-process.js';
import { snapshotLocalRuntimePreflightInput } from './local-runtime-preflight-process.js';
import { LOCAL_RUNTIME_SOURCE_REPROOF_CODES } from './local-runtime-source-reproof.js';
import { digestLocalRuntimeValue } from './local-runtime-value-digest.js';
import { assertOriginalInputRuntimeDiscoveryRoot, type RuntimeDiscoveryRootDescriptor, snapshotRuntimeDiscoveryRoot } from './local-runtime-discovery-root.js';
import { defaultCompilerProofDeadlineMs, isCompilerProofDeadlineMs } from '../bundling/compiler-proof-deadline.js';
import type { Result } from '@archimancy/core';
import { readApplicationDiscoveryWorkerReply } from './application-discovery-reply.js';
import { serialize } from 'node:v8';
import type { DiscoveredApplicationGraph } from './index.js';

export const LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION = 'archimancy.localRuntimeCompilerProcess/v1alpha1';
export interface LocalRuntimeCompilerProcessPolicy {
  readonly heapMiB: number;
  readonly timeoutMs: number;
  readonly maximumGroupRssMiB?: number;
  /** Maximum time for one Local compiler proof. The overall request deadline still applies. */
  readonly proofDeadlineMs?: number;
}
// Independent supplier host policy. V8 old space is not a total RSS/native cap.
export const DEFAULT_LOCAL_RUNTIME_COMPILER_PROCESS_POLICY: Readonly<Required<LocalRuntimeCompilerProcessPolicy>> = Object.freeze({
  heapMiB: 4096, timeoutMs: 3_600_000, maximumGroupRssMiB: 8192, proofDeadlineMs: defaultCompilerProofDeadlineMs,
});
export type LocalRuntimeCompilerJson = null | boolean | number | string | readonly LocalRuntimeCompilerJson[] | { readonly [key: string]: LocalRuntimeCompilerJson };
export interface LocalRuntimeCompilerEmissionDescriptor {
  readonly entrypoint: string; readonly compositionName: string; readonly profile: string; readonly outDir: string;
  readonly sourceBundleDigest: string; readonly graphDigest: string; readonly sourcePlanDigest: string;
  readonly requirementsDigest: string; readonly expectedRuntimeSourceIdentity: string; readonly retainedOutputBudgetBytes: number;
  readonly ignorePrebuiltWebArtifacts?: true;
  readonly declaredWebArtifactRoot?: DeclaredLocalWebArtifactRoot;
  readonly configurationEnvironment: Readonly<Record<string, string>>;
  readonly privateConfiguration: readonly LocalRuntimeCompilerJson[];
  /** Retained references of the original cold generation. Only the fixed warm
   * compiler uses these; the live root still owns the files and their proofs. */
  readonly retainedPrivateConfiguration?: { readonly root: string; readonly files: readonly LocalRuntimeCompilerPrivateConfigurationFile[] };
  readonly privateCredentialMetadata: readonly LocalRuntimeCompilerJson[]; readonly localResourceAuthorityModule?: string;
  readonly graphFingerprint?: LocalRuntimeGraphFingerprint;
  /** Private qualification input only; no API/profile/env selector or launch grant. */
  readonly workflowQualificationWorkerId?: string;
  /** Exact artifact IDs selected by the Local API compiler. */
  readonly artifactTargets?: readonly string[];
  readonly captureRuntimeFootprint?: true;
  /** Fixed issuer requirement, cold only; never a root or execution grant. */
  readonly requireRootQueryBaseline?:true;
  readonly runtimeFootprintBaseline?: LocalDevRuntimeFootprint;
  /** Private bound correspondence only; parent nominal owner is mandatory before dispatch. */
  readonly discoveryRoot?: RuntimeDiscoveryRootDescriptor;
}
export interface LocalRuntimeCompilerPrivateConfigurationFile { readonly path: string; readonly digest: string; }
export interface LocalRuntimeCompilerPrivateCredentialRegistration {
  readonly artifactId: string; readonly implementationId: string; readonly alias: string; readonly reference: ApplicationLocalProtectedCredentialReference;
}
export interface LocalRuntimeCompilerEmissionResult {
  readonly manifestJsonPath: string; readonly manifestDigest: string; readonly consumedWeb: boolean;
  readonly privateConfigurationFiles: readonly LocalRuntimeCompilerPrivateConfigurationFile[];
  readonly privateCredentialRegistrations: readonly LocalRuntimeCompilerPrivateCredentialRegistration[];
  readonly capturedHostMembers: readonly LocalRuntimePreflightInput[]; readonly resourceAuthority?: { readonly source: string; readonly digest: string };
  readonly workflowQualification?: LocalDevWorkflowEmissionData;
  readonly runtimeFootprint?: LocalDevRuntimeFootprint;
  readonly compilerUnitSealDigest?: string;
}
export interface LocalRuntimeCompilerProcessRequest {
  readonly apiVersion: typeof LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION; readonly nonce: string; readonly binding: string;
  readonly input: LocalRuntimeCompilerEmissionDescriptor; readonly timeBudgetMs: number; readonly maximumGroupRssBytes: number;
  readonly proofDeadlineMs?: number;
  readonly prepareDiscovery?: true;
}
export type LocalRuntimeCompilerObservation = { readonly kind: 'compilation'; readonly observation: CompilationObservation }
  | {readonly kind:'root-refusal';readonly refusal:CompilerModuleRootRefusal}
  | { readonly kind: 'bundling'; readonly outputPathDigest: string; readonly index: number; readonly entryCount: number; readonly durationMs: number; readonly queueMs?: number; readonly sampledGroupRssPeakBytes?: number; readonly sampledEsbuildRssPeakBytes?: number; readonly purpose?: 'discovery' | 'emission' | 'source-reproof';
      readonly memory?: CompilationObservation['memory']; };
export type LocalRuntimeCompilerProcessReply = { readonly apiVersion: typeof LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION; readonly nonce: string; readonly binding: string }
  & ({ readonly kind: 'result'; readonly ok: true; readonly result: LocalRuntimeCompilerEmissionResult }
    | { readonly kind: 'result'; readonly ok: false; readonly code: LocalRuntimeCompilerRefusalCode; readonly discoveryFailure?: Readonly<LocalRuntimeCompilerDiscoveryFailure>; readonly graphMismatch?: LocalRuntimeGraphMismatch; readonly executionFilesFailure?: string; readonly emissionFailure?: CompilerEmissionFailure }
    | { readonly kind: 'observation'; readonly observation: LocalRuntimeCompilerObservation });
// Typed compatibility code remains discoverable in the public diagnostic inventory.
const legacySourceChangedCode: 'LOCAL_APPLICATION_RUNTIME_SOURCE_CHANGED_DURING_COMPILATION' = 'LOCAL_APPLICATION_RUNTIME_SOURCE_CHANGED_DURING_COMPILATION';
// typecast: Fixed private refusal vocabulary never transports child error text.
export const LOCAL_RUNTIME_COMPILER_REFUSAL_CODES = [...LOCAL_RUNTIME_SOURCE_REPROOF_CODES, 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', legacySourceChangedCode,
  'LOCAL_RUNTIME_ENTRYPOINT_INVALID', 'LOCAL_RUNTIME_ENTRYPOINT_CHANGED', 'LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED',
  'LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID', 'LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING', 'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED',
  'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED', 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE'] as const;
export type LocalRuntimeCompilerRefusalCode = typeof LOCAL_RUNTIME_COMPILER_REFUSAL_CODES[number];
export function isLocalRuntimeCompilerRefusalCode(value: unknown): value is LocalRuntimeCompilerRefusalCode {
  return typeof value === 'string' && LOCAL_RUNTIME_COMPILER_REFUSAL_CODES.some(code => code === value);
}
type ProcessFailure = LocalRuntimeCompilerRefusalCode | 'LOCAL_RUNTIME_COMPILER_INPUT_INVALID' | 'LOCAL_RUNTIME_COMPILER_POLICY_INVALID'
  | 'LOCAL_RUNTIME_COMPILER_RUNTIME_UNSUPPORTED' | 'LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE' | 'LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT'
  | 'LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID' | 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED' | 'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED'
  | 'LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED' | 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED';
interface FailureMetadata { readonly observationCheck?: string; readonly observationUnavailableMs?: number; readonly discoveryFailure?: Readonly<LocalRuntimeCompilerDiscoveryFailure>; readonly exitCode?: number; readonly signal?: string | null; readonly retirementCheck?: 'identity' | 'group-probe' | 'signal-send' | 'deadline'; readonly errno?: 'EPERM' | 'ESRCH' | 'EINVAL' | 'EACCES' | 'unknown'; readonly maximumBytes?: number; readonly observedBytes?: number; readonly graphMismatch?: LocalRuntimeGraphMismatch; readonly executionFilesFailure?: string; readonly emissionFailure?: CompilerEmissionFailure; }
const maximumProtocolBytes = 8 * 1024 * 1024, maximumDiscoveryFrameBytes = 64 * 1024 * 1024, maximumJsonNodes = 131072, maximumJsonDepth = 64;
/** @internal Joined compiler-writer completion only. The directory is descriptive;
 * copies, decoded IPC and caller-selected paths cannot supply its nominal origin.
 * Allocation custody, complete byte inventory, pins, fresh lowering/currentness
 * and a serving-process grant remain separate requirements. */
export interface LocalRuntimeCompilerGenerationCompletion { readonly directory: string; }
const completedGenerations = new WeakMap<LocalRuntimeCompilerGenerationCompletion, string>();
const issuedInputs = new WeakMap<object, LocalRuntimeCompilerEmissionDescriptor>();
const issuedResults = new WeakMap<object, LocalRuntimeCompilerGenerationCompletion>(), ownedFailures = new WeakSet<Error>();
let slots: Promise<void> = Promise.resolve(), retirementUnconfirmed = false;
export interface LocalRuntimeCompilerExitObservation extends LocalRuntimeQueryCompilerHostFailure {
  readonly code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED';
  readonly compilerStartupPhase?: LocalDevQueryProcessFailurePhase;
  readonly compilerBootstrapWallImminent?: true;
  /** An observed notice alone does not identify the sender of the exit signal. */
  readonly compilerWatchdog?: LocalDevRuntimeWatchdogNotice;
}
const coldExitObservations = new WeakMap<object, LocalRuntimeCompilerExitObservation>();
/** Passive DATA from the exact owning cold failure after retirement handling. */
export function localRuntimeCompilerExitObservation(cause: unknown): LocalRuntimeCompilerExitObservation | undefined {
  return cause && typeof cause === 'object' ? coldExitObservations.get(cause) : undefined;
}
function compilerExitFailure(code: number | null, signal: NodeJS.Signals | null): Error {
  return failure('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', {
    ...(typeof code === 'number' && Number.isSafeInteger(code) && code >= 0 && code <= 255 ? { exitCode: code } : {}),
    signal: signal === null ? null : ['SIGABRT', 'SIGTERM', 'SIGKILL', 'SIGSEGV', 'SIGINT', 'SIGHUP', 'SIGQUIT',
      'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGTRAP'].includes(signal) ? signal : 'unknown',
  });
}
function failure(code: ProcessFailure, metadata: FailureMetadata = {}, options?: ErrorOptions): Error {
  const detail = metadata.graphMismatch;
  const executionFiles = code === 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID' ? readExecutionFileFinalizationDiagnostic(metadata.executionFilesFailure) : undefined;
  const message = executionFiles && metadata.executionFilesFailure ? metadata.executionFilesFailure : code === 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH' && detail
    ? `${code}: memberKind=${detail.memberKind} pathClass=${detail.pathClass}` : code;
  const error = Object.assign(new Error(message, options), { code, ...metadata, ...(executionFiles ? { context: executionFiles } : {}) });
  if (code === 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED' && metadata.discoveryFailure) recordCompilerDiscoveryFailureError(error, metadata.discoveryFailure);
  ownedFailures.add(error); return error;
}
function invalid(): never { throw failure('LOCAL_RUNTIME_COMPILER_INPUT_INVALID'); }
/** @internal Same private owner cancellation code; never expose its reason. */
export function assertLocalRuntimeCompilerOwnerCurrent(signal?: AbortSignal, options?: ErrorOptions): void {
  if (signal?.aborted) {
    const error = failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED', {}, options);
    if (options) Object.defineProperty(error, inspect.custom, { value: () => 'Error: LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
    throw error;
  }
}
function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)) invalid();
  const prototype = Object.getPrototypeOf(value); if (prototype !== null && prototype !== Object.prototype) invalid();
  const keys = Reflect.ownKeys(value); if (keys.length > maximumJsonNodes || keys.some(key => typeof key !== 'string')) invalid();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string') invalid();
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) invalid(); result[key] = field.value;
  }
  return result;
}
function exact(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  const data = fields(value);
  if (required.some(key => !Object.hasOwn(data, key)) || Object.keys(data).some(key => !required.includes(key) && !optional.includes(key))) invalid();
  return data;
}
function array(value: unknown, maximum = 4096): readonly unknown[] {
  if (!value || typeof value !== 'object' || types.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) invalid();
  const lengthField = Object.getOwnPropertyDescriptor(value, 'length'), length: unknown = lengthField?.value;
  if (!lengthField || !Object.hasOwn(lengthField, 'value') || lengthField.enumerable || typeof length !== 'number'
    || !Number.isSafeInteger(length) || length < 0 || length > maximum || Reflect.ownKeys(value).length !== length + 1) invalid();
  const copied: unknown[] = [];
  for (let index = 0; index < length; index++) { const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) invalid(); copied.push(field.value); }
  return copied;
}
function scalarString(value: unknown, maximum = 4096): string {
  if (typeof value !== 'string' || value.length > maximum || /[\0\r\n]/u.test(value)) invalid(); return value;
}
function pathname(value: unknown): string { const path = scalarString(value, 32768); if (!isAbsolute(path)) invalid(); return path; }
function digest(value: unknown, prefixed = false): string {
  if (typeof value !== 'string' || !(prefixed ? /^sha256:[a-f0-9]{64}$/u : /^(?:sha256:)?[a-f0-9]{64}$/u).test(value)) invalid(); return value;
}
function numeric(value: unknown, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER || (integer && !Number.isSafeInteger(value))) invalid(); return value;
}
/** Immutable bounded data only. No JSON hooks, getter evaluation, proxies,
 * functions, sparse arrays, cycles or process-local authority survive copying. */
export function snapshotLocalRuntimeCompilerJson(value: unknown): LocalRuntimeCompilerJson {
  let bytes = 0, nodes = 0; const visiting = new Set<object>();
  const count = (amount: number) => { bytes += amount; if (bytes > maximumProtocolBytes) invalid(); };
  const copy = (input: unknown, depth: number): LocalRuntimeCompilerJson => {
    if (++nodes > maximumJsonNodes || depth > maximumJsonDepth) invalid();
    if (input === null || typeof input === 'boolean') { count(5); return input; }
    if (typeof input === 'number') { if (!Number.isFinite(input)) invalid(); count(24); return input; }
    if (typeof input === 'string') { if (Buffer.byteLength(input) > maximumProtocolBytes) invalid(); count(Buffer.byteLength(JSON.stringify(input))); return input; }
    if (!input || typeof input !== 'object' || types.isProxy(input) || visiting.has(input)) invalid();
    visiting.add(input); count(2);
    try {
      if (Array.isArray(input)) return Object.freeze(array(input, maximumJsonNodes).map(item => { count(1); return copy(item, depth + 1); }));
      const data = fields(input), result: Record<string, LocalRuntimeCompilerJson> = Object.create(null);
      for (const key of Object.keys(data).sort()) { count(Buffer.byteLength(JSON.stringify(key)) + 2); result[key] = copy(data[key], depth + 1); }
      return Object.freeze(result);
    } finally { visiting.delete(input); }
  };
  return copy(value, 0);
}
function canonical(value: LocalRuntimeCompilerJson): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(Reflect.get(value, key))).join(',') + '}';
}
export function resolveLocalRuntimeCompilerProcessPolicy(value: unknown = DEFAULT_LOCAL_RUNTIME_COMPILER_PROCESS_POLICY): Readonly<Required<LocalRuntimeCompilerProcessPolicy>> {
  try { const data = exact(value, ['heapMiB', 'timeoutMs'], ['maximumGroupRssMiB', 'proofDeadlineMs']);
    const heapMiB = numeric(data.heapMiB, true), timeoutMs = numeric(data.timeoutMs, true);
    if (heapMiB < 8 || heapMiB > 16384 || timeoutMs < 1 || timeoutMs > 2147483647) invalid();
    const maximumGroupRssMiB = Object.hasOwn(data, 'maximumGroupRssMiB') ? numeric(data.maximumGroupRssMiB, true) : heapMiB * 2;
    if (maximumGroupRssMiB < 1 || maximumGroupRssMiB > 131072) invalid();
    const proofDeadlineMs = Object.hasOwn(data, 'proofDeadlineMs') ? data.proofDeadlineMs : defaultCompilerProofDeadlineMs;
    if (!isCompilerProofDeadlineMs(proofDeadlineMs)) invalid();
    return Object.freeze({ heapMiB, timeoutMs, maximumGroupRssMiB, proofDeadlineMs });
  } catch { throw failure('LOCAL_RUNTIME_COMPILER_POLICY_INVALID'); }
}
function graphFingerprint(value: unknown, graphDigest: unknown): LocalRuntimeGraphFingerprint {
  const data = exact(value, ['graphDigest', 'rows']);
  if (data.graphDigest !== graphDigest) invalid();
  const seen = new Set<string>();
  const rows = array(data.rows, 512).map(value => {
    const row = exact(value, ['memberKind', 'pathClass', 'digest']);
    const classification = { memberKind: row.memberKind, pathClass: row.pathClass };
    if (!isLocalRuntimeGraphMismatch(classification)) invalid();
    const key = `${classification.memberKind}:${classification.pathClass}`;
    if (seen.has(key)) invalid(); seen.add(key);
    return Object.freeze({ ...classification, digest: digest(row.digest, true) });
  });
  rows.sort((a, b) => localRuntimeGraphMemberKinds.indexOf(a.memberKind) - localRuntimeGraphMemberKinds.indexOf(b.memberKind)
    || localRuntimeGraphPathClasses.indexOf(a.pathClass) - localRuntimeGraphPathClasses.indexOf(b.pathClass));
  const result = Object.freeze({ graphDigest: digest(data.graphDigest), rows: Object.freeze(rows) });
  if (Buffer.byteLength(JSON.stringify(result)) > 64 * 1024) invalid();
  return result;
}

// Only snapshots returned by this module are memoized. A frozen caller object,
// decoded DTO or proxy still takes the complete validator/copy path. These are
// immutable input bytes, never a filesystem/currentness or authority proof.
const ownedEmissionDescriptors = new WeakMap<object, LocalRuntimeCompilerEmissionDescriptor>();
const ownedEmissionBindings = new WeakMap<LocalRuntimeCompilerEmissionDescriptor, string>();
export function snapshotLocalRuntimeCompilerEmissionDescriptor(value: unknown): LocalRuntimeCompilerEmissionDescriptor {
  if (value && typeof value === 'object') { const prior = ownedEmissionDescriptors.get(value); if (prior) return prior; }
  const copied = snapshotLocalRuntimeCompilerJson(value), data = exact(copied, ['entrypoint', 'compositionName', 'profile', 'outDir',
    'sourceBundleDigest', 'graphDigest', 'sourcePlanDigest', 'requirementsDigest', 'expectedRuntimeSourceIdentity', 'retainedOutputBudgetBytes', 'configurationEnvironment', 'privateConfiguration', 'privateCredentialMetadata'], ['localResourceAuthorityModule', 'graphFingerprint', 'workflowQualificationWorkerId','captureRuntimeFootprint','requireRootQueryBaseline','runtimeFootprintBaseline','discoveryRoot','retainedPrivateConfiguration', 'artifactTargets', 'ignorePrebuiltWebArtifacts', 'declaredWebArtifactRoot']);
  const configuration = fields(data.configurationEnvironment), configurationEnvironment: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(configuration)) { if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || typeof value !== 'string') invalid(); configurationEnvironment[key] = value; }
  if(data.captureRuntimeFootprint!==undefined&&data.captureRuntimeFootprint!==true)invalid();
  if (data.ignorePrebuiltWebArtifacts !== undefined && data.ignorePrebuiltWebArtifacts !== true) invalid();
  if (data.ignorePrebuiltWebArtifacts && data.declaredWebArtifactRoot !== undefined) invalid();
  if(data.captureRuntimeFootprint && data.runtimeFootprintBaseline!==undefined)invalid();
  if(data.requireRootQueryBaseline!==undefined&&(data.requireRootQueryBaseline!==true||data.captureRuntimeFootprint!==true))invalid();
  const runtimeFootprintBaseline = data.runtimeFootprintBaseline === undefined ? undefined : snapshotLocalDevRuntimeFootprint(data.runtimeFootprintBaseline);
  const artifactTargets = data.artifactTargets === undefined ? undefined : array(data.artifactTargets)
    .map(target => scalarString(target));
  if (artifactTargets && (!artifactTargets.length || new Set(artifactTargets).size !== artifactTargets.length
    || artifactTargets.some(target => !/^(?:http|processor|reactive|workflow|job|agent|mcp|lakehouse):[^\s]+$/u.test(target))
    || data.workflowQualificationWorkerId !== undefined || runtimeFootprintBaseline !== undefined)) invalid();
  if (runtimeFootprintBaseline?.state === 'complete' && runtimeFootprintBaseline.sourceBundleDigest !== data.sourceBundleDigest) invalid();
  const outDir = pathname(data.outDir);
  const retainedPrivateConfiguration = data.retainedPrivateConfiguration === undefined ? undefined : (() => {
    const retained = exact(data.retainedPrivateConfiguration, ['root', 'files']);
    const root = pathname(retained.root);
    if ((!artifactTargets && (runtimeFootprintBaseline?.state !== 'complete' || !runtimeFootprintBaseline.compilerUnit)) || root === outDir
      || resolve(root) !== root || resolve(outDir) !== outDir || dirname(root) !== dirname(outDir)) invalid();
    const paths = new Set<string>();
    const files = array(retained.files).map(value => {
      const row = exact(value, ['path', 'digest']);
      const path = pathname(row.path);
      if (dirname(path) !== join(root, 'private-configuration') || resolve(path) !== path || paths.has(path)) invalid();
      paths.add(path);
      return Object.freeze({ path, digest: digest(row.digest, true) });
    });
    if (!files.length || files.length > array(data.privateConfiguration).length) invalid();
    return Object.freeze({ root, files: Object.freeze(files) });
  })();
  const compositionName = scalarString(data.compositionName), profile = scalarString(data.profile);
  if (!compositionName || !profile) invalid();
  const result = Object.freeze({ entrypoint: pathname(data.entrypoint), compositionName, profile, outDir,
    sourceBundleDigest: digest(data.sourceBundleDigest), graphDigest: digest(data.graphDigest), sourcePlanDigest: digest(data.sourcePlanDigest),
    requirementsDigest: digest(data.requirementsDigest), expectedRuntimeSourceIdentity: digest(data.expectedRuntimeSourceIdentity), retainedOutputBudgetBytes: numeric(data.retainedOutputBudgetBytes, true),
    configurationEnvironment: Object.freeze(configurationEnvironment),
    ...(data.ignorePrebuiltWebArtifacts === true ? { ignorePrebuiltWebArtifacts: true as const } : {}),
    ...(data.declaredWebArtifactRoot === undefined ? {} : { declaredWebArtifactRoot: snapshotDeclaredLocalWebArtifactRoot(data.declaredWebArtifactRoot) }),
    privateConfiguration: Object.freeze(array(data.privateConfiguration).map(snapshotLocalRuntimeCompilerJson)),
    ...(retainedPrivateConfiguration === undefined ? {} : { retainedPrivateConfiguration }),
    privateCredentialMetadata: Object.freeze(array(data.privateCredentialMetadata).map(snapshotLocalRuntimeCompilerJson)),
    ...(data.localResourceAuthorityModule === undefined ? {} : { localResourceAuthorityModule: pathname(data.localResourceAuthorityModule) }),
    ...(data.graphFingerprint === undefined ? {} : { graphFingerprint: graphFingerprint(data.graphFingerprint, data.graphDigest) }),
    ...(data.workflowQualificationWorkerId === undefined ? {} : { workflowQualificationWorkerId: localDevWorkflowQualificationWorkerId(data.workflowQualificationWorkerId) }),
    ...(artifactTargets ? { artifactTargets: Object.freeze(artifactTargets) } : {}),
    ...(data.captureRuntimeFootprint===true?{captureRuntimeFootprint:true}:{}),
    ...(data.requireRootQueryBaseline===true?{requireRootQueryBaseline:true}:{}),
    ...(data.discoveryRoot === undefined ? {} : { discoveryRoot: snapshotRuntimeDiscoveryRoot(data.discoveryRoot) }),
    ...(runtimeFootprintBaseline === undefined ? {} : { runtimeFootprintBaseline }) });
  ownedEmissionDescriptors.set(result, result); return result;
}
// Pure envelope equality over module-owned immutable snapshots. These caches
// never contain graph, source, file, resolver, unit, credential or lease proofs.
// Nominal byte/currentness owners must still be re-entered at every use.
const warmEnvelopeDigests = new WeakMap<LocalRuntimeCompilerEmissionDescriptor, string>();
const coldEnvelopeDigests = new WeakMap<LocalRuntimeCompilerEmissionDescriptor, WeakMap<object, string>>();
const absentFootprint = Object.freeze({});
/** @internal Exact cold-capture -> warm-baseline DATA transition only. A true
 * result grants no warm eligibility, execution, source or Ready authority. */
export function localRuntimeCompilerWarmEnvelopeMatches(coldValue: unknown, warmValue: unknown, footprintValue?: unknown): boolean {
  const cold = snapshotLocalRuntimeCompilerEmissionDescriptor(coldValue);
  const warm = snapshotLocalRuntimeCompilerEmissionDescriptor(warmValue);
  const footprint = footprintValue === undefined ? undefined : snapshotLocalDevRuntimeFootprint(footprintValue);
  if (!!cold.captureRuntimeFootprint !== !!footprint) return false;
  if (cold.retainedPrivateConfiguration || warm.retainedPrivateConfiguration && warm.retainedPrivateConfiguration.root !== cold.outDir) return false;
  let expected = coldEnvelopeDigests.get(cold);
  if (!expected) { expected = new WeakMap(); coldEnvelopeDigests.set(cold, expected); }
  const key = footprint ?? absentFootprint;
  let coldDigest = expected.get(key);
  if (coldDigest === undefined) {
    const { outDir, captureRuntimeFootprint, requireRootQueryBaseline, ...envelope } = cold;
    void outDir; void captureRuntimeFootprint;void requireRootQueryBaseline;
    coldDigest = digestLocalRuntimeValue({ ...envelope, ...(footprint ? { runtimeFootprintBaseline: footprint } : {}) });
    expected.set(key, coldDigest);
  }
  let warmDigest = warmEnvelopeDigests.get(warm);
  if (warmDigest === undefined) {
    const { outDir, retainedPrivateConfiguration, ...envelope } = warm; void outDir; void retainedPrivateConfiguration;
    warmDigest = digestLocalRuntimeValue(envelope); warmEnvelopeDigests.set(warm, warmDigest);
  }
  return coldDigest === warmDigest;
}
export function localRuntimeCompilerBinding(input: LocalRuntimeCompilerEmissionDescriptor): string {
  const descriptor = snapshotLocalRuntimeCompilerEmissionDescriptor(input);
  const prior = ownedEmissionBindings.get(descriptor); if (prior !== undefined) return prior;
  const copied = snapshotLocalRuntimeCompilerJson(descriptor);
  const result = 'sha256:' + createHash('sha256').update(canonical(copied)).digest('hex');
  ownedEmissionBindings.set(descriptor, result); return result;
}
function requestBinding(input: LocalRuntimeCompilerEmissionDescriptor, prepareDiscovery?: true): string {
  const binding = localRuntimeCompilerBinding(input);
  return prepareDiscovery ? digestLocalRuntimeValue(['prepare-discovery', binding]) : binding;
}

/** The prepared-discovery frame carries the full structured application graph
 * reply over Node advanced IPC, which legitimately exceeds the 8 MiB limit used
 * for request descriptors on large applications while remaining bounded at 64 MiB. */
export function localRuntimeCompilerDiscoveryFrameFits(value: object): boolean {
  return serialize(value).byteLength <= maximumDiscoveryFrameBytes;
}

export function readLocalRuntimeCompilerProcessRequest(value: unknown): (LocalRuntimeCompilerProcessRequest & { readonly proofDeadlineMs: number }) | undefined {
  try { const data = exact(snapshotLocalRuntimeCompilerJson(value), ['apiVersion', 'nonce', 'binding', 'input', 'timeBudgetMs', 'maximumGroupRssBytes'], ['proofDeadlineMs', 'prepareDiscovery']);
    if (data.apiVersion !== LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION || typeof data.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(data.nonce)) return undefined;
    const maximumGroupRssBytes = numeric(data.maximumGroupRssBytes, true); if (maximumGroupRssBytes < 1 || maximumGroupRssBytes > 131072 * 1024 * 1024) return undefined;
    const timeBudgetMs = numeric(data.timeBudgetMs, true); if (timeBudgetMs < 1 || timeBudgetMs > 2147483647) return undefined;
    const proofDeadlineMs = Object.hasOwn(data, 'proofDeadlineMs') ? data.proofDeadlineMs : defaultCompilerProofDeadlineMs;
    if (!isCompilerProofDeadlineMs(proofDeadlineMs)) return undefined;
    const input = snapshotLocalRuntimeCompilerEmissionDescriptor(data.input);
    if (input.retainedPrivateConfiguration && !input.artifactTargets) return undefined;
    if (data.prepareDiscovery !== undefined && (data.prepareDiscovery !== true || !input.captureRuntimeFootprint
      || !input.requireRootQueryBaseline || input.artifactTargets || input.workflowQualificationWorkerId || input.ignorePrebuiltWebArtifacts)) return undefined;
    const prepareDiscovery = data.prepareDiscovery === true ? true : undefined;
    const binding = requestBinding(input, prepareDiscovery);
    if (data.binding !== binding) return undefined;
    return Object.freeze({ apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: data.nonce, binding, input, timeBudgetMs,
      maximumGroupRssBytes, proofDeadlineMs: Math.min(proofDeadlineMs, timeBudgetMs), ...(prepareDiscovery ? { prepareDiscovery } : {}) });
  } catch { return undefined; }
}

/** The hold can change what the child emits. It cannot change the coordinates,
 * source scope, toolchain, original storage allocation or process ceilings. */
export function readLocalRuntimeCompilerDiscoveryContinuation(value: unknown, original: LocalRuntimeCompilerProcessRequest): LocalRuntimeCompilerEmissionDescriptor | undefined {
  const next = readLocalRuntimeCompilerProcessRequest(value);
  if (!original.prepareDiscovery || !next || next.prepareDiscovery || next.nonce !== original.nonce
    || next.timeBudgetMs !== original.timeBudgetMs || next.maximumGroupRssBytes !== original.maximumGroupRssBytes
    || next.proofDeadlineMs !== original.proofDeadlineMs || next.input.workflowQualificationWorkerId) return;
  const capture = (input: LocalRuntimeCompilerEmissionDescriptor) => [input.entrypoint, input.compositionName, input.profile,
    input.outDir, input.configurationEnvironment, input.sourcePlanDigest, input.discoveryRoot ?? null, input.declaredWebArtifactRoot ?? null,
    input.captureRuntimeFootprint ?? false,
    input.requireRootQueryBaseline ?? false, input.ignorePrebuiltWebArtifacts ?? false, input.retainedOutputBudgetBytes];
  return digestLocalRuntimeValue(capture(original.input)) === digestLocalRuntimeValue(capture(next.input)) ? next.input : undefined;
}

function credentialReference(value: unknown): ApplicationLocalProtectedCredentialReference {
  try { return snapshotApplicationLocalProtectedCredentialReference(value); }
  catch { invalid(); }
}
export function snapshotLocalRuntimeCompilerEmissionResult(value: unknown): LocalRuntimeCompilerEmissionResult {
  const data = exact(snapshotLocalRuntimeCompilerJson(value), ['manifestJsonPath', 'manifestDigest', 'consumedWeb', 'privateConfigurationFiles', 'privateCredentialRegistrations', 'capturedHostMembers'], ['resourceAuthority','workflowQualification','runtimeFootprint','compilerUnitSealDigest']);
  const authority = data.resourceAuthority === undefined ? undefined : exact(data.resourceAuthority, ['source', 'digest']);
  if (typeof data.consumedWeb !== 'boolean') invalid();
  const runtimeFootprint = data.runtimeFootprint === undefined ? undefined : snapshotLocalDevRuntimeFootprint(data.runtimeFootprint);
  const compilerUnitSealDigest = data.compilerUnitSealDigest === undefined ? undefined : digest(data.compilerUnitSealDigest, true);
  if (compilerUnitSealDigest !== undefined && (runtimeFootprint?.state !== 'complete' || !runtimeFootprint.compilerUnit)) invalid();
  return Object.freeze({ manifestJsonPath: pathname(data.manifestJsonPath), manifestDigest: digest(data.manifestDigest, true), consumedWeb: data.consumedWeb,
    privateConfigurationFiles: Object.freeze(array(data.privateConfigurationFiles).map(item => { const file = exact(item, ['path', 'digest']); return Object.freeze({ path: pathname(file.path), digest: digest(file.digest, true) }); })),
    privateCredentialRegistrations: Object.freeze(array(data.privateCredentialRegistrations).map(item => { const entry = exact(item, ['artifactId', 'implementationId', 'alias', 'reference']);
      return Object.freeze({ artifactId: scalarString(entry.artifactId), implementationId: scalarString(entry.implementationId), alias: scalarString(entry.alias), reference: credentialReference(entry.reference) }); })),
    capturedHostMembers: Object.freeze(array(data.capturedHostMembers).map(snapshotLocalRuntimePreflightInput)),
    ...(authority ? { resourceAuthority: Object.freeze({ source: pathname(authority.source), digest: digest(authority.digest, true) }) } : {}),
    ...(data.workflowQualification === undefined ? {} : { workflowQualification: snapshotLocalDevWorkflowEmissionData(data.workflowQualification) }),
    ...(runtimeFootprint === undefined ? {} : { runtimeFootprint }),
    ...(compilerUnitSealDigest === undefined ? {} : { compilerUnitSealDigest }) });
}
/** @internal Parent-verified compile-cache hit only. Mints the same nominal
 * generation completion and emission-input binding as a retired cold child
 * after the parent has verified cache custody, inventory, source currentness
 * and bounded result schema. Never accepts unvalidated IPC or caller DTOs. */
export function issueVerifiedCachedLocalRuntimeCompilerResult(
  input: LocalRuntimeCompilerEmissionDescriptor,
  result: LocalRuntimeCompilerEmissionResult,
): LocalRuntimeCompilerEmissionResult {
  const snapshot = snapshotLocalRuntimeCompilerEmissionDescriptor(input);
  const verified = snapshotLocalRuntimeCompilerEmissionResult(result);
  if (!!verified.runtimeFootprint !== !!snapshot.captureRuntimeFootprint
    || (verified.runtimeFootprint?.state === 'complete' && verified.runtimeFootprint.sourceBundleDigest !== snapshot.sourceBundleDigest)
    || verified.manifestJsonPath !== join(snapshot.outDir, 'typekro', 'typekro-composition.json')
    || (verified.resourceAuthority !== undefined && verified.resourceAuthority.source !== join(snapshot.outDir, 'local-resource-authority.mjs'))
    || (verified.resourceAuthority !== undefined && snapshot.localResourceAuthorityModule === undefined)
    || verified.workflowQualification !== undefined) {
    throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
  }
  const completion = Object.freeze({ directory: snapshot.outDir });
  completedGenerations.set(completion, snapshot.outDir);
  issuedInputs.set(verified, snapshot);
  issuedResults.set(verified, completion);
  return verified;
}
/** Only an actual current-process owned child reply, after joined retirement,
 * is nominally issued. A decoded JSON result is not artifact/admission authority. */
export function isIssuedLocalRuntimeCompilerEmissionResult(value: unknown): value is LocalRuntimeCompilerEmissionResult {
  return !!value && typeof value === 'object' && issuedResults.has(value);
}
/** @internal Retrieve the same parent-issued completion after the actual owned
 * compiler child and group have joined. No receipt is decoded from child data. */
export function localRuntimeCompilerGenerationCompletion(result: LocalRuntimeCompilerEmissionResult): LocalRuntimeCompilerGenerationCompletion {
  const receipt = issuedResults.get(result);
  if (!receipt) throw failure('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
  return receipt;
}

/** @internal The exact immutable parent request snapshot belonging to a
 * genuinely retired cold compiler result. This is baseline metadata only, not
 * current source/private-input proof, permission to run an old graph, or a warm
 * completion. A child result, copied token or caller descriptor cannot issue it. */
export function localRuntimeCompilerEmissionInput(value: unknown): LocalRuntimeCompilerEmissionDescriptor {
  const input = value && typeof value === 'object' ? issuedInputs.get(value) : undefined;
  const completion = value && typeof value === 'object' ? issuedResults.get(value) : undefined;
  if (!input || !completion) throw failure('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
  assertLocalRuntimeCompilerGenerationCompletion(completion, input.outDir); return input;
}

/** @internal Exact original output binding, not filesystem/closure reproof. A
 * future generation keeper must separately prove its allocated root and bytes. */
export function assertLocalRuntimeCompilerGenerationCompletion(value: LocalRuntimeCompilerGenerationCompletion, directory: string): void {
  const original = completedGenerations.get(value);
  if (original === undefined || original !== directory) throw failure('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
}

const phaseNames = compilationPhaseNames;
function compilationMemory(value: unknown): NonNullable<CompilationObservation['memory']> {
  const data = exact(value, ['rssBytes', 'heapUsedBytes', 'heapTotalBytes', 'externalBytes', 'arrayBufferBytes', 'maximumRssKiB']);
  return Object.freeze({ rssBytes: numeric(data.rssBytes, true), heapUsedBytes: numeric(data.heapUsedBytes, true), heapTotalBytes: numeric(data.heapTotalBytes, true),
    externalBytes: numeric(data.externalBytes, true), arrayBufferBytes: numeric(data.arrayBufferBytes, true), maximumRssKiB: numeric(data.maximumRssKiB, true) });
}
function compilationPhaseCpu(value: unknown) {
  const data = exact(value, ['userMs', 'systemMs', 'measuredCalls', 'unavailableCalls']);
  return Object.freeze({ userMs: numeric(data.userMs), systemMs: numeric(data.systemMs),
    measuredCalls: numeric(data.measuredCalls, true), unavailableCalls: numeric(data.unavailableCalls, true) });
}
function observation(value: unknown): LocalRuntimeCompilerObservation {
  const frame = fields(value);
  if(frame.kind==='root-refusal'){const data=exact(value,['kind','refusal']);return Object.freeze({kind:'root-refusal',refusal:snapshotCompilerModuleRootRefusal(data.refusal)});}
  if (frame.kind === 'bundling') {
    const data = exact(value, ['kind', 'outputPathDigest', 'index', 'entryCount', 'durationMs'], ['memory', 'queueMs', 'sampledGroupRssPeakBytes', 'sampledEsbuildRssPeakBytes', 'purpose']);
    if (data.purpose !== undefined && data.purpose !== 'discovery' && data.purpose !== 'emission' && data.purpose !== 'source-reproof') invalid();
    return Object.freeze({ kind: 'bundling', outputPathDigest: digest(data.outputPathDigest, true), index: numeric(data.index, true), entryCount: numeric(data.entryCount, true), durationMs: numeric(data.durationMs),
      ...(data.queueMs === undefined ? {} : { queueMs: numeric(data.queueMs) }),
      ...(data.purpose === undefined ? {} : { purpose: data.purpose }),
      ...(data.sampledGroupRssPeakBytes === undefined ? {} : { sampledGroupRssPeakBytes: numeric(data.sampledGroupRssPeakBytes, true) }),
      ...(data.sampledEsbuildRssPeakBytes === undefined ? {} : { sampledEsbuildRssPeakBytes: numeric(data.sampledEsbuildRssPeakBytes, true) }),
      ...(Object.hasOwn(data, 'memory') ? { memory: compilationMemory(data.memory) } : {}) });
  }
  const data = exact(value, ['kind', 'observation']); if (data.kind !== 'compilation') invalid();
  const snap = exact(data.observation, ['apiVersion', 'state', 'elapsedMs', 'process', 'phases'], ['memory']), process = exact(snap.process, ['mainThread', 'threadId']);
  if (snap.apiVersion !== 'archimancy.compilationObservation/v1alpha1' || !['active', 'complete', 'failed'].some(state => state === snap.state) || typeof process.mainThread !== 'boolean') invalid();
  const seen = new Set<string>(), rows = array(snap.phases, phaseNames.length).map(item => { const row = exact(item, ['phase', 'calls', 'active', 'failures', 'inclusiveMs', 'firstStartedMs'], ['lastFinishedMs', 'maximumBoundaryMemory', 'inputBytes', 'processCpu']);
    if (typeof row.phase !== 'string' || !phaseNames.some(phase => phase === row.phase) || seen.has(row.phase)) invalid(); seen.add(row.phase);
    return Object.freeze({ phase: row.phase, calls: numeric(row.calls, true), active: numeric(row.active, true), failures: numeric(row.failures, true), inclusiveMs: numeric(row.inclusiveMs), firstStartedMs: numeric(row.firstStartedMs),
      ...(Object.hasOwn(row, 'lastFinishedMs') ? { lastFinishedMs: numeric(row.lastFinishedMs) } : {}),
      ...(Object.hasOwn(row, 'inputBytes') ? { inputBytes: numeric(row.inputBytes, true) } : {}),
      ...(Object.hasOwn(row, 'processCpu') ? { processCpu: compilationPhaseCpu(row.processCpu) } : {}),
      ...(Object.hasOwn(row, 'maximumBoundaryMemory') ? { maximumBoundaryMemory: compilationMemory(row.maximumBoundaryMemory) } : {}) }); });
  // typecast: fixed state/phase vocabulary and exact numeric observation fields
  // typecast: Checked numeric progress and finite vocabulary grant no execution authority.
  return Object.freeze({ kind: 'compilation', observation: Object.freeze({ apiVersion: snap.apiVersion, state: snap.state, elapsedMs: numeric(snap.elapsedMs),
    process: Object.freeze({ mainThread: process.mainThread, threadId: numeric(process.threadId, true) }), phases: Object.freeze(rows),
    ...(Object.hasOwn(snap, 'memory') ? { memory: compilationMemory(snap.memory) } : {}) }) }) as LocalRuntimeCompilerObservation;
}
/** Private DATA decoder reuse for bounded warm diagnostics; no request/result
 * or executable provenance is issued by parsing an observation. */
export function readLocalRuntimeCompilerObservation(value: unknown): LocalRuntimeCompilerObservation | undefined {
  try { return observation(snapshotLocalRuntimeCompilerJson(value)); } catch { return undefined; }
}
export function readLocalRuntimeCompilerProcessReply(value: unknown, request: LocalRuntimeCompilerProcessRequest): LocalRuntimeCompilerProcessReply | undefined {
  try { const data = fields(snapshotLocalRuntimeCompilerJson(value));
    if (data.apiVersion !== request.apiVersion || data.nonce !== request.nonce || data.binding !== request.binding) return undefined;
    const base = { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding };
    if (data.kind === 'observation') { exact(data, ['apiVersion', 'nonce', 'binding', 'kind', 'observation']); return Object.freeze({ ...base, kind: 'observation', observation: observation(data.observation) }); }
    if (data.kind !== 'result') return undefined;
    if (data.ok === true) {
      exact(data, ['apiVersion', 'nonce', 'binding', 'kind', 'ok', 'result']);
      const result = snapshotLocalRuntimeCompilerEmissionResult(data.result);
      if (!!result.runtimeFootprint !== !!request.input.captureRuntimeFootprint
        || (result.runtimeFootprint?.state==='complete' && result.runtimeFootprint.sourceBundleDigest!==request.input.sourceBundleDigest)) return undefined;
      if (result.manifestJsonPath !== join(request.input.outDir, 'typekro', 'typekro-composition.json')
        || (result.resourceAuthority !== undefined && result.resourceAuthority.source !== join(request.input.outDir, 'local-resource-authority.mjs'))
        || (result.resourceAuthority !== undefined && request.input.localResourceAuthorityModule === undefined)
        || !localDevWorkflowEmissionMatchesInput(result.workflowQualification,request.input.workflowQualificationWorkerId,request.input.outDir,request.input.retainedOutputBudgetBytes)) return undefined;
      return Object.freeze({ ...base, kind: 'result', ok: true, result });
    }
    exact(data, ['apiVersion', 'nonce', 'binding', 'kind', 'ok', 'code'], ['graphMismatch', 'executionFilesFailure', 'emissionFailure', 'discoveryFailure']);
    if (data.ok !== false || !LOCAL_RUNTIME_COMPILER_REFUSAL_CODES.some(code => code === data.code)) return undefined;
    if (data.graphMismatch !== undefined && (data.code !== 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH' || !isLocalRuntimeGraphMismatch(data.graphMismatch))) return undefined;
    if (data.executionFilesFailure !== undefined && (data.code !== 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID'
      || !readExecutionFileFinalizationDiagnostic(data.executionFilesFailure))) return undefined;
    const discoveryFailure = readCompilerDiscoveryFailure(data.discoveryFailure);
    if (Object.hasOwn(data, 'discoveryFailure') && (data.code !== 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED' || !discoveryFailure)) return undefined;
    const emissionFailure = readCompilerEmissionFailure(data.emissionFailure);
    if (Object.hasOwn(data, 'emissionFailure') && (data.code !== 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED' || !emissionFailure)) return undefined;
    // typecast: membership in the fixed protocol refusal vocabulary was proven.
    return Object.freeze({ ...base, kind: 'result', ok: false, code: data.code as LocalRuntimeCompilerRefusalCode,
      ...(emissionFailure ? { emissionFailure } : {}),
      ...(discoveryFailure ? { discoveryFailure } : {}),
      ...(typeof data.executionFilesFailure === 'string' ? { executionFilesFailure: data.executionFilesFailure } : {}),
      ...(isLocalRuntimeGraphMismatch(data.graphMismatch) ? { graphMismatch: Object.freeze({ memberKind: data.graphMismatch.memberKind, pathClass: data.graphMismatch.pathClass }) } : {}) });
  } catch { return undefined; }
}
/** @internal One negative-only parent bridge, shared with closed-frame controls.
 * Decoding validates correlation and exact DATA; this never issues a successful
 * compiler completion, workload/credential origin or process-custody proof. */
export function localRuntimeCompilerFailureReplyError(value: unknown, request: LocalRuntimeCompilerProcessRequest): Error {
  const reply=readLocalRuntimeCompilerProcessReply(value,request);
  if (!reply || reply.kind!=='result' || reply.ok!==false) return failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
  return failure(reply.code, {
    ...(reply.graphMismatch ? {graphMismatch:reply.graphMismatch} : {}),
    ...(reply.discoveryFailure ? {discoveryFailure:reply.discoveryFailure} : {}),
    ...(reply.executionFilesFailure ? {executionFilesFailure:reply.executionFilesFailure} : {}),
    ...(reply.emissionFailure ? {emissionFailure:reply.emissionFailure} : {}),
  });
}

function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - performance.now(); if (remaining <= 0) { void work.catch(() => {}); reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT')); return; }
    const timer = setTimeout(() => reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT')), Math.ceil(remaining));
    void work.then(value => { clearTimeout(timer); if (performance.now() >= deadline) reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT')); else resolve(value); },
      cause => { clearTimeout(timer); reject(cause); });
  });
}
async function reserve(deadline: number): Promise<() => void> {
  let release: () => void = () => {}; const held = new Promise<void>(resolve => { release = resolve; }), previous = slots;
  slots = previous.then(() => held); try { await beforeDeadline(previous, deadline); return release; } catch (cause) { release(); throw cause; }
}
function errno(cause: unknown): NonNullable<FailureMetadata['errno']> {
  const data = cause && typeof cause === 'object' && !types.isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'code') : undefined;
  const code = data && Object.hasOwn(data, 'value') ? data.value : undefined;
  return code === 'EPERM' || code === 'ESRCH' || code === 'EINVAL' || code === 'EACCES' ? code : 'unknown';
}
async function retire(child: ChildProcess, closed: () => boolean): Promise<void> {
  const deadline = performance.now() + 5000, pid = child.pid;
  if (pid !== undefined && (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid)) throw failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED', { retirementCheck: 'identity' });
  let unconfirmed: Error | undefined;
  const remember = (check: NonNullable<FailureMetadata['retirementCheck']>, cause: unknown) => { unconfirmed = failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED', { retirementCheck: check, errno: errno(cause) }); };
  const joined = () => { if (!closed()) return false; if (pid === undefined) return true;
    try { process.kill(-pid, 0); return false; } catch (cause) { if (errno(cause) === 'ESRCH') return true; remember('group-probe', cause); return false; } };
  const signal = (kind: 'SIGTERM' | 'SIGKILL') => { if (pid !== undefined) try { process.kill(-pid, kind); } catch (cause) { if (errno(cause) !== 'ESRCH') remember('signal-send', cause); } };
  if (joined()) return; signal('SIGTERM');
  const termDeadline = Math.min(deadline, performance.now() + 250);
  while (performance.now() < termDeadline && !joined()) await new Promise(resolve => setTimeout(resolve, 10));
  if (joined()) return; signal('SIGKILL');
  while (performance.now() < deadline && !joined()) await new Promise(resolve => setTimeout(resolve, 10));
  if (!joined()) throw unconfirmed ?? failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED', { retirementCheck: 'deadline' });
}
function notify(callback: ((value: LocalRuntimeCompilerObservation) => unknown) | undefined, value: LocalRuntimeCompilerObservation): void {
  if (!callback) return; try { void Promise.resolve(callback(value)).catch(() => {}); } catch { /* Diagnostics do not supply execution authority. */ }
}
function compilerProcessEnvironment(heapMiB: number) {
  // Soft Go GC target; independent sampled own-group RSS supplies the fence.
  return { ...Object.fromEntries(['PATH', 'TMPDIR', 'TEMP', 'TMP'].flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]]])), GOMEMLIMIT: String(heapMiB * 1024 * 1024) };
}

/** Optional owner cancellation keeps the ordinary unsignalled reservation path. A cancelled
 * queue placeholder releases itself when the preceding compiler yields; it has
 * no continuation that can spawn. The caller need not await that prior owner. */
function reserveWarmCompiler(deadline: number, signal: AbortSignal | undefined): Promise<() => void> {
  if (!signal) return reserve(deadline);
  if (signal.aborted) return Promise.reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const cancelled = () => { if (!settled) { settled = true; reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED')); } };
    signal.addEventListener('abort', cancelled, { once: true });
    void reserve(deadline).then(release => {
      signal.removeEventListener('abort', cancelled);
      if (settled || signal.aborted) { release(); if (!settled) cancelled(); return; }
      settled = true; resolve(release);
    }, cause => { signal.removeEventListener('abort', cancelled); if (!settled) { settled = true; reject(cause); } });
    if (signal.aborted) cancelled();
  });
}

/** @internal Fixed warm compiler host only. Startup/queue and each send retain
 * the cold-job policy; the persistent session has its own finite wall ceiling.
 * The owner must also arm the independent initialization watchdog. Reuses the
 * cold compiler slot, closed environment, sticky retirement
 * failure and exact same own-group retire(). No completion registry is touched.
 * The slot stays held until confirmed retirement, including natural exit.
 * Caller must separately validate IPC/graph/currentness and join parent copies. */
export async function startOwnedLocalDevQueryCompiler(policy: LocalRuntimeCompilerProcessPolicy = DEFAULT_LOCAL_RUNTIME_COMPILER_PROCESS_POLICY, signal?: AbortSignal, sourceRoot=process.cwd(), originalInput?: LocalRuntimeCompilerEmissionDescriptor) {
  const selected = resolveLocalRuntimeCompilerProcessPolicy(policy), startupDeadline = performance.now() + selected.timeoutMs;
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  const originalSnapshot = originalInput === undefined ? undefined : snapshotLocalRuntimeCompilerEmissionDescriptor(originalInput);
  if (originalSnapshot?.discoveryRoot) await assertOriginalInputRuntimeDiscoveryRoot(originalSnapshot,originalSnapshot.discoveryRoot,originalSnapshot.outDir);
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  if (retirementUnconfirmed) throw failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
  if (performance.now() >= startupDeadline) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT');
  if (process.release.name !== 'node' || process.versions.bun !== undefined || Number(process.versions.node.split('.')[0]) < 22 || !['darwin', 'linux'].includes(process.platform)) throw failure('LOCAL_RUNTIME_COMPILER_RUNTIME_UNSUPPORTED');
  const release = await reserveWarmCompiler(startupDeadline, signal);
  let child: ChildProcess;
  try {
    if (signal?.aborted) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    if (retirementUnconfirmed) throw failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
    const entry = new URL('./pipeline/local-dev-query-footprint-entry.js', import.meta.resolve('@archimancy/compiler'));
    if(!isAbsolute(sourceRoot)||/[\0\r\n]/u.test(sourceRoot))throw failure('LOCAL_RUNTIME_COMPILER_INPUT_INVALID');
    if (entry.protocol !== 'file:') throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE');
    if (performance.now() >= startupDeadline) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT');
    if (originalSnapshot?.discoveryRoot) {
      if (dirname(originalSnapshot.entrypoint) !== sourceRoot) throw failure('LOCAL_RUNTIME_COMPILER_INPUT_INVALID');
      await assertOriginalInputRuntimeDiscoveryRoot(originalSnapshot,originalSnapshot.discoveryRoot,originalSnapshot.outDir);
    }
    // The filesystem proof above may yield. It is NOT owner cancellation or
    // dispatch time/retirement proof; check all original fences after it.
    assertLocalRuntimeCompilerOwnerCurrent(signal);
    if (retirementUnconfirmed) throw failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
    if (performance.now() >= startupDeadline) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT');
    child = spawn(process.execPath, [`--max-old-space-size=${selected.heapMiB}`, fileURLToPath(entry),sourceRoot], {
      detached: true, env: compilerProcessEnvironment(selected.heapMiB), stdio: ['ignore', 'ignore', 'ignore', 'ipc', 'pipe'] });
  } catch (cause) { release(); throw cause instanceof Error && ownedFailures.has(cause) ? cause : failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE'); }
  const running = child, deadline = performance.now() + localDevQuerySessionBudgetMs(selected.timeoutMs);
  let cancelHandler: (() => void) | undefined;
  let closed = false, outcome: Error | undefined, joining: Promise<void> | undefined;
  let onMessage: ((value: unknown) => void) | undefined, onFailure: ((cause: Error) => void) | undefined, listening = false;
  const spawned = new Promise<void>((resolve, reject) => {
    running.once('spawn', resolve);
    running.once('error', () => reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')));
  }); void spawned.catch(() => {});
  let rejectStopped: (cause: Error) => void = () => {};
  const stopped = new Promise<never>((_, reject) => { rejectStopped = reject; }); void stopped.catch(() => {});
  const join = (): Promise<void> => {
    if (joining) return joining;
    rejectStopped(outcome ?? failure('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'));
    joining = (async () => {
      try { await retire(running, () => closed); }
      catch (cause) { retirementUnconfirmed = true; throw cause instanceof Error && ownedFailures.has(cause) ? cause : failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED'); }
      finally { if (cancelHandler) signal?.removeEventListener('abort', cancelHandler); release(); }
    })();
    return joining;
  };
  const failed = (cause: Error) => {
    if (!outcome) { outcome = cause; try { onFailure?.(cause); } catch { /* Receiver failure cannot abandon retirement. */ } }
    // A dropped caller cannot retain a slot after natural exit, nor infer that
    // helper groups disappeared with their leader. Uncertainty remains sticky.
    void join().catch(() => {});
  };
  running.on('message', value => {
    if (outcome || joining) return;
    if (!onMessage) { failed(failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID')); return; }
    try { onMessage(value); } catch { failed(failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID')); }
  });
  running.once('error', () => failed(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')));
  running.once('close', (code, signal) => { closed = true; failed(compilerExitFailure(code, signal)); });
  cancelHandler = () => failed(failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'));
  signal?.addEventListener('abort', cancelHandler, { once: true });
  if (signal?.aborted) cancelHandler();
  return Object.freeze({
    processId: running.pid, maximumGroupRssBytes: selected.maximumGroupRssMiB * 1024 * 1024,
    remainingMs() { return Math.max(0, Math.floor(deadline - performance.now())); },
    alive() { return !closed && !outcome && !joining; },
    listen(message: (value: unknown) => void, failed: (cause: Error) => void) {
      if (listening || joining || typeof message !== 'function' || typeof failed !== 'function') throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
      listening = true; onMessage = message; onFailure = failed;
      if (outcome) queueMicrotask(() => failed(outcome ?? failure('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED')));
    },
    async send(value: unknown): Promise<void> {
      try {
        const packet = snapshotLocalRuntimeCompilerJson(value);
        if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
        if (outcome || joining || closed) throw outcome ?? failure('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED');
        const messageDeadline = Math.min(deadline, performance.now() + selected.timeoutMs);
        await beforeDeadline(Promise.race([spawned, stopped]), messageDeadline);
        if (outcome || joining || closed) throw outcome ?? failure('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED');
        await beforeDeadline(Promise.race([stopped, new Promise<void>((resolve, reject) => {
          try {
            if (!running.send) { reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')); return; }
            running.send(packet, cause => { if (cause) reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')); else resolve(); });
          } catch { reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')); }
        })]), messageDeadline);
        if (outcome || joining || closed) throw outcome ?? failure('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED');
      } catch (cause) {
        const reason = cause instanceof Error && ownedFailures.has(cause) ? cause : failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE');
        failed(reason); throw reason;
      }
    },
    retire: join,
  });
}

/** One canonical supplier process entry; no arbitrary URL, executable, loader or
 * environment seam. Queue time is part of each monotonic job deadline. Result
 * issuance follows actual child close AND negative-PGID ESRCH; uncertainty is
 * sticky and prevents all future launches from this host module. An optional
 * private owner signal cancels queue/response work through the same retirement;
 * no receipt issues after cancellation, including during post-reply joins. */
export async function runIsolatedLocalRuntimeCompiler(
  input: LocalRuntimeCompilerEmissionDescriptor,
  policy: LocalRuntimeCompilerProcessPolicy = DEFAULT_LOCAL_RUNTIME_COMPILER_PROCESS_POLICY,
  onObservation?: (value: LocalRuntimeCompilerObservation) => unknown,
  signal?: AbortSignal,
  finishDiscovery?: (result: Result<DiscoveredApplicationGraph>) => Promise<LocalRuntimeCompilerEmissionDescriptor>,
): Promise<LocalRuntimeCompilerEmissionResult> {
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  const started = performance.now(), selected = resolveLocalRuntimeCompilerProcessPolicy(policy);
  const deadline = started + selected.timeoutMs, snapshot = snapshotLocalRuntimeCompilerEmissionDescriptor(input);
  if (snapshot.discoveryRoot) await assertOriginalInputRuntimeDiscoveryRoot(snapshot,snapshot.discoveryRoot,snapshot.outDir);
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  if (retirementUnconfirmed) throw failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
  if (performance.now() >= deadline) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT');
  if (process.release.name !== 'node' || process.versions.bun !== undefined || Number(process.versions.node.split('.')[0]) < 22 || !['darwin', 'linux'].includes(process.platform)) throw failure('LOCAL_RUNTIME_COMPILER_RUNTIME_UNSUPPORTED');
  const release = await reserveWarmCompiler(deadline, signal); let child: ChildProcess | undefined, closed = false, result: LocalRuntimeCompilerEmissionResult | undefined, outcome: Error | undefined, request: LocalRuntimeCompilerProcessRequest | undefined;
  let cancelHandler: (() => void) | undefined;
  let compilerStartupPhase:LocalDevQueryProcessFailurePhase|undefined,compilerStartupCause:CompilerFailureCause|undefined,compilerBootstrapWallImminent=false;
  let compilerWatchdog: LocalDevRuntimeWatchdogNotice | undefined;
  let emittedInput = snapshot;
  try {
    if (signal?.aborted) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    if (retirementUnconfirmed) throw failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
    const entry = new URL(snapshot.captureRuntimeFootprint?'./pipeline/local-runtime-compiler-footprint-entry.js':'./pipeline/local-runtime-compiler-entry.js', import.meta.resolve('@archimancy/compiler'));
    if (entry.protocol !== 'file:') throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE');
    // Finish asynchronous storage origin/currentness BEFORE constructing the
    // request budget. Cancellation/deadline/retirement remain independent.
    if (snapshot.discoveryRoot) await assertOriginalInputRuntimeDiscoveryRoot(snapshot,snapshot.discoveryRoot,snapshot.outDir);
    assertLocalRuntimeCompilerOwnerCurrent(signal);
    if (retirementUnconfirmed) throw failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
    if (performance.now() >= deadline) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT');
    const timeBudgetMs = Math.max(1, Math.floor(deadline - performance.now()));
    const prepareDiscovery = finishDiscovery ? true : undefined;
    const currentRequest: LocalRuntimeCompilerProcessRequest = Object.freeze({ apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: randomBytes(32).toString('hex'), binding: requestBinding(snapshot, prepareDiscovery), input: snapshot, timeBudgetMs, maximumGroupRssBytes: selected.maximumGroupRssMiB * 1024 * 1024,
      proofDeadlineMs: Math.min(selected.proofDeadlineMs, timeBudgetMs), ...(prepareDiscovery ? { prepareDiscovery } : {}) });
    request = currentRequest;
    if (Buffer.byteLength(canonical(snapshotLocalRuntimeCompilerJson(currentRequest))) > maximumProtocolBytes) throw failure('LOCAL_RUNTIME_COMPILER_INPUT_INVALID');
    if (performance.now() >= deadline) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT');
    const env = compilerProcessEnvironment(selected.heapMiB);
    if (signal?.aborted) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    child = spawn(process.execPath, [`--max-old-space-size=${selected.heapMiB}`, fileURLToPath(entry),...(snapshot.captureRuntimeFootprint?[dirname(snapshot.entrypoint)]:[])], {
      detached: true, env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], ...(prepareDiscovery ? { serialization: 'advanced' } : {}),
    });
    const running = child;
    const response = new Promise<LocalRuntimeCompilerEmissionResult>((resolve, reject) => {
      let settled = false, discoveryReceived = false, continuationSent = false;
      let observations = 0, startupObservations = 0, watchdogObservations = 0;
      const stop = (cause: Error) => { if (!settled) { settled = true; reject(cause); } };
      const continueAfterDiscovery = async (found: Result<DiscoveredApplicationGraph>) => {
        if (!finishDiscovery || !found.ok) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
        const input = snapshotLocalRuntimeCompilerEmissionDescriptor(await finishDiscovery(found));
        if (input.discoveryRoot) await assertOriginalInputRuntimeDiscoveryRoot(input, input.discoveryRoot, input.outDir);
        assertLocalRuntimeCompilerOwnerCurrent(signal);
        if (settled || performance.now() >= deadline) return;
        const { prepareDiscovery: _prepare, ...base } = currentRequest;
        const next = { ...base, binding: localRuntimeCompilerBinding(input), input };
        if (!readLocalRuntimeCompilerDiscoveryContinuation(next, currentRequest) || !running.send) {
          throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
        }
        emittedInput = input;
        continuationSent = true;
        running.send(next, cause => { if (cause) stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')); });
      };
      running.on('message', value => {
        if (settled) return; if (performance.now() >= deadline) { stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT')); return; }
        const watchdog = readLocalDevRuntimeWatchdogPacket(value, currentRequest);
        if (watchdog) {
          if (++watchdogObservations > 128) { stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID')); return; }
          if (compilerWatchdog?.stage !== 'retiring') compilerWatchdog = watchdog.notice;
          return;
        }
        const startup=snapshot.captureRuntimeFootprint?readLocalRuntimeCompilerStartupDiagnostic(value,currentRequest):undefined;
        if(startup){
          if(++startupObservations>128){stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID'));return;}
          if(startup.kind==='startup'&&startup.phase==='footprint-boot-wall-imminent')compilerBootstrapWallImminent=true;
          else compilerStartupPhase=startup.phase;
          if(startup.kind==='refused'){compilerStartupCause='cause' in startup?startup.cause:undefined;stop(failure('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'));}
          return;
        }
        const found = finishDiscovery && readApplicationDiscoveryWorkerReply<DiscoveredApplicationGraph>(value, currentRequest.nonce);
        if (found) {
          if (discoveryReceived) { stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID')); return; }
          discoveryReceived = true;
          void continueAfterDiscovery(found).catch(cause => stop(cause instanceof Error ? cause : failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID')));
          return;
        }
        const reply = readLocalRuntimeCompilerProcessReply(value, { ...currentRequest, input: emittedInput });
        if (!reply) { stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID')); return; }
        if (reply.kind === 'observation') { if (++observations <= 4096) notify(onObservation, reply.observation); return; }
        if (!reply.ok) { stop(localRuntimeCompilerFailureReplyError(reply, currentRequest)); return; }
        if (finishDiscovery && !continuationSent) { stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID')); return; }
        settled = true; resolve(reply.result);
      });
      running.once('error', () => stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')));
      running.once('close', (code, signal) => { closed = true; stop(compilerExitFailure(code, signal)); });
      cancelHandler = () => stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'));
      signal?.addEventListener('abort', cancelHandler, { once: true });
      if (signal?.aborted) cancelHandler();
      running.once('spawn', () => {
        if (settled || signal?.aborted) return;
        try { if (!running.send) { stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')); return; }
          running.send(currentRequest, cause => { if (cause) stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')); });
        } catch { stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE')); }
      });
    });
    result = await beforeDeadline(response, deadline);
  } catch (cause) { outcome = cause instanceof Error && ownedFailures.has(cause) ? cause : failure('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE', {}, { cause }); }
  finally {
    try { if (child) await retire(child, () => closed); }
    catch (cause) { retirementUnconfirmed = true; const retirement = cause instanceof Error && ownedFailures.has(cause) ? cause : failure('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
      if (outcome && outcome !== retirement) Object.defineProperty(retirement, 'cause', { value: outcome, enumerable: false }); outcome = retirement;
    } finally { if (cancelHandler) signal?.removeEventListener('abort', cancelHandler); release(); }
  }
  const processExit = outcome && snapshotLocalRuntimeQueryCompilerHostFailure(outcome);
  if (request && child?.pid) {
    const memory = await readLocalRuntimeCompilerMemoryDiagnostic(snapshot.outDir, { nonce: request.nonce, binding: request.binding,
      processId: child.pid, maximumBytes: request.maximumGroupRssBytes });
    if (memory) {
      if (!outcome || processExit?.code === 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED') {
        outcome = failure(memory.code, { maximumBytes: memory.maximumBytes, observedBytes: memory.observedBytes,
          // Name the probe check that went unanswered, so an observation gap reads as one.
          ...(memory.observationFailure ? { observationCheck: memory.observationFailure.check, observationUnavailableMs: memory.observationFailure.unavailableForMs } : {}) },
          outcome && { cause: outcome });
      }
      else Object.defineProperty(outcome, 'compilerMemoryObservation', { value: Object.freeze({ code: memory.code, maximumBytes: memory.maximumBytes, observedBytes: memory.observedBytes }), enumerable: false });
    }
  }
  // Cancellation after a valid reply (including retirement/diagnostic awaits)
  // cannot mint a completed writer. Retirement uncertainty keeps precedence.
  if (!outcome && signal?.aborted) outcome = failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  if (outcome) {
    if(compilerStartupPhase!==undefined)Object.defineProperty(outcome,'compilerStartupPhase',{value:compilerStartupPhase,enumerable:false});
    // The child's bounded, redacted underlying error, as one primitive line.
    if(compilerStartupCause!==undefined)Object.defineProperty(outcome,'compilerStartupCause',{value:formatCompilerFailureCause(compilerStartupCause),enumerable:false});
    if(compilerBootstrapWallImminent)Object.defineProperty(outcome,'compilerBootstrapWallImminent',{value:true,enumerable:false});
    if (processExit?.code === 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED') coldExitObservations.set(outcome, Object.freeze({
      ...processExit, code: processExit.code, ...(compilerStartupPhase ? { compilerStartupPhase } : {}),
      ...(compilerBootstrapWallImminent ? { compilerBootstrapWallImminent: true } : {}),
      ...(compilerWatchdog ? { compilerWatchdog } : {}),
    }));
    retainRequiredColdGenerationOnFailure(outcome, snapshot);
    throw outcome;
  }
  if (!result) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
  // Issuance stays below actual child/group retirement and every outcome check.
  // The request snapshot, not result/IPC fields or later caller mutation, binds
  // the completed writer's original directory. This is not a byte/launch proof.
  const completion = Object.freeze({ directory: snapshot.outDir });
  completedGenerations.set(completion, snapshot.outDir);
  issuedInputs.set(result, emittedInput); issuedResults.set(result, completion); return result;
}
