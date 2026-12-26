import { captureLocalNativeHostRestartRequest, assertLocalNativeHostRestartReady, type ApiLocalNativeHostRestartRequest } from './local-native-controlled-host-restart.js';
import { withLocalDevQuerySelectionRequest } from './local-native-query-selection-request.js';
export type { ApiLocalNativeHostRestartRequest } from './local-native-controlled-host-restart.js';
import { registerLocalNativeQueryDevController } from './local-native-query-dev-controller.js';
import type { LocalRuntimeArtifactRefreshObservation } from '@archimancy/compiler/local-query-qualification';
import type { ApplicationLocalFixedCapacityHostPreflightObservation } from '@archimancy/deployment-alchemy/local-postgres';
import { createLocalNativeRecoveryAttempt, localNativeMemberRestartStartupTimeoutMs, localNativeMemberRetryDelayMs, type LocalNativeRecoveryAttemptObservation, type LocalNativeRecoveryHostPolicy, resolveLocalNativeRecoveryHostPolicy } from './local-native-recovery-attempt.js';

export type { LocalNativeRecoveryAttemptObservation, LocalNativeRecoveryHostPolicy } from './local-native-recovery-attempt.js';

import { applicationSourceWorkspaceRoot, inheritLocalRuntimeCompilerDiscoveryFailure, type ApplicationDiscoveryReuse, type CompilationObservation, type DiscoveredApplicationGraph, createCompilationObservation, type LocalRuntimeGenerationRetentionPolicy, snapshotLocalRuntimeGenerationRetentionPolicy, type LocalRuntimeCompilerProcessPolicy, type LocalRuntimeListenerHostPolicy, type LocalRuntimePreflightHostPolicy, observeCompilationPhase, resolveLocalRuntimeCompilerProcessPolicy, resolveLocalRuntimeListenerHostPolicy, resolveLocalRuntimeOutputReuse, resolveLocalRuntimePreflightHostPolicy, withLocalRuntimeHostCoreBudget } from '@archimancy/compiler';
import { applicationLocalHostRestartNotReady, applicationLocalRolledBackProcesses, type ApplicationProcessStartupHostPolicy, resolveApplicationProcessStartupHostPolicy } from '@archimancy/deployment-alchemy/local-postgres';
import type { ApplicationLocalAlchemyApplicationRuntime } from '@archimancy/deployment-alchemy/local-postgres';
import { applicationReaggregateFailure } from '@archimancy/deployment-alchemy/operation-failure';
import { createLocalApplicationRecoveryConfirmation, type LocalApplicationRecoveryConfirmation } from './local-application-recovery-confirmation.js';
import { beginLocalNativeAdmissionObservationSink, type LocalNativeAdmissionObservationSink, type LocalNativeAdmissionObservationSinkStatus } from './local-native-admission-observation-sink.js';
import { captureLocalNativeSourceRevision, captureLocalNativeSourceRevisionRequest, installLocalNativeSourceRevision,
  type ApiLocalNativeSourceInstallOptions, type ApiLocalNativeSourceRevisionRequest } from './local-native-source-revision.js';

export type { LocalRuntimeCompilerProcessPolicy, LocalRuntimeListenerHostPolicy, LocalRuntimePreflightHostPolicy, LocalRuntimeGenerationRetentionPolicy } from '@archimancy/compiler';
export type { ApiLocalNativeSourceInstallOptions, ApiLocalNativeSourceRevisionRequest } from './local-native-source-revision.js';

export type { ApplicationProcessStartupHostPolicy } from '@archimancy/deployment-alchemy/local-postgres';

import { mkdir } from 'node:fs/promises';
import { availableParallelism, loadavg } from 'node:os';
import type { Result } from '@archimancy/core';
import type { ApplicationImplementationRuntimeConnection } from '@archimancy/deployment-compiler';
import type { ApplicationLocalProcessManifest } from '@archimancy/deployment-contract';
import { checkLocalApplicationReadiness, isRecoverableLocalApplicationFailure, localApplicationRecoveryHost, type LocalApplicationRecoveryTrigger } from './local-application-recovery.js';
import { openLocalNativeAtomicOperationStore } from './local-native-atomic-operation-store.js';
import {
  type ApiLocalNativeProtectedCredentialSource, type ApiLocalNativeRetainedOutputHostPolicy, captureLocalNativeOutputReuseOwner, createApiLocalNativeOperationAuthority, resolveApiLocalNativeRetainedOutputBudgetBytes, resolveApiLocalNativeRetainedOutputHostPolicy, snapshotApiLocalNativeProtectedCredentialFile, snapshotApiLocalNativeProtectedCredentialSources, type ApiLocalNativeProtectedCredentialFile} from './local-native-compiler-issuer.js';

export type { ApiLocalNativeProtectedCredentialFile, ApiLocalNativeProtectedCredentialSource, ApiLocalNativeRetainedOutputHostPolicy } from './local-native-compiler-issuer.js';
export { captureApiLocalNativeProtectedCredentialFile, captureApiLocalNativeProtectedCredentialSource, DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY, MAX_API_LOCAL_NATIVE_RETAINED_OUTPUT_BUDGET_BYTES } from './local-native-compiler-issuer.js';

import { executeApiLocalNativeFreshCapability,
  type LocalNativeRunningApplication, runApiLocalApplicationFreshCapability } from './local-native-execution-dispatch.js';
import type { LocalNativeApplicationLifecycle, LocalNativeFreshAuthorityStep, LocalNativeOperationState } from './local-native-operation-authority.js';

/** Prepare a separately checked-out revision. The host completes any web build
 * in that workspace before it sends the request to its running controller. */
export function installApiLocalNativeSourceRevision(options: ApiLocalNativeSourceInstallOptions): Promise<ApiLocalNativeSourceRevisionRequest> {
  return installLocalNativeSourceRevision(options, applicationSourceWorkspaceRoot);
}

export interface ApiLocalNativeOperationOptions {
  readonly operationId: string;
  readonly application: string;
  readonly entrypoint: string;
  readonly compositionName: string;
  readonly profile: string;
  readonly stateRoot: string;
  readonly privateArtifactRoot: string;
  /** Host-selected per-compile logical output cap; default 700 MiB, bounded by captured host policy. */
  readonly retainedOutputBudgetBytes?: number;
  /** Explicit operator trust boundary; default 2 GiB. Never graph, HTTP or ambient input. */
  readonly retainedOutputBudgetHostPolicy?: ApiLocalNativeRetainedOutputHostPolicy;
  /** Privileged per-root scheduling/budget policy; captured before private writes. */
  readonly startupHostPolicy?: ApplicationProcessStartupHostPolicy;
  /** Privileged recovery execution ceiling; no retirement/claim-release grant. */
  readonly recoveryHostPolicy?: LocalNativeRecoveryHostPolicy;
  /** Privileged parser process limits; never HTTP, application or environment input. */
  readonly localRuntimePreflightHostPolicy?: LocalRuntimePreflightHostPolicy;
  /** Privileged compiler emission process limits; captured before private writes. */
  readonly localRuntimeCompilerHostPolicy?: LocalRuntimeCompilerProcessPolicy;
  /** API-host-owned negative native listener exclusions, at most256 TCP ports.
   * Never graph/HTTP/environment input, a workload map or listener ownership. */
  readonly localRuntimeListenerHostPolicy?: LocalRuntimeListenerHostPolicy;
  /** Finite operator-owned generation/pin/inventory limits, captured before writes.
   * Separate from retained debug output; never graph, HTTP or ambient input.
   * Undefined preserves existing opt-in DEV defaults. Capacity grants no
   * completed generation, warm baseline, current byte proof or launch right. */
  readonly localRuntimeGenerationRetentionHostPolicy?: LocalRuntimeGenerationRetentionPolicy;
  /** Optional host-only launch placement. The Local build memo does not depend on this policy. */
  readonly localRuntimeOutputReuse?: 'eligible-http' | 'eligible-http-and-query';
  /** Experimental Local development tier selected by the host.
   * Rebuilds artifacts affected by a source edit when the serving graph is unchanged.
   * Structural changes take the checked compilation path. */
  readonly localDevQueryRefresh?:'root-query-body';
  readonly releasedSnapshotRoot: string;
  readonly configurationEnvironment: Readonly<Record<string, string | undefined>>;
  /** Fresh compile preview with typed placeholders and no start authority. */
  readonly admissionOnly?: true;
  /** Optional compiler-owned preview discovery already used to resolve the application name. */
  readonly admissionDiscovery?: ApplicationDiscoveryReuse;
  /** Captured API-host sources for exact authored Secret refs; never an HTTP field. */
  readonly protectedCredentialSources?: readonly ApiLocalNativeProtectedCredentialSource[];
  /** Captured API-host env-format file for `secret.env(NAME)` provider credentials; never an HTTP field. */
  readonly protectedCredentialFile?: ApiLocalNativeProtectedCredentialFile;
  readonly environment: 'fresh' | 'retained';
  readonly genericSupervisorRecordPaths: readonly string[];
  readonly apiOwner: string;
}

export interface ApiLocalNativeOperationAdmission {
  readonly apiVersion: 'archimancy.developmentLocalOperationAdmission/v1alpha1';
  readonly operationId: string;
  readonly revision: number;
  readonly phase: 'blocked' | 'ready';
  readonly code?: string;
  readonly protectedCredentials?: readonly {
    readonly reference: ApiLocalNativeProtectedCredentialSource['reference'];
    readonly state: 'bound' | 'pending';
  }[];
  /** Numeric diagnostic only; not a persisted authority or compiler receipt. */
  readonly admissionObservation?: CompilationObservation & {
    /** Process-local past host probe only; not current mount/application readiness or authority. */
    readonly fixedCapacityHostProbe?: ApplicationLocalFixedCapacityHostPreflightObservation;
  };
  /** Process-local explicit update progress; serving state remains separate. */
  readonly updateObservation?: ApiLocalNativeUpdateObservation;
  /** Observed diagnostic status at result time; may still be active/unflushed. Background completion is not authority, readiness or a receipt. */
  readonly admissionObservationPersistence?: LocalNativeAdmissionObservationSinkStatus;
  readonly applicationState?: 'starting' | 'ready' | 'updating' | 'stopped';
  /** Passive active-claim observation, absent on stored/cold roots. No new probe or state commit. */
  readonly recoveryObservation?: ApiLocalNativeRecoveryObservation;
  /** Serving observation, separate from the last durable lifecycle revision. */
  readonly applicationReadiness?: 'unavailable';
  readonly endpoints?: readonly { readonly nodeId: string; readonly origin: string }[];
}

/** Numeric, process-local diagnostics; never a currentness or adoption proof. */
export interface ApiLocalNativeRecoveryObservation {
  readonly attempt?: LocalNativeRecoveryAttemptObservation;
  readonly state: 'active' | 'failed';
  /** `idle`: between passive samples, with no check or repair running. */
  readonly phase: 'idle' | 'currentness-before-check' | 'readiness-check' | 'readiness-confirmation' | 'currentness-after-check' | 'reconciling-commit' | 'reconcile' | 'ready-commit' | 'member-retry-wait';
  readonly elapsedMs: number;
  readonly reconciliationAttempt: number;
  /** Members whose recovery restart did not become ready. The rest of the application keeps serving; each is
   * restarted again after its back-off, and the application returns to Ready once they answer. */
  readonly degraded?: readonly ApiLocalNativeDegradedMember[];
  /** What the confirmed recovery repairs: one named host, or the complete root. */
  readonly scope?: Readonly<{ kind: 'host'; nodeId: string }> | Readonly<{ kind: 'application' }>;
  readonly confirmation?: LocalApplicationRecoveryConfirmation;
  readonly runtime?: ReturnType<LocalNativeRunningApplication['recoveryObservation']>;
  readonly trigger?: LocalApplicationRecoveryTrigger<ReturnType<LocalNativeRunningApplication['recoveryObservation']>> & { readonly elapsedMs: number };
  /** Present on a failed observation: why this controller ended the application. */
  readonly ending?: ApiLocalNativeLifetimeEnding;
}

/** One member a controller keeps retrying instead of ending the application. Numeric and code-shaped only. */
export interface ApiLocalNativeDegradedMember {
  /** A process whose restart did not become ready, or a provider still stopped or unready after the complete root
   * was re-applied (for example while its engine restarts); a provider is retried by re-applying the root. */
  readonly kind: 'process' | 'provider';
  readonly nodeId: string;
  /** Recovery restarts of this member that did not become ready. */
  readonly failedAttempts: number;
  readonly degradedElapsedMs: number;
  /** Until the next restart; 0 when it is due or running. */
  readonly nextAttemptInMs: number;
  /** The startup readiness budget of the last restart. */
  readonly lastStartupTimeoutMs?: number;
  readonly lastCode?: string;
}

/** The named reason a controller ended its application lifetime, with the
 * failure's own code when it has one. No message, path or payload text. */
export interface ApiLocalNativeLifetimeEnding {
  readonly reason: 'currentness-lost' | 'readiness-observation-failed' | 'recovery-failed'
    | 'update-failed' | 'host-restart-failed' | 'lifetime-failed';
  readonly code?: string;
}
const lifetimeEndingCodePattern = /^[A-Z][A-Z0-9_]{2,127}$/u;
/** The first code-shaped own `code` or message along the cause chain. */
function lifetimeEndingCode(cause: unknown): string | undefined {
  let value = cause;
  for (let depth = 0; depth < 4 && value instanceof Error; depth++) {
    try {
      const code: unknown = Object.getOwnPropertyDescriptor(value, 'code')?.value;
      if (typeof code === 'string' && lifetimeEndingCodePattern.test(code)) return code;
      if (lifetimeEndingCodePattern.test(value.message)) return value.message;
      value = value instanceof AggregateError && value.errors.length ? value.errors[0] : Object.getOwnPropertyDescriptor(value, 'cause')?.value;
    } catch { return undefined; }
  }
  return undefined;
}

/** Passive process-local join progress; never evidence that custody was released. */
export interface ApiLocalNativeCloseObservation {
  readonly state: 'closing' | 'closed' | 'failed';
  readonly stage: 'pending-operations' | 'owner-observations' | 'compiler-retirement' | 'store-close' | 'complete';
  readonly elapsedMs: number;
  readonly stageElapsedMs: number;
  readonly pendingOperations: number;
  readonly pendingOwnerObservations: number;
}

export interface ApiLocalNativeCloseResult {
  readonly outcome: 'closed' | 'close-incomplete';
  readonly observation: ApiLocalNativeCloseObservation;
}

export interface ApiLocalNativeRuntimeCapability {
  readonly bindingId: string;
  value(): string;
}

type ApiLocalNativeRuntimeEnvironmentEntry = Awaited<ReturnType<
  ReturnType<typeof createApiLocalNativeOperationAuthority>['retainedRuntimeCapabilities']
>>[number];

function applicationLocalPostgresRuntimeCapabilityBindingId(implementationId: string): string {
  if (typeof implementationId !== 'string' || !implementationId.trim() || /[\r\n\0]/u.test(implementationId)) {
    throw new Error('LOCAL_RUNTIME_CAPABILITY_IMPLEMENTATION_INVALID');
  }
  return `runtime-capability:${implementationId}:postgres`;
}

/** @internal Collapse compiler consumer slots onto their one verified implementation capability. */
export function projectApiLocalNativeRuntimeCapabilities(
  environment: readonly ApiLocalNativeRuntimeEnvironmentEntry[],
): readonly ApiLocalNativeRuntimeCapability[] {
  const capabilities = new Map<string, ApiLocalNativeRuntimeCapability>();
  const sources = new Map<string, ApiLocalNativeRuntimeEnvironmentEntry['binding']>();
  for (const entry of environment) {
    const bindingId = applicationLocalPostgresRuntimeCapabilityBindingId(entry.implementationId);
    const value = entry.binding.environmentValue;
    const existing = sources.get(bindingId);
    if (typeof value !== 'function' || (existing && existing !== entry.binding)) {
      throw new Error('LOCAL_NATIVE_RUNTIME_CAPABILITY_SET_INVALID');
    }
    if (existing) continue;
    const capability: ApiLocalNativeRuntimeCapability = {
      bindingId,
      value: () => value.call(entry.binding),
    };
    Object.defineProperty(capability, 'value', {
      enumerable: false,
      configurable: false,
      writable: false,
      value: capability.value,
    });
    sources.set(bindingId, entry.binding);
    capabilities.set(bindingId, Object.freeze(capability));
  }
  return Object.freeze([...capabilities.values()]);
}

/** Process-local explicit source-update progress. Neither serving status nor
 * authority; completion does not replace an authored response readback. */
export interface ApiLocalNativeUpdateObservation {
  readonly state: CompilationObservation['state'];
  readonly phase: 'preparation' | 'apply' | 'ready-commit';
  /** Selected compiler route. It can be present before compilation or apply completes. */
  readonly refreshSelection?:
    | Readonly<{ kind: 'full'; reason: 'query-dev-disabled' | 'prepared-source' }>
    | Readonly<{ kind: 'query-body'; selection: 'explicit' }>
    | LocalRuntimeArtifactRefreshObservation;
  readonly elapsedMs: number;
  readonly phaseElapsedMs: number;
  /** Inclusive measurements; nested preparation phases may overlap. */
  readonly compilation: CompilationObservation;
  readonly persistence?: LocalNativeAdmissionObservationSinkStatus;
}

type ReadInitialProcesses = NonNullable<ApplicationLocalAlchemyApplicationRuntime['initialProcessObservation']>;

/** Source-owned initial-start frontier only. No error contents, workload
 * identity, probe, currentness, readiness or process-retirement proof. Durations
 * are inclusive observations and may include the owning failed call's join. */
export interface ApiLocalNativeStartupObservation {
  readonly state: 'running' | 'complete' | 'failed';
  readonly phase: 'authority-admission' | 'application-start' | 'ready-commit' | 'ready-return';
  /** Present for a fresh authority step that actually began. No path, host or error values. */
  readonly freshAuthority?: Readonly<{ step: LocalNativeFreshAuthorityStep; elapsedMs: number }>;
  /** Initial apply counts. Ready processes are a subset of spawned attempts
   * and the counts describe observed transitions rather than current liveness. */
  readonly initialProcesses?: NonNullable<ReturnType<ReadInitialProcesses>>;
  readonly elapsedMs: number;
  readonly phaseElapsedMs: number;
}

/**
 * Opens the private API-side authority used by local development. Requests can
 * ask only to admit the one configured operation; source coordinates, compiler
 * selection, store identity, and migration environment remain host-owned.
 */
export async function openApiLocalNativeOperationController(
  options: ApiLocalNativeOperationOptions,
): Promise<{
  /** Terminal active-lifetime failure; normal stop does not resolve this. */
  readonly failed: Promise<unknown>;
  admit(): Promise<ApiLocalNativeOperationAdmission>;
  /** Supply captured sources before start. Existing compile output can be reused. */
  bindProtectedCredentialSources(sources: readonly ApiLocalNativeProtectedCredentialSource[]): void;
  /** Last admitted declaration/source status, without reading the sources. */
  protectedCredentialStatus(): NonNullable<ApiLocalNativeOperationAdmission['protectedCredentials']>;
  /** Passive last/current observation; no discovery, probe, state read or write. */
  admissionObservation(): ApiLocalNativeOperationAdmission['admissionObservation'];
  /** Passive explicit-update progress, separate from the currently serving row.
   * Last completed/failed observation remains readable after close. */
  updateObservation(): ApiLocalNativeUpdateObservation | undefined;
  /** Passive initial-start frontier; a failed/complete snapshot survives close.
   * It never reads the Error, probes a provider or changes lifecycle authority. */
  startupObservation(): ApiLocalNativeStartupObservation | undefined;
  /** Process-local snapshot, retained after failed recovery/close; never authority. */
  recoveryObservation(): ApiLocalNativeRecoveryObservation | undefined;
  /** The live application processes with their kind, layout group, member units and workload (also in the run's
   * state directory as `process-manifest.json`); undefined unless the application is running. No pid or path reaches
   * a caller beyond the run's own processes. */
  processManifest(): ApplicationLocalProcessManifest | undefined;
  /** Private in-process activation; never an HTTP action or caller-supplied executor. */
  executeFresh(): Promise<ApiLocalNativeOperationAdmission>;
  /** Keep the one complete application root alive under the API's claim. */
  startApplication(): Promise<ApiLocalNativeOperationAdmission>;
  /** Host-only source update. A new installation can be prepared separately before this call. */
  updateApplication(source?: ApiLocalNativeSourceRevisionRequest): Promise<ApiLocalNativeOperationAdmission>;
  /** Privileged same-owner controlled host restart; requests carry no PID or credentials. */
  restartApplicationHost(request: ApiLocalNativeHostRestartRequest): Promise<ApiLocalNativeOperationAdmission>;
  stopApplication(): Promise<ApiLocalNativeOperationAdmission | undefined>;
  status(): Promise<ApiLocalNativeOperationAdmission | undefined>;
  /** Owner-only preservation readback from this live original application.
   * No HTTP action, source coordinates, lease input or cleanup authority. */
  artifactKeepSet(): Promise<import('@archimancy/deployment-alchemy').ApplicationAlchemyOperationalArtifactKeepSet>;
  /** The admitted discovery handed to this controller's runner (for example
   * its facade read): unchanged source reuses the admitted reply after a byte
   * reproof, changed source is discovered afresh. Grants no authority. */
  admittedDiscovery(): Promise<Result<DiscoveredApplicationGraph>>;
  /** Selected active workflow bindings only; avoids compiler rediscovery. */
  workflowObservationBindings(): Promise<readonly { readonly bindingId: string; readonly implementationId: string }[]>;
  /** Owner-only read from the current selected Local engine; no HTTP exposure. */
  observeWorkflowRun(bindingId: string, workflowRunId: string): Promise<import('@archimancy/deployment-alchemy/local-postgres').LocalHatchetWorkflowRunObservation>;
  runtimeConnections(): Promise<readonly ApplicationImplementationRuntimeConnection[]>;
  retainedRuntimeCapabilities(): Promise<readonly ApiLocalNativeRuntimeCapability[]>;
  /** Await active admission/execution and claim retirement before closing storage. */
  close(): Promise<void>;
  /** Bound the caller's wait; an incomplete result retains the same owning join and custody. */
  closeWithin(timeoutMs: number): Promise<ApiLocalNativeCloseResult>;
  /** No authority lookup, probe or write; undefined before the first close request. */
  closeObservation(): ApiLocalNativeCloseObservation | undefined;
}> {
  // Capture host-owned coordinates before any await. Live configuration values
  // remain referenced so compiler reissuance can detect rotation/source drift;
  // the caller cannot retarget the store, operation or freshness policy.
  const{localRuntimeOutputReuse:outputReuseOption,localDevQueryRefresh:devQueryOption,protectedCredentialFile:credentialFileOption,...hostOptions}=options;
  const admissionOnly = options.admissionOnly === true;
  if (options.admissionOnly !== undefined && (!admissionOnly || options.environment !== 'fresh'
    || outputReuseOption !== undefined || devQueryOption !== undefined)
    || options.admissionDiscovery && !admissionOnly) throw new Error('LOCAL_ADMISSION_PREVIEW_OPTIONS_INVALID');
  const previewCannotStart = () => new Error('LOCAL_ADMISSION_PREVIEW_START_UNSUPPORTED');
  if(devQueryOption!==undefined&&(devQueryOption!=='root-query-body'||outputReuseOption!==undefined&&outputReuseOption!=='eligible-http-and-query'))throw new Error('LOCAL_NATIVE_DEV_QUERY_POLICY_INVALID');
  const localRuntimeOutputReuse=resolveLocalRuntimeOutputReuse(devQueryOption?'eligible-http-and-query':outputReuseOption);
  // Private qualification errors must refuse before mkdir/store opening too.
  const localRuntimeGenerationRetentionHostPolicy = options.localRuntimeGenerationRetentionHostPolicy === undefined ? undefined
    : snapshotLocalRuntimeGenerationRetentionPolicy(options.localRuntimeGenerationRetentionHostPolicy);
  captureLocalNativeOutputReuseOwner(localRuntimeOutputReuse,devQueryOption,localRuntimeGenerationRetentionHostPolicy);
  const localRuntimeCompilerHostPolicy = resolveLocalRuntimeCompilerProcessPolicy(options.localRuntimeCompilerHostPolicy);
  const localRuntimeListenerHostPolicy = resolveLocalRuntimeListenerHostPolicy(options.localRuntimeListenerHostPolicy);
  // No budget passed: the host setting, else available cores minus two.
  const localRuntimePreflightHostPolicy = withLocalRuntimeHostCoreBudget(resolveLocalRuntimePreflightHostPolicy(options.localRuntimePreflightHostPolicy));
  const startupHostPolicy = resolveApplicationProcessStartupHostPolicy(options.startupHostPolicy);
  const recoveryHostPolicy = resolveLocalNativeRecoveryHostPolicy(options.recoveryHostPolicy);
  const retainedOutputBudgetHostPolicy = resolveApiLocalNativeRetainedOutputHostPolicy(options.retainedOutputBudgetHostPolicy);
  const protectedCredentialFile = snapshotApiLocalNativeProtectedCredentialFile(credentialFileOption);
  const configured = Object.freeze({ ...hostOptions,...(localRuntimeGenerationRetentionHostPolicy ? { localRuntimeGenerationRetentionHostPolicy } : {}),...(devQueryOption?{localDevQueryRefresh:devQueryOption}:{}), ...(localRuntimeOutputReuse ? { localRuntimeOutputReuse } : {}), startupHostPolicy, recoveryHostPolicy, retainedOutputBudgetHostPolicy, localRuntimePreflightHostPolicy, localRuntimeCompilerHostPolicy, localRuntimeListenerHostPolicy,
    retainedOutputBudgetBytes: resolveApiLocalNativeRetainedOutputBudgetBytes(options.retainedOutputBudgetBytes, retainedOutputBudgetHostPolicy),
    protectedCredentialSources: snapshotApiLocalNativeProtectedCredentialSources(options.protectedCredentialSources),
    ...(protectedCredentialFile ? { protectedCredentialFile } : {}),
    genericSupervisorRecordPaths: Object.freeze([...options.genericSupervisorRecordPaths]),
  });
  const { operationId, stateRoot } = configured;
  const fresh = configured.environment === 'fresh';
  await mkdir(configured.privateArtifactRoot, { recursive: true, mode: 0o700 });
  const store = await openLocalNativeAtomicOperationStore(stateRoot, {
    application: configured.application,
    operationId,
    apiOwner: configured.apiOwner,
  });
  let authority: ReturnType<typeof createApiLocalNativeOperationAuthority>;
  try {
    authority = createApiLocalNativeOperationAuthority(store, configured);
  } catch (error) {
    store.close();
    throw error;
  }
  let phase: 'open' | 'closing' | 'closed' = 'open';
  let closing: Promise<void> | undefined;
  const pending = new Set<Promise<unknown>>();
  const ownerObservations = new Set<Promise<unknown>>();
  const pendingObservationSinkCloses = new Set<Promise<void>>();
  const closeObservationSink = (sink: LocalNativeAdmissionObservationSink | undefined) => {
    if (!sink) return;
    try {
      const closed = Promise.resolve(sink.close()).then(() => {}, () => {});
      pendingObservationSinkCloses.add(closed);
      void closed.finally(() => { pendingObservationSinkCloses.delete(closed); });
    } catch { /* Diagnostic only. */ }
  };
  let closeProgress: { state: ApiLocalNativeCloseObservation['state']; stage: ApiLocalNativeCloseObservation['stage'];
    began: number; stageBegan: number; finished?: number } | undefined;
  const observeClose = (stage: ApiLocalNativeCloseObservation['stage']) => {
    const now = performance.now();
    closeProgress ??= { state: 'closing', stage, began: now, stageBegan: now };
    closeProgress.stage = stage; closeProgress.stageBegan = now;
  };
  const snapshotClose = (): ApiLocalNativeCloseObservation | undefined => {
    if (!closeProgress) return undefined;
    const now = closeProgress.finished ?? performance.now();
    return Object.freeze({ state: closeProgress.state, stage: closeProgress.stage,
      elapsedMs: Math.max(0, Math.floor(now - closeProgress.began)),
      stageElapsedMs: Math.max(0, Math.floor(now - closeProgress.stageBegan)),
      pendingOperations: pending.size, pendingOwnerObservations: ownerObservations.size });
  };
  let lifetime: Promise<LocalNativeOperationState> | undefined;
  let cleanApplicationRetirement = true;
  let running: { readonly application: LocalNativeRunningApplication; readonly lifecycle: LocalNativeApplicationLifecycle } | undefined;
  let recoveryObservation: { phase: NonNullable<ApiLocalNativeOperationAdmission['recoveryObservation']>['phase']; began: number } | undefined;
  let reconciliationAttempt = 0;
  let recoveryScope: ApiLocalNativeRecoveryObservation['scope'];
  let activeRecoveryAttempt: ReturnType<typeof createLocalNativeRecoveryAttempt> | undefined;
  let cancelledRecoveryAttempt: LocalNativeRecoveryAttemptObservation | undefined;
  const recoveryConfirmation = createLocalApplicationRecoveryConfirmation();
  let recoveryTrigger: { value: LocalApplicationRecoveryTrigger<ReturnType<LocalNativeRunningApplication['recoveryObservation']>>; began: number } | undefined;
  let failedRecoveryObservation: ApiLocalNativeRecoveryObservation | undefined;
  // Members whose recovery restart did not become ready, kept per lifetime. Never durable authority.
  const degradedMembers = new Map<string, { kind: 'process' | 'provider'; since: number; failedAttempts: number; nextAttemptAt: number; lastStartupTimeoutMs?: number; lastCode?: string }>();
  const degradedSnapshot = (): readonly ApiLocalNativeDegradedMember[] | undefined => {
    if (!degradedMembers.size) return undefined;
    const now = performance.now();
    return Object.freeze([...degradedMembers].sort(([left], [right]) => left < right ? -1 : Number(left > right)).map(([nodeId, member]) => Object.freeze({
      kind: member.kind, nodeId, failedAttempts: member.failedAttempts, degradedElapsedMs: Math.max(0, Math.floor(now - member.since)),
      nextAttemptInMs: Math.max(0, Math.ceil(member.nextAttemptAt - now)),
      ...(member.lastStartupTimeoutMs === undefined ? {} : { lastStartupTimeoutMs: member.lastStartupTimeoutMs }),
      ...(member.lastCode ? { lastCode: member.lastCode } : {}) })));
  };
  // A host restart's startup budget: the host's startup ceiling scaled by run-queue pressure and the attempt.
  const memberRestartBudget = (nodeId: string): number => {
    let load1 = 0, cores = 1;
    try { load1 = loadavg()[0] ?? 0; cores = availableParallelism(); } catch { /* unmeasured: the unscaled ceiling */ }
    return localNativeMemberRestartStartupTimeoutMs({ maximumStartupTimeoutMs: configured.startupHostPolicy.maximumStartupTimeoutMs,
      attempt: (degradedMembers.get(nodeId)?.failedAttempts ?? 0) + 1, load1, cores });
  };
  // A recovery restart whose replacement did not become ready names its members; any other failure, or one after a
  // stop, still ends the lifetime. Returns whether the failure was absorbed.
  const degradeMembers = (cause: unknown, budget: number | undefined): boolean => {
    const members = applicationLocalHostRestartNotReady(cause);
    if (!members?.length || stopRequested || phase !== 'open') return false;
    const now = performance.now(), code = lifetimeEndingCode(cause);
    for (const nodeId of members) {
      const previous = degradedMembers.get(nodeId), failedAttempts = (previous?.failedAttempts ?? 0) + 1;
      degradedMembers.set(nodeId, { kind: 'process', since: previous?.since ?? now, failedAttempts,
        nextAttemptAt: now + localNativeMemberRetryDelayMs(configured.recoveryHostPolicy, failedAttempts),
        ...(budget === undefined ? {} : { lastStartupTimeoutMs: budget }), ...(code ? { lastCode: code } : {}) });
    }
    return true;
  };
  // A complete-root recovery that found a provider stopped or not ready again (a recovery-class code, the same
  // container and stores) leaves the application recovering and is retried after a back-off. A custody change, an
  // unknown failure or one after a stop still ends the lifetime.
  const retryProviderRecovery = (cause: unknown, trigger: LocalApplicationRecoveryTrigger<Readonly<object> | undefined>): boolean => {
    if (!isRecoverableLocalApplicationFailure(cause) || stopRequested || phase !== 'open') return false;
    let subject: unknown;
    try { const backend = Object.getOwnPropertyDescriptor(trigger.runtime ?? {}, 'backend')?.value;
      subject = backend && typeof backend === 'object' ? Object.getOwnPropertyDescriptor(backend, 'nodeId')?.value : undefined; } catch { /* unnamed */ }
    const nodeId = typeof subject === 'string' && subject.length > 0 && subject.length <= 256 ? subject : 'application';
    const now = performance.now(), code = lifetimeEndingCode(cause), previous = degradedMembers.get(nodeId);
    const failedAttempts = (previous?.failedAttempts ?? 0) + 1;
    degradedMembers.set(nodeId, { kind: 'provider', since: previous?.since ?? now, failedAttempts,
      nextAttemptAt: now + localNativeMemberRetryDelayMs(configured.recoveryHostPolicy, failedAttempts), ...(code ? { lastCode: code } : {}) });
    return true;
  };
  const providerRetry = () => [...degradedMembers.values()].filter(member => member.kind === 'provider');
  const snapshotRecovery = (state: ApiLocalNativeRecoveryObservation['state'], ending?: ApiLocalNativeLifetimeEnding): ApiLocalNativeRecoveryObservation | undefined => {
    if (!recoveryObservation && !ending) return undefined;
    const observed = recoveryObservation ?? { phase: 'idle' as const, began: performance.now() };
    let runtime: ReturnType<LocalNativeRunningApplication['recoveryObservation']>;
    try { runtime = running?.application.recoveryObservation(); } catch { /* Optional diagnostics cannot replace the owning error. */ }
    const confirmation = recoveryConfirmation.snapshot();
    const attempt = activeRecoveryAttempt?.observation() ?? cancelledRecoveryAttempt;
    return Object.freeze({ state, phase: observed.phase,
      elapsedMs: Math.max(0, Math.floor(performance.now() - observed.began)), reconciliationAttempt,
      ...(recoveryScope ? { scope: recoveryScope } : {}),
      ...(degradedMembers.size ? { degraded: degradedSnapshot() ?? [] } : {}),
      ...(confirmation ? { confirmation } : {}),
      ...(attempt ? { attempt } : {}),
      ...(runtime === undefined ? {} : { runtime }),
      ...(recoveryTrigger ? { trigger: Object.freeze({ ...recoveryTrigger.value,
        elapsedMs: Math.max(0, Math.floor(performance.now() - recoveryTrigger.began)) }) } : {}),
      ...(ending ? { ending } : {}) });
  };
  // Set by an owning path that fails the lifetime from outside the monitor.
  let lifetimeEndingReason: ApiLocalNativeLifetimeEnding['reason'] | undefined;
  const endingFor = (cause: unknown): ApiLocalNativeLifetimeEnding => {
    const phase = recoveryObservation?.phase;
    const reason: ApiLocalNativeLifetimeEnding['reason'] = lifetimeEndingReason ?? (
      phase === 'currentness-before-check' || phase === 'currentness-after-check' ? 'currentness-lost'
      : phase === 'readiness-check' ? 'readiness-observation-failed'
      : phase === 'reconciling-commit' || phase === 'reconcile' || phase === 'ready-commit' ? 'recovery-failed' : 'lifetime-failed');
    const code = lifetimeEndingCode(cause);
    return Object.freeze({ reason, ...(code ? { code } : {}) });
  };
  const observeRecovery = (phase: NonNullable<ApiLocalNativeOperationAdmission['recoveryObservation']>['phase']) => {
    recoveryObservation = { phase, began: performance.now() };
  };
  const admissionSnapshot = (value: CompilationObservation): NonNullable<ApiLocalNativeOperationAdmission['admissionObservation']> => {
    try {
      const probe = authority.fixedCapacityHostProbeObservation?.();
      const state: unknown = probe && Object.getOwnPropertyDescriptor(probe, 'state')?.value;
      const elapsedMs: unknown = probe && Object.getOwnPropertyDescriptor(probe, 'elapsedMs')?.value;
      if ((state === 'running' || state === 'ready' || state === 'failed') && typeof elapsedMs === 'number'
        && Number.isSafeInteger(elapsedMs) && elapsedMs >= 0) return Object.freeze({ ...value,
          fixedCapacityHostProbe: Object.freeze({ state, elapsedMs }) });
    } catch { /* Diagnostic only; no getter, message or path reaches the projection. */ }
    return value;
  };
  const projectLive = (state: LocalNativeOperationState): ApiLocalNativeOperationAdmission => {
    const credentialStatus = authority.protectedCredentialStatus();
    const projection = project(state);
    const projected = credentialStatus.length ? Object.freeze({ ...projection, protectedCredentials: credentialStatus }) : projection;
    if (state.applicationExecution?.state !== 'ready' || recoveryConfirmation.snapshot() === undefined) return projected;
    const { endpoints: _endpoints, ...withoutEndpoints } = projected;
    const observation = snapshotRecovery('active');
    const refusal = recoveryConfirmation.snapshot()?.state === 'exhausted'
      ? { code: 'LOCAL_APPLICATION_READINESS_OBSERVATION_CEILING_EXCEEDED' }
      : { code: 'LOCAL_APPLICATION_NOT_READY' };
    return Object.freeze({ ...withoutEndpoints, phase: 'blocked', applicationReadiness: 'unavailable', ...refusal,
      ...(observation ? { recoveryObservation: observation } : {}) });
  };
  let stopRequested = false;
  let requestStop: (() => void) | undefined;
  let failLifetime: ((cause: unknown) => void) | undefined;
  let updates: Promise<void> = Promise.resolve();
  let lastUpdateReadyAt = 0;
  let pendingUpdates = 0;
  let reportFailure: (cause: unknown) => void = () => {};
  const failed = new Promise<unknown>(resolve => { reportFailure = resolve; });
  const run = <T>(action: () => Promise<T>, allowRetirement = false): Promise<T> => {
    if (phase !== 'open') return Promise.reject(new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED'));
    // Register before admission/source discovery suspends. Closing cannot miss
    // an accepted step, and must keep its store/claim available for retirement.
    const operation = Promise.resolve().then(action).then(value => {
      if (phase !== 'open' && !allowRetirement) throw new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
      return value;
    });
    pending.add(operation);
    void operation.then(() => pending.delete(operation), () => pending.delete(operation));
    return operation;
  };
  const ownerRead = <T>(action: () => Promise<T>): Promise<T> => {
    if (phase !== 'open') return Promise.reject(new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED'));
    const observation = Promise.resolve().then(action);
    ownerObservations.add(observation);
    void observation.then(() => ownerObservations.delete(observation), () => ownerObservations.delete(observation));
    return observation;
  };
  let lastStartup: { state: ApiLocalNativeStartupObservation['state']; phase: ApiLocalNativeStartupObservation['phase'];
    began: number; phaseBegan: number; finished?: number;
    readInitialProcesses?: ReadInitialProcesses;
    initialProcesses?: NonNullable<ReturnType<ReadInitialProcesses>>;
    freshAuthority?: { step: LocalNativeFreshAuthorityStep; began: number } } | undefined;
  const readInitialProcesses = (startup: NonNullable<typeof lastStartup>) => {
    try { return startup.readInitialProcesses?.() ?? startup.initialProcesses; }
    catch { return startup.initialProcesses; }
  };
  const startupObservation = (): ApiLocalNativeStartupObservation | undefined => {
    if (!lastStartup) return undefined;
    const now = lastStartup.finished ?? performance.now();
    const authorityStep = lastStartup.phase === 'authority-admission' ? lastStartup.freshAuthority : undefined;
    const initialProcesses = readInitialProcesses(lastStartup);
    return Object.freeze({ state: lastStartup.state, phase: lastStartup.phase,
      ...(authorityStep ? { freshAuthority: Object.freeze({ step: authorityStep.step,
        elapsedMs: Math.max(0, Math.floor(now - authorityStep.began)) }) } : {}),
      ...(initialProcesses ? { initialProcesses } : {}),
      elapsedMs: Math.max(0, Math.floor(now - lastStartup.began)),
      phaseElapsedMs: Math.max(0, Math.floor(now - lastStartup.phaseBegan)) });
  };
  const startLifetime = (): Promise<ApiLocalNativeOperationAdmission> => {
      if (phase !== 'open' || stopRequested) return Promise.reject(new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED'));
      if (lifetime) return run(async () => {
        const state = await authority.liveApplicationStatus(operationId);
        if (state?.applicationExecution?.state !== 'ready') throw new Error('LOCAL_APPLICATION_NOT_READY');
        return projectLive(state);
      });
      const began = performance.now();
      const startup: NonNullable<typeof lastStartup> = { state: 'running', phase: 'authority-admission', began, phaseBegan: began };
      lastStartup = startup;
      const observeStartup = (value: ApiLocalNativeStartupObservation['phase']) => {
        if (startup.state === 'running') { startup.phase = value; startup.phaseBegan = performance.now(); }
      };
      const finishStartup = (state: 'complete' | 'failed') => {
        if (startup.state === 'running') { startup.state = state; startup.finished = performance.now(); }
      };
      let accept: (state: ApiLocalNativeOperationAdmission) => void = () => {};
      let reject: (cause: unknown) => void = () => {};
      const ready = new Promise<ApiLocalNativeOperationAdmission>((resolve, fail) => { accept = resolve; reject = fail; });
      let stop: () => void = () => {};
      const stopped = new Promise<void>((resolve, fail) => { stop = resolve; failLifetime = fail; });
      requestStop = () => {
        stopRequested = true;
        // Do not enqueue cancellation behind the very apply close must join.
        activeRecoveryAttempt?.cancelForClose();
        void updates.then(stop, cause => failLifetime?.(cause));
      };
      // Register the entire lifetime before source discovery/claim admission.
      // Returning readiness does not retire the provider scope or its epoch.
      cleanApplicationRetirement = false;
      const activeLifetime = Promise.resolve().then(async () => {
        if (phase !== 'open') throw new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
        return authority.runApplication(operationId, fresh, (capability, lifecycle) => {
          observeStartup('application-start');
          return runApiLocalApplicationFreshCapability(capability, { stateRoot, startupHostPolicy: configured.startupHostPolicy,
            observeInitialProcesses(read) {
              if (read) startup.readInitialProcesses = read;
              else {
                const snapshot = readInitialProcesses(startup);
                if (snapshot) startup.initialProcesses = snapshot;
                delete startup.readInitialProcesses;
              }
            },
          }, async application => {
            running = { application, lifecycle };
            try {
              if(!stopRequested){
                observeStartup('ready-commit');
                const ready=await lifecycle.ready(application.processes);
                if(stopRequested||phase!=='open')throw new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
                observeStartup('ready-return');
                const projected = projectLive(ready); finishStartup('complete'); accept(projected);
              }
              else { finishStartup('failed'); reject(new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED')); }
              while (!stopRequested) {
                let timer: NodeJS.Timeout | undefined;
                try {
                  await Promise.race([stopped, new Promise<void>(resolve => { timer = setTimeout(resolve, 1_000); })]);
                } finally { if (timer) clearTimeout(timer); }
                if (stopRequested) break;
                // Observe the same serialized generation as source updates.
                // Sampling an intentionally retiring old child mid-update
                // must not queue a spurious recovery after new Ready returns.
                const observation = updates.then(async () => {
                  if (stopRequested || pendingUpdates > 0 || performance.now() - lastUpdateReadyAt < 1_000) return;
                  observeRecovery('currentness-before-check');
                  await lifecycle.assertCurrent();
                  observeRecovery('readiness-check');
                  const readiness = await checkLocalApplicationReadiness(application);
                  if (!readiness.healthy) {
                    const confirmation = recoveryConfirmation.observe(readiness.trigger);
                    if (!recoveryTrigger || confirmation.failureCount === 1) recoveryTrigger = { value: readiness.trigger, began: performance.now() };
                  } else recoveryConfirmation.reset();
                  observeRecovery('currentness-after-check');
                  await lifecycle.assertCurrent();
                  // Past the ceiling, unavailable observation (late probes under
                  // host contention, a missing frontier) still grants no repair,
                  // and it does not end the lifetime either: the application
                  // stays blocked (not Ready, no endpoints) while every process
                  // keeps serving, and the next healthy sample returns it to
                  // Ready. Only proven failures reconcile; close stays explicit.
                  const confirmed = !readiness.healthy && recoveryConfirmation.snapshot()?.state === 'confirmed';
                  // While a provider is retried, every repair re-applies the complete root: an earlier attempt may have
                  // relaunched processes whose new instances only that apply reports.
                  const providers = providerRetry();
                  const confirmedHost = confirmed && !providers.length ? localApplicationRecoveryHost(readiness.trigger, application.processes) : undefined;
                  const waiting = confirmed ? confirmedHost !== undefined ? degradedMembers.get(confirmedHost)
                    : providers.length ? { nextAttemptAt: Math.min(...providers.map(member => member.nextAttemptAt)) } : undefined : undefined;
                  if (waiting && performance.now() < waiting.nextAttemptAt) {
                    // A degraded member waits out its back-off; the rest of the application keeps serving.
                    observeRecovery('member-retry-wait');
                    return;
                  }
                  if (readiness.healthy && degradedMembers.size && !stopRequested) {
                    // A degraded replacement that kept running has answered ready since: the application is whole.
                    observeRecovery('ready-commit');
                    await lifecycle.ready(application.processes);
                    degradedMembers.clear();
                  }
                  if (!readiness.healthy && recoveryConfirmation.snapshot()?.state === 'confirmed' && !stopRequested) {
                    reconciliationAttempt += 1;
                    // One failing process is recovered alone; only a provider
                    // outage re-applies the complete root and its dependents.
                    const host = confirmedHost;
                    recoveryScope = host === undefined ? Object.freeze({ kind: 'application' as const }) : Object.freeze({ kind: 'host' as const, nodeId: host });
                    const startupTimeoutMs = host === undefined ? undefined : memberRestartBudget(host);
                    const attempt = createLocalNativeRecoveryAttempt({ policy: configured.recoveryHostPolicy,
                      assertCurrent: () => lifecycle.assertCurrent(), ...(lifecycle.authorityLost ? { authorityLost: lifecycle.authorityLost } : {}),
                      ...(startupTimeoutMs === undefined ? {} : { startupTimeoutMs }) });
                    activeRecoveryAttempt = attempt; cancelledRecoveryAttempt = undefined;
                    let processes: Awaited<ReturnType<typeof application.reconcile>> | undefined;
                    try {
                      await attempt.assertCurrent();
                      observeRecovery('reconciling-commit');
                      await lifecycle.reconciling();
                      await attempt.assertCurrent();
                      observeRecovery('reconcile');
                      try { processes = host === undefined ? await application.reconcile(attempt) : await application.restartHost(host, attempt); }
                      catch (cause) {
                        // The replacement did not become ready while every other process kept serving: degrade that
                        // member and retry it after a back-off. The record stays recovering (not Ready, reopenable on stop).
                        if (attempt.signal.aborted) throw cause;
                        if (host === undefined ? !retryProviderRecovery(cause, readiness.trigger) : !degradeMembers(cause, startupTimeoutMs)) throw cause;
                        await lifecycle.assertCurrent();
                        // A replacement that started but did not answer is still this lifetime's process.
                        if (host !== undefined) await lifecycle.recovering?.(application.processes);
                      }
                      if (processes) {
                        await attempt.assertCurrent();
                        observeRecovery('ready-commit');
                        await lifecycle.ready(processes);
                        // The durable CAS may already have committed. This is a
                        // serving-result fence, not an atomic rollback of Ready.
                        // Cancellation leaves the failed frontier quarantined.
                        await attempt.assertCurrent();
                        if (host === undefined) degradedMembers.clear(); else degradedMembers.delete(host);
                        recoveryConfirmation.reset();
                      }
                    } finally {
                      if (attempt.signal.aborted) cancelledRecoveryAttempt = attempt.observation();
                      // Awaited reconcile/CAS has joined here. A deadline timer
                      // never manufactures this owning completion fact.
                      attempt.joined(); activeRecoveryAttempt = undefined;
                    }
                    if (!processes) { recoveryConfirmation.reset(); observeRecovery('member-retry-wait'); return; }
                  }
                  const confirmationState = recoveryConfirmation.snapshot()?.state;
                  if (confirmationState === 'pending' || confirmationState === 'exhausted') observeRecovery('readiness-confirmation');
                  else if (degradedMembers.size) observeRecovery('member-retry-wait');
                  else { recoveryObservation = undefined; recoveryTrigger = undefined; recoveryScope = undefined; failedRecoveryObservation = undefined; }
                });
                updates = observation.then(() => {}, () => {});
                await observation;
              }
              await stopped;
            } catch (cause) {
              // Freeze before provider finalizers retire the live frontier. The
              // same error still escapes and stored status remains fail-closed.
              // A started application records why it ended; a failed start
              // keeps its own startup observation and rejection instead.
              const ending = startup.state === 'complete' ? endingFor(cause) : undefined;
              finishStartup('failed');
              failedRecoveryObservation = ending && failedRecoveryObservation && lifetimeEndingReason
                ? Object.freeze({ ...failedRecoveryObservation, ending }) : snapshotRecovery('failed', ending);
              throw cause;
            } finally { running = undefined; recoveryObservation = undefined; recoveryTrigger = undefined; recoveryScope = undefined; recoveryConfirmation.reset(); }
          });
        }, step => {
          if (startup.state === 'running') startup.freshAuthority = { step, began: performance.now() };
        });
      });
      lifetime = activeLifetime;
      pending.add(activeLifetime);
      void activeLifetime.then(() => { finishStartup('failed'); cleanApplicationRetirement = true; pending.delete(activeLifetime); reject(new Error('LOCAL_APPLICATION_STOPPED')); }, cause => {
        finishStartup('failed');
        pending.delete(activeLifetime);
        if (startup.phase === 'authority-admission' && cause instanceof Error
          && /^LOCAL_PRIVATE_CREDENTIAL_SOURCE_(PENDING|CHANGED|UNDECLARED|ENTRY_MISMATCH|COLLISION)$/u.test(cause.message)) {
          // The authority has joined without committing an application start.
          // The same controller can bind or recapture and retry.
          lifetime = undefined;
          cleanApplicationRetirement = true;
          requestStop = undefined;
          failLifetime = undefined;
        } else reportFailure(cause);
        reject(localApplicationStartFailure(cause));
      });
      return ready;
  };
  const beginClose = (): Promise<void> => {
    if (closing) return closing;
    phase = 'closing';
    observeClose('pending-operations');
    // Reserve the close before cancellation can synchronously re-enter it.
    closing = Promise.resolve().then(async () => {
      const retirement: unknown[] = [];
      // Writer-only retirement cancels accepted compilation before joining the
      // admission that may be waiting for it. It retains historical/native pins;
      // neither this request nor a caller timeout proves a completed join.
      const writers = Promise.resolve().then(() => authority.retireCompilerWriters()).catch(error => { retirement.push(error); });
      const outcomes = await Promise.allSettled([...pending]);
      // Diagnostic requests join before their original owning store closes.
      observeClose('owner-observations');
      await Promise.allSettled([...ownerObservations]);
      // Join detached observation worker shutdowns started by admit()/update()
      // so callers removing privateArtifactRoot after controller.close() cannot
      // race lingering worker filesystem writes (ENOTEMPTY). Bounded so a
      // stalled or never-settling diagnostic sink cannot wedge controller close.
      if (pendingObservationSinkCloses.size > 0) {
        let sinkCloseTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.allSettled([...pendingObservationSinkCloses]),
          new Promise<void>(resolve => {
            sinkCloseTimer = setTimeout(resolve, 2_000);
            sinkCloseTimer.unref();
          }),
        ]);
        if (sinkCloseTimer) clearTimeout(sinkCloseTimer);
      }
      const errors: unknown[] = [];
      for (const outcome of outcomes) if (outcome.status === 'rejected'
        && !errors.some(error => Object.is(error, outcome.reason))) errors.push(outcome.reason);
      // Complete the same writer join only after accepted application work.
      // Broader pin release still requires clean original application retirement.
      observeClose('compiler-retirement');
      await writers;
      if (cleanApplicationRetirement && !errors.length && !retirement.length) {
        try { await authority.closeCompiler(); } catch (error) { retirement.push(error); }
      }
      observeClose('store-close');
      try { store.close(); }
      catch (error) { retirement.push(error); }
      finally { phase = 'closed'; }
      observeClose('complete');
      if (closeProgress) {
        closeProgress.state = errors.length || retirement.length ? 'failed' : 'closed';
        closeProgress.finished = performance.now();
      }
      if (errors.length || retirement.length) {
        const combined = applicationReaggregateFailure(errors, retirement,
          'Local application execution and controller retirement failed.');
        throw inheritLocalRuntimeCompilerDiscoveryFailure(combined, errors);
      }
    });
    requestStop?.();
    return closing;
  };
  let lastAdmissionObservation: ReturnType<typeof createCompilationObservation> | undefined;
  let lastUpdate: { observation: ReturnType<typeof createCompilationObservation>; sink?: LocalNativeAdmissionObservationSink;
    phase: ApiLocalNativeUpdateObservation['phase']; began: number; phaseBegan: number; finished?: number;
    refreshSelection?: ApiLocalNativeUpdateObservation['refreshSelection'] } | undefined;
  const snapshotUpdate = (): ApiLocalNativeUpdateObservation | undefined => {
    if (!lastUpdate) return undefined;
    const compilation = lastUpdate.observation.snapshot(), now = lastUpdate.finished ?? performance.now();
    let persistence: LocalNativeAdmissionObservationSinkStatus | undefined;
    try { persistence = lastUpdate.sink?.status(); } catch { /* Diagnostics only. */ }
    return Object.freeze({ state: compilation.state, phase: lastUpdate.phase,
      elapsedMs: Math.max(0, Math.floor(now - lastUpdate.began)), phaseElapsedMs: Math.max(0, Math.floor(now - lastUpdate.phaseBegan)),
      compilation, ...(lastUpdate.refreshSelection ? { refreshSelection: lastUpdate.refreshSelection } : {}),
      ...(persistence ? { persistence } : {}) });
  };
  const updateApplication = (request?: Readonly<{ queryNodeId: string; source: string }> | ApiLocalNativeSourceRevisionRequest) => {
    return run(() => {
      pendingUpdates++;
      const update = updates.then(async () => {
        if (stopRequested || !running) throw new Error('LOCAL_APPLICATION_NOT_RUNNING');
        const { application, lifecycle } = running;
        let sink: LocalNativeAdmissionObservationSink | undefined;
        const capture = (snapshot: CompilationObservation) => { try { sink?.capture(snapshot); } catch { /* Diagnostic only. */ } };
        const observation = createCompilationObservation({ onSnapshot: capture });
        const began = performance.now();
        const progress: NonNullable<typeof lastUpdate> = { observation, phase: 'preparation', began, phaseBegan: began };
        lastUpdate = progress;
        // Reuse the bounded private numeric sink without awaiting diagnostic
        // startup/flush or putting progress in the operational authority row.
        try { sink = beginLocalNativeAdmissionObservationSink(configured.privateArtifactRoot, true, 'update').sink; progress.sink = sink; }
        catch { /* Diagnostic construction cannot replace the update result. */ }
        const timer = setInterval(() => { try { capture(observation.snapshot()); } catch { /* Diagnostic only. */ } }, 5000);
        timer.unref();
        const setPhase = (value: ApiLocalNativeUpdateObservation['phase']) => { progress.phase = value; progress.phaseBegan = performance.now(); };
        try {
          return await observation.run(async () => {
            recoveryObservation = undefined; recoveryTrigger = undefined; failedRecoveryObservation = undefined;
            const prepared = request && 'preparedEntrypoint' in request
              ? await captureLocalNativeSourceRevision(request.preparedEntrypoint, applicationSourceWorkspaceRoot) : undefined;
            const refresh = async () => {
              if (prepared) {
                progress.refreshSelection = Object.freeze({ kind: 'full', reason: 'prepared-source' });
                return lifecycle.refresh({ sourceRevision: prepared });
              }
              if (request && 'queryNodeId' in request) {
                if (!lifecycle.refreshQueryBody) throw new Error('LOCAL_NATIVE_QUERY_DEV_CHECKPOINT_REQUIRED');
                progress.refreshSelection = Object.freeze({ kind: 'query-body', selection: 'explicit' });
                const refreshQueryBody = lifecycle.refreshQueryBody;
                return withLocalDevQuerySelectionRequest(() => refreshQueryBody(request.queryNodeId, request.source));
              }
              if (configured.localDevQueryRefresh) {
                return withLocalDevQuerySelectionRequest(() => lifecycle.refresh({ observe(selection) {
                  progress.refreshSelection = Object.freeze(selection);
                } }));
              }
              progress.refreshSelection = Object.freeze({ kind: 'full', reason: 'query-dev-disabled' });
              return lifecycle.refresh();
            };
            const refreshed = await observeCompilationPhase('refresh', () => observeCompilationPhase('issuer',refresh));
            // Private DEV preparation may finish while owning close is joining
            // it. Keep that result held, but do not begin new apply effects.
            if (stopRequested || phase !== 'open') throw new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
            let applyEntered = false;
            try {
              const processes = await observeCompilationPhase('apply-readiness', () => application.update(refreshed, async () => {
                if (stopRequested || phase !== 'open') throw new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
                if (prepared) {
                  await prepared.assertCurrent();
                  if (stopRequested || phase !== 'open') throw new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
                }
                applyEntered = true;
                await lifecycle.beginUpdate(refreshed);
                setPhase('apply');
              }));
              if (!applyEntered) throw new Error('LOCAL_APPLICATION_UPDATE_NOT_APPLIED');
              setPhase('ready-commit');
              const ready = await observeCompilationPhase('ready-commit', () => lifecycle.ready(processes));
              lastUpdateReadyAt = performance.now();
              if (prepared) authority.adoptSourceRevision(prepared);
              recoveryConfirmation.reset();
              return project(ready);
            } catch (cause) {
              const retained = applyEntered ? applicationLocalRolledBackProcesses(cause) : undefined;
              if (retained) {
                try {
                  await lifecycle.rollbackUpdate(refreshed, retained);
                  recoveryConfirmation.reset();
                } catch (rollbackFailure) {
                  const failure = applicationReaggregateFailure([cause, rollbackFailure], [], 'Local process rollback and Ready recording failed.');
                  lifetimeEndingReason ??= 'update-failed'; failLifetime?.(failure);
                  throw failure;
                }
              } else if (applyEntered) { lifetimeEndingReason ??= 'update-failed'; failLifetime?.(cause); }
              throw cause;
            }
          });
        } finally {
          progress.finished = performance.now(); clearInterval(timer);
          capture(observation.snapshot());
          closeObservationSink(sink);
        }
      }).finally(() => { pendingUpdates = Math.max(0, pendingUpdates - 1); });
      updates = update.then(() => {}, () => {});
      return update;
    });
  };
  const controller = Object.freeze({
    failed,
    bindProtectedCredentialSources(sources: readonly ApiLocalNativeProtectedCredentialSource[]) {
      if (phase !== 'open' || stopRequested) throw new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
      if (lifetime) throw new Error('LOCAL_PRIVATE_CREDENTIAL_BINDING_AFTER_START');
      authority.bindProtectedCredentialSources(sources);
    },
    protectedCredentialStatus: authority.protectedCredentialStatus,
    admit() {
      return run(async () => {
        let sink: LocalNativeAdmissionObservationSink | undefined;
        const capture = (snapshot: CompilationObservation) => { try { sink?.capture(snapshot); } catch { /* Diagnostic only. */ } };
        const observation = createCompilationObservation({ onSnapshot: capture });
        lastAdmissionObservation = observation;
        // Diagnostics hold no operation authority. Do not join their startup
        // or flush in the owning admission/claim queue; detached timers/Worker
        // references cannot extend the API process lifetime after admission.
        try {
          if (!admissionOnly) sink = beginLocalNativeAdmissionObservationSink(configured.privateArtifactRoot, true).sink;
        }
        catch { /* Diagnostic construction cannot replace the admission result. */ }
        let finished = false;
        const finishDiagnostics = (): LocalNativeAdmissionObservationSinkStatus | undefined => {
          if (finished) return undefined; finished = true;
          try { sink?.capture(observation.snapshot()); } catch { /* Diagnostic only. */ }
          closeObservationSink(sink);
          try { return sink?.status(); } catch { return undefined; }
        };
        const timer = setInterval(() => { try { capture(observation.snapshot()); } catch { /* Diagnostic only. */ } }, 5000);
        try {
          const state = await observation.run(() => observeCompilationPhase('issuer', () => authority.admit(operationId)));
          const persistence = finishDiagnostics();
          return Object.freeze({ ...projectLive(state), admissionObservation: admissionSnapshot(observation.snapshot()),
            ...(persistence ? { admissionObservationPersistence: persistence } : {}) });
        } finally {
          clearInterval(timer); finishDiagnostics();
        }
      });
    },
    admissionObservation() { return lastAdmissionObservation ? admissionSnapshot(lastAdmissionObservation.snapshot()) : undefined; },
    updateObservation: snapshotUpdate,
    startupObservation,
    /** No authority check/effect: frozen failed observation remains readable after close. */
    recoveryObservation() { return failedRecoveryObservation ?? snapshotRecovery('active'); },
    processManifest() { return running?.application.processManifest?.(); },
    executeFresh() {
      return run(async () => {
        if (admissionOnly) throw previewCannotStart();
        if (!fresh) throw new Error('LOCAL_NATIVE_OPERATION_FRESH_ACTIVATION_INELIGIBLE');
        const state = await authority.executeFresh(operationId, async capability => {
          const executed = await executeApiLocalNativeFreshCapability(capability, { stateRoot });
          return executed.receipt;
        });
        return projectLive(state);
      });
    },
    startApplication: () => admissionOnly ? Promise.reject(previewCannotStart()) : startLifetime(),
    updateApplication(source?: ApiLocalNativeSourceRevisionRequest) {
      if (admissionOnly) return Promise.reject(previewCannotStart());
      if (source === undefined) return updateApplication();
      try {
        return updateApplication({ preparedEntrypoint: captureLocalNativeSourceRevisionRequest(source) });
      } catch (cause) { return Promise.reject(cause); }
    },
    restartApplicationHost(request: ApiLocalNativeHostRestartRequest) {
      let captured: ApiLocalNativeHostRestartRequest;
      try { captured = captureLocalNativeHostRestartRequest(request); }
      catch (cause) { return Promise.reject(cause); }
      return run(() => {
        const restart = updates.then(async () => {
          if (stopRequested || !running) throw new Error('LOCAL_APPLICATION_NOT_RUNNING');
          const { application, lifecycle } = running;
          await lifecycle.assertCurrent();
          const current = await authority.liveApplicationStatus(operationId);
          assertLocalNativeHostRestartReady(captured, current);
          await lifecycle.assertCurrent();
          if (stopRequested || phase !== 'open') throw new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
          const startupTimeoutMs = memberRestartBudget(captured.nodeId);
          const attempt = createLocalNativeRecoveryAttempt({ policy: configured.recoveryHostPolicy,
            assertCurrent: () => lifecycle.assertCurrent(), ...(lifecycle.authorityLost ? { authorityLost: lifecycle.authorityLost } : {}), startupTimeoutMs });
          activeRecoveryAttempt = attempt; cancelledRecoveryAttempt = undefined; reconciliationAttempt += 1;
          recoveryScope = Object.freeze({ kind: 'host' as const, nodeId: captured.nodeId });
          try {
            await attempt.assertCurrent();
            observeRecovery('reconciling-commit');
            await lifecycle.reconciling();
            await attempt.assertCurrent();
            observeRecovery('reconcile');
            const processes = await application.restartHost(captured.nodeId, attempt);
            await attempt.assertCurrent();
            observeRecovery('ready-commit');
            const ready = await lifecycle.ready(processes);
            await attempt.assertCurrent();
            degradedMembers.delete(captured.nodeId);
            recoveryConfirmation.reset();
            return project(ready);
          } catch (cause) {
            // The requested replacement did not become ready: the caller learns why, the application keeps serving
            // and the passive monitor retries the member after its back-off.
            let ending = cause;
            if (!attempt.signal.aborted && degradeMembers(cause, startupTimeoutMs)) {
              let custodyFailure: { readonly cause: unknown } | undefined;
              try { await lifecycle.recovering?.(application.processes); } catch (failure) { custodyFailure = { cause: failure }; }
              if (!custodyFailure) { observeRecovery('member-retry-wait'); throw cause; }
              ending = custodyFailure.cause;
            }
            failedRecoveryObservation = snapshotRecovery('failed');
            lifetimeEndingReason ??= 'host-restart-failed'; failLifetime?.(ending); throw ending;
          } finally {
            if (attempt.signal.aborted) cancelledRecoveryAttempt = attempt.observation();
            attempt.joined(); activeRecoveryAttempt = undefined;
          }
        });
        updates = restart.then(() => {}, () => {});
        return restart;
      });
    },
    stopApplication() {
      return run(async () => {
        requestStop?.();
        return lifetime ? project(await lifetime) : undefined;
      }, true);
    },
    status() {
      return run(async () => {
        const active = await authority.liveApplicationStatus(operationId);
        if (active) {
          const update = snapshotUpdate();
          const projected = update ? Object.freeze({ ...projectLive(active), updateObservation: update }) : projectLive(active);
          // Validation above proves the active claim before exposing ephemeral data.
          if (active.applicationExecution?.state !== 'updating' || !running || !recoveryObservation) return projected;
          const snapshot = snapshotRecovery('active');
          return snapshot ? Object.freeze({ ...projected, ...(snapshot.degraded ? { code: 'LOCAL_APPLICATION_MEMBER_DEGRADED' } : {}),
            recoveryObservation: snapshot }) : projected;
        }
        const state = await store.read(operationId);
        // Reissue compiler selection before projecting persisted state.
        return state ? project(await authority.admit(operationId)) : undefined;
      });
    },
    artifactKeepSet() {
      return ownerRead(async () => {
        const entry = await authority.liveApplicationStatus(operationId);
        if (entry?.applicationExecution?.state !== 'ready' || stopRequested) throw new Error('LOCAL_APPLICATION_ARTIFACT_KEEP_SET_UNAVAILABLE');
        // Use the EXISTING generation/update queue, not a parallel metadata
        // generation or claim. A claim-current check alone cannot exclude an
        // update that retains that same claim and running application object.
        const observation = updates.then(async () => {
          const state = await authority.liveApplicationStatus(operationId);
          const selected = running;
          if (!state || state.revision !== entry.revision || !selected || stopRequested
            || state.applicationExecution?.state !== 'ready' || !selected.application.artifactKeepSet) {
            throw new Error('LOCAL_APPLICATION_ARTIFACT_KEEP_SET_UNAVAILABLE');
          }
          await selected.lifecycle.assertCurrent();
          const snapshot = await selected.application.artifactKeepSet();
          await selected.lifecycle.assertCurrent();
          if (running !== selected || stopRequested || phase !== 'open') throw new Error('LOCAL_APPLICATION_ARTIFACT_KEEP_SET_UNAVAILABLE');
          return snapshot;
        });
        // All update/recovery/restart work accepted after this point joins this
        // read before it can commit updating or replace the native generation.
        updates = observation.then(() => {}, () => {});
        return observation;
      });
    },
    workflowObservationBindings() {
      return ownerRead(async () => {
        const state = await authority.liveApplicationStatus(operationId);
        if (!state || !running || stopRequested) throw new Error('LOCAL_HATCHET_WORKFLOW_OBSERVATION_LIFETIME_UNAVAILABLE');
        return Object.freeze((state.selection.managedWorkflows ?? []).map(value => Object.freeze({
          bindingId: value.bindingId, implementationId: value.implementationId,
        })));
      });
    },
    observeWorkflowRun(bindingId: string, workflowRunId: string) {
      return ownerRead(async () => {
        const state = await authority.liveApplicationStatus(operationId);
        const selected = running;
        if (!state || !selected || stopRequested
          || (state.applicationExecution?.state !== 'ready' && state.applicationExecution?.state !== 'updating')
          || !selected.application.observeWorkflowRun) throw new Error('LOCAL_HATCHET_WORKFLOW_OBSERVATION_LIFETIME_UNAVAILABLE');
        await selected.lifecycle.assertCurrent();
        const observation = await selected.application.observeWorkflowRun(bindingId, workflowRunId);
        await selected.lifecycle.assertCurrent();
        if (running !== selected || stopRequested) throw new Error('LOCAL_HATCHET_WORKFLOW_OBSERVATION_LIFETIME_UNAVAILABLE');
        return observation;
      });
    },
    admittedDiscovery: () => ownerRead(() => authority.admittedDiscovery()),
    runtimeConnections: () => run(() => authority.runtimeConnections()),
    retainedRuntimeCapabilities() {
      return run(async () => {
        const environment = await authority.retainedRuntimeCapabilities(stateRoot);
        return projectApiLocalNativeRuntimeCapabilities(environment);
      });
    },
    close: beginClose,
    closeWithin(timeoutMs: number) {
      // Node timers use a signed 32-bit millisecond delay. Refuse overflow rather
      // than silently converting an operator's budget into a one-ms timer.
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
        return Promise.reject(new RangeError('LOCAL_NATIVE_CLOSE_WAIT_BUDGET_INVALID'));
      }
      const joined = beginClose();
      return new Promise<ApiLocalNativeCloseResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          const observation = snapshotClose();
          if (observation) resolve(Object.freeze({ outcome: 'close-incomplete', observation }));
        }, timeoutMs);
        void joined.then(() => {
          clearTimeout(timer);
          const observation = snapshotClose();
          if (observation) resolve(Object.freeze({ outcome: 'closed', observation }));
        }, cause => { clearTimeout(timer); reject(cause); });
      });
    },
    closeObservation: snapshotClose,
  });
  registerLocalNativeQueryDevController(controller,{
    prime: queryNodeId => run(async () => {
      if (stopRequested || !running?.lifecycle.primeQueryBody) throw new Error('LOCAL_NATIVE_QUERY_DEV_CHECKPOINT_REQUIRED');
      return running.lifecycle.primeQueryBody(queryNodeId);
    }),
    update: (queryNodeId,source) => updateApplication({queryNodeId,source}),
  });
  return controller;
}

function project(state: LocalNativeOperationState): ApiLocalNativeOperationAdmission {
  if (state.applicationExecution) {
    const applicationState = state.applicationExecution.state;
    return Object.freeze({ apiVersion: 'archimancy.developmentLocalOperationAdmission/v1alpha1',
      operationId: state.operationId, revision: state.revision,
      phase: applicationState === 'ready' ? 'ready' : 'blocked', applicationState,
      ...(applicationState === 'ready' ? { endpoints: Object.freeze(state.applicationExecution.processes.map(process =>
        Object.freeze({ nodeId: process.nodeId, origin: new URL(process.healthUrl).origin }))) } : {}),
      ...(applicationState === 'ready' ? {} : { code: `LOCAL_APPLICATION_${applicationState.toUpperCase()}` }) });
  }
  if (state.execution?.state === 'ready') {
    return Object.freeze({
      apiVersion: 'archimancy.developmentLocalOperationAdmission/v1alpha1',
      operationId: state.operationId,
      revision: state.revision,
      phase: 'ready',
    });
  }
  if (state.migration.state !== 'blocked') {
    throw new Error('LOCAL_NATIVE_OPERATION_STATUS_PENDING');
  }
  return Object.freeze({
    apiVersion: 'archimancy.developmentLocalOperationAdmission/v1alpha1',
    operationId: state.operationId,
    revision: state.revision,
    phase: 'blocked',
    code: state.migration.code,
  });
}

/**
 * Keep a start failure's message readable. Effect platform errors expose their
 * description (operation, path, exit code and stderr) only through a message
 * getter, so a caller that records own fields would see the class alone.
 * Errors with their own message pass through unchanged.
 * @internal
 */
export function localApplicationStartFailure(cause: unknown): unknown {
  if (!(cause instanceof Error)) return cause;
  let message: string;
  try { message = String(cause.message); } catch { message = ''; }
  if (Object.getOwnPropertyDescriptor(cause, 'message')?.value === message) return cause;
  const name = typeof cause.name === 'string' && cause.name ? cause.name : 'Error';
  return new Error(`LOCAL_APPLICATION_START_FAILED: ${name}${message ? `: ${message}` : ''}`, { cause });
}
