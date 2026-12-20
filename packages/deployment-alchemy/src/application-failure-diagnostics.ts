import { isProxy } from 'node:util/types';
import type { ApplicationParentRuntimeObservation } from './application-parent-runtime-observation.js';
import type { ApplicationProcessCustodyObservation } from './application-process-custody-observation.js';
import type { ApplicationProcessReadinessObservation } from './application-process-readiness-observation.js';
import type { LocalHatchetRunningDatabaseFailureObservation } from './local-hatchet-readiness.js';
import type { LocalRunningProviderReadinessObservation } from './local-provider-readiness-observation.js';
/** @internal Source-owned diagnostics only. No message, stack, URL or child output projection. */
export interface ApplicationFailureDiagnostic {
  readonly class: 'Error' | 'TypeError' | 'RangeError' | 'SyntaxError' | 'AggregateError' | 'non-error' | 'unavailable';
  readonly code?: 'APPLICATION_PROCESS_READINESS_TIMEOUT' | 'APPLICATION_PROCESS_EXITED_BEFORE_READY'
    | 'APPLICATION_PROCESS_CURRENTNESS_FAILED' | 'APPLICATION_PROCESS_PROBE_FAILED'
    | 'APPLICATION_PROCESS_RETIREMENT_FAILED' | 'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE' | 'APPLICATION_PROCESS_SHUTDOWN_TIMEOUT'
    | 'JETSTREAM_CONSUMER_REQUEST_FAILED' | 'JETSTREAM_STREAM_REQUEST_FAILED' | 'LOCAL_APPLICATION_RECOVERY_STEP_FAILED'
    | 'LOCAL_FIXED_BACKING_ATTACH_INCOMPLETE' | 'LOCAL_FIXED_BACKING_DETACH_INCOMPLETE' | 'LOCAL_FIXED_BACKING_MOUNT_NOT_READY'
    | 'LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_PRESENT'
    | 'LOCAL_NATIVE_OPERATION_FRESH_MANAGED_WORKFLOW_PORT_IN_USE'
    | 'LOCAL_NATIVE_OPERATION_FRESH_MANAGED_EVENT_LOG_PORT_IN_USE'
    | 'LOCAL_NATIVE_OPERATION_FRESH_MANAGED_OBJECT_STORAGE_PORT_IN_USE'
    | 'POSTGRES_RETAINED_MIGRATION_PSQL_FAILED'
    | 'APPLICATION_PROCESS_CONFIGURATION_FAILED' | 'APPLICATION_PROCESS_STARTUP_FAILED' | 'APPLICATION_PROCESS_STARTUP_QUEUE_TIMEOUT';
  readonly freshPort?: ApplicationFreshManagedPortFailureObservation;
  readonly freshHostPort?: ApplicationFreshHostPortFailureObservation;
  readonly fixedBacking?: ApplicationFixedBackingFailureObservation;
  readonly resourceId?: string;
  readonly pid?: number;
  readonly postgresMigration?: ApplicationPostgresMigrationFailureObservation;
  readonly phase?: 'migration' | 'readiness' | 'currentness' | 'probe' | 'retirement' | 'configuration' | 'startup' | 'startup-queue' | 'recovery';
  readonly reason?: string;
  readonly requestElapsedMs?: number;
  readonly transportFailure?: 'timeout' | 'connection' | 'unknown';
  readonly exitCode?: number | null;
  readonly signal?: string | null;
  readonly errno?: 'EPERM' | 'ESRCH';
  readonly retirementCheck?: 'group-probe' | 'signal-send';
  readonly retirementStep?: 'post-sigterm-wait' | 'post-sigkill-wait';
  readonly retirementWaitElapsedMs?: number;
  readonly retirementDeniedProbeCount?: number;
  readonly retirementTerminalProbe?: boolean;
  readonly retirementTerminalProbeResult?: 'present' | 'denied';
  readonly childExited?: boolean;
  readonly custody?: ApplicationProcessCustodyObservation;
  readonly lastHttpStatus?: number;
  readonly readinessDeadlineAtUnixMs?: number;
  readonly readiness?: Readonly<object>;
  readonly startup?: Readonly<object>;
  readonly recovery?: ApplicationRecoveryFailureObservation;
  readonly parentRuntime?: ApplicationParentRuntimeObservation;
  readonly platform?: ApplicationPlatformFailureObservation;
}

/** Closed presence observation only. A Docker publish-filter match does not
 * prove a running listener, ownership, adoption eligibility or a reservation. */
export type ApplicationFreshManagedPortFailureObservation = Readonly<{
  readonly check: 'docker-publish-filter';
  readonly port: number;
} & ({ readonly provider: 'hatchet'; readonly role: 'database' | 'api' | 'grpc' }
  | { readonly provider: 'jetstream'; readonly role: 'client' }
  | { readonly provider: 's3'; readonly role: 's3' })>;

/** Sampled host occupancy only. Carries no process identity or bind reservation. */
type ApplicationFreshHostPortFailureObservation = Readonly<{
  readonly check: 'host-ports';
  readonly port: number;
  readonly binding: 'loopback' | 'host';
}>;

/** Closed diagnostic only; no migration identity, SQL, values or rights. */
export interface ApplicationPostgresMigrationFailureObservation {
  readonly action: 'apply-source-supplemental' | 'record-exact-adoption'
    | 'apply-archimancy-framework' | 'apply-after-framework' | 'apply-privileged-setup' | 'apply-workload-grants' | 'unspecified';
  readonly sqlState: string | null;
  readonly stateObservation: 'observed' | 'missing' | 'ambiguous' | 'capacity';
  readonly stderrBytes: number;
  /** First accepted psql stdin statement coordinate, 1..9999999999.
   * Not an internal PL/pgSQL guard/stack line, source identity or authority. */
  readonly statementLine?: number;
}

/** No paths, UUIDs, command output, caller errors or credential values. */
export interface ApplicationFixedBackingFailureObservation {
  readonly phase: 'fresh-image-probe' | 'retained-image-probe' | 'mount-probe' | 'delete-probe' | 'writable-mount' | 'rollback' | 'retirement' | 'stopped-observation' | 'container-effect-guard';
  readonly attempts: number;
  readonly observations: number;
  readonly elapsedMs: number;
  readonly commandExitClass: 'none' | 'success' | 'nonzero';
}

/** Closed source-owned first escaped recovery frontier; never a message or URL. */
export type ApplicationRecoveryPhase = 'providers' | 'authority-directory' | 'recovery-apply' | 'restricted-sql' | 'framework-schema' | 'application-apply' | 'post-providers' | 'http-readiness';
export type ApplicationRecoveryCheck = 'runtime-authority' | 'provider-readiness' | 'migration-continuation' | 'claim-currentness'
  | 'postgres-physical-identity' | 'postgres-restricted-ready' | 'jetstream-readiness' | 'object-storage-readiness' | 'actor-runtime-readiness' | 'workflow-engine-readiness'
  | 'workflow-authority-directory' | 'framework-schema' | 'stack-recovery-apply' | 'stack-application-apply' | 'process-environment' | 'process-source-artifact' | 'process-retirement-join' | 'process-readiness' | 'process-configuration' | 'process-startup' | 'process-startup-queue' | 'process-custody'
  | 'connection-open' | 'manager-open' | 'manager-operation' | 'connection-close' | 'manager-currentness'
  | 'stream-info' | 'stream-add' | 'stream-delete' | 'consumer-info' | 'consumer-add' | 'consumer-update' | 'consumer-delete'
  | 'currentness-before' | 'currentness-after' | 'manager-session' | 'recovery-cancelled';
export interface ApplicationRecoveryFailureObservation {
  readonly phase: ApplicationRecoveryPhase;
  readonly check: ApplicationRecoveryCheck;
  readonly elapsedMs: number;
  readonly resourceId?: string;
  readonly processReadiness?: ApplicationProcessReadinessObservation;
  /** The failed primary readiness answer's closed classified body (private diagnostic data). */
  readonly readiness?: Readonly<object>;
  readonly providerDatabase?: LocalHatchetRunningDatabaseFailureObservation;
  readonly providerReadiness?: LocalRunningProviderReadinessObservation;
}
const recoveryChecks: ReadonlySet<string> = new Set(['runtime-authority', 'provider-readiness', 'migration-continuation', 'claim-currentness',
  'postgres-physical-identity', 'postgres-restricted-ready', 'jetstream-readiness', 'object-storage-readiness', 'actor-runtime-readiness', 'workflow-engine-readiness',
  'workflow-authority-directory', 'framework-schema', 'stack-recovery-apply', 'stack-application-apply', 'process-environment', 'process-source-artifact', 'process-retirement-join', 'process-readiness', 'process-configuration', 'process-startup', 'process-startup-queue', 'process-custody',
  'connection-open', 'manager-open', 'manager-operation', 'connection-close', 'manager-currentness', 'stream-info', 'stream-add', 'stream-delete',
  'consumer-info', 'consumer-add', 'consumer-update', 'consumer-delete', 'currentness-before', 'currentness-after', 'manager-session', 'recovery-cancelled']);
function recoveryCheck(value: unknown): value is ApplicationRecoveryCheck { return typeof value === 'string' && recoveryChecks.has(value); }

/** Closed historical observation for an exact Source-owned failure object.
 * No message/stack/path/resource identifier, business values, rights or completion proof.
 * A decoded copy is DATA only and cannot issue an observation for another Error. */
export type ApplicationFailureStartupPhase = 'main-module-entered' | 'credential-read-pending' | 'credential-read-completed' | 'configuration-read-pending' | 'configuration-read-completed' | 'postgres-binding-pending' | 'postgres-binding-completed' | 'search-runtime-pending' | 'search-runtime-completed' | 'private-constructor-pending' | 'private-constructor-completed' | 'private-validation-pending' | 'private-validation-completed' | 'runtime-secret-key-pending' | 'runtime-secret-key-completed' | 'listener-bound' | 'health-probe-responded' | 'child-output-observed' | 'child-spawned';
export type ApplicationProcessRuntimeCode = 'ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD'
  | 'ARCHIMANCY_PROVIDER_RUNTIME_SELECTION' | 'ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED'
  | 'ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED' | 'ARCHIMANCY_PRIVATE_PROVIDER_VARIANT_UNAVAILABLE';
const processRuntimeCodes: ReadonlySet<string> = new Set([
  'ARCHIMANCY_DUCKDB_LAKEHOUSE_LEASE_HELD', 'ARCHIMANCY_PROVIDER_RUNTIME_SELECTION',
  'ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED', 'ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED',
  'ARCHIMANCY_PRIVATE_PROVIDER_VARIANT_UNAVAILABLE',
]);
/** @internal Closed diagnostic vocabulary; never a runtime/authority grant. */
export function applicationProcessRuntimeCode(value: unknown): value is ApplicationProcessRuntimeCode {
  return typeof value === 'string' && processRuntimeCodes.has(value);
}
/** Closed fixed-grammar projection of an unregistered platform failure (Effect PlatformError: file system, child
 * process, socket): the platform's own normalized reason tag, module, method, syscall and the host errno name. No
 * message, path, descriptor or description; every token is length-bounded and matches a fixed character grammar. */
export interface ApplicationPlatformFailureObservation {
  readonly kind: 'SystemError' | 'BadArgument';
  readonly reason?: string;
  readonly module?: string;
  readonly method?: string;
  readonly syscall?: string;
  readonly errno?: string;
}
export interface ApplicationFailureObservation {
  readonly class: ApplicationFailureDiagnostic['class'];
  readonly code?: ApplicationFailureDiagnostic['code'];
  readonly phase?: ApplicationFailureDiagnostic['phase'];
  readonly check?: ApplicationRecoveryCheck;
  readonly freshPort?: ApplicationFreshManagedPortFailureObservation;
  readonly freshHostPort?: ApplicationFreshHostPortFailureObservation;
  readonly platform?: ApplicationPlatformFailureObservation;
  readonly startupPhase?: ApplicationFailureStartupPhase;
  /** A failed recovery step's subject and last probe: the compiler node id it
   * checked, the last readiness probe's closed numeric outcome and the failed
   * readiness answer's closed classification. No message, URL, header, token,
   * dependency name or response text. */
  readonly recovery?: ApplicationRecoveryObservation;
  /** Already registered child-frame DATA, only for a readiness failure. No
   * message, stack, coordinates, identity or unique-cause/currentness proof. */
  readonly startupException?: Readonly<{
    readonly status: 'observed' | 'not-observed' | 'unavailable';
    /** Fixed native/decoder category; never an arbitrary exception name. */
    readonly kind?: string;
    readonly runtimeCode?: ApplicationProcessRuntimeCode;
    readonly sqlState?: string;
    /** Child-local phase captured in this same exception frame; independent of
     * the latest phase delivered on the other stream. Never a unique cause. */
    readonly phase?: ApplicationFailureStartupPhase;
  }>;
}
export interface ApplicationRecoveryObservation {
  readonly elapsedMs?: number;
  readonly nodeId?: string;
  readonly processReadiness?: Readonly<Partial<ApplicationProcessReadinessObservation>>;
  readonly readiness?: Readonly<{
    readonly classification?: string;
    readonly ready?: boolean; readonly localReady?: boolean; readonly objectStorageReady?: boolean; readonly stopping?: boolean; readonly hasError?: boolean;
    readonly startupDependency?: string; readonly pendingDependencies?: string;
    readonly remoteDependencyCount?: number; readonly pendingRemoteDependencyCount?: number; readonly firstPendingDependencyIndex?: number;
    readonly pendingRemoteDependencies?: readonly Readonly<{ readonly index: number; readonly targetNodeId?: string;
      readonly lastHttpStatus?: number; readonly probeFailureClass?: string }>[];
  }>;
}
const failureObservations = new WeakMap<object, Readonly<ApplicationFailureObservation>>();
const observationCodes: readonly NonNullable<ApplicationFailureDiagnostic['code']>[] = Object.freeze([
  'APPLICATION_PROCESS_READINESS_TIMEOUT',
  'APPLICATION_PROCESS_EXITED_BEFORE_READY',
  'APPLICATION_PROCESS_CURRENTNESS_FAILED',
  'APPLICATION_PROCESS_PROBE_FAILED',
  'APPLICATION_PROCESS_RETIREMENT_FAILED',
  'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE',
  'APPLICATION_PROCESS_SHUTDOWN_TIMEOUT',
  'JETSTREAM_CONSUMER_REQUEST_FAILED',
  'JETSTREAM_STREAM_REQUEST_FAILED',
  'LOCAL_APPLICATION_RECOVERY_STEP_FAILED',
  'LOCAL_FIXED_BACKING_ATTACH_INCOMPLETE',
  'LOCAL_FIXED_BACKING_DETACH_INCOMPLETE',
  'LOCAL_FIXED_BACKING_MOUNT_NOT_READY',
  'LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_PRESENT',
  'LOCAL_NATIVE_OPERATION_FRESH_MANAGED_WORKFLOW_PORT_IN_USE',
  'LOCAL_NATIVE_OPERATION_FRESH_MANAGED_EVENT_LOG_PORT_IN_USE',
  'LOCAL_NATIVE_OPERATION_FRESH_MANAGED_OBJECT_STORAGE_PORT_IN_USE',
  'POSTGRES_RETAINED_MIGRATION_PSQL_FAILED',
  'APPLICATION_PROCESS_CONFIGURATION_FAILED',
  'APPLICATION_PROCESS_STARTUP_FAILED',
  'APPLICATION_PROCESS_STARTUP_QUEUE_TIMEOUT',
]);
const observationPhases: readonly NonNullable<ApplicationFailureDiagnostic['phase']>[] = Object.freeze([
  'migration', 'readiness', 'currentness', 'probe', 'retirement', 'configuration', 'startup', 'startup-queue', 'recovery',
]);
const observationClasses: readonly ApplicationFailureDiagnostic['class'][] = Object.freeze([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'AggregateError', 'non-error', 'unavailable',
]);
function observationStartupPhase(value: unknown): value is ApplicationFailureStartupPhase {
  return typeof value === 'string' && startupPhases.has(value);
}
function startupExceptionObservation(startup: unknown): NonNullable<ApplicationFailureObservation['startupException']> {
  const unavailable = () => Object.freeze({ status: 'unavailable' } satisfies NonNullable<ApplicationFailureObservation['startupException']>);
  if (!object(startup) || isProxy(startup)) return unavailable();
  const framed = own(startup, 'framedStderr');
  if (!object(framed) || isProxy(framed)) return unavailable();
  const status = own(framed, 'status');
  if (status === 'not-observed') return Object.freeze({ status });
  if (status !== 'observed') return unavailable();
  const kind = own(framed, 'kind');
  if (typeof kind !== 'string' || !framedExceptionKinds.has(kind)) return unavailable();
  const runtimeCode = own(framed, 'runtimeCode');
  const sqlState = applicationFailureSqlState(own(framed, 'sqlState'));
  const phase = own(framed, 'phase');
  return Object.freeze({ status, kind,
    ...(applicationProcessRuntimeCode(runtimeCode) ? { runtimeCode } : {}),
    ...(sqlState ? { sqlState } : {}),
    ...(observationStartupPhase(phase) ? { phase } : {}) } satisfies NonNullable<ApplicationFailureObservation['startupException']>);
}
const platformReasons: ReadonlySet<string> = new Set(['AlreadyExists', 'BadResource', 'Busy', 'InvalidData', 'NotFound', 'PermissionDenied',
  'TimedOut', 'UnexpectedEof', 'Unknown', 'WouldBlock', 'ZeroWrite']);
const platformToken = (value: unknown, grammar: RegExp): string | undefined => typeof value === 'string' && grammar.test(value) ? value : undefined;
/** Re-validate a platform projection (closed grammar; copies nothing else). */
function platformFailureObservation(value: unknown): ApplicationPlatformFailureObservation | undefined {
  if (!object(value) || isProxy(value)) return undefined;
  const kind = own(value, 'kind');
  if (kind !== 'SystemError' && kind !== 'BadArgument') return undefined;
  const reasonValue = own(value, 'reason');
  const reason = typeof reasonValue === 'string' && platformReasons.has(reasonValue) ? reasonValue : undefined;
  const module = platformToken(own(value, 'module'), /^[A-Za-z][A-Za-z0-9_.]{0,47}$/u);
  const method = platformToken(own(value, 'method'), /^[A-Za-z][A-Za-z0-9_.]{0,47}$/u);
  const syscall = platformToken(own(value, 'syscall'), /^[a-z][a-z0-9_]{0,31}$/u);
  const errno = platformToken(own(value, 'errno'), /^E[A-Z0-9]{2,15}$/u);
  return Object.freeze({ kind, ...(reason ? { reason } : {}), ...(module ? { module } : {}), ...(method ? { method } : {}),
    ...(syscall ? { syscall } : {}), ...(errno ? { errno } : {}) });
}
/** Find a PlatformError along bounded own data edges and project only its closed tokens. Reads own data properties
 * only: never a getter (so never `message`), proxy or toJSON. */
function platformFailureOf(cause: unknown): ApplicationPlatformFailureObservation | undefined {
  const pending: { value: unknown; depth: number }[] = [{ value: cause, depth: 0 }], seen = new Set<object>();
  for (let count = 0; pending.length && count < 64; count++) {
    const entry = pending.shift(); if (!entry || !object(entry.value) || isProxy(entry.value) || seen.has(entry.value)) continue;
    seen.add(entry.value);
    if (own(entry.value, '_tag') === 'PlatformError') {
      const reason = own(entry.value, 'reason');
      if (object(reason) && !isProxy(reason)) {
        const tag = own(reason, '_tag');
        const underlying = own(reason, 'cause');
        const errno = object(underlying) && !isProxy(underlying) ? own(underlying, 'code') : undefined;
        return platformFailureObservation({ kind: tag === 'BadArgument' ? 'BadArgument' : 'SystemError',
          reason: tag, module: own(reason, 'module'), method: own(reason, 'method'), syscall: own(reason, 'syscall'), errno });
      }
      return platformFailureObservation({ kind: 'SystemError' });
    }
    if (entry.depth >= 8) continue;
    for (const key of ['cause', 'error', 'defect', 'failure']) { const next = own(entry.value, key); if (next !== undefined) pending.push({ value: next, depth: entry.depth + 1 }); }
    for (const key of ['errors', 'reasons']) {
      const values = own(entry.value, key); if (!Array.isArray(values)) continue;
      for (let index = 0; index < Math.min(values.length, 16); index++) pending.push({ value: own(values, String(index)), depth: entry.depth + 1 });
    }
  }
  return undefined;
}
function captureFailureObservation(cause: unknown, value: unknown): void {
  if (!object(cause) || isProxy(cause) || !object(value) || isProxy(value)) return;
  try {
    const kind = observationClasses.find(known => known === own(value,'class'));
    if (!kind) return;
    const code = observationCodes.find(known => known === own(value,'code'));
    const phase = observationPhases.find(known => known === own(value,'phase'));
    const freshPort = freshManagedPortObservation(own(value, 'freshPort'));
    const expectedFreshCode = freshPort && freshManagedPortCode(freshPort.provider);
    const freshHostPort = freshHostPortObservation(own(value, 'freshHostPort'));
    const recovery = own(value,'recovery');
    const candidate = object(recovery) && !isProxy(recovery) ? own(recovery,'check') : undefined;
    const check = recoveryCheck(candidate) ? candidate : undefined;
    const startup = own(value,'startup');
    const candidatePhase = object(startup) && !isProxy(startup) ? own(startup,'phase') : undefined;
    const startupPhase = observationStartupPhase(candidatePhase) ? candidatePhase : undefined;
    const startupException = phase === 'readiness' ? startupExceptionObservation(startup) : undefined;
    const platform = platformFailureObservation(own(value, 'platform'));
    const recoveryObservation = check ? recoveryFailureObservation(recovery) : undefined;
    failureObservations.set(cause,Object.freeze({class:kind,...(code?{code}:{}),...(platform?{platform}:{}),
      ...(phase?{phase}:{}),...(check?{check}:{}),...(startupPhase?{startupPhase}:{}),
      ...(recoveryObservation ? { recovery: recoveryObservation } : {}),
      ...(freshPort && code === expectedFreshCode ? { freshPort } : {}),
      ...(freshHostPort && code === 'LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_PRESENT' ? { freshHostPort } : {}),
      ...(startupException?{startupException}:{})}));
  } catch { /* Observation cannot change the original failure or its retirement. */ }
}
const observationToken = (value: unknown, grammar: RegExp): string | undefined => typeof value === 'string' && grammar.test(value) ? value : undefined;
const observationCount = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
// Compiler graph node ids only (kind:family:name); never a path, URL or host identity.
const nodeIdGrammar = /^[a-z][a-z-]{0,31}:[a-z][a-z-]{0,31}:[A-Za-z0-9._-]{1,192}$/u;
/** Closed copy of a registered recovery record: fixed keys, fixed grammars, no names or text. */
function recoveryFailureObservation(recovery: unknown): ApplicationRecoveryObservation | undefined {
  if (!object(recovery) || isProxy(recovery)) return undefined;
  const nodeId = observationToken(own(recovery, 'resourceId'), nodeIdGrammar);
  const elapsedMs = observationCount(own(recovery, 'elapsedMs'));
  const probeValue = own(recovery, 'processReadiness');
  let processReadiness: Record<string, unknown> | undefined;
  if (object(probeValue) && !isProxy(probeValue)) {
    processReadiness = {};
    for (const key of ['checkIndex', 'elapsedMs', 'deadlineAtUnixMs', 'deadlineRemainingMs', 'currentnessBeforeMs', 'requestMs', 'bodyRetirementMs', 'currentnessAfterMs', 'httpStatus']) {
      const field = observationCount(own(probeValue, key)); if (field !== undefined) processReadiness[key] = field;
    }
    const step = observationToken(own(probeValue, 'step'), /^[a-z-]{1,32}$/u), outcome = observationToken(own(probeValue, 'outcome'), /^[a-z-]{1,32}$/u);
    if (step) processReadiness.step = step; if (outcome) processReadiness.outcome = outcome;
    const aborted = own(probeValue, 'probeSignalAborted'); if (typeof aborted === 'boolean') processReadiness.probeSignalAborted = aborted;
  }
  const body = own(recovery, 'readiness');
  let readiness: Record<string, unknown> | undefined;
  if (object(body) && !isProxy(body) && own(body, 'state') === 'parsed') {
    readiness = {};
    const classification = observationToken(own(body, 'classification'), /^[a-z-]{1,48}$/u); if (classification) readiness.classification = classification;
    for (const key of ['ready', 'localReady', 'objectStorageReady', 'stopping', 'hasError']) { const field = own(body, key); if (typeof field === 'boolean') readiness[key] = field; }
    const startupDependency = observationToken(own(body, 'startupDependency'), /^[A-Za-z][A-Za-z0-9 -]{0,47}$/u); if (startupDependency) readiness.startupDependency = startupDependency;
    const pendingDependencies = observationToken(own(body, 'pendingDependencies'), /^[a-z,-]{1,256}$/u); if (pendingDependencies) readiness.pendingDependencies = pendingDependencies;
    for (const key of ['remoteDependencyCount', 'pendingRemoteDependencyCount', 'firstPendingDependencyIndex']) {
      const field = observationCount(own(body, key)); if (field !== undefined) readiness[key] = field;
    }
    const remote = own(body, 'remoteDependencies');
    if (Array.isArray(remote)) {
      const pending: object[] = [];
      for (const dependency of remote.slice(0, 32)) {
        if (!object(dependency) || isProxy(dependency) || own(dependency, 'ready') !== false) continue;
        const index = observationCount(own(dependency, 'index')); if (index === undefined) continue;
        const targetNodeId = observationToken(own(dependency, 'targetNodeId'), nodeIdGrammar);
        const lastHttpStatus = observationCount(own(dependency, 'lastHttpStatus'));
        const probeFailureClass = observationToken(own(dependency, 'probeFailureClass'), /^[a-z-]{1,32}$/u);
        pending.push(Object.freeze({ index, ...(targetNodeId ? { targetNodeId } : {}), ...(lastHttpStatus !== undefined ? { lastHttpStatus } : {}),
          ...(probeFailureClass ? { probeFailureClass } : {}) }));
      }
      if (pending.length) readiness.pendingRemoteDependencies = Object.freeze(pending);
    }
  }
  if (!nodeId && !processReadiness && !readiness) return undefined;
  return Object.freeze({ ...(elapsedMs !== undefined ? { elapsedMs } : {}), ...(nodeId ? { nodeId } : {}),
    ...(processReadiness ? { processReadiness: Object.freeze(processReadiness) } : {}), ...(readiness ? { readiness: Object.freeze(readiness) } : {}) });
}
/** Read only the exact already-issued weak identity. Never read a property,
 * walk an Error graph, coerce a value or manufacture an observation from a DTO.
 * Unavailable is explicit; this is not provenance for an application lifetime. */
export function applicationFailureObservation(cause: unknown): Readonly<ApplicationFailureObservation> | undefined {
  return object(cause) && !isProxy(cause) ? failureObservations.get(cause) : undefined;
}

const diagnostics = new WeakMap<object, ApplicationFailureDiagnostic>();
const parentRuntimeObservations = new WeakMap<object, ApplicationParentRuntimeObservation>();
const origins = new WeakMap<object, { readonly operation: readonly unknown[]; readonly retirement: readonly unknown[]; readonly unclassified: readonly unknown[]; readonly composite: boolean }>();
const object = (value: unknown): value is object => value !== null && (typeof value === 'object' || typeof value === 'function');
const own = (value: unknown, key: string): unknown => {
  try { if (object(value)) return Object.getOwnPropertyDescriptor(value, key)?.value; } catch { /* Observation is not authority. */ }
  return undefined;
};

const startupPhases: ReadonlySet<string> = new Set(['main-module-entered', 'credential-read-pending', 'credential-read-completed',
  'configuration-read-pending', 'configuration-read-completed', 'postgres-binding-pending', 'postgres-binding-completed',
  'search-runtime-pending', 'search-runtime-completed', 'private-constructor-pending', 'private-constructor-completed', 'private-validation-pending', 'private-validation-completed', 'runtime-secret-key-pending', 'runtime-secret-key-completed',
  'listener-bound', 'health-probe-responded', 'child-output-observed', 'child-spawned']);
const framedExceptionKinds: ReadonlySet<string> = new Set(['Unknown', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError',
  'EvalError', 'AggregateError', 'PostgresError']);
const startupSqlStateClasses: ReadonlySet<string> = new Set(['00', '01', '02', '03', '08', '09', '0A', '0B', '0F', '0L', '0P', '0Z',
  '20', '21', '22', '23', '24', '25', '26', '27', '28', '2B', '2D', '2F', '34', '38', '39', '3B',
  '3D', '3F', '40', '42', '44', '53', '54', '55', '57', '58', 'F0', 'HV', 'P0', 'XX']);

/** @internal Same closed PostgreSQL class/grammar policy as startup frames. */
export function applicationFailureSqlState(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9A-Z]{5}$/u.test(value)
    && value !== '00000' && startupSqlStateClasses.has(value.slice(0, 2)) ? value : undefined;
}

function freshManagedPortCode(provider: ApplicationFreshManagedPortFailureObservation['provider']) {
  return provider === 'hatchet' ? 'LOCAL_NATIVE_OPERATION_FRESH_MANAGED_WORKFLOW_PORT_IN_USE'
    : provider === 'jetstream' ? 'LOCAL_NATIVE_OPERATION_FRESH_MANAGED_EVENT_LOG_PORT_IN_USE'
    : 'LOCAL_NATIVE_OPERATION_FRESH_MANAGED_OBJECT_STORAGE_PORT_IN_USE';
}
function freshManagedPortObservation(value: unknown): ApplicationFreshManagedPortFailureObservation | undefined {
  if (!object(value) || isProxy(value) || own(value, 'check') !== 'docker-publish-filter') return undefined;
  const port = own(value, 'port'), provider = own(value, 'provider'), role = own(value, 'role');
  if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535) return undefined;
  if (provider === 'hatchet' && (role === 'database' || role === 'api' || role === 'grpc'))
    return Object.freeze({ check: 'docker-publish-filter', port, provider, role });
  if (provider === 'jetstream' && role === 'client') return Object.freeze({ check: 'docker-publish-filter', port, provider, role });
  if (provider === 's3' && role === 's3') return Object.freeze({ check: 'docker-publish-filter', port, provider, role });
  return undefined;
}
/** @internal Owning freshness boundary only; no raw Docker output or identity. */
export function applicationFreshManagedPortFailure(value: ApplicationFreshManagedPortFailureObservation): Error {
  const observation = freshManagedPortObservation(value);
  if (!observation) throw new Error('LOCAL_NATIVE_FRESH_PORT_DIAGNOSTIC_INVALID');
  const code = freshManagedPortCode(observation.provider);
  const cause = Object.assign(new Error(code + ': role=' + observation.role + '; port=' + observation.port), { code });
  registerApplicationFailureDiagnostic(cause, { class: 'Error', code, freshPort: observation });
  return cause;
}

function freshHostPortObservation(value: unknown): ApplicationFreshHostPortFailureObservation | undefined {
  if (!object(value) || isProxy(value) || own(value, 'check') !== 'host-ports') return undefined;
  const port = own(value, 'port'), binding = own(value, 'binding');
  if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535
    || (binding !== 'loopback' && binding !== 'host')) return undefined;
  return Object.freeze({ check: 'host-ports', port, binding });
}

/** @internal Fresh host observer only. Member labels stay in the owner-local error. */
export function applicationFreshHostPortFailure(port: number, binding: 'loopback' | 'host', members: string): Error {
  const observation = freshHostPortObservation({ check: 'host-ports', port, binding });
  if (!observation) throw new Error('LOCAL_NATIVE_FRESH_PORT_DIAGNOSTIC_INVALID');
  const code = 'LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_PRESENT';
  const cause = new Error(code + ': check=host-ports; port=' + port + '; members=' + members);
  registerApplicationFailureDiagnostic(cause, { class: 'Error', code, freshHostPort: observation });
  return cause;
}

/** Register only a projection constructed at the owning process boundary. */
export function registerApplicationFailureDiagnostic(cause: unknown, diagnostic: ApplicationFailureDiagnostic): void {
  if (object(cause) && !diagnostics.has(cause)) {
    const captured = Object.freeze({ ...diagnostic, class: failureClass(cause) });
    diagnostics.set(cause,captured);
    captureFailureObservation(cause,captured);
  }
}

/** @internal Refresh closed startup fields on an already source-registered readiness failure. */
export function updateApplicationFailureStartupObservation(cause: unknown, value: unknown): void {
  if (!object(cause) || isProxy(cause) || !object(value) || isProxy(value)) return;
  const current = diagnostics.get(cause);
  if (!current || current.phase !== 'readiness') return;
  const startup: Record<string, unknown> = {};
  const phase = own(value, 'phase'); if (typeof phase === 'string' && startupPhases.has(phase)) startup.phase = phase;
  const transport = own(value, 'transport'); if (transport === 'node-preload' || transport === 'direct-runtime') startup.transport = transport;
  for (const name of ['phaseObservedAtUnixMs', 'firstStdoutAtUnixMs', 'firstStderrAtUnixMs', 'listenerBoundAtUnixMs']) {
    const number = own(value, name); if (typeof number === 'number' && Number.isSafeInteger(number) && number >= 0) startup[name] = number;
  }
  const framed = own(value, 'framedStderr');
  if (object(framed) && !isProxy(framed)) {
    const frame: Record<string, unknown> = {};
    const status = own(framed, 'status'); if (status === 'observed' || status === 'not-observed' || status === 'unavailable') frame.status = status;
    const kind = own(framed, 'kind'); if (typeof kind === 'string' && framedExceptionKinds.has(kind)) frame.kind = kind;
    const sqlState = own(framed, 'sqlState');
    const runtimeCode = own(framed, 'runtimeCode');
    const exceptionPhase = own(framed, 'phase');
    if (observationStartupPhase(exceptionPhase)) frame.phase = exceptionPhase;
    if (applicationProcessRuntimeCode(runtimeCode)) frame.runtimeCode = runtimeCode;
    // The decoder validated PostgreSQL class metadata before this projection.
    if (typeof sqlState === 'string' && /^[0-9A-Z]{5}$/u.test(sqlState) && startupSqlStateClasses.has(sqlState.slice(0, 2))) frame.sqlState = sqlState;
    for (const name of ['line', 'column']) { const number = own(framed, name);
      if (typeof number === 'number' && Number.isSafeInteger(number) && number >= 1 && number <= 9999999999) frame[name] = number; }
    if (Object.keys(frame).length) startup.framedStderr = Object.freeze(frame);
  }
  const captured = Object.freeze({ ...current, startup: Object.freeze(startup) });
  diagnostics.set(cause,captured);
  captureFailureObservation(cause,captured);
}

function failureClass(value: unknown): ApplicationFailureDiagnostic['class'] {
  try {
    if (value instanceof AggregateError) return 'AggregateError';
    if (value instanceof TypeError) return 'TypeError';
    if (value instanceof RangeError) return 'RangeError';
    if (value instanceof SyntaxError) return 'SyntaxError';
    return value instanceof Error ? 'Error' : 'non-error';
  } catch { return 'unavailable'; }
}

/** Follow only bounded own data edges to a source-registered diagnostic. */
function describe(cause: unknown): ApplicationFailureDiagnostic {
  try { return describeBounded(cause); } catch { return Object.freeze({ class: 'unavailable' }); }
}

function registeredValue<T>(cause: unknown, registry: WeakMap<object, T>): T | undefined {
  const pending = [{ value: cause, depth: 0 }], seen = new Set<object>();
  for (let count = 0; pending.length && count < 64; count++) {
    const entry = pending.shift(); if (!entry || !object(entry.value) || seen.has(entry.value)) continue;
    seen.add(entry.value);
    const selected = registry.get(entry.value); if (selected !== undefined) return selected;
    if (entry.depth >= 8) continue;
    for (const key of ['cause', 'error', 'defect', 'failure']) {
      const value = own(entry.value, key); if (value !== undefined) pending.push({ value, depth: entry.depth + 1 });
    }
    for (const key of ['errors', 'reasons']) {
      const values = own(entry.value, key); if (!Array.isArray(values)) continue;
      const length = own(values, 'length'); if (typeof length !== 'number') continue;
      for (let index = 0; index < Math.min(length, 16); index++) pending.push({ value: own(values, String(index)), depth: entry.depth + 1 });
    }
  }
  return undefined;
}
function registeredDiagnostic(cause: unknown): ApplicationFailureDiagnostic | undefined {
  const diagnostic = registeredValue(cause, diagnostics);
  if (!diagnostic) return undefined;
  const parentRuntime = registeredValue(cause, parentRuntimeObservations);
  return parentRuntime ? Object.freeze({ ...diagnostic, parentRuntime }) : diagnostic;
}
/** @internal The closed psql observation of a migration failure, for the provider that ran it. */
export function applicationPostgresMigrationFailure(cause: unknown): ApplicationPostgresMigrationFailureObservation | undefined {
  return registeredDiagnostic(cause)?.postgresMigration;
}
function describeBounded(cause: unknown): ApplicationFailureDiagnostic {
  const diagnostic = registeredDiagnostic(cause);
  if (diagnostic) return diagnostic;
  const parentRuntime = registeredValue(cause, parentRuntimeObservations);
  const platform = platformFailureOf(cause);
  return Object.freeze({ class: failureClass(cause), ...(parentRuntime ? { parentRuntime } : {}), ...(platform ? { platform } : {}) });
}

/** @internal Preserve an earlier source-registered operation frontier when close also fails.
 * The actual thrown close error and cause graph remain unchanged. */
export function inheritApplicationFirstFailureDiagnostic(cause: unknown, first: unknown): void {
  if (!object(cause) || Object.is(cause, first)) return;
  try {
    const prior = registeredDiagnostic(first);
    if (prior) {
      const captured = Object.freeze({ ...prior, class: failureClass(cause) });
      diagnostics.set(cause,captured);
      captureFailureObservation(cause,captured);
    }
  } catch { /* An observation cannot replace the actual close failure. */ }
}

/** @internal Fixed-shape numeric observation from the owning configured root.
 * Preserve the first failing phase and the exact original thrown object. */
export function registerApplicationParentRuntimeFailureDiagnostic(cause: unknown, observation: ApplicationParentRuntimeObservation): void {
  if (object(cause) && !parentRuntimeObservations.has(cause)) parentRuntimeObservations.set(cause, observation);
}

/** @internal Preserve terminal-only observations after scoped finalizers.
 * Follow bounded own cause edges and source-owned origin groups. An earlier
 * phase snapshot anywhere in that bounded tree wins; never replace it with a
 * broader aggregate snapshot. Attaching to known leaves preserves subsequent
 * reaggregation, and refreshing summaries changes no thrown identity/group. */
export function registerApplicationParentRuntimeTerminalObservation(cause: unknown, observation: ApplicationParentRuntimeObservation): void {
  if (!object(cause)) return;
  const pending: { value: unknown; depth: number }[] = [{ value: cause, depth: 0 }], seen = new Set<object>();
  for (let count = 0; pending.length && count < 64; count++) {
    const entry = pending.shift(); if (!entry || !object(entry.value) || seen.has(entry.value)) continue;
    seen.add(entry.value);
    if (parentRuntimeObservations.has(entry.value)) return;
    if (entry.depth >= 8) continue;
    const known = origins.get(entry.value);
    if (known) for (const group of [known.operation, known.retirement, known.unclassified]) {
      for (const value of group.slice(0, 16)) pending.push({ value, depth: entry.depth + 1 });
    }
    for (const key of ['cause', 'error', 'defect', 'failure']) {
      const value = own(entry.value, key); if (value !== undefined) pending.push({ value, depth: entry.depth + 1 });
    }
    for (const key of ['errors', 'reasons']) {
      const values = own(entry.value, key); if (!Array.isArray(values)) continue;
      const length = own(values, 'length'); if (typeof length !== 'number') continue;
      for (let index = 0; index < Math.min(length, 16); index++) pending.push({ value: own(values, String(index)), depth: entry.depth + 1 });
    }
  }
  for (const value of seen) parentRuntimeObservations.set(value, observation);
  for (const value of seen) {
    const known = origins.get(value);
    if (known) refreshFailureSummary(value, known.operation, known.retirement, known.unclassified);
  }
}

/** @internal Name a recovery attempt's cancellation reason (close, deadline)
 * at its source. Every in-flight step aborts with this one object; the first
 * step to observe it must not report it as a lost claim or a configuration
 * failure, since registration is first-wins. */
export function registerApplicationRecoveryCancellation(reason: unknown): void {
  registerApplicationFailureDiagnostic(reason, { class: 'Error', code: 'LOCAL_APPLICATION_RECOVERY_STEP_FAILED', phase: 'recovery', reason: 'recovery-cancelled' });
}

/** @internal Add recovery context without hiding a more precise registered leaf. */
export function registerApplicationRecoveryFailureDiagnostic(cause: unknown, observation: ApplicationRecoveryFailureObservation): void {
  if (!object(cause)) return;
  const prior = registeredDiagnostic(cause);
  if (prior?.recovery) return;
  const fallback: ApplicationRecoveryCheck = prior?.code === 'APPLICATION_PROCESS_READINESS_TIMEOUT' || prior?.code === 'APPLICATION_PROCESS_EXITED_BEFORE_READY' || prior?.code === 'APPLICATION_PROCESS_PROBE_FAILED' ? 'process-readiness'
    : prior?.code === 'APPLICATION_PROCESS_CONFIGURATION_FAILED' ? 'process-configuration'
    : prior?.code === 'APPLICATION_PROCESS_STARTUP_QUEUE_TIMEOUT' ? 'process-startup-queue'
    : prior?.code === 'APPLICATION_PROCESS_STARTUP_FAILED' ? 'process-startup'
    : prior?.code === 'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE' ? 'process-custody'
    : prior?.code === 'APPLICATION_PROCESS_CURRENTNESS_FAILED' ? 'claim-currentness'
    : prior?.code === 'APPLICATION_PROCESS_RETIREMENT_FAILED' || prior?.code === 'APPLICATION_PROCESS_SHUTDOWN_TIMEOUT' ? 'process-retirement-join' : observation.check;
  const check = recoveryCheck(prior?.reason) ? prior.reason : fallback;
  const resourceId = prior?.resourceId ?? observation.resourceId;
  const recovery = Object.freeze({ phase: observation.phase, check,
    elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(prior?.requestElapsedMs ?? observation.elapsedMs))),
    ...(resourceId ? { resourceId: resourceId.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?') } : {}),
    ...(observation.processReadiness ? { processReadiness: observation.processReadiness } : {}),
    ...(observation.readiness ? { readiness: observation.readiness } : {}),
    ...(observation.providerDatabase ? { providerDatabase: observation.providerDatabase } : {}),
    ...(observation.providerReadiness ? { providerReadiness: observation.providerReadiness } : {}) });
  const captured: ApplicationFailureDiagnostic = Object.freeze({ ...(prior ?? { code: 'LOCAL_APPLICATION_RECOVERY_STEP_FAILED', phase: 'recovery' }),
    class: failureClass(cause), recovery });
  diagnostics.set(cause,captured);
  captureFailureObservation(cause,captured);
}

/** Raw error identities and cause ordering stay intact; summaries grant nothing. */
export function applicationCombinedFailure(operation: readonly unknown[], retirement: readonly unknown[], message: string, unclassified: readonly unknown[] = [], inheritScalarOrigins = false): unknown {
  const causes: unknown[] = [];
  for (const value of [...operation, ...retirement, ...unclassified]) if (!causes.some(existing => Object.is(existing, value))) causes.push(value);
  const operationOrigins: unknown[] = [], retirementOrigins: unknown[] = [], unclassifiedOrigins: unknown[] = [];
  const append = (values: readonly unknown[], destination: unknown[]) => {
    for (const value of values) if (!destination.some(existing => Object.is(existing, value))) destination.push(value);
  };
  for (const value of operation) {
    const captured = object(value) ? origins.get(value) : undefined;
    const known = captured && (captured.composite || inheritScalarOrigins) ? captured : undefined;
    append(known?.operation ?? [value], operationOrigins); append(known?.retirement ?? [], retirementOrigins);
    append(known?.unclassified ?? [], unclassifiedOrigins);
  }
  for (const value of retirement) {
    const captured = object(value) ? origins.get(value) : undefined;
    const known = captured && (captured.composite || inheritScalarOrigins) ? captured : undefined;
    append(known ? [...known.operation, ...known.retirement, ...known.unclassified] : [value], retirementOrigins);
  }
  append(unclassified, unclassifiedOrigins);
  const result = causes.length === 1 ? causes[0] : new AggregateError(causes, message, { cause: causes[0] });
  if (object(result)) {
    // Fresh composition ignores older scalar grouping; owned reaggregation
    // explicitly carries the immediately observed single-error provenance.
    origins.set(result, { operation: Object.freeze(operationOrigins), retirement: Object.freeze(retirementOrigins),
      unclassified: Object.freeze(unclassifiedOrigins), composite: causes.length !== 1 });
    refreshFailureSummary(result, operationOrigins, retirementOrigins, unclassifiedOrigins);
  }
  return result;
}

function refreshFailureSummary(result: object, operationOrigins: readonly unknown[], retirementOrigins: readonly unknown[], unclassifiedOrigins: readonly unknown[]): void {
  try {
    // The first operation failure is not always the informative one: when a wide parallel start is cancelled, plain
    // cancellation errors can precede (or, past the sixteenth, hide) the one source-registered failure. Prefer the first
    // non-retirement failure that carries a source-owned code, looking through every origin (bounded), then fall back to
    // the first non-retirement failure.
    const described = operationOrigins.slice(0, 256).map(describe);
    const primary = described.find(diagnostic => (diagnostic.code !== undefined || diagnostic.platform !== undefined) && diagnostic.phase !== 'retirement')
      ?? described.slice(0, 16).find(diagnostic => diagnostic.phase !== 'retirement') ?? null;
    if (primary) captureFailureObservation(result,primary);
    Object.defineProperties(result, {
    primaryFailure: { value: primary, enumerable: true, configurable: true },
    operationFailures: { value: Object.freeze(operationOrigins.slice(0, 16).map(describe)), enumerable: true, configurable: true },
    retirementFailures: { value: Object.freeze(retirementOrigins.slice(0, 16).map(describe)), enumerable: true, configurable: true },
    unclassifiedFailures: { value: Object.freeze(unclassifiedOrigins.slice(0, 16).map(describe)), enumerable: true, configurable: true },
    failureDiagnosticsTruncated: { value: operationOrigins.length > 16 || retirementOrigins.length > 16 || unclassifiedOrigins.length > 16, enumerable: true, configurable: true },
  }); } catch { /* Frozen/hostile exceptions retain their exact original identity. */ }
}

/** @internal Preserve source grouping at an immediately enclosing owned boundary. */
export function applicationReaggregateFailure(operation: readonly unknown[], retirement: readonly unknown[], message: string, unclassified: readonly unknown[] = []): unknown {
  return applicationCombinedFailure(operation, retirement, message, unclassified, true);
}
