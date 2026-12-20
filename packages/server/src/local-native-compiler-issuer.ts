// typecast-file-boundary: trusted compiler discovery is checked against the selected plan and maintained contributor before projection.
import { createLocalNativeQueryBuildRunner } from './local-native-query-build.js';
import { localDevQuerySelectionGuard } from './local-native-query-selection-request.js';
import { localNativeHatchetPorts, assertLocalNativeHatchetPortSeparation } from './local-native-hatchet-ports.js';
import { localNativeJetStreamPorts } from './local-native-jetstream-ports.js';
import { localNativeObjectStoragePort, localNativeOryPorts, localNativeRivetEnginePort, placeObservedPorts } from './local-native-observed-port-placement.js';
import { digestLocalNativeValue } from './local-native-value-digest.js';
import { commitApiLocalQueryQualificationCandidate } from '@archimancy/compiler/local-query-qualification';
import { createApiLocalQueryCompilerLifetime } from '@archimancy/compiler/local-query-qualification';
import type { LocalNativeArtifactRefresh } from './local-native-operation-authority.js';
import { prepareApiLocalQueryQualificationCandidate } from '@archimancy/compiler/local-query-qualification';
import { reproveApiLocalQueryQualificationCandidate } from '@archimancy/compiler/local-query-qualification';
import { closeApiLocalQueryQualificationCandidate } from '@archimancy/compiler/local-query-qualification';
import { withApiLocalRuntimePreparedDiscovery } from '@archimancy/compiler/local-query-qualification';
import { compileApiLocalWorkflowQualificationCandidate } from '@archimancy/compiler/local-workflow-qualification';
import { reproveApiLocalWorkflowQualificationCandidate } from '@archimancy/compiler/local-workflow-qualification';
import { isProxy } from 'node:util/types';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createLocalRuntimeOutputReuseLifetime, type LocalRuntimeCompilerProcessPolicy, type LocalRuntimeListenerHostPolicy, type LocalRuntimeGenerationRetentionPolicy, type LocalRuntimePreflightHostPolicy, observeCompilationPhase, recordCompilationCacheDecision, resolveLocalRuntimeCompilerProcessPolicy, resolveLocalRuntimeListenerHostPolicy, resolveLocalRuntimeOutputReuse, resolveLocalRuntimePreflightHostPolicy, snapshotLocalRuntimeGenerationRetentionPolicy } from '@archimancy/compiler';
import { bindApplicationLocalPrivateCredentials } from '@archimancy/deployment-alchemy/local-postgres';
import { captureLocalProtectedCredentialSource } from '@archimancy/deployment-alchemy/local-postgres';
import { createApplicationLocalFixedCapacityHostPreflight } from '@archimancy/deployment-alchemy/local-postgres';
import { localProtectedCredentialSourceMetadata } from '@archimancy/deployment-alchemy/local-postgres';
import { captureLocalProtectedCredentialFile, isLocalProtectedCredentialFile, type LocalProtectedCredentialFile } from '@archimancy/deployment-alchemy/local-postgres';
import { applicationImplementationConfigurationValues, applicationLocalHostDockerContextKey, applicationLocalHostFixedCapacityEventLogsKey,
  applicationScheduleProviderCompatibilityFindings } from '@archimancy/deployment-compiler';
import { applicationCompilePreviewConfigurationValues } from '@archimancy/compiler';
import { assertLocalNativeQueryServingRoot, closeLocalNativeQueryServingLineage, createLocalNativeQueryServingLineage, type LocalNativeQueryCompiler,type LocalNativeRootQueryCompiler, registerLocalNativeGenerationRetirement } from './local-native-generation-retirement.js';
import { createLocalRuntimeGenerationCache } from './local-runtime-generation-cache.js';
import { createLocalNativeDeclaredWebBuild } from './local-native-declared-web-build.js';
import type { LocalNativeSourceRevision } from './local-native-source-revision.js';

type LocalProtectedCredentialSource = Awaited<ReturnType<typeof captureLocalProtectedCredentialSource>>;

import { type ApplicationLocalPrivateCredentials, issueApplicationLocalPrivateCredentials } from '@archimancy/deployment-compiler/implementation-contributions';
export const captureApiLocalNativeProtectedCredentialSource = captureLocalProtectedCredentialSource;
export type ApiLocalNativeProtectedCredentialSource = LocalProtectedCredentialSource;
export const captureApiLocalNativeProtectedCredentialFile = captureLocalProtectedCredentialFile;
export type ApiLocalNativeProtectedCredentialFile = LocalProtectedCredentialFile;
/** @internal Host-owned nominal file capture; a clone is refused before any await. */
export function snapshotApiLocalNativeProtectedCredentialFile(file: unknown): LocalProtectedCredentialFile | undefined {
  if (file === undefined) return undefined;
  if (!isLocalProtectedCredentialFile(file)) throw new Error('LOCAL_PRIVATE_CREDENTIAL_FILE_UNISSUED');
  return file;
}

/** @internal Host-owned nominal sources; rejects clones/accessors before any await or state write. */
export function snapshotApiLocalNativeProtectedCredentialSources(sources: readonly LocalProtectedCredentialSource[] = []): readonly LocalProtectedCredentialSource[] {
  if (!Array.isArray(sources)) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_SET_INVALID');
  const refs = new Set<string>(), paths = new Set<string>();
  const captured: LocalProtectedCredentialSource[] = [];
  for (let index = 0; index < sources.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(sources, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || descriptor.get || descriptor.set) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_UNISSUED');
    const source = localProtectedCredentialSourceMetadata(descriptor.value);
    if (!source) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_UNISSUED');
    const reference = canonicalJsonV1String(source.reference);
    if (refs.has(reference) || paths.has(source.identity.path)) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SOURCE_COLLISION');
    refs.add(reference); paths.add(source.identity.path); captured.push(source);
  }
  return Object.freeze(captured);
}

import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inheritLocalRuntimeCompilerDiscoveryFailure, type ApplicationDiscoveryReuse, applicationSourceWorkspaceRoot, assertApiLocalApplicationRuntimeConfiguration, closeApplicationDiscoveryReuse, compileApiLocalApplicationRuntime, createApplicationDiscoveryReuse, discoverApplicationGraphWithExports, localApplicationRuntimeSourceIdentity, localRuntimeGraphFingerprint, resolveRetainedOutputBudgetBytes } from '@archimancy/compiler';
import { type ApplicationImplementationPlan, type ApplicationProviderNode, canonicalJsonV1String, isApplicationConfigurationBinding, type JsonObject, type JsonValue, type Result } from '@archimancy/core';
import { type ApplicationLocalPostgresContributionBinding, applicationLocalPostgresContributor } from '@archimancy/deployment-alchemy/local-postgres-contributor';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { type ApplicationLocalJetStreamAllocation,type ApplicationLocalObjectStorageAllocation, type ApplicationLocalOryAllocation, applicationLocalOryContributor, applicationLocalOryProvisioned, localOryHydraImage, localOryKratosImage, applicationCallableRuntimeEnvironment,applicationExternalRuntimeEnvironment, applicationImplementationPlanHasCompleteBindingClosure, applicationInProcessImplementationDependencies, applicationLocalHatchetContributor,
  applicationLocalHatchetSchedulerDependency,
  applicationLocalJetStreamContributor, applicationLocalManagedHostContributor, applicationLocalRivetEngineContributor,
  applicationLocalObjectStorageContributor, applicationLocalPrivateRuntimeRefusals, compileApplicationImplementationExecutionRequirements, isIssuedSelectedApplicationImplementationExecution,issueSelectedApplicationImplementationExecution,
  pruneUnreachedApplicationImplementations, resolveApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import {
  type ApplicationCompiledLocalRuntimeWorkloads, applicationLocalRuntimePrivateCredentialProofs, compileSelectedLocalAlchemyApplicationPlan, isIssuedLocalRuntimeWorkloadContributions} from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationLocalFixedCapacityBacking, type ApplicationLocalHatchetAllocation, applicationLocalFixedCapacityBacking, applicationLocalFixedCapacityDockerContextSupported, applicationLocalFixedCapacityHostKind, applicationLocalProcessManifestEntries, applicationLocalRuntimeListenerPorts, assertApplicationLocalFixedCapacityBackingRoot, applicationDeploymentCanonicalJsonV1Policy, assertApplicationConfigurationSetting, localHatchetLiteImage, localHatchetPostgresImage, localNatsJetStreamImage, localRivetEngineImage, localSeaweedFsImage, type ApplicationLocalRivetEngineAllocation } from '@archimancy/deployment-contract';
import { observeApiLocalNativeRetainedCapabilities } from './local-native-execution-dispatch.js';
import { createLocalNativeFreshObserver } from './local-native-fresh-observer.js';
import { createLocalNativeListenerPreferenceObserver, type LocalNativeListenerPreferenceIo } from './local-native-listener-preference.js';
import { type LocalNativeCurrentDockerContext, localNativeDockerCliCurrentContext, localNativeHostConfiguration } from './local-native-host-configuration.js';
import { createLocalNativeOperationAuthority, type LocalNativeCredentialSource,
  type LocalNativeFreshExecutionMaterialization, type LocalNativeCompilerExecutionAuthority, type LocalNativeOperationStore, type LocalNativeSelectionIdentity } from './local-native-operation-authority.js';
import { inspectReleasedV071NativeSource } from './local-native-v071-source-applicability.js';

// Same fixed deployment policy at the existing Node owner boundary; no caller selector.
function digestApplicationDeploymentValue(value: unknown): string {
  return digestLocalNativeValue(value, applicationDeploymentCanonicalJsonV1Policy);
}

/** Operator-owned bound on one inventory's measured logical output, not application data capacity. */
export interface ApiLocalNativeRetainedOutputHostPolicy {
  readonly maximumBytes: number;
}
/** Compatibility host policy: bound one compile to 2 GiB while leaving the 700 MiB default unchanged. */
export const DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY: ApiLocalNativeRetainedOutputHostPolicy =
  Object.freeze({ maximumBytes: 2 * 1024 * 1024 * 1024 });
/** @deprecated The maximum of the default host policy; explicit host policy may choose another bound. */
export const MAX_API_LOCAL_NATIVE_RETAINED_OUTPUT_BUDGET_BYTES =
  DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY.maximumBytes;

/** @internal Capture a finite explicit operator grant, never application/HTTP input or ambient configuration. */
export function resolveApiLocalNativeRetainedOutputHostPolicy(value?: ApiLocalNativeRetainedOutputHostPolicy): ApiLocalNativeRetainedOutputHostPolicy {
  if (value === undefined) return DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid native artifact host policy: expected maximumBytes.');
  }
  const keys = Reflect.ownKeys(value), descriptor = Object.getOwnPropertyDescriptor(value, 'maximumBytes');
  if (keys.length !== 1 || keys[0] !== 'maximumBytes' || !descriptor || !Object.hasOwn(descriptor, 'value')
    || descriptor.enumerable !== true || typeof descriptor.value !== 'number'
    || !Number.isSafeInteger(descriptor.value) || descriptor.value < 0) {
    throw new Error('Invalid native artifact host policy: expected a finite nonnegative safe-integer maximumBytes.');
  }
  return Object.freeze({ maximumBytes: descriptor.value });
}

/** @internal Zero is diagnostic deny-all; only the host can choose a larger finite ceiling. */
export function resolveApiLocalNativeRetainedOutputBudgetBytes(value?: number,
  policy?: ApiLocalNativeRetainedOutputHostPolicy): number {
  const hostPolicy = resolveApiLocalNativeRetainedOutputHostPolicy(policy);
  const resolved = resolveRetainedOutputBudgetBytes(value);
  if (resolved > hostPolicy.maximumBytes) {
    throw new Error(`Invalid retained artifact budget: native API maximum is ${hostPolicy.maximumBytes} bytes (host policy).`);
  }
  return resolved;
}

/**
 * Compiler receipt verification belongs to this privileged issuer bridge.
 * The dispatcher calls this fixed checker, not a caller-supplied verifier.
 * Structural contracts, deserialized copies, and foreign objects are not receipts.
 */
export function isApiCompilerIssuedLocalWorkloads(value: unknown): value is ApplicationCompiledLocalRuntimeWorkloads {
  return isIssuedLocalRuntimeWorkloadContributions(value);
}

/** The only API-host constructor: it does not accept an issuer callback. */
export function createApiLocalNativeOperationAuthority(
  store: LocalNativeOperationStore,
  input: Parameters<typeof createApiLocalNativeCompilerIssuer>[0],
) {
  const issuer = createApiLocalNativeCompilerIssuer(input, async operationId => (await store.read(operationId))?.selection);
  const freshObserver = input.environment === 'fresh'
    ? createLocalNativeFreshObserver({ privateArtifactRoot: input.privateArtifactRoot })
    : undefined;
  const authority = createLocalNativeOperationAuthority(store, {
    async issue(operationId, sourceRevision) {
      const selected = await issuer.issue(operationId, sourceRevision);
      if (selected && (!selected.selection.executionMaterializationDigest || !selected.compilerExecution)) {
        invalid('EXECUTION_MATERIALIZATION_REQUIRED');
      }
      return selected;
    },
    ...(input.localDevQueryRefresh ? {
      issueArtifactRefresh: (operationId: string, refresh: LocalNativeArtifactRefresh) => issuer.issue(operationId, undefined, refresh),
    } : {}),
    prepareApplicationStart: issuer.prepareApplicationStart,
  }, freshObserver);
  const probeObservation: { readonly fixedCapacityHostProbeObservation?: typeof issuer.fixedCapacityHostProbeObservation } = {
    fixedCapacityHostProbeObservation: issuer.fixedCapacityHostProbeObservation,
  };
  return Object.freeze({
    ...authority,
    ...probeObservation,
    retireCompilerWriters: () => issuer.retireCompilerWriters(),
    closeCompiler: () => issuer.close(),
    admittedDiscovery: () => issuer.admittedDiscovery(),
    bindProtectedCredentialSources: issuer.bindProtectedCredentialSources,
    protectedCredentialStatus: issuer.protectedCredentialStatus,
    adoptSourceRevision: (revision: LocalNativeSourceRevision) => issuer.adoptSourceRevision(revision),
    async runtimeConnections() {
      const selected = await issuer.issue(input.operationId);
      if (!selected?.compilerExecution || !selected.executionMaterialization
        || canonicalJsonV1String(selected.compilerExecution.runtimeConnections)
          !== canonicalJsonV1String(selected.executionMaterialization.runtimeConnections)) {
        invalid('RUNTIME_CONNECTIONS_UNAVAILABLE');
      }
      return selected.compilerExecution.runtimeConnections;
    },
    async retainedRuntimeCapabilities(stateRoot: string) {
      const state = await authority.admit(input.operationId);
      if (state.execution?.state !== 'ready') invalid('RETAINED_RUNTIME_NOT_READY');
      const selected = await issuer.issue(input.operationId);
      if (!selected?.compilerExecution || !selected.executionMaterialization) {
        invalid('RETAINED_RUNTIME_CAPABILITIES_UNAVAILABLE');
      }
      return observeApiLocalNativeRetainedCapabilities({
        authority: state,
        materialization: selected.executionMaterialization,
        compilerExecution: selected.compilerExecution,
      }, { stateRoot });
    },
  });
}

/**
 * Server-owned source coordinates. Requests may name only the operation; they
 * cannot supply a graph, plan, compiler callback, physical binding or receipt.
 * API-owned compiler discovery in a worker thread repeats on each replay, revoking stale
 * source/profile/configuration/Secret-reference projections by changed bytes.
 */
export function createApiLocalNativeCompilerIssuer(input: {
  readonly operationId: string;
  readonly application: string;
  readonly entrypoint: string;
  readonly compositionName: string;
  readonly profile: string;
  readonly privateArtifactRoot: string;
  readonly retainedOutputBudgetBytes?: number;
  readonly retainedOutputBudgetHostPolicy?: ApiLocalNativeRetainedOutputHostPolicy;
  readonly localRuntimePreflightHostPolicy?: LocalRuntimePreflightHostPolicy;
  readonly localRuntimeCompilerHostPolicy?: LocalRuntimeCompilerProcessPolicy;
  readonly localRuntimeListenerHostPolicy?: LocalRuntimeListenerHostPolicy;
  /** Explicit API-host limits; never request/configuration/environment data. */
  readonly localRuntimeGenerationRetentionHostPolicy?: LocalRuntimeGenerationRetentionPolicy;
  /** Optional launch placement for proven HTTP artifacts and selected query gateways. */
  readonly localRuntimeOutputReuse?: 'eligible-http' | 'eligible-http-and-query';
  /** Host-only clean compilation control for determinism checks. */
  readonly localRuntimeCompileCache?: false;
  readonly admissionOnly?: true;
  readonly admissionDiscovery?: ApplicationDiscoveryReuse;
  readonly localDevQueryRefresh?:'root-query-body';
  readonly releasedSnapshotRoot: string;
  readonly configurationEnvironment: Readonly<Record<string, string | undefined>>;
  /** Explicit owner-provided files, never API request JSON or environment values. */
  readonly protectedCredentialSources?: readonly LocalProtectedCredentialSource[];
  /** Explicit owner-provided env-format file for `secret.env(NAME)` provider credentials. */
  readonly protectedCredentialFile?: LocalProtectedCredentialFile;
  readonly environment: 'fresh' | 'retained';
  /** API-host-owned legacy record identities; never accepted from request JSON. */
  readonly genericSupervisorRecordPaths: readonly string[];
  /** @internal Test seam for the preferred listener port observation; production callers omit it. */
  readonly listenerPreferenceIo?: LocalNativeListenerPreferenceIo;
  /** @internal Test seam for the Docker CLI's current context; production callers omit it. */
  readonly currentDockerContext?: LocalNativeCurrentDockerContext;
}, readRecordedSelection?: (operationId: string) => Promise<LocalNativeSelectionIdentity | undefined>) {
  const localRuntimeOutputReuse = resolveLocalRuntimeOutputReuse(input.localRuntimeOutputReuse);
  const localDevQueryRefresh=input.localDevQueryRefresh;if(localDevQueryRefresh!==undefined&&(localDevQueryRefresh!=='root-query-body'||localRuntimeOutputReuse!=='eligible-http-and-query'))throw new Error('LOCAL_NATIVE_DEV_QUERY_POLICY_INVALID');
  const requireRootQueryBaseline: true | undefined = localDevQueryRefresh === 'root-query-body' ? true : undefined;
  const outputReuseOwner = captureLocalNativeOutputReuseOwner(localRuntimeOutputReuse,localDevQueryRefresh,input.localRuntimeGenerationRetentionHostPolicy);
  const localRuntimeCompilerHostPolicy = resolveLocalRuntimeCompilerProcessPolicy(input.localRuntimeCompilerHostPolicy);
  const localRuntimeListenerHostPolicy = resolveLocalRuntimeListenerHostPolicy(input.localRuntimeListenerHostPolicy);
  const localRuntimePreflightHostPolicy = resolveLocalRuntimePreflightHostPolicy(input.localRuntimePreflightHostPolicy);
  const retainedOutputBudgetBytes = resolveApiLocalNativeRetainedOutputBudgetBytes(input.retainedOutputBudgetBytes, input.retainedOutputBudgetHostPolicy);
  let protectedCredentialSources = snapshotApiLocalNativeProtectedCredentialSources(input.protectedCredentialSources);
  const protectedCredentialFile = snapshotApiLocalNativeProtectedCredentialFile(input.protectedCredentialFile);
  let latestWorkloads: ApplicationCompiledLocalRuntimeWorkloads | undefined;
  const prepareApplicationStart = (workloads: NonNullable<LocalNativeCompilerExecutionAuthority['workloads']>) =>
    bindApplicationLocalPrivateCredentials(workloads, protectedCredentialSources, protectedCredentialFile);
  const privateArtifactRoot = input.privateArtifactRoot;
  const configuredApplication = input.application, configuredOperationId = input.operationId;
  // Host-owned lifetime coordinates, stable across source/configuration reissuance.
  const managedPhysicalDomain = digestApplicationDeploymentValue({
    apiVersion: 'archimancy.localNativeManagedPhysicalDomain/v1alpha1',
    application: configuredApplication, operationId: configuredOperationId, privateArtifactRoot,
  });
  const managedIdentity = (implementationId: string) => createHash('sha256').update(canonicalJsonV1String({
    apiVersion: 'archimancy.localNativeManagedPhysicalIdentity/v1alpha1', domain: managedPhysicalDomain, implementationId,
  })).digest('hex');
  const genericSupervisorRecordPaths = [...input.genericSupervisorRecordPaths];
  // A preferred listener port another process holds (another application on 8080) moves that artifact to its
  // per-application placement; the application's own earlier instance on it is refused.
  const listenerPreferences = createLocalNativeListenerPreferenceObserver({ privateArtifactRoot },
    ...(input.listenerPreferenceIo ? [input.listenerPreferenceIo] : []));
  const observeHeldListenerPreferences = (ports: readonly number[]) => listenerPreferences.observe(ports);
  // Plan selection takes the host's Local configuration with the rest of its configuration (one CLI probe per issuer).
  let probedDockerContext: Promise<string | undefined> | undefined;
  const currentDockerContext = input.currentDockerContext ?? localNativeDockerCliCurrentContext;
  const withLocalHostConfiguration = async (environment: Readonly<Record<string, string | undefined>>) => Object.freeze({
    ...environment,
    ...await localNativeHostConfiguration({ recorded: await readRecordedSelection?.(configuredOperationId), environment,
      current: value => (probedDockerContext ??= currentDockerContext(value)) }),
  });
  // A re-issue on byte-identical source, module files and configuration reuses
  // the last isolated discovery reply instead of evaluating the app again.
  const discoveryReuse = input.admissionDiscovery ?? createApplicationDiscoveryReuse();
  const discoveryPreview = input.admissionOnly ? { configurationResolution: 'shape' as const } : undefined;
  let outputReuseLifetime: ReturnType<typeof createLocalRuntimeOutputReuseLifetime> | undefined;
  const fixedBackingHostPreflight = createApplicationLocalFixedCapacityHostPreflight(privateArtifactRoot);
  const compilerCancellation = new AbortController();
  const declaredWebBuild = createLocalNativeDeclaredWebBuild(privateArtifactRoot, retainedOutputBudgetBytes, compilerCancellation.signal);
  const declaredWebArtifacts = new Map<string, NonNullable<Awaited<ReturnType<typeof declaredWebBuild.prepare>>>>();
  const selectWebArtifacts = (root?: Awaited<ReturnType<typeof declaredWebBuild.prepare>>) => root
    ? { declaredWebArtifactRoot: root }
    : input.admissionOnly ? { ignorePrebuiltWebArtifacts: input.admissionOnly } : undefined;
  let compilerRetirementUnconfirmed = false;
  const compilerFailed = (cause: unknown): never => {
    // Read only the parent compiler's closed code, without error hooks/text.
    // This can only withhold custody; it grants no process or retry authority.
    const code = cause && typeof cause === 'object' && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'code') : undefined;
    if (code && Object.hasOwn(code, 'value') && code.value === 'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED') compilerRetirementUnconfirmed = true;
    throw cause;
  };
  let queryRetirementUnconfirmed = false;
  const queryServingLineage = createLocalNativeQueryServingLineage();
  const queryCandidates = new WeakMap<object, { readonly rootLifetime?:QueryCompilerLifetime;readonly runtimeCandidate?:unknown; readonly workloads: NonNullable<LocalNativeCompilerExecutionAuthority['workloads']>; readonly queryId: string; readonly compiler: LocalNativeCompilerExecutionAuthority }>();
  type QueryPreparation = {readonly rootLifetime?:QueryCompilerLifetime;readonly runtimeCandidate?:unknown; readonly workloads: NonNullable<LocalNativeCompilerExecutionAuthority['workloads']>; readonly token: unknown; readonly compiler: LocalNativeCompilerExecutionAuthority; readonly queryId: string };
  const queryPreparations = new Set<QueryPreparation>();
  let committedQueryPreparation: QueryPreparation | undefined;
  let queryWriterRetirementUnconfirmed = false;
  const queryUses = new Set<Promise<unknown>>();
  type QueryCompilerLifetime = Awaited<ReturnType<typeof createApiLocalQueryCompilerLifetime>>;
  const queryCompilers = new Set<QueryCompilerLifetime>();
  const boundPrimedCompilers = new WeakSet<QueryCompilerLifetime>();
  const queryCompilerRoots = new Map<QueryCompilerLifetime, NonNullable<LocalNativeCompilerExecutionAuthority['workloads']>>();
  const queryCompilerStarts = new WeakMap<object,Map<string,Promise<LocalNativeQueryCompiler>>>();
  const rootQueryCompilerStarts = new WeakMap<object, Promise<QueryCompilerLifetime>>();
  const queryFailed = (cause: unknown): never => {
    const code = cause && typeof cause === 'object' && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause,'code') : undefined;
    if (code && Object.hasOwn(code,'value') && code.value === 'LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED') queryRetirementUnconfirmed = true;
    throw cause;
  };
  const startRootQueryCompiler = (rootWorkloads: NonNullable<LocalNativeCompilerExecutionAuthority['workloads']>,
    selection: () => Promise<void>, claim: () => Promise<void>, root: 'serving' | 'bound' = 'serving'): Promise<QueryCompilerLifetime> => {
    const existing = rootQueryCompilerStarts.get(rootWorkloads);
    if (existing) return existing;
    const current = async () => { await claim(); await selection(); await claim(); };
    const started = runtimeCompilations.run(async () => {
      await current();
      const lifetime = await createApiLocalQueryCompilerLifetime(rootWorkloads, undefined, async () => { await current(); return rootWorkloads; },
        compilerCancellation.signal, localRuntimeCompilerHostPolicy, localRuntimePreflightHostPolicy, root).catch(queryFailed);
      queryCompilers.add(lifetime); queryCompilerRoots.set(lifetime, rootWorkloads);
      if (root === 'bound') boundPrimedCompilers.add(lifetime);
      await current(); await lifetime.initialize().catch(queryFailed); await current(); return lifetime;
    });
    void started.catch(() => {});
    rootQueryCompilerStarts.set(rootWorkloads, started);
    return started;
  };
  const retirePreparation = async (entry: QueryPreparation) => {
    try { await closeApiLocalQueryQualificationCandidate(entry.workloads,entry.token); }
    catch { queryRetirementUnconfirmed = true; throw new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=query-preparation'); }
    queryPreparations.delete(entry);
  };
  // Called only in the actual ordinary Cold Ready callback, with query
  // eligibility already withheld by the serving-lineage transition. Initial
  // Ready is a no-op here (preserving any pre-Ready bound prime for the same
  // root). Never release data after uncertain writer retirement.
  const retirePreviousQueryWriters = async (assertCurrent: () => Promise<void>, keepBoundWorkloads?: NonNullable<LocalNativeCompilerExecutionAuthority['workloads']>) => {
    const isKeptBound = (writer: QueryCompilerLifetime) =>
      keepBoundWorkloads !== undefined && boundPrimedCompilers.has(writer) && queryCompilerRoots.get(writer) === keepBoundWorkloads;
    const writers = [...queryCompilers].filter(writer => !isKeptBound(writer));
    if (!writers.length && !queryPreparations.size && !queryUses.size) return;
    await assertCurrent();
    // The cold Ready callback itself is NOT in this separate query-use set.
    // With new eligibility already withheld, join accepted initializer and
    // preparation work before snapshotting writers/byte refs they may create.
    await Promise.allSettled([...queryUses]);
    await assertCurrent();
    const retiringWriters = [...queryCompilers].filter(writer => !isKeptBound(writer));
    const retiring = await Promise.allSettled(retiringWriters.map(value => value.retireCompiler()));
    if (retiring.some(value => value.status === 'rejected')) {
      queryWriterRetirementUnconfirmed = true; throw new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=query-compiler');
    }
    await assertCurrent();
    const bytes = await Promise.allSettled([...queryPreparations].map(retirePreparation));
    if (bytes.some(value => value.status === 'rejected')) throw new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=query-preparation');
    await assertCurrent();
    const joined = await Promise.allSettled(retiringWriters.map(value => value.close()));
    if (joined.some(value => value.status === 'rejected')) {
      queryWriterRetirementUnconfirmed = true; throw new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=query-compiler');
    }
    for (const writer of retiringWriters) {
      const root = queryCompilerRoots.get(writer);
      if (root) { queryCompilerStarts.delete(root); rootQueryCompilerStarts.delete(root); }
      queryCompilerRoots.delete(writer); queryCompilers.delete(writer);
    }
    committedQueryPreparation = undefined;
    await assertCurrent();
  };
  let closed = false;
  let servingSource: LocalNativeSourceRevision | undefined;
  let closing: Promise<void> | undefined;
  const runtimeCompilations = createLocalRuntimeGenerationCache<Awaited<ReturnType<typeof compileApiLocalApplicationRuntime>>>();
  let writerRetirement:Promise<void>|undefined;
  /** Stop prospective compiler work and join only writers. Historical native,
   * candidate and output-store holds remain until real application retirement.
   * Accepted late initializers stay registered before their first await. */
  const retireCompilerWriters=():Promise<void>=>{
    if(writerRetirement)return writerRetirement;
    closed=true;
    // Reserve before synchronous abort listeners or any writer callback can
    // re-enter this owner. The same promise represents uncertain retirement.
    writerRetirement=Promise.resolve().then(async()=>{
      const first=new Set(queryCompilers);
      // Begin writer retirement before waiting for accepted issuer users: a
      // blocked initializer/request may need that cancellation to settle.
      // The remembered discovery reply and its kept esbuild context are prospective
      // compile work, never an application pin: release them on every retirement,
      // including a failed start's. A kept context holds the esbuild service child,
      // which keeps the owning process alive after its command has ended.
      const discovery=closeApplicationDiscoveryReuse(discoveryReuse);
      const joined=await Promise.allSettled([runtimeCompilations.close(),...Array.from(first,value=>value.retireCompiler())]);
      await Promise.allSettled([...queryUses]);
      // An accepted initializer may register its owner while the first batch
      // joins. New calls are denied by closed/lineage/abort, but its writer must
      // still join before this retirement can report completion.
      const late=await Promise.allSettled([...queryCompilers].filter(value=>!first.has(value)).map(value=>value.retireCompiler()));
      const [discoveryClosed]=await Promise.allSettled([discovery]);
      if(joined.some(value=>value.status==='rejected')||late.some(value=>value.status==='rejected'))queryWriterRetirementUnconfirmed=true;
      if(compilerRetirementUnconfirmed)throw new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=compiler-retirement');
      if(queryWriterRetirementUnconfirmed)throw new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=query-compiler');
      if(discoveryClosed?.status==='rejected')throw new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=discovery-reuse',{cause:discoveryClosed.reason});
      // A memo-only lifetime has no application pins. Release its toolchain
      // writer after the compiler join, including when admission failed.
      if (!localRuntimeOutputReuse && outputReuseLifetime) await (await outputReuseLifetime).close();
    });
    closeLocalNativeQueryServingLineage(queryServingLineage);compilerCancellation.abort();
    void writerRetirement.catch(()=>{});return writerRetirement;
  };
  if (!genericSupervisorRecordPaths.length
    || new Set(genericSupervisorRecordPaths).size !== genericSupervisorRecordPaths.length
    || genericSupervisorRecordPaths.some(path => !isAbsolute(path) || resolve(path) !== path
      || path === sep || /[\r\n\0]/u.test(path))) invalid('SUPERVISOR_RECORD_PATH_INVALID');
  async function issue(operationId: string, candidate?: LocalNativeSourceRevision, refresh?: LocalNativeArtifactRefresh) {
    if (closed) invalid('ISSUER_CLOSED');
    if (operationId !== configuredOperationId) return undefined;
    const revision = candidate ?? servingSource;
    const sourceInput = revision ? { ...input, entrypoint: revision.entrypoint } : input;
    // Capture private DEV inputs before discovery/IO; late host edits must not
    // be stamped as the selection of an already-emitted cold generation.
    const queryInput = outputReuseOwner.captureQueryInput(sourceInput);
    const reproveQueryInput = queryInput?.assertCurrent;
    const suppliedConfiguration = await withLocalHostConfiguration(queryInput?.configurationEnvironment ?? sourceInput.configurationEnvironment);
    const entrypoint = queryInput?.coordinates.entrypoint ?? sourceInput.entrypoint;
    const compositionName = queryInput?.coordinates.compositionName ?? input.compositionName;
    const profile = queryInput?.coordinates.profile ?? input.profile;
    if (queryInput && (queryInput.coordinates.application !== configuredApplication
      || queryInput.coordinates.operationId !== configuredOperationId
      || queryInput.coordinates.privateArtifactRoot !== privateArtifactRoot)) throw querySelectionFailure('coordinates');
    if (revision) await revision.assertCurrent();
    await assertPrivateRoot(privateArtifactRoot);
    const run = async (fresh: boolean) => {
      if (fresh) {
        await refresh?.assertCurrent();
        if (revision) await revision.assertCurrent();
        reproveQueryInput?.();
      }
      // The issuer owns discovery, whether the fixed compiler shares evaluation
      // with emission or the separate discovery Worker handles the request.
      const workspaceRoot = applicationSourceWorkspaceRoot(entrypoint);
      const declaredWebArtifactRoot = input.admissionOnly ? undefined : await declaredWebBuild.prepare(entrypoint, profile, suppliedConfiguration);
      const webArtifacts = declaredWebArtifactRoot ?? input.admissionOnly;
      if (declaredWebArtifactRoot) declaredWebArtifacts.set(entrypoint, declaredWebArtifactRoot);
      else declaredWebArtifacts.delete(entrypoint);
      const discovered = await observeCompilationPhase('discovery', () => discoverApplicationGraphWithExports(entrypoint, compositionName,
        { profile, configuration: suppliedConfiguration, isolation: 'worker', ...(fresh ? {} : { reuse: discoveryReuse }), ...discoveryPreview,
          ...selectWebArtifacts(declaredWebArtifactRoot) }));
      reproveQueryInput?.();
      if (!discovered.ok) throw localNativeCompilerDiscoveryRefusal(discovered);
      const { graph, selectedImplementationPlan: discoveredPlan, selectedSourceGraph, sourceBundleDigest } = discovered.value;
      const configurationEnvironment = input.admissionOnly && discoveredPlan
        ? { ...applicationCompilePreviewConfigurationValues(selectedSourceGraph ?? graph, discoveredPlan, reference => suppliedConfiguration[reference]),
          ...localHostConfigurationOf(suppliedConfiguration) }
        : suppliedConfiguration;
      // A schedule the selected Local Scheduler cannot keep is refused by name before anything is emitted or started.
      const [scheduleFinding] = applicationScheduleProviderCompatibilityFindings({ graph, target: 'local', profile });
      if (scheduleFinding) {
        throw Object.assign(new Error(`${scheduleFinding.code}: ${scheduleFinding.message}`), { code: scheduleFinding.code,
          schedule: scheduleFinding.scheduleId, implementation: scheduleFinding.implementation });
      }
      // Bind child rediscovery to the original discovery result, before runtime
      // connections and other execution-only graph materialization below.
      const sourceGraphDigest = digestApplicationDeploymentValue(graph);
      const sourceGraphFingerprint = localRuntimeGraphFingerprint(graph);
      const declaredPlan = discoveredPlan ? immutableSelectedPlan(discoveredPlan) : undefined;
      const classify = (candidate: ApplicationImplementationPlan | undefined) => {
        const nativeImplementations = candidate?.implementations.filter(implementation =>
          implementation.identity.provider.package === '@archimancy/archimancy'
          && implementation.identity.provider.export === 'Database.postgres.local'
          && implementation.identity.provider.version === '0.1.0') ?? [];
        const externalImplementations = candidate?.implementations.filter(implementation =>
          implementation.lifecycle === 'external' && !implementation.deploymentContributor) ?? [];
        const managedImplementations = candidate?.implementations.filter(value => value.identity.provider.package === '@archimancy/archimancy'
          && value.identity.provider.version === '0.1.0' && value.lifecycle === 'application'
          && (value.identity.provider.export === 'EventLog.jetStream' || value.identity.provider.export === 'ApplicationHost.managed'
            || value.identity.provider.export === 'ObjectStorage.s3' || value.identity.provider.export === 'WorkflowEngine.hatchet'
            || applicationLocalOryProvisioned(value)
            || value.identity.provider.export === 'ActorRuntime.rivet')) ?? [];
        // Constructed by the selected workload itself; owns no infrastructure.
        // A member may depend only on an admitted native database implementation;
        // the workload lowering then requires that exact selected connection.
        const nativeImplementationIds = new Set<string>(nativeImplementations.map(value => value.id));
        const privatePostgresConnections = candidate?.implementations.some(value => value.lifecycle === 'application'
          && !value.deploymentContributor && value.privateRuntime?.postgres.length)
          ? applicationImplementationRuntimeConnections(graph, candidate).filter(connection => nativeImplementationIds.has(connection.implementationId)) : [];
        // ...or join an owned Rivet engine, as EventLog.rivet does with its ActorRuntime.rivet.
        const rivetEngineIds = new Set<string>(managedImplementations.filter(value => value.identity.provider.export === 'ActorRuntime.rivet').map(value => value.id));
        const inProcessImplementations = candidate?.implementations.filter(value =>
          applicationInProcessImplementationDependencies(value, candidate.dependencies, privatePostgresConnections)
            ?.every(edge => nativeImplementationIds.has(edge.dependency)
              || (edge.slot === 'actor-runtime' && rivetEngineIds.has(edge.dependency))) === true) ?? [];
        const schedulers = candidate?.implementations.filter(value => applicationLocalHatchetSchedulerDependency(value, candidate)) ?? [];
        const classified = new Set([...schedulers, ...nativeImplementations, ...externalImplementations, ...managedImplementations,
          ...inProcessImplementations].map(value => value.id));
        return { nativeImplementations, externalImplementations, managedImplementations, inProcessImplementations, schedulers, classified };
      };
      // Conditional selection: a profile may declare more providers than the
      // application injects. Only providers reachable from the graph must be
      // supported; the rest are pruned and named in the selection. An unreached
      // member that owns infrastructure or retained state is refused, not dropped.
      const pruning = declaredPlan && selectedSourceGraph
        ? pruneUnreachedApplicationImplementations(graph, declaredPlan, classify(declaredPlan).classified) : undefined;
      const plan = pruning ? immutableSelectedPlan(pruning.plan) : declaredPlan;
      const prunedImplementations = pruning?.pruned ?? [];
      const { nativeImplementations, externalImplementations, managedImplementations, inProcessImplementations, schedulers,
        classified } = classify(plan);
      if (pruning?.refused.length) unsupportedCohort(plan, classified, pruning.refused);
      if (!declaredPlan || !plan || !selectedSourceGraph || !sourceBundleDigest?.startsWith('sha256:')) {
        unsupportedCohort(plan, classified, [], 'source-selected-plan-unavailable');
      }
      if (graph.metadata.name !== configuredApplication || plan.application !== configuredApplication
        || plan.profile.id !== profile) unsupportedCohort(plan, classified, [], 'application-or-profile-mismatch');
      if (!applicationImplementationPlanHasCompleteBindingClosure(plan)) {
        unsupportedCohort(plan, classified, [], 'binding-dependency-closure-incomplete');
      }
      if (!nativeImplementations.length) unsupportedCohort(plan, classified, [], 'native-database-required');
      if (nativeImplementations.length + externalImplementations.length + managedImplementations.length
          + inProcessImplementations.length + schedulers.length !== plan.implementations.length
        || classified.size !== plan.implementations.length) unsupportedCohort(plan, classified, [], 'implementation-classification-incomplete');
      const unboundSchedulers = [...new Set(graph.nodes.filter(node => node.kind === 'schedule')
        .map(node => node.scheduler.nodeId))].filter(id => {
          const provider = graph.nodes.find(node => node.id === id && node.kind === 'provider' && node.interface === 'Scheduler');
          const binding = provider?.kind === 'provider' && provider.config?.assemblyBinding;
          const implementationId = binding && typeof binding === 'object' && !Array.isArray(binding) ? Reflect.get(binding, 'implementationId') : undefined;
          return typeof implementationId !== 'string' || !plan.implementations.some(value => value.id === implementationId);
        });
      if (unboundSchedulers.length) {
        // Name the schedules too: a framework-derived one (a feed's poll) has no authored schedule to point at.
        const schedules = graph.nodes.filter(node => node.kind === 'schedule' && unboundSchedulers.includes(node.scheduler.nodeId)).map(node => node.id).sort();
        throw new Error(`LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED: reactive:schedule-control.${graph.metadata.name}; providers=${unboundSchedulers.sort().join(',')}; schedules=${schedules.join(',')}. Provide a Scheduler (for example Scheduler.local()) in this profile.`);
      }
      // Only the credential-source guard waits for canonical selected execution;
      // every other private-runtime refusal remains before compilation.
      const privateRefusals = new Map([...applicationLocalPrivateRuntimeRefusals(plan)]
        .map(([id, details]): [string, readonly string[]] => [id, details.filter(detail => detail !== 'privateRuntime=credential-projection-unsupported'
          && detail !== 'privateRuntime=credential-source-missing')])
        .filter(([, details]) => details.length));
      if (privateRefusals.size) unsupportedCohort(plan, classified, [], 'private-runtime-unsupported', privateRefusals);
      // An admitted external runtime-only member may declare the non-secret
      // workload environment that reaches its existing service (for example an
      // identity issuer). Each typed reference resolves only from this API
      // host's configuration environment or its authored default; a missing
      // value is diagnosed by reference name, never guessed or read ambiently.
      const externalConfiguration = externalImplementations.flatMap(implementation => {
        const slots = applicationExternalRuntimeEnvironment(implementation);
        return slots ? [{ implementationId: implementation.id, environment: slots.map(slot => {
          if (slot.source.kind === 'literal') return { name: slot.name, value: slot.source.value };
          const raw = configurationEnvironment[slot.source.reference];
          const value = raw === undefined ? slot.source.default : raw;
          if (!value?.trim() || /[\0\r\n]/u.test(value) || (slot.source.valueType === 'url' && !absoluteUrl(value))) {
            throw new Error(`LOCAL_NATIVE_COMPILER_CONFIGURATION_SOURCE_UNRESOLVED: ${implementation.id} ${slot.source.reference}`);
          }
          // A resolved value that is a secret is refused by name, never echoed: configuration is not redacted.
          assertApplicationConfigurationSetting(implementation.id, slot.name, value, slot.source.valueType);
          return { name: slot.name, value };
        }) }] : [];
      });
      const privateConfiguration = plan.implementations.flatMap(implementation => {
        const proof = resolveApplicationLocalPrivateConfiguration(implementation, configurationEnvironment);
        return proof ? [proof] : [];
      }).sort((left, right) => left.implementationId.localeCompare(right.implementationId));
      const nodes = graph.nodes.filter((node): node is ApplicationProviderNode => node.kind === 'provider'
        && node.interface === 'TransactionalDatabase' && node.implementation === 'local-postgres');
      if (nodes.length !== plan.bindings.filter(binding =>
        nativeImplementations.some(implementation => implementation.id === binding.implementation)).length) invalid('COHORT_INCOMPLETE');
      const bindings: ApplicationLocalPostgresContributionBinding[] = [];
      const members: LocalNativeSelectionIdentity['members'][number][] = [];
      const selected: Array<{ graphNodeId: string; bindingId: string; implementationId: string; configurationDigest: string }> = [];
      for (const implementation of nativeImplementations) {
        const config = implementation.configuration;
        if (!object(config) || config.kind !== 'local-postgres' || config.retention !== 'retain') invalid('PHYSICAL_DECLARATION_INVALID');
        const missing = ['context', 'image'].filter(name => config[name] === undefined);
        if (config.physical === undefined) missing.push('physical.port', 'physical.containerName', 'physical.volumeName');
        if (missing.length) invalid('PHYSICAL_DECLARATION_INVALID',
          `provider=Database.postgres.local implementation=${implementation.id} missing=${missing.join(',')}`);
        if (!object(config.physical) || Object.keys(config.physical).length !== 3) invalid('PHYSICAL_DECLARATION_INVALID');
        const resolved = new Map<string, string | number>();
        const field = (name: 'context' | 'image' | 'maxConnections'): string | number | undefined => {
          const declaration = config[name];
          if (!isApplicationConfigurationBinding(declaration)) return declaration as string | number | undefined;
          if (declaration.kind !== 'config' || declaration.source !== 'environment'
            || declaration.valueType !== (name === 'maxConnections' ? 'integer' : 'string')
            || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(declaration.reference)) invalid('CONFIGURATION_SOURCE_INVALID');
          const raw = configurationEnvironment[declaration.reference];
          const value = raw === undefined ? declaration.default : name === 'maxConnections'
            ? (/^[1-9][0-9]*$/u.test(raw) ? Number(raw) : undefined) : raw;
          if (value === undefined || (name === 'maxConnections' ? !Number.isSafeInteger(value)
            : typeof value !== 'string' || !value)) invalid('CONFIGURATION_SOURCE_UNRESOLVED');
          if (raw !== undefined) resolved.set(declaration.reference, value as string | number);
          return value as string | number;
        };
        const context = field('context'), image = field('image');
        const maxConnections = config.maxConnections === undefined ? undefined : field('maxConnections');
        const physical = config.physical;
        if (typeof context !== 'string' || !context || typeof image !== 'string'
          || typeof physical.port !== 'number' || typeof physical.containerName !== 'string'
          || typeof physical.volumeName !== 'string') invalid('PHYSICAL_DECLARATION_INVALID');
        const source = (name: 'administratorCredential' | 'runtimeCredential'): LocalNativeCredentialSource => {
          const declaration = config[name];
          if (declaration === undefined) return { source: 'generated' };
          if (!isApplicationConfigurationBinding(declaration) || declaration.kind !== 'secret'
            || declaration.source !== 'environment' || declaration.required !== true
            || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(declaration.reference)) invalid('CREDENTIAL_SOURCE_INVALID');
          return { source: 'environment', reference: declaration.reference };
        };
        const administratorCredential = source('administratorCredential');
        const runtimeCredential = source('runtimeCredential');
        const artifactRoot = join(privateArtifactRoot, createHash('sha256').update(implementation.id).digest('hex'));
        bindings.push({ implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
          resources: { implementationId: implementation.id, context, image, port: physical.port,
            containerName: physical.containerName, volumeName: physical.volumeName,
            ...(maxConnections === undefined ? {} : { maxConnections: maxConnections as number }),
            credentialFile: join(artifactRoot, 'administrator-password'),
            runtimeBootstrap: { credentialFile: join(artifactRoot, 'runtime-password'),
              scriptFile: join(artifactRoot, 'runtime-bootstrap.sh') } },
          administratorCredential, runtimeCredential,
          configuration: [...resolved].map(([reference, value]) => ({ reference, value })) });
      }
      for (const node of nodes) {
        const config = object(node.config) ? node.config : undefined;
        const authority = object(config?.assemblyBinding) ? config.assemblyBinding : undefined;
        const binding = plan.bindings.find(candidate => candidate.id === authority?.bindingId);
        const implementation = plan.implementations.find(candidate => candidate.id === authority?.implementationId);
        if (authority?.apiVersion !== 'archimancy.assemblyBinding/v1alpha1'
          || authority.profile !== profile || authority.profileDigest !== plan.profile.digest
          || !binding || !implementation || binding.implementation !== implementation.id
          || authority.configurationDigest !== implementation.identity.configurationDigest
          || selected.some(entry => entry.bindingId === binding.id)) invalid('SELECTED_BINDING_INVALID');
        const native = object(config?.transactionalDatabase) ? config.transactionalDatabase : undefined;
        const bindingInput = bindings.find(candidate => candidate.implementationId === implementation.id);
        if (native?.kind !== 'local-postgres' || native.retention !== 'retain' || !bindingInput
          || native.context !== bindingInput.resources.context || native.image !== bindingInput.resources.image
          || canonicalJsonV1String(native.physical) !== canonicalJsonV1String({ port: bindingInput.resources.port,
            containerName: bindingInput.resources.containerName, volumeName: bindingInput.resources.volumeName })
          || !sameSelectedSource(native, implementation.configuration, 'administratorCredential')
          || !sameSelectedSource(native, implementation.configuration, 'runtimeCredential')) invalid('SELECTED_BINDING_INVALID');
        selected.push({ graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id,
          configurationDigest: implementation.identity.configurationDigest });
        members.push({ graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id,
          configurationDigest: implementation.identity.configurationDigest,
          physicalDeclarationDigest: digestApplicationDeploymentValue({ configuration: implementation.configuration,
            physical: bindingInput.resources, administratorCredential: bindingInput.administratorCredential,
            runtimeCredential: bindingInput.runtimeCredential }),
          physical: { image: bindingInput.resources.image, dockerContext: bindingInput.resources.context,
            containerName: bindingInput.resources.containerName, volumeName: bindingInput.resources.volumeName,
            loopbackPort: bindingInput.resources.port, artifactRoot: dirname(bindingInput.resources.credentialFile) },
          administratorCredentialSource: administratorCredentialFor(bindingInput),
          runtimeCredentialSource: runtimeCredentialFor(bindingInput) });
      }
      const workflowAllocations: ApplicationLocalHatchetAllocation[] = [];
      const managedWorkflows: NonNullable<LocalNativeSelectionIdentity['managedWorkflows']>[number][] = [];
      const objectAllocations: ApplicationLocalObjectStorageAllocation[] = [];
      const managedObjectStores: NonNullable<LocalNativeSelectionIdentity['managedObjectStores']>[number][] = [];
      const eventAllocations: ApplicationLocalJetStreamAllocation[] = [];
      const identityAllocations: ApplicationLocalOryAllocation[] = [];
      const managedIdentities: NonNullable<LocalNativeSelectionIdentity['managedIdentities']>[number][] = [];
      const actorAllocations: ApplicationLocalRivetEngineAllocation[] = [];
      const managedActorRuntimes: NonNullable<LocalNativeSelectionIdentity['managedActorRuntimes']>[number][] = [];
      const managedEventLogs: NonNullable<LocalNativeSelectionIdentity['managedEventLogs']>[number][] = [];
      const contexts = [...new Set(bindings.map(value => value.resources.context))];
      if (managedImplementations.length && contexts.length !== 1) invalid('MANAGED_CONTEXT_UNSUPPORTED');
      // The authority's own record preserves provider endpoints for this operation. A record taken
      // under another application or profile owns no endpoints here: it is ignored, and the authority's
      // selection comparison then reports SELECTION_CHANGED.
      const priorSelection = await readRecordedSelection?.(operationId);
      const recorded = priorSelection && priorSelection.application === configuredApplication && priorSelection.profile === profile
        ? priorSelection : undefined;
      const recordedObjects = new Map(recorded?.managedObjectStores?.map(member =>
        [managedIdentity(member.implementationId), member.physical.loopbackPort] as const));
      const recordedEvents = new Map(recorded?.managedEventLogs?.map(member =>
        [managedIdentity(member.implementationId), member.physical.loopbackPort] as const));
      const recordedIdentities = new Map(recorded?.managedIdentities?.map(member => [member.implementationId, member.allocation] as const));
      const recordedActorRuntimes = new Map(recorded?.managedActorRuntimes?.map(member => [member.implementationId, member.allocation.port] as const));
      const identityPorts = ({ kratos, hydra }: ApplicationLocalOryAllocation) => [
        kratos.publicPort, kratos.adminPort, ...(hydra ? [hydra.publicPort, hydra.adminPort] : []),
      ];
      const providerExclusions = [...localRuntimeListenerHostPolicy.excludedPorts, ...recordedObjects.values(),
        ...recordedEvents.values(), ...[...recordedIdentities.values()].flatMap(identityPorts), ...recordedActorRuntimes.values()];
      const objectIdentities = managedImplementations
        .filter(implementation => implementation.identity.provider.export === 'ObjectStorage.s3')
        .map(implementation => managedIdentity(implementation.id));
      const eventIdentities = managedImplementations
        .filter(implementation => implementation.identity.provider.export === 'EventLog.jetStream')
        .map(implementation => managedIdentity(implementation.id));
      const bindingPorts = bindings.map(binding => binding.resources.port);
      const providerPlacement = await placeObservedPorts({
        excluded: providerExclusions,
        observe: observeHeldListenerPreferences,
        compute: excluded => {
          const taken = [...excluded, ...bindingPorts];
          const workflows = new Map(managedImplementations
            .filter(implementation => implementation.identity.provider.export === 'WorkflowEngine.hatchet')
            .map(implementation => {
              const ports = localNativeHatchetPorts(managedIdentity(implementation.id), implementation.configuration, taken);
              taken.push(ports.databasePort, ports.apiPort, ports.grpcPort);
              return [implementation.id, ports] as const;
            }));
          const objects = new Map(objectIdentities.map(identity => {
            const port = localNativeObjectStoragePort(identity, taken, recordedObjects.get(identity));
            taken.push(port);
            return [identity, port] as const;
          }));
          const events = localNativeJetStreamPorts(eventIdentities, taken, recordedEvents);
          const ports = [...[...workflows.values()].flatMap(({ databasePort, apiPort, grpcPort }) => [databasePort, apiPort, grpcPort]),
            ...objects.values(), ...events.values()];
          return { workflows, objects, events, ports };
        },
        portsOf: placement => placement.ports,
      });
      const workflowPorts = providerPlacement.workflows, objectPorts = providerPlacement.objects, jetStreamPorts = providerPlacement.events;
      for (const implementation of managedImplementations) {
        const references = plan.bindings.filter(value => value.implementation === implementation.id);
        for (const binding of references) {
          const matches = graph.nodes.filter((node): node is ApplicationProviderNode => node.kind === 'provider'
            && object(node.config) && object(node.config.assemblyBinding) && node.config.assemblyBinding.bindingId === binding.id);
          const node = matches[0];
          if (matches.length !== 1 || !node) invalid('SELECTED_BINDING_INVALID');
          selected.push({ graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id,
            configurationDigest: implementation.identity.configurationDigest });
        }
        if (implementation.identity.provider.export === 'WorkflowEngine.hatchet') {
          const context = contexts[0], binding = references[0], chosen = selected.find(value => value.bindingId === binding?.id);
          if (!context || !binding || !chosen || !process.getuid || !process.getgid) invalid('SELECTED_BINDING_INVALID');
          const identity = managedIdentity(implementation.id);
          const physical = workflowPorts.get(implementation.id);
          if (!physical) invalid('SELECTED_BINDING_INVALID');
          const allocation: ApplicationLocalHatchetAllocation = { implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
            context, postgresImage: localHatchetPostgresImage, liteImage: localHatchetLiteImage,
            networkName: `archimancy-hatchet-${identity}`, databaseAlias: 'hatchet-db', databaseVolumeName: `archimancy-hatchet-${identity}-data`,
            databaseContainerName: `archimancy-hatchet-${identity}-database`, liteContainerName: `archimancy-hatchet-${identity}-engine`,
            ...physical,
            artifactDirectory: join(privateArtifactRoot, `hatchet-${identity}`), artifactUid: process.getuid(), artifactGid: process.getgid(),
            tokenLifetimeSeconds: 90 * 24 * 60 * 60, operationalDatabase: { maxConnections: 500, poolMaxConnections: 50, queueMaxConnections: 50, ddlMaxConnections: 5 } };
          workflowAllocations.push(allocation);
          managedWorkflows.push({ ...chosen, physicalDeclarationDigest: digestApplicationDeploymentValue({ configuration: implementation.configuration, physical: allocation }), allocation });
          continue;
        }
        if (implementation.identity.provider.export === 'ObjectStorage.s3') {
          const context = contexts[0], binding = references[0], chosen = selected.find(value => value.bindingId === binding?.id);
          if (!context || !binding || !chosen) invalid('SELECTED_BINDING_INVALID');
          const identity = managedIdentity(implementation.id);
          const configuration = object(implementation.configuration) ? implementation.configuration : undefined;
          const provisioning = object(configuration?.provisioning) ? configuration.provisioning : undefined;
          const fixedCapacityBacking = selectedFixedCapacityBacking(provisioning?.storageSize,
            privateArtifactRoot, implementation.id, context);
          const allocation: ApplicationLocalObjectStorageAllocation = { implementationId: implementation.id,
            configurationDigest: implementation.identity.configurationDigest, context, image: localSeaweedFsImage,
            containerName: `archimancy-objects-${identity}`, volumeName: `archimancy-objects-${identity}-data`,
            port: objectPorts.get(identity) ?? invalid('SELECTED_BINDING_INVALID'),
            artifactDirectory: join(privateArtifactRoot, `objects-${identity}`),
            ...(fixedCapacityBacking ? { fixedCapacityBacking } : {}) };
          objectAllocations.push(allocation);
          managedObjectStores.push({ ...chosen, physicalDeclarationDigest: digestApplicationDeploymentValue({
            configuration: implementation.configuration, physical: allocation }),
            physical: { image: allocation.image, dockerContext: allocation.context, containerName: allocation.containerName,
              volumeName: allocation.volumeName, loopbackPort: allocation.port, artifactRoot: allocation.artifactDirectory,
              ...(fixedCapacityBacking ? { fixedCapacityBacking } : {}) } });
          continue;
        }
        if (implementation.identity.provider.export === 'ActorRuntime.rivet') {
          const context = contexts[0], binding = references[0], chosen = selected.find(value => value.bindingId === binding?.id);
          if (!context || !binding || !chosen) invalid('SELECTED_BINDING_INVALID');
          const identity = managedIdentity(implementation.id);
          const port = await placeObservedPorts({
            excluded: [...providerExclusions, ...bindingPorts, ...providerPlacement.ports, ...identityAllocations.flatMap(identityPorts),
              ...actorAllocations.map(value => value.port)],
            observe: observeHeldListenerPreferences,
            compute: excluded => localNativeRivetEnginePort(identity, excluded, recordedActorRuntimes.get(implementation.id)),
            portsOf: placed => [placed] });
          const actorPool = object(implementation.configuration) && typeof implementation.configuration.pool === 'string'
            ? implementation.configuration.pool : undefined;
          const additionalPools = [...new Set(plan.dependencies
            .filter(edge => edge.slot === 'actor-runtime' && edge.dependency === implementation.id)
            .map(edge => plan.implementations.find(candidate => candidate.id === edge.consumer))
            .filter(candidate => candidate?.identity.provider.package === '@archimancy/archimancy'
              && (candidate.identity.provider.export === 'EventLog.rivet'
                || candidate.identity.provider.export === 'WorkflowEngine.rivet')
              && candidate.lifecycle === 'application')
            .map(candidate => object(candidate?.configuration) ? candidate?.configuration.pool : undefined)
            .filter((pool): pool is string => typeof pool === 'string' && pool !== actorPool))].sort();
          const allocation: ApplicationLocalRivetEngineAllocation = { implementationId: implementation.id,
            configurationDigest: implementation.identity.configurationDigest, context, image: localRivetEngineImage,
            containerName: `archimancy-actors-${identity}`, volumeName: `archimancy-actors-${identity}-data`, port,
            artifactDirectory: join(privateArtifactRoot, `actors-${identity}`),
            ...(additionalPools.length ? { additionalPools } : {}) };
          actorAllocations.push(allocation);
          managedActorRuntimes.push({ ...chosen, physicalDeclarationDigest: digestApplicationDeploymentValue({
            configuration: implementation.configuration, physical: allocation }), allocation });
          continue;
        }
        if (applicationLocalOryProvisioned(implementation)) {
          const context = contexts[0], binding = references[0], chosen = selected.find(value => value.bindingId === binding?.id);
          if (!context || !binding || !chosen) invalid('SELECTED_BINDING_INVALID');
          const identity = managedIdentity(implementation.id);
          const configuration = object(implementation.configuration) ? implementation.configuration : undefined;
          const infrastructure = object(configuration?.infrastructure) ? configuration.infrastructure : undefined;
          const spec = object(infrastructure?.spec) ? infrastructure.spec : undefined;
          const retained = recordedIdentities.get(implementation.id);
          const recordedPorts = retained ? [
            retained.kratos.publicPort, retained.kratos.adminPort, retained.hydra?.publicPort, retained.hydra?.adminPort,
          ] as const : undefined;
          const [kratosPublic, kratosAdmin, hydraPublic, hydraAdmin] = await placeObservedPorts({
            excluded: [...providerExclusions, ...bindingPorts, ...providerPlacement.ports, ...identityAllocations.flatMap(identityPorts)],
            observe: observeHeldListenerPreferences,
            compute: excluded => localNativeOryPorts(identity, excluded, recordedPorts),
            portsOf: ports => ports.filter((port): port is number => port !== undefined) });
          const service = (name: string, image: string, publicPort: number, adminPort: number) => ({ image,
            containerName: `archimancy-identity-${identity}-${name}`, volumeName: `archimancy-identity-${identity}-${name}-data`, publicPort, adminPort });
          const allocation: ApplicationLocalOryAllocation = { implementationId: implementation.id,
            configurationDigest: implementation.identity.configurationDigest, context,
            artifactDirectory: join(privateArtifactRoot, `identity-${identity}`),
            kratos: service('kratos', localOryKratosImage, kratosPublic, kratosAdmin),
            ...(spec?.hydra !== undefined ? { hydra: service('hydra', localOryHydraImage,
              hydraPublic ?? invalid('SELECTED_BINDING_INVALID'), hydraAdmin ?? invalid('SELECTED_BINDING_INVALID')) } : {}) };
          identityAllocations.push(allocation);
          managedIdentities.push({ ...chosen, physicalDeclarationDigest: digestApplicationDeploymentValue({ configuration: implementation.configuration, physical: allocation }), allocation });
          continue;
        }
        if (implementation.identity.provider.export !== 'EventLog.jetStream') continue;
        const context = contexts[0], binding = references[0], chosen = selected.find(value => value.bindingId === binding?.id);
        if (!context || !binding || !chosen) invalid('SELECTED_BINDING_INVALID');
        const identity = managedIdentity(implementation.id);
        const configuration = object(implementation.configuration) ? implementation.configuration : undefined;
        const fixedCapacityBacking = selectedFixedCapacityBacking(configuration?.storageSize,
          privateArtifactRoot, implementation.id, context);
        const port = jetStreamPorts.get(identity);
        if (port === undefined) invalid('SELECTED_BINDING_INVALID');
        const allocation: ApplicationLocalJetStreamAllocation = { implementationId: implementation.id,
          configurationDigest: implementation.identity.configurationDigest, context, image: localNatsJetStreamImage,
          containerName: `archimancy-events-${identity}`, volumeName: `archimancy-events-${identity}-data`,
          port,
          ...(fixedCapacityBacking ? { fixedCapacityBacking } : {}) };
        eventAllocations.push(allocation);
        managedEventLogs.push({ ...chosen, physicalDeclarationDigest: digestApplicationDeploymentValue({
          configuration: implementation.configuration, physical: allocation }),
          physical: { image: allocation.image, dockerContext: allocation.context, containerName: allocation.containerName,
            volumeName: allocation.volumeName, loopbackPort: allocation.port,
            ...(fixedCapacityBacking ? { fixedCapacityBacking } : {}) } });
      }
      for (const binding of plan.bindings) {
        const implementation = [...externalImplementations, ...inProcessImplementations, ...schedulers]
          .find(candidate => candidate.id === binding.implementation);
        if (!implementation) continue;
        const matches = graph.nodes.filter((node): node is ApplicationProviderNode => {
          if (node.kind !== 'provider') return false;
          const authority = object(node.config) && object(node.config.assemblyBinding)
            ? node.config.assemblyBinding : undefined;
          return authority?.bindingId === binding.id;
        });
        const [match] = matches;
        if (matches.length !== 1 || !match) invalid('SELECTED_BINDING_INVALID');
        selected.push({ graphNodeId: match.id, bindingId: binding.id,
          implementationId: implementation.id,
          configurationDigest: implementation.identity.configurationDigest });
      }
      assertLocalNativeHatchetPortSeparation(workflowAllocations, [
        ...bindings.map(binding => ({ implementationId: binding.implementationId, port: binding.resources.port })),
        ...objectAllocations.map(allocation => ({ implementationId: allocation.implementationId, port: allocation.port })),
        ...eventAllocations.map(allocation => ({ implementationId: allocation.implementationId, port: allocation.port })),
        ...identityAllocations.flatMap(allocation => identityPorts(allocation).map(port => ({ implementationId: allocation.implementationId, port }))),
        ...actorAllocations.map(allocation => ({ implementationId: allocation.implementationId, port: allocation.port })),
      ]);
      const compiled = compileApplicationImplementationExecutionRequirements(plan, [applicationLocalPostgresContributor(bindings),
        applicationLocalJetStreamContributor(eventAllocations), applicationLocalObjectStorageContributor(objectAllocations), applicationLocalHatchetContributor(workflowAllocations, { postgresImage: localHatchetPostgresImage, liteImage: localHatchetLiteImage }), applicationLocalOryContributor(identityAllocations), applicationLocalRivetEngineContributor(actorAllocations), applicationLocalManagedHostContributor()]);
      const issued = issueSelectedApplicationImplementationExecution({ graph: selectedSourceGraph, profile, selectedPlan: plan,
        requirements: compiled.artifact, requirementsDigest: compiled.digest, selected });
      if (!isIssuedSelectedApplicationImplementationExecution(issued, plan, compiled.artifact, compiled.digest)
        || compiled.artifact.contributions.length !== plan.implementations.length
        || compiled.artifact.requirements.length !== nativeImplementations.length * 2 + externalImplementations.length
          + inProcessImplementations.length + schedulers.length + eventAllocations.length * 2 + objectAllocations.length * 2 + workflowAllocations.length * 2 + identityAllocations.length * 2 + actorAllocations.length * 2 + managedImplementations.filter(value => value.identity.provider.export === 'ApplicationHost.managed').length) invalid('REQUIREMENTS_INCOMPLETE');
      const nativeIds = new Set(bindings.map(binding => binding.implementationId));
      const runtimeConnections = Object.freeze(applicationImplementationRuntimeConnections(graph, plan)
        .filter(connection => nativeIds.has(connection.implementationId)));
      // Physical authority names the selected source graph. Credentials also
      // bind to the exact materialized runtime graph lowered into workloads.
      // Compile only the coordinates declared by the selected workload. The
      // Local owner supplies and proves its source before application apply.
      const credentialMembers = [...externalImplementations, ...inProcessImplementations.filter(value => value.lifecycle === 'application')]
        .filter(value => value.privateRuntime?.credentials.length);
      const credentialSelection = credentialMembers.length
        ? issueSelectedApplicationImplementationExecution({ graph, profile, selectedPlan: plan,
          requirements: compiled.artifact, requirementsDigest: compiled.digest, selected,
          configuration: applicationImplementationConfigurationValues(plan, reference => configurationEnvironment[reference]) }) : undefined;
      const privateCredentials: ApplicationLocalPrivateCredentials[] = [];
      for (const implementation of credentialMembers) {
        if (!credentialSelection) throw new Error('LOCAL_PRIVATE_CREDENTIAL_SELECTION_UNISSUED');
        const proof = issueApplicationLocalPrivateCredentials({ selection: credentialSelection, implementationId: implementation.id,
          namespace: graph.metadata.namespace ?? 'default' });
        if (proof) privateCredentials.push(proof);
      }
      const unresolvedPrivate = applicationLocalPrivateRuntimeRefusals(plan, privateCredentials);
      if (unresolvedPrivate.size) unsupportedCohort(plan, classified, [], 'private-runtime-unsupported', unresolvedPrivate);
      // Run before source emission/packing/preflight, not at the end of a long
      // compile/start. Selection requires discovery; operators can call the same
      // host-only public probe before admission for a seconds-first health check.
      if ([...eventAllocations, ...objectAllocations].some(value => value.fixedCapacityBacking)) {
        if (closed) invalid('ISSUER_CLOSED');
        await fixedBackingHostPreflight.check();
        if (closed) invalid('ISSUER_CLOSED');
      }
      let workloads: Awaited<ReturnType<typeof compileApiLocalApplicationRuntime>> | undefined;
      let compiledRuntimeSources: string | undefined;
      if (graph.nodes.some(node => node.kind === 'server') || managedImplementations.length) {
        const runtimeSources = await localApplicationRuntimeSourceIdentity(graph, entrypoint, webArtifacts);
        compiledRuntimeSources = runtimeSources;
        // The child replays the authored profile before runtime pruning. The
        // selected role bootstrap also resolves declared non-secret references.
        const bootstrapReferences = selectedSourceGraph.nodes.flatMap(node => node.kind === 'authorityManifest'
          ? (node.profileRoleBootstrapDeclarations ?? []).flatMap(({ profile: declaredProfile, identity }) =>
            declaredProfile === profile ? [identity.idReference, identity.issuerReference, identity.subjectReference] : [])
          : []);
        const compilerConfiguration = input.admissionOnly ? configurationEnvironment : Object.freeze({
          ...applicationImplementationConfigurationValues(declaredPlan, reference => configurationEnvironment[reference]),
          ...localHostConfigurationOf(configurationEnvironment),
          ...Object.fromEntries(bootstrapReferences.map(reference => [reference, suppliedConfiguration[reference]])),
        });
        const cacheKey = () => digestApplicationDeploymentValue({ entrypoint, sourceBundleDigest, graphDigest: sourceGraphDigest, requirements: compiled.digest,
          externalConfiguration, privateConfiguration, privateCredentials, runtimeSources, retainedOutputBudgetBytes,
          ...(localRuntimeListenerHostPolicy.excludedPorts.length ? { listenerPortExclusions: localRuntimeListenerHostPolicy.excludedPorts } : {}),
          localRuntimeOutputReuse: localRuntimeOutputReuse ?? null });
        // The compiler refuses unless the snapshot it emits has exactly the
        // identity in this key, so a cached result never describes another
        // generation. A refused or failed compilation is never retained.
        outputReuseLifetime ??= outputReuseOwner.create(join(privateArtifactRoot, 'output-placement'));
        const outputReuse = await outputReuseLifetime;
        if (closed) invalid('ISSUER_CLOSED');
        reproveQueryInput?.();
        const previous = refresh?.previous.workloads;
        const artifactRefresh = refresh && previous && requireRootQueryBaseline
          ? { previous, build: createLocalNativeQueryBuildRunner(privateArtifactRoot, { entrypoint, compositionName, profile },
            refresh.lease, refresh.assertCurrent), ...(refresh.observe ? { observe: refresh.observe } : {}) } : undefined;
        const needsLocalResourceAuthority = workflowAllocations.length > 0
          || plan.implementations.some(value =>
            value.identity.capability.interface === 'WorkflowEngine@v1alpha1'
            || value.identity.capability.interface === 'WorkflowGateway@v1alpha1');
        const compileRuntime = () => compileApiLocalApplicationRuntime({
          entrypoint, compositionName, profile, compilerSignal: compilerCancellation.signal,
          privateArtifactRoot, outputReuseLifetime: outputReuse, ...(requireRootQueryBaseline ? { requireRootQueryBaseline } : {}), retainedOutputBudgetBytes, localRuntimePreflightHostPolicy, localRuntimeCompilerHostPolicy, localRuntimeListenerHostPolicy, configurationEnvironment: compilerConfiguration,
          ...selectWebArtifacts(declaredWebArtifactRoot),
          sourceBundleDigest, ...(candidate || input.localRuntimeCompileCache === false ? {} : { discoveryReuse }),
          sourceGraphDigest, ...(sourceGraphFingerprint?.graphDigest === sourceGraphDigest ? { sourceGraphFingerprint } : {}), sourcePlanDigest: digestApplicationDeploymentValue(declaredPlan), graph, plan, requirements: compiled.artifact, requirementsDigest: compiled.digest,
          ...(artifactRefresh ? { artifactRefresh } : {}),
          externalConfiguration, privateConfiguration, privateCredentials, observeHeldListenerPreferences, ...(credentialSelection ? { privateCredentialSelection: credentialSelection } : {}), ...(needsLocalResourceAuthority ? { localResourceAuthorityModule: fileURLToPath(new URL(`./local-resource-authority-process.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`, import.meta.url)) } : {}), expectedRuntimeSourceIdentity: runtimeSources }).catch(compilerFailed);
          // Cached generations reuse parser work only for entries whose exact
          // bytes and import closure are still proved. Mutable resolution
          // requires a fresh parser check.
        const revalidate = (value: Awaited<ReturnType<typeof compileRuntime>>, cacheHit: boolean) =>
          observeCompilationPhase('cache-revalidation', () => assertApiLocalApplicationRuntimeConfiguration(value,
            { mode: cacheHit ? 'retained' : 'integrity-only', hostPolicy: localRuntimePreflightHostPolicy, compilerSignal: compilerCancellation.signal }));
        // A runtime-only input can change without changing discovery bytes.
        // Prepared installs reprove each artifact against their own resolver.
        workloads = artifactRefresh || candidate ? await runtimeCompilations.run(async () => {
          const value = await compileRuntime();
          await revalidate(value, false);
          return value;
        }) : await runtimeCompilations.get(cacheKey(), compileRuntime, revalidate, recordCompilationCacheDecision);
        reproveQueryInput?.();
      }
      const managedHosts = managedImplementations.filter(value => value.identity.provider.export === 'ApplicationHost.managed');
      if (managedHosts.length && (!workloads || managedHosts.length !== 1
        || workloads.processes.filter(value => value.props.environmentNames.includes('HOST')).length !== 1)) invalid('MANAGED_HOST_ARTIFACT_UNRESOLVED');
      if ((eventAllocations.length || objectAllocations.length || workflowAllocations.length || actorAllocations.length) && !workloads?.processes.length) invalid('COHORT_UNSUPPORTED', 'selection=managed-provider-workloads-missing');
      const applicationPlan = compileSelectedLocalAlchemyApplicationPlan({ graph, profile, workspaceRoot,
        implementationPlan: plan, requirements: compiled.artifact, requirementsDigest: compiled.digest,
        ...(workloads ? { workloads } : {}) });
      const physicalResourceIds = applicationPlan.physical.nodes.map(node => node.deploymentNodeId).sort();
      // The qualified named adapter retains .data and declares image/mount
      // siblings. Direct-bind/replacement adapters need their own exact inventory.
      const backingResourceCount = [...eventAllocations, ...objectAllocations]
        .filter(value => value.fixedCapacityBacking !== undefined).length * 2;
      if (physicalResourceIds.length !== bindings.length * 2 + eventAllocations.length * 3 + objectAllocations.length * 3 + workflowAllocations.length * 6 + identityAllocations.reduce((count, value) => count + (value.hydra ? 7 : 4), 0) + actorAllocations.length * 3 + backingResourceCount + (workloads?.contribution.nodes.length ?? 0)
        || applicationPlan.target.lifecycleAuthority !== 'alchemy'
        || applicationPlan.physical.nodes.some(node => node.lifecycle.ownership !== 'application')) invalid('ALCHEMY_PLAN_INCOMPLETE');
      if (workloads && workflowAllocations.length) {
        assertLocalNativeHatchetPortSeparation(workflowAllocations, applicationLocalRuntimeListenerPorts(workloads)
          .map(port => ({ implementationId: 'application-listener', port })));
      }
      const workloadDigest = workloads ? digestApplicationDeploymentValue(workloads) : undefined;
      const applicationPlanDigest = digestApplicationDeploymentValue(applicationPlan);
      const executionMaterialization: LocalNativeFreshExecutionMaterialization = Object.freeze({
        apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1',
        selectedPlanDigest: compiled.artifact.implementationPlanDigest,
        requirementsDigest: compiled.digest,
        runtimeConnections,
        ...(eventAllocations.length ? { managedEventLogs: Object.freeze(eventAllocations.map(value => Object.freeze({ ...value }))) } : {}),
        ...(workflowAllocations.length ? { managedWorkflows: Object.freeze(workflowAllocations.map(value => Object.freeze({ ...value, operationalDatabase: Object.freeze({ ...value.operationalDatabase }) }))) } : {}),
        ...(objectAllocations.length ? { managedObjectStores: Object.freeze(objectAllocations.map(value => Object.freeze({ ...value }))) } : {}),
        ...(identityAllocations.length ? { managedIdentities: Object.freeze(identityAllocations) } : {}),
        ...(actorAllocations.length ? { managedActorRuntimes: Object.freeze(actorAllocations.map(value => Object.freeze({ ...value }))) } : {}),
        ...(workloadDigest ? { workloadDigest } : {}),
        localPostgres: Object.freeze(bindings.map(binding => Object.freeze({
          implementationId: binding.implementationId,
          configurationDigest: binding.configurationDigest,
          resources: Object.freeze({ ...binding.resources,
            ...(binding.resources.runtimeBootstrap ? { runtimeBootstrap: Object.freeze({
              ...binding.resources.runtimeBootstrap,
            }) } : {}) }),
          administratorCredential: Object.freeze({ ...binding.administratorCredential }),
          runtimeCredential: Object.freeze({ ...binding.runtimeCredential }),
        })).sort((left, right) => left.implementationId.localeCompare(right.implementationId))),
      });
      const selection: LocalNativeSelectionIdentity = { application: configuredApplication, profile,
        ...(managedEventLogs.length ? { managedEventLogs: Object.freeze(managedEventLogs.map(value => Object.freeze(value))) } : {}),
        ...(managedWorkflows.length ? { managedWorkflows: Object.freeze(managedWorkflows) } : {}),
        ...(managedObjectStores.length ? { managedObjectStores: Object.freeze(managedObjectStores.map(value => Object.freeze(value))) } : {}),
        ...(managedIdentities.length ? { managedIdentities: Object.freeze(managedIdentities.map(value => Object.freeze(value))) } : {}),
        ...(managedActorRuntimes.length ? { managedActorRuntimes: Object.freeze(managedActorRuntimes.map(value => Object.freeze(value))) } : {}),
        selectedPlanDigest: compiled.artifact.implementationPlanDigest,
        applicationPlanDigest,
        executionMaterializationDigest: digestApplicationDeploymentValue(executionMaterialization), physicalResourceIds,
        ...(workloads && workloadDigest ? { workloads: { digest: workloadDigest,
          physicalResourceIds: workloads.contribution.nodes.map(node => node.id).sort(),
          processResourceIds: workloads.processes.map(value => value.nodeId).sort(),
          migrationResourceIds: workloads.migrations.map(value => value.nodeId).sort(),
          consumerResourceIds: (workloads.consumers ?? []).map(value => value.nodeId).sort(),
          listenerPorts: applicationLocalRuntimeListenerPorts(workloads),
          ...(workloads.localResourceAuthority ? { localResourceAuthority: Object.freeze({ ...workloads.localResourceAuthority }) } : {}) } } : {}),
        requirementsDigest: compiled.digest,
        ...(prunedImplementations.length ? { prunedImplementations: Object.freeze(prunedImplementations.map(value =>
          Object.freeze({ implementationId: value.id, provider: value.provider, lifecycle: value.lifecycle }))) } : {}),
        freshObservation: { genericSupervisorRecordPaths },
        cohortDigest: digestApplicationDeploymentValue({ graphDigest: issued.graphDigest,
          sourceBundleDigest,
          resolvedGraphDigest: sourceGraphDigest,
          ...(localRuntimeListenerHostPolicy.excludedPorts.length ? { listenerPortExclusions: localRuntimeListenerHostPolicy.excludedPorts } : {}),
          planDigest: compiled.artifact.implementationPlanDigest,
          applicationPlanDigest,
          requirementsDigest: compiled.digest, members, managedEventLogs, managedObjectStores, managedWorkflows, ...(managedIdentities.length ? { managedIdentities } : {}),
          ...(managedActorRuntimes.length ? { managedActorRuntimes } : {}), prunedImplementations }), members };
      const source = await inspectReleasedV071NativeSource({ snapshotRoot: input.releasedSnapshotRoot,
        application: configuredApplication, environment: input.environment });
      if (source.state === 'unqualified') throw new Error(`LOCAL_NATIVE_RELEASED_SOURCE_UNQUALIFIED: ${source.reason}`);
      const compilerExecution = Object.freeze({
        privateArtifactRoot,
        selectedPlan: plan,
        selectionAuthority: issued,
        requirements: compiled.artifact,
        requirementsDigest: compiled.digest,
        contributions: Object.freeze(compiled.artifact.contributions
          .filter(entry => nativeIds.has(entry.implementation.id))
          .map(entry => Object.freeze({ implementationId: entry.implementation.id,
            contribution: entry.contribution }))),
        runtimeConnections,
        ...(workloads ? { workloads, processManifest: applicationLocalProcessManifestEntries(graph, workloads.processes) } : {}),
        artifactDirectories: Object.freeze(bindings.map(binding => Object.freeze({
          implementationId: binding.implementationId,
          directory: dirname(binding.resources.credentialFile),
        })).sort((left, right) => left.implementationId.localeCompare(right.implementationId))),
      });
      if (closed) invalid('ISSUER_CLOSED');
      latestWorkloads = workloads;
      if (workloads && outputReuseLifetime) {
        const owner = await outputReuseLifetime, rootWorkloads = workloads;
        if (owner.generations) {
          if (!compiledRuntimeSources) invalid('RUNTIME_SOURCE_IDENTITY_REQUIRED');
          const assertSelection = localRuntimeOutputReuse === 'eligible-http-and-query'
            ? captureLocalNativeQuerySelectionGuard(compilerExecution, sourceInput, compiledRuntimeSources,
            () => localApplicationRuntimeSourceIdentity(graph, entrypoint, webArtifacts), async () => {
              if (closed) invalid('ISSUER_CLOSED');
              if (revision) await revision.assertCurrent();
              await prepareApplicationStart(rootWorkloads);
              if (closed) invalid('ISSUER_CLOSED');
            }, () => {
              if (closed) throw querySelectionFailure('issuer-closed');
              if (!reproveQueryInput) throw querySelectionFailure('origin');
              reproveQueryInput();
            }) : undefined;
          type QueryHooks = NonNullable<Parameters<typeof registerLocalNativeGenerationRetirement>[5]>;
          const makeQueryHooks = (activeCompiler: LocalNativeCompilerExecutionAuthority,
            activeWorkloads: typeof rootWorkloads, allowedQueryId?: string): QueryHooks => {
            const reproveSelection = assertSelection;
            if (!reproveSelection) throw querySelectionFailure('origin');
            const currentRoot = () => assertLocalNativeQueryServingRoot(activeCompiler, activeWorkloads);
            const facades = new Map<string, LocalNativeQueryCompiler>();
            // Current Ready position is checked separately from the historical
            // core's original lease/source fences. Do not capture this position
            // inside the reusable compiler or historical byte owners.
            const inCurrentRoot = <T>(use: () => Promise<T>): Promise<T> => {
              const work = runtimeCompilations.run(async () => {
                currentRoot(); const result = await use(); currentRoot(); return result;
              });
              queryUses.add(work);
              void work.then(() => queryUses.delete(work),() => queryUses.delete(work)); return work;
            };
            return {
            select: (candidate,assertCurrent) => inCurrentRoot(async () => {
              await assertCurrent(); await reproveSelection(); await assertCurrent();
              const entry = [...queryPreparations].find(value => value.workloads === rootWorkloads && value.token === candidate && value.compiler === activeCompiler);
              if (!entry || allowedQueryId !== undefined && entry.queryId !== allowedQueryId&&!entry.rootLifetime) throw querySelectionFailure('origin');
              const prepared = await observeCompilationPhase('query-reproof', () => reproveApiLocalQueryQualificationCandidate(rootWorkloads,candidate)).catch(queryFailed);
              await assertCurrent(); await reproveSelection(); await assertCurrent();
              // The root compiler already preflighted exactly the edited
              // gateways. The legacy single-query facade keeps full admission.
              if (!entry.rootLifetime) await observeCompilationPhase('query-full-preflight', () => assertApiLocalApplicationRuntimeConfiguration(prepared,{mode:'full',hostPolicy:localRuntimePreflightHostPolicy,compilerSignal:compilerCancellation.signal}));
              await assertCurrent(); await reproveSelection(); await assertCurrent();
              // Re-enter maintained Alchemy lowering with the complete nominal
              // prepared workload. Provider topology and all private allocations
              // remain those of this exact source-issued native selection.
              const nextPlan = compileSelectedLocalAlchemyApplicationPlan({ graph,profile,workspaceRoot,
                implementationPlan:plan,requirements:compiled.artifact,requirementsDigest:compiled.digest,workloads:prepared });
              const nextIds = nextPlan.physical.nodes.map(node => node.deploymentNodeId).sort();
              if (canonicalJsonV1String(nextIds) !== canonicalJsonV1String(physicalResourceIds)) throw querySelectionFailure('selection');
              // The selected lowerer has re-proved this nominal, recursively
              // frozen workload. Reuse its digest only in this synchronous block;
              // filesystem, selection/currentness and authority checks stay fresh.
              const preparedWorkloadDigest = digestApplicationDeploymentValue(prepared);
              const nextMaterialization = Object.freeze({ ...executionMaterialization,workloadDigest:preparedWorkloadDigest });
              const nextSelection: LocalNativeSelectionIdentity = Object.freeze({ ...selection,
                applicationPlanDigest:digestApplicationDeploymentValue(nextPlan),
                executionMaterializationDigest:digestApplicationDeploymentValue(nextMaterialization),
                workloads:Object.freeze({ digest:preparedWorkloadDigest,
                  physicalResourceIds:prepared.contribution.nodes.map(node => node.id).sort(),
                  processResourceIds:prepared.processes.map(value => value.nodeId).sort(),
                  migrationResourceIds:prepared.migrations.map(value => value.nodeId).sort(),
                  consumerResourceIds:(prepared.consumers ?? []).map(value => value.nodeId).sort(),
                  listenerPorts:applicationLocalRuntimeListenerPorts(prepared),
                  ...(prepared.localResourceAuthority ? {localResourceAuthority:Object.freeze({...prepared.localResourceAuthority})} : {}) }),
                cohortDigest:digestApplicationDeploymentValue({ kind:'native-query-body-update',baseline:selection.cohortDigest,workloads:preparedWorkloadDigest }) });
              const nextCompiler = Object.freeze({ ...compilerExecution,workloads:prepared });
              registerLocalNativeGenerationRetirement(nextCompiler,current => runtimeCompilations.run(async () => {
                await current(); await reproveSelection(); await current();
                await commitApiLocalQueryQualificationCandidate(rootWorkloads,candidate,current).catch(queryFailed);
                if(entry.rootLifetime)await entry.rootLifetime.adoptSourceAfterReady(entry.runtimeCandidate,current).catch(queryFailed);
                await current();
                const previous = committedQueryPreparation;
                if (previous && previous !== entry) await retirePreparation(previous);
                await current(); committedQueryPreparation = entry;
              }),reproveSelection,undefined,undefined,makeQueryHooks(nextCompiler,prepared,entry.queryId),queryServingLineage);
              // Legacy facades keep the same-query guard. The optional root
              // facade independently permits only the same committed artifact
              // set until complete cross-gateway serving overlays are qualified.
              await assertCurrent(); await reproveSelection(); await assertCurrent();
              return Object.freeze({operationId,selection:nextSelection,migration:source.migration,
                executionMaterialization:nextMaterialization,compilerExecution:nextCompiler});
            }),
            ...(localDevQueryRefresh === 'root-query-body' && allowedQueryId === undefined ? {
              primeBound: (assertCurrent: () => Promise<void>) => runtimeCompilations.run(async () => {
                await assertCurrent(); await reproveSelection(); await assertCurrent();
                const lifetime = await startRootQueryCompiler(rootWorkloads, reproveSelection, assertCurrent, 'bound');
                await assertCurrent(); await reproveSelection(); await assertCurrent();
                return Object.freeze({ retireCompiler: () => lifetime.retireCompiler().catch(queryFailed) });
              }),
            } : {}),
            openRoot:(assertCurrent,lease)=>inCurrentRoot(async()=>{
              if(localDevQueryRefresh!=='root-query-body')throw querySelectionFailure('selection');
              await assertCurrent();await reproveSelection();await assertCurrent();
              const lifetime=await startRootQueryCompiler(rootWorkloads,reproveSelection,assertCurrent);
              boundPrimedCompilers.delete(lifetime);
              await assertCurrent();await reproveSelection();await assertCurrent();
              const build = createLocalNativeQueryBuildRunner(privateArtifactRoot, { entrypoint, compositionName, profile }, lease,
                async () => currentRoot());
              const facade:LocalNativeRootQueryCompiler=Object.freeze({
                requestNext:()=>inCurrentRoot(async()=>{
                  await assertCurrent();await reproveSelection();await assertCurrent();const result=await lifetime.requestNext(build).catch(queryFailed);await assertCurrent();await reproveSelection();await assertCurrent();
                  if(result.kind!=='root-query-native-candidate')return result;
                  queryCandidates.set(result.candidate,{workloads:rootWorkloads,queryId:result.queryNodeId,compiler:activeCompiler,rootLifetime:lifetime,runtimeCandidate:result.candidate});
                  return Object.freeze({kind:'candidate',candidate:result.candidate});
                }),
                retireCompiler:()=>lifetime.retireCompiler().catch(queryFailed),
                observation:lifetime.observation,
              });return facade;
            }),
            open: (queryId,assertCurrent) => {
              try { currentRoot(); if (allowedQueryId !== undefined && queryId !== allowedQueryId) throw querySelectionFailure('selection'); }
              catch (cause) { return Promise.reject(cause); }
              let starts = queryCompilerStarts.get(rootWorkloads);
              if (!starts) { starts = new Map(); queryCompilerStarts.set(rootWorkloads,starts); }
              let starting = starts.get(queryId);
              if (!starting && starts.size >= 16) return Promise.reject(querySelectionFailure('selection'));
              if (!starting) {
                starting = runtimeCompilations.run(async () => {
                  await assertCurrent(); await reproveSelection(); await assertCurrent();
                  currentRoot();
                  const lifetime = await createApiLocalQueryCompilerLifetime(rootWorkloads,queryId,async () => {
                    await assertCurrent(); await reproveSelection(); await assertCurrent(); return rootWorkloads;
                  },compilerCancellation.signal,localRuntimeCompilerHostPolicy).catch(queryFailed);
                  // Keep before initialize/post-await fences: even a late
                  // refusal owns an allocation/group and must join issuer close.
                  queryCompilers.add(lifetime); queryCompilerRoots.set(lifetime,rootWorkloads);
                  await assertCurrent(); await reproveSelection(); await assertCurrent();
                  await lifetime.initialize().catch(queryFailed);
                  await assertCurrent(); await reproveSelection(); await assertCurrent();
                  return Object.freeze({
                    request: (source: string) => runtimeCompilations.run(async () => {
                      await assertCurrent(); await reproveSelection(); await assertCurrent();
                      const candidate = await observeCompilationPhase('query-compiler-request', () => lifetime.request(source)).catch(queryFailed);
                      await assertCurrent(); await reproveSelection(); await assertCurrent();
                      if (!candidate || typeof candidate !== 'object') throw querySelectionFailure('origin');
                      return candidate;
                    }),
                    observation:lifetime.observation,
                  });
                });
                starts.set(queryId,starting); void starting.catch(() => {});
              }
              const accepted = starting;
              return inCurrentRoot(async () => {
                await assertCurrent(); await reproveSelection(); await assertCurrent();
                const value = await accepted;
                await assertCurrent(); await reproveSelection(); await assertCurrent();
                let facade = facades.get(queryId);
                if (!facade) {
                  facade = Object.freeze({ request: (source: string) => inCurrentRoot(async () => {
                    const candidate = await value.request(source);
                    if (!candidate || typeof candidate !== 'object') throw querySelectionFailure('origin');
                    queryCandidates.set(candidate,{workloads:rootWorkloads,queryId,compiler:activeCompiler}); return candidate;
                  }), observation: value.observation });
                  facades.set(queryId,facade);
                }
                return facade;
              });
            },
            prepare: (candidate,assertCurrent) => inCurrentRoot(async () => {
              const origin = candidate && typeof candidate === 'object' ? queryCandidates.get(candidate) : undefined;
              if (!origin || origin.workloads !== rootWorkloads || origin.compiler !== activeCompiler || allowedQueryId !== undefined && origin.queryId !== allowedQueryId&&!origin.rootLifetime) throw querySelectionFailure('origin');
              await assertCurrent(); await reproveSelection(); await assertCurrent();
              const token = await observeCompilationPhase('query-preparation', () => prepareApiLocalQueryQualificationCandidate(rootWorkloads,candidate,async () => {
                await assertCurrent(); await reproveSelection(); await assertCurrent(); return rootWorkloads;
              },compilerCancellation.signal)).catch(queryFailed);
              // Retain BEFORE the post-await claim check: even a denied result
              // still owns bytes and must join this issuer's close.
              queryPreparations.add({workloads:rootWorkloads,token,compiler:activeCompiler,queryId:origin.queryId,...(origin.rootLifetime?{rootLifetime:origin.rootLifetime,runtimeCandidate:origin.runtimeCandidate}:{})});
              await assertCurrent(); await reproveSelection(); await assertCurrent(); return token;
            }),
            reprove: (candidate,assertCurrent) => inCurrentRoot(async () => {
              await assertCurrent(); await reproveSelection(); await assertCurrent();
              if (![...queryPreparations].some(value => value.workloads === rootWorkloads && value.token === candidate && value.compiler === activeCompiler
                && (allowedQueryId === undefined || value.queryId === allowedQueryId||value.rootLifetime!==undefined))) throw querySelectionFailure('origin');
              const prepared = await observeCompilationPhase('query-reproof', () => reproveApiLocalQueryQualificationCandidate(rootWorkloads,candidate)).catch(queryFailed);
              await assertCurrent(); await reproveSelection(); await assertCurrent(); return prepared;
            }),
            };
          };
          const queryHooks = assertSelection ? makeQueryHooks(compilerExecution,rootWorkloads) : undefined;
          registerLocalNativeGenerationRetirement(compilerExecution, assertCurrent => runtimeCompilations.run(async () => {
            if (assertSelection) await assertSelection();
            await retirePreviousQueryWriters(assertCurrent, rootWorkloads);
            if (assertSelection) await assertSelection();
            await owner.commitServingRoot(rootWorkloads, assertCurrent);
            // Retired cache values cannot re-enter issuance with released pins.
            // A later exact source reversion goes through clean compilation.
            runtimeCompilations.retainOnly(rootWorkloads);
          }), assertSelection, assertSelection ? (workerId, assertCurrent) => runtimeCompilations.run(async () => {
            // Join BEFORE any observer can block or re-enter issuer.close().
            // This callback exists only in the private generation qualification
            // scope and inherits every input/owner from the exact cold root.
            await assertCurrent(); await assertSelection(); await assertCurrent();
            const candidate = await compileApiLocalWorkflowQualificationCandidate(rootWorkloads,workerId,
              compilerCancellation.signal,localRuntimeCompilerHostPolicy).catch(compilerFailed);
            await assertCurrent(); await assertSelection(); await assertCurrent();
            return candidate;
          }) : undefined, assertSelection ? (candidate, assertCurrent) => runtimeCompilations.run(async () => {
            // Opaque results re-enter their actual issuer; no DTO/path cast can
            // manufacture provenance. The same owner joins reads before close.
            await assertCurrent(); await assertSelection(); await assertCurrent();
            const described = await reproveApiLocalWorkflowQualificationCandidate(rootWorkloads,candidate,
              compilerCancellation.signal).catch(compilerFailed);
            await assertCurrent(); await assertSelection(); await assertCurrent();
            return described;
          }) : undefined, queryHooks, queryServingLineage);
        }
      }
      if (revision) await revision.assertCurrent();
      if (closed) invalid('ISSUER_CLOSED');
      return { operationId, selection, migration: source.migration, executionMaterialization,
        compilerExecution };
    };
    const previous = refresh?.previous.workloads;
    if (!previous || !refresh || !requireRootQueryBaseline || input.admissionOnly) return run(false);
    await refresh.assertCurrent();
    return runtimeCompilations.run(() => withApiLocalRuntimePreparedDiscovery({
      previous, entrypoint, compositionName, profile, configuration: suppliedConfiguration,
      hostPolicy: localRuntimeCompilerHostPolicy, signal: compilerCancellation.signal,
    }, run)).catch(compilerFailed);
  }
  return Object.freeze({
    fixedCapacityHostProbeObservation: fixedBackingHostPreflight.observation,
    prepareApplicationStart,
    bindProtectedCredentialSources(sources: readonly LocalProtectedCredentialSource[]) {
      if (closed) invalid('ISSUER_CLOSED');
      protectedCredentialSources = snapshotApiLocalNativeProtectedCredentialSources(sources);
    },
    protectedCredentialStatus() {
      if (!latestWorkloads) return Object.freeze([]);
      const configured = new Set(protectedCredentialSources.map(source => canonicalJsonV1String(source.reference)));
      const status = new Map<string, { reference: LocalProtectedCredentialSource['reference']; state: 'bound' | 'pending' }>();
      for (const proof of applicationLocalRuntimePrivateCredentialProofs(latestWorkloads)) for (const slot of proof.slots) {
        const key = canonicalJsonV1String(slot.reference);
        const bound = configured.has(key) || Boolean(slot.entry && protectedCredentialFile);
        status.set(key, Object.freeze({ reference: slot.reference, state: bound ? 'bound' : 'pending' }));
      }
      return Object.freeze([...status.values()]);
    },
    retireCompilerWriters,
    close() {
      if (closing) return closing;
      // Reserve full close before synchronous abort listeners can re-enter;
      // writer retirement still starts before this method returns.
      closing = Promise.resolve().then(async () => {
        const results = await Promise.allSettled([
          (async () => {
            await retireCompilerWriters();
            // Broader close is invoked only after actual application users
            // join. Writer-only retirement above never releases these pins.
            const queryJoins = await Promise.allSettled([...queryPreparations].map(value => closeApiLocalQueryQualificationCandidate(value.workloads,value.token)));
            if (queryJoins.some(value => value.status === 'rejected')) queryRetirementUnconfirmed = true;
            if (queryRetirementUnconfirmed) throw new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=query-preparation');
            queryPreparations.clear();
            const compilerJoins = await Promise.allSettled([...queryCompilers].map(value => value.close()));
            if (compilerJoins.some(value => value.status === 'rejected')) throw new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=query-compiler');
            queryCompilers.clear(); queryCompilerRoots.clear(); committedQueryPreparation = undefined;
            if (outputReuseLifetime) await (await outputReuseLifetime).close();
          })(),
          fixedBackingHostPreflight.close(),
          listenerPreferences.release(),
          declaredWebBuild.close(),
        ]);
        const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
        if (failures.length === 1) throw failures[0];
        if (failures.length) throw new AggregateError(failures, 'LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_FAILED');
      });
      void retireCompilerWriters().catch(()=>{});
      return closing;
    },
    /** The host runner's own read of the admitted application (for example its
     * facade): the same isolated request with this issuer's reuse owner, so an
     * unchanged source returns the admitted reply after the byte reproof and a
     * changed one is discovered afresh. Grants no selection or authority. */
    async admittedDiscovery() {
      if (closed) invalid('ISSUER_CLOSED');
      const source = servingSource;
      if (source) await source.assertCurrent();
      if (closed) invalid('ISSUER_CLOSED');
      const entrypoint = source?.entrypoint ?? input.entrypoint;
      const declaredWebArtifactRoot = declaredWebArtifacts.get(entrypoint);
      return discoverApplicationGraphWithExports(entrypoint, input.compositionName,
        { profile: input.profile, configuration: await withLocalHostConfiguration(input.configurationEnvironment), isolation: 'worker', reuse: discoveryReuse, ...discoveryPreview,
          ...selectWebArtifacts(declaredWebArtifactRoot) });
    },
    adoptSourceRevision(revision: LocalNativeSourceRevision) {
      servingSource = revision;
    },
    issue,
  });
}

/** The Local host's own configuration entries, which plan selection reads whatever the plan declares. */
function localHostConfigurationOf(environment: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries([applicationLocalHostDockerContextKey, applicationLocalHostFixedCapacityEventLogsKey]
    .flatMap(key => environment[key] === undefined ? [] : [[key, environment[key]]]));
}

/** Source-owned deliberate 1Gi allocation; other sizes keep the contributor refusal. */
function selectedFixedCapacityBacking(
  requestedSize: unknown,
  privateArtifactRoot: string,
  implementationId: string,
  context: string,
): ApplicationLocalFixedCapacityBacking | undefined {
  if (requestedSize !== '1Gi') return undefined;
  // The host's own backing kind (macOS sparse image, Linux loop-attached ext4 image) reached by the selected daemon.
  const kind = applicationLocalFixedCapacityHostKind(process.platform);
  if (!kind || !applicationLocalFixedCapacityDockerContextSupported(kind, context)) invalid('FIXED_CAPACITY_BACKING_HOST_UNSUPPORTED');
  return assertApplicationLocalFixedCapacityBackingRoot(
    applicationLocalFixedCapacityBacking(privateArtifactRoot, implementationId, kind),
    implementationId, privateArtifactRoot,
  );
}

function administratorCredentialFor(binding: ApplicationLocalPostgresContributionBinding): LocalNativeCredentialSource {
  return binding.administratorCredential;
}
function runtimeCredentialFor(binding: ApplicationLocalPostgresContributionBinding): LocalNativeCredentialSource {
  return binding.runtimeCredential;
}
function sameSelectedSource(graph: JsonObject, plan: JsonValue, name: string): boolean {
  if (!object(plan)) return false;
  return graph[name] === undefined && plan[name] === undefined
    ? Object.hasOwn(graph, name) === Object.hasOwn(plan, name)
    : graph[name] !== undefined && plan[name] !== undefined
      && canonicalJsonV1String(graph[name]) === canonicalJsonV1String(plan[name]);
}
function object(value: JsonValue | undefined): value is JsonObject {
  return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
}
function invalid(code: string, detail?: string): never { throw new Error(`LOCAL_NATIVE_COMPILER_${code}${detail ? `: ${detail}` : ''}`); }
function absoluteUrl(value: string): boolean {
  try { new URL(value); return true; } catch { return false; }
}
/** Names each selected implementation outside the admitted classes; identities only, never configuration. */
function unsupportedCohort(plan: ApplicationImplementationPlan | undefined, classified: ReadonlySet<string>,
  unreached: readonly { readonly id: string }[] = [], reason = 'implementation-classification-incomplete',
  details: ReadonlyMap<string, readonly string[]> = new Map()): never {
  const unreachedIds = new Set(unreached.map(value => value.id));
  const unsupported = [...new Set((plan?.implementations ?? []).filter(value => !classified.has(value.id) || details.has(value.id))
    .map(implementation => {
      const { identity: { provider }, lifecycle, deploymentContributor } = implementation;
      // Name the refused part of a callable runtime binding (for example a
      // Secret, volume or permission projection) rather than only the member.
      const callable = applicationCallableRuntimeEnvironment(implementation);
      return `${provider.package}#${provider.export}@${provider.version} lifecycle=${lifecycle}`
        + (implementation.identity.capability.qualifier ? ` qualifier=${implementation.identity.capability.qualifier}` : '')
        + (deploymentContributor ? ` contributor=${deploymentContributor}` : '')
        + (details.has(implementation.id) ? ` ${details.get(implementation.id)?.join(' ')}` : '')
        + (callable && !callable.supported ? ` callableRuntime=${callable.detail}` : '')
        + (unreachedIds.has(implementation.id) ? ' unreached=ownsInfrastructureOrState' : '');
    }))].sort();
  throw new Error(unsupported.length
    ? `LOCAL_NATIVE_COMPILER_COHORT_UNSUPPORTED: ${unsupported.join('; ')}`
    : `LOCAL_NATIVE_COMPILER_COHORT_UNSUPPORTED: selection=${reason}`);
}
async function assertPrivateRoot(root: string): Promise<void> {
  if (!isAbsolute(root) || resolve(root) !== root || root === sep || /[\r\n\0:]/u.test(root)) invalid('PRIVATE_ARTIFACT_ROOT_INVALID');
  try {
    const stat = await lstat(root);
    if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700
      || (process.getuid?.() !== undefined && stat.uid !== process.getuid?.())
      || await realpath(root) !== root) invalid('PRIVATE_ARTIFACT_ROOT_INVALID');
  } catch { invalid('PRIVATE_ARTIFACT_ROOT_INVALID'); }
}

function immutableSelectedPlan(value: ApplicationImplementationPlan): ApplicationImplementationPlan {
  const canonical = canonicalJsonV1String(value);
  const snapshot = JSON.parse(canonical) as ApplicationImplementationPlan;
  if (canonicalJsonV1String(snapshot) !== canonical) invalid('SELECTED_PLAN_SNAPSHOT_INVALID');
  return deepFreeze(snapshot);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

type OutputReusePolicy = Parameters<typeof resolveLocalRuntimeOutputReuse>[0];
const scope = new AsyncLocalStorage<Readonly<LocalRuntimeGenerationRetentionPolicy>>();

/** @internal Source-owned qualification only. Not exported by any server package
 * entrypoint, HTTP option or environment selector. Captures bounded host data
 * before invoking a callback; grants no generation, writer or launch authority. */
export function withLocalNativeGenerationQualification<T>(policy: LocalRuntimeGenerationRetentionPolicy, run: () => T): T {
  return scope.run(snapshotLocalRuntimeGenerationRetentionPolicy(policy), run);
}

/** Default retention for the required root-query-body tier. One retained generation is a full application output
 * (a large multi-process application measured 277 MB), so the per-generation inventory bound needs headroom over that;
 * allocation reserves one inventory bound per generation, so the stored-bytes bound covers every generation at it. */
const DEV_QUERY_GENERATION_RETENTION_POLICY: LocalRuntimeGenerationRetentionPolicy = Object.freeze({ maximumGenerations: 8,
  maximumStoredBytes: 8 * 1024 * 1024 * 1024, maximumPins: 16,
  inventory: Object.freeze({ maximumEntries: 50000, maximumBytes: 1024 * 1024 * 1024, maximumDepth: 16 }) });

/** @internal Called synchronously by the real issuer constructor, before any
 * await/storage. The returned factory retains its captured policy after scope
 * exit; the issuer still owns and joins its one output-placement lifetime. */
export function captureLocalNativeOutputReuseOwner(selected: OutputReusePolicy,devMode?:'root-query-body', suppliedHostPolicy?: LocalRuntimeGenerationRetentionPolicy) {
  const policy = resolveLocalRuntimeOutputReuse(selected);
  if(devMode!==undefined&&(devMode!=='root-query-body'||policy!=='eligible-http-and-query'))throw new Error('LOCAL_NATIVE_DEV_QUERY_POLICY_INVALID');
  const explicit = suppliedHostPolicy === undefined ? undefined : snapshotLocalRuntimeGenerationRetentionPolicy(suppliedHostPolicy);
  const qualification = scope.getStore();
  // Normal host policy and the test-only scope cannot silently override one
  // another, even when their descriptive numbers happen to match.
  if (explicit && qualification) throw new Error('LOCAL_RUNTIME_GENERATION_POLICY_SOURCE_CONFLICT');
  const generationPolicy=explicit??qualification??(devMode?snapshotLocalRuntimeGenerationRetentionPolicy(DEV_QUERY_GENERATION_RETENTION_POLICY):undefined);
  if (generationPolicy && !policy) throw new Error('LOCAL_RUNTIME_OUTPUT_REUSE_POLICY_INVALID');
  return Object.freeze({
    captureQueryInput(input: QuerySelectionInput) {
      return generationPolicy && policy === 'eligible-http-and-query' ? captureQuerySelectionInput(input) : undefined;
    },
    create(root: string) {
      return createLocalRuntimeOutputReuseLifetime(root, policy ?? null, generationPolicy);
    },
  });
}


const querySelectionFailures = new WeakSet<Error>();
const querySelectionFailure = (check: 'origin' | 'coordinates' | 'configuration' | 'selection' | 'private-source' | 'runtime-source' | 'issuer-closed') => {
  const failure = new Error(`LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=${check}`);
  querySelectionFailures.add(failure); return failure;
};

/** Scalar own-data observation only: no getter/proxy hooks and no value logging.
 * Baseline size is already bounded by the accepted cold compiler envelope. */
function querySelectionScalars(value: unknown): ReadonlyMap<string, string | undefined> {
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw querySelectionFailure('configuration');
  const fields = Object.getOwnPropertyDescriptors(value), copied = new Map<string, string | undefined>();
  for (const key of Reflect.ownKeys(fields)) {
    if (typeof key !== 'string') throw querySelectionFailure('configuration');
    const field = fields[key];
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || (field.value !== undefined && typeof field.value !== 'string')) throw querySelectionFailure('configuration');
    copied.set(key, field.value);
  }
  return copied;
}

type QuerySelectionInput = Pick<Parameters<typeof createApiLocalNativeCompilerIssuer>[0], 'operationId' | 'application' | 'entrypoint' | 'compositionName' | 'profile' | 'privateArtifactRoot' | 'configurationEnvironment'>;

function captureQuerySelectionInput(input: QuerySelectionInput) {
  const field = (key: string): unknown => {
    if (!input || typeof input !== 'object' || isProxy(input)) throw querySelectionFailure('coordinates');
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) throw querySelectionFailure('coordinates');
    return descriptor.value;
  };
  const coordinate = (key: string): string => {
    const value = field(key);
    if (typeof value !== 'string' || !value || /[\0\r\n]/u.test(value)) throw querySelectionFailure('coordinates');
    return value;
  };
  const coordinates = Object.freeze({ operationId: coordinate('operationId'), application: coordinate('application'),
    entrypoint: coordinate('entrypoint'), compositionName: coordinate('compositionName'), profile: coordinate('profile'),
    privateArtifactRoot: coordinate('privateArtifactRoot') });
  const configuration = querySelectionScalars(field('configurationEnvironment'));
  // Work consumes this immutable capture too: a temporary host edit which is
  // reverted before the final check cannot change what discovery/emission sees.
  const configurationEnvironment: Readonly<Record<string, string | undefined>> = Object.freeze(Object.fromEntries(configuration));
  return Object.freeze({ coordinates, configurationEnvironment, assertCurrent() {
    if (Object.entries(coordinates).some(([key, value]) => field(key) !== value)) throw querySelectionFailure('coordinates');
    const current = querySelectionScalars(field('configurationEnvironment'));
    if (current.size !== configuration.size || [...configuration].some(([key, value]) => !current.has(key) || current.get(key) !== value)) throw querySelectionFailure('configuration');
  } });
}

/** @internal Private actual-issuer guard; not exported by a package entrypoint,
 * request DTO or environment policy. Callbacks below are fixed issuer-owned
 * observers, not supplied by applications. Losing any comparison is sticky for
 * this exact generation and requires a new clean checkpoint. No source/module
 * evaluation, claim, graph mutation, credential read grant or effect occurs. */
export function captureLocalNativeQuerySelectionGuard(compiler: LocalNativeCompilerExecutionAuthority,
  input: QuerySelectionInput,
  runtimeSourceIdentity: string, observeRuntimeSources: () => Promise<string>, assertPrivateSources: () => Promise<void>, capturedInput?: () => void) {
  if (!compiler || isProxy(compiler) || !Object.isFrozen(compiler)
    || ['privateArtifactRoot', 'workloads', 'selectedPlan', 'selectionAuthority', 'requirements', 'requirementsDigest'].some(key => {
      const descriptor = Object.getOwnPropertyDescriptor(compiler, key); return !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value');
    }) || !compiler.workloads || !isApiCompilerIssuedLocalWorkloads(compiler.workloads)
    || typeof observeRuntimeSources !== 'function' || typeof assertPrivateSources !== 'function') throw querySelectionFailure('origin');
  if (!/^sha256:[0-9a-f]{64}$/u.test(runtimeSourceIdentity)) throw querySelectionFailure('coordinates');
  const inputsCurrent = capturedInput ?? captureQuerySelectionInput(input).assertCurrent;
  const assertScalars = () => {
    inputsCurrent();
    if (input.application !== compiler.selectedPlan.application || input.profile !== compiler.selectedPlan.profile.id
      || input.privateArtifactRoot !== compiler.privateArtifactRoot) throw querySelectionFailure('coordinates');
    if (!isIssuedSelectedApplicationImplementationExecution(compiler.selectionAuthority, compiler.selectedPlan,
      compiler.requirements, compiler.requirementsDigest)) throw querySelectionFailure('selection');
  };
  try { assertScalars(); } catch (cause) {
    if (cause instanceof Error && querySelectionFailures.has(cause)) throw cause;
    throw querySelectionFailure('selection');
  }
  let failure: Error | undefined;
  return localDevQuerySelectionGuard(() => observeCompilationPhase('query-selection-proof', async () => {
    if (failure) throw failure;
    let check: Parameters<typeof querySelectionFailure>[0] = 'selection';
    try {
      assertScalars(); check = 'private-source'; await observeCompilationPhase('query-private-source-proof', assertPrivateSources);
      if (failure) throw failure; assertScalars(); check = 'runtime-source';
      if (await observeCompilationPhase('query-runtime-source-proof', observeRuntimeSources) !== runtimeSourceIdentity) throw querySelectionFailure('runtime-source');
      if (failure) throw failure; assertScalars();
      // Source inventory is asynchronous. Do not return the pre-await private
      // observation after the same protected source has changed during it.
      check = 'private-source'; await observeCompilationPhase('query-private-source-proof', assertPrivateSources);
      if (failure) throw failure; assertScalars();
    } catch (cause) {
      // Transport/provider messages and file paths never enter the diagnostic.
      failure ??= cause instanceof Error && querySelectionFailures.has(cause)
        ? cause : querySelectionFailure(check);
      throw failure;
    }
  }), () => {
    // Within one warm edit request: the in-memory checks only. The request's
    // full proofs run before its work and again after it.
    if (failure) throw failure;
    try { assertScalars(); } catch (cause) {
      failure ??= cause instanceof Error && querySelectionFailures.has(cause) ? cause : querySelectionFailure('selection');
      throw failure;
    }
  });
}


/** @internal Existing compiler issuer owns this refusal; no new server dependency seam. */
export function localNativeCompilerDiscoveryRefusal(result: Extract<Result<unknown>, { ok: false }>): Error {
  const cause = new Error(`LOCAL_NATIVE_COMPILER_DISCOVERY_INVALID: ${result.error.message}`);
  return inheritLocalRuntimeCompilerDiscoveryFailure(cause, [result]);
}
