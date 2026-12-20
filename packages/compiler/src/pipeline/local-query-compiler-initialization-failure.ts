import {readLocalDevDiscoveryWitnessBound,type LocalDevDiscoveryWitnessBound} from '../bundling/artifact-witness-bound.js';
import { formatCompilerFailureCause, readCompilerFailureCause } from './compiler-failure-cause.js';
import { inspect } from 'node:util';
import { isProxy } from 'node:util/types';
import { localDevQueryProcessFailurePhases, type LocalDevQueryProcessFailurePhase } from './local-dev-query-failure-phases.js';
import { readLocalDevRuntimeWatchdogNotice, type LocalDevRuntimeWatchdogNotice } from './local-dev-runtime-watchdog-notice.js';

/** Fixed parent await frontier only, not an explanation of the rejection. */
export type LocalRuntimeQueryCompilerInitializationStep =
  'not-started' | 'parent-preparation' | 'host-start' | 'boot-send' | 'ready-wait' | 'complete';
const steps: readonly LocalRuntimeQueryCompilerInitializationStep[] = Object.freeze([
  'not-started', 'parent-preparation', 'host-start', 'boot-send', 'ready-wait', 'complete',
]);
const checks = Object.freeze(['none', 'transport', 'preparation', 'close-incomplete', 'not-observed'] as const);
const hostCodes = Object.freeze(['LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', 'LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE',
  'LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID', 'LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT', 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'] as const);
const deadlineSites = Object.freeze(['before-wait', 'wait', 'after-wait'] as const);
export type LocalRuntimeQueryCompilerInitializationDeadline = typeof deadlineSites[number];
const signals = Object.freeze(['SIGABRT', 'SIGTERM', 'SIGKILL', 'SIGSEGV', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGBUS',
  'SIGILL', 'SIGFPE', 'SIGTRAP', 'unknown'] as const);

export interface LocalRuntimeQueryCompilerHostFailure {
  readonly code: typeof hostCodes[number];
  readonly exitCode?: number;
  readonly signal?: typeof signals[number] | null;
}
interface LocalRuntimeQueryCompilerMemoryFailure {
  readonly code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED' | 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE';
  readonly maximumBytes: number;
  readonly observedBytes: number;
}
export interface LocalRuntimeQueryCompilerInitializationFailure {
  readonly code: 'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED';
  readonly check: 'initialize' | 'closed';
  readonly compilerCheck: typeof checks[number];
  readonly compilerPhase: LocalDevQueryProcessFailurePhase | 'not-observed';
  readonly compilerStartupPhase: LocalDevQueryProcessFailurePhase | 'not-observed';
  /** The child refusal's underlying error, bounded and redacted, as one line. */
  readonly compilerFailureCause?: string;
  readonly compilerInitializationStep: LocalRuntimeQueryCompilerInitializationStep | 'not-observed';
  /** Advisory observed bit only; never proof that a watchdog caused termination. */
  readonly compilerBootstrapWallImminent?: true;
  readonly compilerWatchdog?: LocalDevRuntimeWatchdogNotice;
  readonly compilerWitnessBound?: LocalDevDiscoveryWitnessBound;
  /** First observed owning host failure, if distinct from request rejection. */
  readonly compilerHostFailure?: Readonly<LocalRuntimeQueryCompilerHostFailure>;
  readonly compilerInitializationDeadline?: LocalRuntimeQueryCompilerInitializationDeadline;
  /** Exact same-child watchdog record, if available. No timing or retirement grant. */
  readonly compilerMemoryFailure?: Readonly<LocalRuntimeQueryCompilerMemoryFailure>;
}
const issued = new WeakMap<object, Readonly<LocalRuntimeQueryCompilerInitializationFailure>>();
function own(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || isProxy(value)) return undefined;
  const field = Object.getOwnPropertyDescriptor(value, key);
  return field && Object.hasOwn(field, 'value') ? field.value : undefined;
}

/** @internal Closed projection of the fixed warm host callback. */
export function snapshotLocalRuntimeQueryCompilerHostFailure(value: unknown): Readonly<LocalRuntimeQueryCompilerHostFailure> | undefined {
  const code = hostCodes.find(candidate => candidate === own(value, 'code'));
  if (!code) return undefined;
  if (code !== 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED') return Object.freeze({ code });
  const exitCode = own(value, 'exitCode'), rawSignal = own(value, 'signal');
  const signal = rawSignal === null ? null : signals.find(candidate => candidate === rawSignal);
  return Object.freeze({ code, ...(typeof exitCode === 'number' && Number.isSafeInteger(exitCode) && exitCode >= 0 && exitCode <= 255 ? { exitCode } : {}),
    ...(signal === undefined ? {} : { signal }) });
}
function memoryFailure(value: unknown): Readonly<LocalRuntimeQueryCompilerMemoryFailure> | undefined {
  const code = own(value, 'code'), maximumBytes = own(value, 'maximumBytes'), observedBytes = own(value, 'observedBytes');
  if (typeof maximumBytes !== 'number' || !Number.isSafeInteger(maximumBytes) || maximumBytes <= 0
    || typeof observedBytes !== 'number' || !Number.isSafeInteger(observedBytes)) return undefined;
  if (code !== 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED'
    && code !== 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE') return undefined;
  if (code === 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED' ? observedBytes <= maximumBytes : observedBytes !== 0) return undefined;
  return Object.freeze({ code, maximumBytes, observedBytes });
}

function captureInitializationFailure(cause: Error, observation: unknown,
  check: LocalRuntimeQueryCompilerInitializationFailure['check']): Error {
  const compilerCheck = checks.find(value => value === own(observation, 'check')) ?? 'not-observed';
  const compilerPhase = localDevQueryProcessFailurePhases.find(value => value === own(observation, 'compilerFailurePhase')) ?? 'not-observed';
  const compilerStartupPhase = localDevQueryProcessFailurePhases.find(value => value === own(observation, 'compilerStartupPhase')) ?? 'not-observed';
  const compilerInitializationStep = steps.find(value => value === own(observation, 'compilerInitializationStep')) ?? 'not-observed';
  const failureCause = readCompilerFailureCause(own(observation, 'compilerFailureCause'));
  const compilerFailureCause = failureCause ? formatCompilerFailureCause(failureCause) : undefined;
  const compilerBootstrapWallImminent = own(observation, 'compilerBootstrapWallImminent') === true;
  const compilerWitnessBound = (compilerPhase==='source-closure-witness-witness-bound'||compilerStartupPhase==='source-closure-witness-witness-bound')
    ? readLocalDevDiscoveryWitnessBound(own(observation,'compilerWitnessBound')) : undefined;
  const compilerWatchdog = readLocalDevRuntimeWatchdogNotice(own(observation, 'compilerWatchdog'));
  const compilerHostFailure = snapshotLocalRuntimeQueryCompilerHostFailure(own(observation, 'compilerHostFailure'));
  const compilerInitializationDeadline = deadlineSites.find(site => site === own(observation, 'compilerInitializationDeadline'));
  const compilerMemoryFailure = compilerHostFailure?.code === 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'
    ? memoryFailure(own(observation, 'compilerMemoryFailure')) : undefined;
  const diagnostic: Readonly<LocalRuntimeQueryCompilerInitializationFailure> = Object.freeze({
    code: 'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED', check,
    compilerCheck, compilerPhase, compilerStartupPhase, compilerInitializationStep,
    ...(compilerFailureCause ? { compilerFailureCause } : {}),
    ...(compilerBootstrapWallImminent ? { compilerBootstrapWallImminent: true } : {}),
    ...(compilerWatchdog ? { compilerWatchdog } : {}),
    ...(compilerWitnessBound ? { compilerWitnessBound } : {}),
    ...(compilerHostFailure ? { compilerHostFailure } : {}),
    ...(compilerInitializationDeadline ? { compilerInitializationDeadline } : {}),
    ...(compilerMemoryFailure ? { compilerMemoryFailure } : {}),
  });
  // Preserve the existing test/first-party own-field contract. The public reader
  // below relies on original identity, never a copied or caller-authored field.
  Object.defineProperty(cause, 'queryCompilerDiagnostic', { value: Object.freeze({
    check: compilerCheck, compilerPhase, compilerStartupPhase, compilerInitializationStep,
    ...(compilerFailureCause ? { compilerFailureCause } : {}),
    ...(compilerBootstrapWallImminent ? { compilerBootstrapWallImminent: true } : {}),
    ...(compilerWatchdog ? { compilerWatchdog } : {}),
    ...(compilerWitnessBound ? { compilerWitnessBound } : {}),
    ...(compilerHostFailure ? { compilerHostFailure } : {}),
    ...(compilerInitializationDeadline ? { compilerInitializationDeadline } : {}),
    ...(compilerMemoryFailure ? { compilerMemoryFailure } : {}),
  }) });
  issued.set(cause, diagnostic); return cause;
}

/** @internal Actual initialize catch only. Preserve the owning exception locally. */
export function localRuntimeQueryCompilerInitializationError(observation: unknown, options?: ErrorOptions): Error {
  const message = 'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize';
  const cause = new Error(message, options);
  if (options) Object.defineProperty(cause, inspect.custom, { value: () => `Error: ${message}` });
  return captureInitializationFailure(cause, observation, 'initialize');
}

/** @internal The actual initialize catch observed revocation while a request was
 * in flight. Preserve the exact outer Error and record only the existing owner
 * frontier. Neither the snapshot nor the outer code proves why the child stopped. */
export function retainLocalRuntimeQueryCompilerInitializationRevocation(cause: Error, observation: unknown): Error {
  return captureInitializationFailure(cause, observation, 'closed');
}

/** Public passive projection for the exact returned compiler initialize error.
 * Returns only already-recorded fixed labels. No Error/field/cause traversal,
 * getters, proxy traps, private values, execution or currentness authority.
 * Call at the owning failure boundary before primitive-only serialization.
 * Copies, decoded DTOs, unrelated/legacy errors and proxies are not issued here.
 */
export function localRuntimeQueryCompilerInitializationFailure(cause: unknown): Readonly<LocalRuntimeQueryCompilerInitializationFailure> | undefined {
  return cause && typeof cause === 'object' && !isProxy(cause) ? issued.get(cause) : undefined;
}
