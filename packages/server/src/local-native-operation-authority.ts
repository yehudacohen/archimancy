import { openLocalNativeQueryQualificationCompiler, openLocalNativeRootQueryCompiler, primeLocalNativeRootQueryCompiler, prepareLocalNativeQueryQualificationCandidate, selectLocalNativeQueryQualificationCandidate, commitLocalNativeGenerationRetirement, type LocalNativeBoundRootQueryPrime, type LocalNativeRootQueryCompiler } from './local-native-generation-retirement.js';
import { withLocalDevQuerySelectionRequest } from './local-native-query-selection-request.js';
import { localNativeDiagnosticMember } from './local-native-diagnostic.js';
import type { LocalNativeSourceRevision } from './local-native-source-revision.js';
import { invokeApplicationObserver } from './observer-callback.js';
import type { LocalRuntimeArtifactRefreshObservation } from '@archimancy/compiler/local-query-qualification';
import { applicationImplementationRuntimeConnectionConsumerKinds, applicationLocalHatchetContributor, applicationLocalRivetEngineContributor } from '@archimancy/deployment-compiler';
import { snapshotApplicationLocalFixedCapacityBacking, applicationLocalFixedCapacityDockerContextSupported, type ApplicationLocalFixedCapacityBacking, localSeaweedFsImage, localHatchetLiteImage, localHatchetPostgresImage, type ApplicationLocalHatchetAllocation, type ApplicationLocalObjectStorageAllocation, type ApplicationLocalRivetEngineAllocation } from '@archimancy/deployment-contract';
// API-side non-effectful authority contract. It deliberately has no process,
// filesystem, Docker, SQL or credential effect dependency. Its only provider
// import is the pure, shared persisted-authority validator.
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { type ApplicationImplementationPlan, canonicalJsonV1String } from '@archimancy/core';
import { type ApplicationAlchemyBorrowedOperationalLease, type ApplicationLocalPostgresResourceInput,
  type ApplicationLocalPostgresSelectedContribution,
  validateApplicationLocalPostgresFreshAuthority, validateApplicationLocalCompletedTeardownProof, validateApplicationLocalCompletedTeardownRecord, type ApplicationLocalCompletedTeardownProof,
  localRetainedMigrationJournalChanges } from '@archimancy/deployment-alchemy/local-postgres';
import type { ApplicationImplementationRuntimeConnection } from '@archimancy/deployment-compiler';
import type { ApplicationImplementationExecutionRequirements,
  ApplicationSelectedImplementationExecution, ApplicationLocalJetStreamAllocation, ApplicationLocalOryAllocation } from '@archimancy/deployment-compiler/implementation-contributions';
import { applicationLocalOryPhysicalClaims, applicationLocalOryResourceIds, snapshotApplicationLocalOryAllocation } from '@archimancy/deployment-compiler/implementation-contributions';
import { applicationDeploymentCanonicalJsonV1Policy, postgresConnectionCapacity, type ApplicationLocalProcessManifestEntry, type ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import { digestLocalNativeValue } from './local-native-value-digest.js';

const digestApplicationDeploymentValue = (value: unknown): string =>
  digestLocalNativeValue(value, applicationDeploymentCanonicalJsonV1Policy);

export type LocalNativeMigrationBlock =
  | 'V071_SOURCE_CODEC_UNAVAILABLE'
  | 'V071_SOURCE_RECEIPT_MISSING'
  | 'V071_SOURCE_IDENTITY_AMBIGUOUS'
  | 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF';

export interface LocalNativeBlockedMigration {
  readonly state: 'blocked';
  readonly code: LocalNativeMigrationBlock;
  /** Non-secret API-owned released-source snapshot assessment, never an effect receipt. */
  readonly assessmentDigest?: string;
}

/** Path-free progress from the fresh owning authority; never a selection or lease proof. */
export type LocalNativeFreshAuthorityStep = 'persisted-admission' | 'claim-acquisition' | 'selection-before-observation'
  | 'fresh-host-observation' | 'selection-after-observation' | 'activation-commit';

export interface LocalNativeFreshActivation {
  readonly state: 'fresh-activated';
  /** Binds the API-owned absence observation, selected cohort, and lease epoch. */
  readonly observationDigest: string;
  readonly observedAt: string;
}

export interface LocalNativeRetainedReopen {
  readonly state: 'retained-reopened';
  readonly stoppedEpoch: number;
  readonly stoppedRevision: number;
  readonly teardownDigest: string;
}
export type LocalNativeOperationMigration = LocalNativeBlockedMigration | LocalNativeFreshActivation | LocalNativeRetainedReopen;

export interface LocalNativeOperationState {
  readonly apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1';
  readonly revision: number;
  readonly operationId: string;
  readonly selectionDigest: string;
  /** Compiler-issued application/profile/plan/requirements and complete alias cohort. */
  readonly selection: LocalNativeSelectionIdentity;
  /** Reserved for a source-fenced, target-activated operation; never request input. */
  readonly epoch?: number;
  /** A pending effect is unknown across crash, lease loss, and API replay. */
  readonly pending?: { readonly id: string; readonly epoch: number };
  /** Terminal non-secret provider receipt; the effect result itself is provider state. */
  readonly execution?: LocalNativeFreshExecution;
  /** Application readiness is active-claim state, not a finite database receipt. */
  readonly applicationExecution?: LocalNativeApplicationExecution;
  readonly migration: LocalNativeOperationMigration;
}

export interface LocalNativeApplicationProcess {
  readonly nodeId: string;
  readonly pid: number;
  readonly healthUrl: string;
  readonly configurationDigest: string;
}
export interface LocalNativeApplicationCompletedStop {
  readonly apiVersion: 'archimancy.localNativeCompletedStop/v1alpha1';
  readonly readyRevision: number;
  readonly retainedIdentityDigest: string;
  readonly teardownDigest: string;
  readonly teardown: ApplicationLocalCompletedTeardownProof;
  /** Local only: the application failed, but its own teardown completed with this proof, so its stores are kept and
   * a retained reopen can resume on them. Discarding them stays an explicit operator action. */
  readonly afterFailure?: true;
}
const completionAfterFailure = Symbol.for('archimancy.localNativeApplicationCompletionAfterFailure/v1');
/** @internal Carry the completion receipt a failed application's completed teardown produced, beside its failure. */
export function withLocalNativeApplicationCompletionAfterFailure(failure: unknown, completion: LocalNativeApplicationCompletionReceipt): Error {
  const carrier = failure instanceof Error ? failure : new Error('Local application failed.', { cause: failure });
  Object.defineProperty(carrier, completionAfterFailure, { value: completion, enumerable: false, configurable: true, writable: false });
  return carrier;
}
/** @internal The completion receipt carried by a failed application's error, if its teardown completed. */
export function localNativeApplicationCompletionAfterFailure(failure: unknown): LocalNativeApplicationCompletionReceipt | undefined {
  if (!failure || typeof failure !== 'object') return undefined;
  const own = Object.getOwnPropertyDescriptor(failure, completionAfterFailure);
  // typecast: this private symbol is written only by withLocalNativeApplicationCompletionAfterFailure with a frozen receipt.
  return own && 'value' in own ? own.value as LocalNativeApplicationCompletionReceipt : undefined;
}
export interface LocalNativeApplicationCompletionReceipt {
  readonly apiVersion: 'archimancy.localNativeApplicationCompletion/v1alpha1';
  readonly retainedIdentityDigest: string;
  readonly implementations: readonly string[];
  readonly completedTeardown?: ApplicationLocalCompletedTeardownProof;
}
export interface LocalNativeApplicationExecution {
  /** Private evidence for future explicit restart admission; not itself an adoption grant. */
  readonly completedStop?: LocalNativeApplicationCompletedStop;
  readonly state: 'starting' | 'ready' | 'updating' | 'stopped';
  readonly epoch: number;
  readonly workloadDigest: string;
  readonly processes: readonly LocalNativeApplicationProcess[];
}
export interface LocalNativeApplicationLifecycle {
  readonly authorityLost?: AbortSignal;
  assertCurrent(): Promise<void>;
  reconciling(): Promise<void>;
  ready(processes: readonly LocalNativeApplicationProcess[]): Promise<LocalNativeOperationState>;
  /** While a degraded member keeps the record recovering (updating), the processes this lifetime now owns: the
   * custody a later stop proves. No durable commit. */
  recovering?(processes: readonly LocalNativeApplicationProcess[]): Promise<void>;
  refresh(request?: {
    readonly sourceRevision?: LocalNativeSourceRevision;
    readonly observe?: (selection: LocalRuntimeArtifactRefreshObservation) => void;
  }): Promise<LocalNativeFreshExecutionCapability>;
  beginUpdate(candidate: LocalNativeFreshExecutionCapability): Promise<void>;
  rollbackUpdate(candidate: LocalNativeFreshExecutionCapability, processes: readonly LocalNativeApplicationProcess[]): Promise<void>;
  /** Internal default-off query tracer; exact native issuer still owns selection. */
  primeQueryBody?(queryNodeId: string): Promise<Readonly<{ processId: number }>>;
  refreshQueryBody?(queryNodeId: string, source: string): Promise<LocalNativeFreshExecutionCapability>;
}

export interface LocalNativeFreshExecution {
  readonly state: 'ready';
  readonly epoch: number;
  readonly receiptDigest: string;
  readonly retainedIdentityDigest: string;
  readonly implementations: readonly string[];
}

export interface LocalNativeFreshExecutionReceipt {
  readonly apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1';
  readonly retainedIdentityDigest: string;
  readonly implementations: readonly string[];
}

export interface LocalNativeFreshExecutionCapability {
  readonly authority: LocalNativeOperationState;
  readonly lease: ApplicationAlchemyBorrowedOperationalLease;
  readonly materialization: LocalNativeFreshExecutionMaterialization;
  /** Exact branded compiler objects; private to the source-owned executor. */
  readonly compilerExecution?: LocalNativeCompilerExecutionAuthority;
}

/**
 * Private in-process compiler authority needed by the maintained Alchemy
 * executor. These objects are not persisted, serialized or returned over HTTP;
 * the deployment compiler's issuance predicates validate their object identity.
 */
export interface LocalNativeCompilerExecutionAuthority {
  /** Source-issued API root, private to this compiler execution object. */
  readonly privateArtifactRoot: string;
  readonly workloads?: ApplicationLocalRuntimeWorkloadContract;
  /** What each workload process hosts, from the profile-selected graph (non-secret); joined with live pids at Ready. */
  readonly processManifest?: readonly ApplicationLocalProcessManifestEntry[];
  readonly selectedPlan: ApplicationImplementationPlan;
  readonly selectionAuthority: ApplicationSelectedImplementationExecution;
  readonly requirements: ApplicationImplementationExecutionRequirements;
  readonly requirementsDigest: string;
  readonly contributions: readonly ApplicationLocalPostgresSelectedContribution[];
  /** Compiler-derived consumer slots for the selected native implementations. */
  readonly runtimeConnections: readonly ApplicationImplementationRuntimeConnection[];
  readonly artifactDirectories: readonly {
    readonly implementationId: string;
    readonly directory: string;
  }[];
}

export interface LocalNativeFreshExecutionMaterialization {
  readonly managedWorkflows?: readonly ApplicationLocalHatchetAllocation[];
  readonly managedObjectStores?: readonly ApplicationLocalObjectStorageAllocation[];
  readonly managedActorRuntimes?: readonly ApplicationLocalRivetEngineAllocation[];
  readonly managedEventLogs?: readonly ApplicationLocalJetStreamAllocation[];
  readonly managedIdentities?: readonly ApplicationLocalOryAllocation[];
  readonly workloadDigest?: string;
  readonly apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1';
  readonly selectedPlanDigest: string;
  readonly requirementsDigest: string;
  readonly runtimeConnections: readonly ApplicationImplementationRuntimeConnection[];
  readonly localPostgres: readonly {
    readonly implementationId: string;
    readonly configurationDigest: string;
    readonly resources: ApplicationLocalPostgresResourceInput;
    readonly administratorCredential: LocalNativeCredentialSource;
    readonly runtimeCredential: LocalNativeCredentialSource;
  }[];
}

export interface LocalNativeSelectionIdentity {
  /** Full selected workflow stack allocation; references and public limits only. */
  readonly managedWorkflows?: readonly {
    readonly graphNodeId: string; readonly bindingId: string; readonly implementationId: string;
    readonly configurationDigest: string; readonly physicalDeclarationDigest: string;
    readonly allocation: ApplicationLocalHatchetAllocation;
  }[];
  /** Owned Local Ory identity stacks: names, ports and the private artifact directory, never secrets. */
  readonly managedIdentities?: readonly {
    readonly graphNodeId: string; readonly bindingId: string; readonly implementationId: string;
    readonly configurationDigest: string; readonly physicalDeclarationDigest: string;
    readonly allocation: ApplicationLocalOryAllocation;
  }[];
  /** Owned Local Rivet engine allocations; the admin token stays in the private artifact directory. */
  readonly managedActorRuntimes?: readonly {
    readonly graphNodeId: string; readonly bindingId: string; readonly implementationId: string;
    readonly configurationDigest: string; readonly physicalDeclarationDigest: string;
    readonly allocation: ApplicationLocalRivetEngineAllocation;
  }[];
  /** Owned local S3 identities and private artifact references, never credentials. */
  readonly managedObjectStores?: readonly {
    readonly graphNodeId: string; readonly bindingId: string; readonly implementationId: string;
    readonly configurationDigest: string; readonly physicalDeclarationDigest: string;
    readonly physical: { readonly image: string; readonly dockerContext: string;
      readonly containerName: string; readonly volumeName: string; readonly loopbackPort: number; readonly artifactRoot: string;
      readonly fixedCapacityBacking?: ApplicationLocalFixedCapacityBacking };
  }[];

  /** Owned managed transport identities, separate from PostgreSQL credentials. */
  readonly managedEventLogs?: readonly {
    readonly graphNodeId: string;
    readonly bindingId: string;
    readonly implementationId: string;
    readonly configurationDigest: string;
    readonly physicalDeclarationDigest: string;
    readonly physical: {
      readonly image: string;
      readonly dockerContext: string;
      readonly containerName: string;
      readonly volumeName: string;
      readonly loopbackPort: number;
      readonly fixedCapacityBacking?: ApplicationLocalFixedCapacityBacking;
    };
  }[];
  readonly workloads?: { readonly digest: string; readonly physicalResourceIds: readonly string[];
    readonly processResourceIds?: readonly string[]; readonly migrationResourceIds?: readonly string[];
    readonly consumerResourceIds?: readonly string[]; readonly listenerPorts?: readonly number[]; readonly localResourceAuthority?: { readonly workloadIdentity: string; readonly statePath: string } };
  readonly application: string;
  readonly profile: string;
  readonly selectedPlanDigest: string;
  /** Canonical selected local Alchemy ApplicationPlan, including physical edges. */
  readonly applicationPlanDigest: string;
  /** Exact private compiler materialization retained only as a digest in authority state. */
  readonly executionMaterializationDigest?: string;
  readonly physicalResourceIds: readonly string[];
  readonly requirementsDigest: string;
  /**
   * Declared providers the application graph never injects. They are not part
   * of the selected plan, own no infrastructure or state, and are named here so
   * the omission is explicit rather than silent.
   */
  readonly prunedImplementations?: readonly {
    readonly implementationId: string;
    readonly provider: string;
    readonly lifecycle: string;
  }[];
  readonly cohortDigest: string;
  /** API/compiler-owned legacy state identities which must be absent for a fresh operation. */
  readonly freshObservation: {
    readonly genericSupervisorRecordPaths: readonly string[];
  };
  readonly members: readonly {
    readonly graphNodeId: string;
    readonly bindingId: string;
    readonly implementationId: string;
    readonly configurationDigest: string;
    readonly physicalDeclarationDigest: string;
    readonly physical: {
      readonly image: string;
      readonly dockerContext: string;
      readonly containerName: string;
      readonly volumeName: string;
      readonly loopbackPort: number;
      readonly artifactRoot: string;
    };
    /** Exact selected source identities, never credential values. */
    readonly administratorCredentialSource: LocalNativeCredentialSource;
    readonly runtimeCredentialSource: LocalNativeCredentialSource;
  }[];
}

export type LocalNativeCredentialSource =
  | Readonly<{ source: 'generated' }>
  | Readonly<{ source: 'environment'; reference: string }>;

/** Atomic store owned by the future API/runtime host, never by a CLI pid file. */
export interface LocalNativeOperationStore {
  read(operationId: string): Promise<LocalNativeOperationState | undefined>;
  compareAndSet(expectedRevision: number | undefined, next: LocalNativeOperationState): Promise<boolean>;
  /**
   * Runs one non-effectful admission transition under the persisted operational
   * claim. This is optional so blocked-only neutral stores cannot accidentally
   * become activation authorities.
   */
  withClaim?<T>(operationId: string, run: (claim: LocalNativeOperationClaim) => Promise<T>): Promise<T>;
  withReleasedReopenClaim?<T>(operationId: string, priorEpoch: number,
    run: (claim: LocalNativeOperationClaim) => Promise<T>): Promise<T>;
}

export interface LocalNativeOperationClaim {
  readonly epoch: number;
  /** Same claim, projected without release authority for provider execution. */
  readonly lease?: ApplicationAlchemyBorrowedOperationalLease;
  assertCurrent(): Promise<void>;
  assertNoOtherRecords(): Promise<void>;
  read(): Promise<LocalNativeOperationState | undefined>;
  compareAndSet(expectedRevision: number, next: LocalNativeOperationState): Promise<boolean>;
}

export interface LocalNativeFreshObservation {
  readonly apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1';
  readonly observedAt: string;
  readonly checks: readonly LocalNativeFreshObservationCheck[];
  readonly implementations: readonly string[];
  readonly genericSupervisorRecordPaths: readonly string[];
  readonly daemonContexts: readonly {
    readonly context: string;
    readonly daemonId: string;
  }[];
  readonly collisions: readonly {
    readonly kind: 'alchemy-record' | 'artifact-root' | 'container' | 'generic-supervisor-record' | 'host-port' | 'retained-volume';
    readonly identity: string;
  }[];
}

export type LocalNativeFreshObservationCheck =
  | 'alchemy-records'
  | 'artifact-roots'
  | 'containers'
  | 'generic-supervisor-records'
  | 'host-ports'
  | 'retained-volumes'
  | 'networks';

export interface LocalNativeFreshObserver {
  observe(input: {
    readonly operationId: string;
    readonly selection: LocalNativeSelectionIdentity;
    readonly selectionDigest: string;
    readonly epoch: number;
    readonly assertCurrent: () => Promise<void>;
  }): Promise<LocalNativeFreshObservation>;
}

export interface TrustedLocalNativeSelection {
  readonly operationId: string;
  /** Issuer must rederive this from the compiler-selected graph, not request JSON. */
  readonly selection: LocalNativeSelectionIdentity;
  readonly migration: LocalNativeBlockedMigration;
  /** Private in-process compiler result; never persisted with the authority record. */
  readonly executionMaterialization?: LocalNativeFreshExecutionMaterialization;
  /** Branded compiler objects paired with the private materialization. */
  readonly compilerExecution?: LocalNativeCompilerExecutionAuthority;
}

/** Compiler issuer is trusted by the API; a caller request supplies neither plan nor epoch. */
export interface LocalNativeSelectionIssuer {
  issue(operationId: string, sourceRevision?: LocalNativeSourceRevision): Promise<TrustedLocalNativeSelection | undefined>;
  issueArtifactRefresh?(operationId: string, refresh: LocalNativeArtifactRefresh): Promise<TrustedLocalNativeSelection | undefined>;
  /** Resolve the host-owned sources for this exact selection before it applies. */
  prepareApplicationStart?(workloads: ApplicationLocalRuntimeWorkloadContract): Promise<void>;
}

export interface LocalNativeArtifactRefresh {
  readonly previous: LocalNativeCompilerExecutionAuthority;
  readonly lease: ApplicationAlchemyBorrowedOperationalLease;
  readonly assertCurrent: () => Promise<void>;
  readonly observe?: (selection: LocalRuntimeArtifactRefreshObservation) => void;
}

export function proposeLocalNativeV071Mapping(input: {
  readonly environment: 'fresh' | 'retained';
  readonly releasedSource?: { readonly receiptDigest?: string; readonly physicalIdentityDigest?: string; readonly ambiguous?: boolean };
}): { readonly state: 'blocked'; readonly code: LocalNativeMigrationBlock } {
  if (input.environment === 'fresh') return Object.freeze({ state: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
  if (!input.releasedSource) return Object.freeze({ state: 'blocked', code: 'V071_SOURCE_RECEIPT_MISSING' });
  if (input.releasedSource.ambiguous) return Object.freeze({ state: 'blocked', code: 'V071_SOURCE_IDENTITY_AMBIGUOUS' });
  // The released codec has no native-local physical identity mapping. Even a
  // structurally complete caller object cannot become a fabricated receipt.
  return Object.freeze({ state: 'blocked', code: 'V071_SOURCE_CODEC_UNAVAILABLE' });
}

/**
 * A CAS-only API authority. It can persist/recover a blocked request and lend
 * an epoch-shaped guard to future generic/native executors, but cannot activate
 * an operation or invoke an effect until the E0 owner supplies the migration
 * codec and accepts the persisted authority schema.
 */
export function createLocalNativeOperationAuthority(
  store: LocalNativeOperationStore,
  issuer: LocalNativeSelectionIssuer,
  freshObserver?: LocalNativeFreshObserver,
) {
  let live: { readonly operationId: string; readonly claim: LocalNativeOperationClaim;
    state: LocalNativeOperationState } | undefined;
  const validateSelected = (operationId: string, selected: TrustedLocalNativeSelection | undefined) => {
    if (!selected || selected.operationId !== operationId) throw new Error('LOCAL_NATIVE_OPERATION_SELECTION_UNTRUSTED');
    const selection = validateSelection(selected.selection);
    const migration = validateMigration(selected.migration);
    const executionMaterialization = selected.executionMaterialization === undefined
      ? undefined : validateExecutionMaterialization(selected.executionMaterialization, selection);
    const selectedBytes = JSON.stringify(selection);
    const selectionDigest = digest(selectedBytes);
    return { selection, migration, executionMaterialization,
      compilerExecution: selected.compilerExecution, selectedBytes, selectionDigest };
  };
  const select = async (operationId: string, sourceRevision?: LocalNativeSourceRevision) =>
    validateSelected(operationId, await (sourceRevision ? issuer.issue(operationId, sourceRevision) : issuer.issue(operationId)));
  const validateExistingAdmission = (operationId: string, existing: LocalNativeOperationState,
    { migration, selectedBytes, selectionDigest, selection, compilerExecution }: Awaited<ReturnType<typeof select>>) => {
    // Exact canonical bytes are retained as well as the issuer's digests:
    // digest equality alone cannot silently substitute a sibling or alias.
    const exact = existing.selectionDigest === selectionDigest && JSON.stringify(existing.selection) === selectedBytes;
    const stopped = existing.applicationExecution?.state === 'stopped' && existing.applicationExecution.completedStop;
    if (existing.operationId !== operationId) throw new Error('LOCAL_NATIVE_OPERATION_SELECTION_CHANGED: operation');
    if (!exact) {
      // A cleanly stopped application reopens under a changed program: its retained state is the identity, and
      // the new revision is reconciled onto it. Only a retained resource declared differently is refused.
      if (stopped) validateApplicationExecution(existing);
      const changed = [...retainedStateChanges(existing.selection, selection),
        ...(stopped ? localRetainedMigrationJournalChanges(stopped.teardown.restartEvidence?.migrations ?? [],
          compilerExecution?.workloads?.migrations ?? []) : [])];
      if (!stopped) {
        throw new Error(`LOCAL_NATIVE_OPERATION_SELECTION_CHANGED: ${[...changed, 'not stopped'].join(', ')}. The last start of this`
          + ' application did not record a clean stop, so its retained data cannot be reopened. To start fresh, removing that'
          + ' data, run archimancy dev --discard-failed-start --confirm-discard-retained');
      }
      if (changed.length) throw retainedStateChangedError(changed);
    }
    if (existing.epoch !== undefined || existing.pending !== undefined) {
      throw new Error('LOCAL_NATIVE_OPERATION_FRONTIER_UNRESOLVED');
    }
    if (existing.applicationExecution) {
      validateApplicationExecution(existing);
      if (existing.applicationExecution.state !== 'stopped') throw new Error('LOCAL_APPLICATION_FRONTIER_UNRESOLVED');
      return existing;
    }
    if (existing.execution) {
      validateReadyExecution(existing);
      return existing;
    }
    if (existing.apiVersion !== 'archimancy.localNativeOperationAuthority/v1alpha1'
      || JSON.stringify(existing.migration) !== JSON.stringify(migration)) {
      throw new Error('LOCAL_NATIVE_OPERATION_MIGRATION_CHANGED');
    }
    // A retry or restarted API observes the identical durable admission;
    // it does not mint another revision or advance a blocked frontier.
    return existing;
  };
  const admit = async (operationId: string) => {
    const selected = await select(operationId);
    const { selection, migration, selectionDigest } = selected;
    const existing = await store.read(operationId);
    if (existing) return validateExistingAdmission(operationId, existing, selected);
    const next: LocalNativeOperationState = Object.freeze({ apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1',
      revision: 1, operationId, selectionDigest, selection, migration });
    if (!await store.compareAndSet(undefined, next)) throw new Error('LOCAL_NATIVE_OPERATION_CAS_CONFLICT');
    return next;
  };
  const runActiveApplication = async (operationId: string, claim: LocalNativeOperationClaim,
    next: LocalNativeOperationState, capability: LocalNativeFreshExecutionCapability,
    compiler: LocalNativeCompilerExecutionAuthority,
    application: (capability: LocalNativeFreshExecutionCapability, lifecycle: LocalNativeApplicationLifecycle) => Promise<LocalNativeApplicationCompletionReceipt>,
    /** A retained reopen: the stop it resumes, where its data was last Ready until this run is. */
    resumedStop?: LocalNativeApplicationCompletedStop,
  ): Promise<LocalNativeOperationState> => {
          const active = { operationId, claim, state: next };
          let acceptedCompiler = compiler;
          let coldBaselineCompiler: LocalNativeCompilerExecutionAuthority | undefined;
          const warmRootCompilers = new WeakSet<LocalNativeCompilerExecutionAuthority>();
          const warmIneligibleCompilers = new WeakSet<LocalNativeCompilerExecutionAuthority>();
          let warmRootQuery: {
            readonly compiler: LocalNativeCompilerExecutionAuthority;
            readonly promise: Promise<LocalNativeRootQueryCompiler>;
            failed?: true;
          } | undefined;
          let primedBoundRootQuery: Promise<LocalNativeBoundRootQueryPrime | undefined> | undefined;
          const isUnconfirmedRetirement = (cause: unknown): boolean => {
            if (!cause || typeof cause !== 'object') return false;
            const descriptor = Object.getOwnPropertyDescriptor(cause, 'code');
            const code = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
            if (code === 'LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED'
              || code === 'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED') return true;
            return cause instanceof Error
              && (cause.message.includes('LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED')
                || cause.message.includes('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED'));
          };
          const primeRootQuery = (target: LocalNativeCompilerExecutionAuthority) => {
            if (!issuer.issueArtifactRefresh || !target.workloads || warmIneligibleCompilers.has(target)
              || warmRootQuery?.compiler === target) return;
            const targetWorkloads = target.workloads;
            const entry: NonNullable<typeof warmRootQuery> = {
              compiler: target,
              promise: withLocalDevQuerySelectionRequest(() => openLocalNativeRootQueryCompiler(target, targetWorkloads, capability.lease)),
            };
            warmRootQuery = entry;
            void entry.promise.then(
              () => {},
              () => { if (warmRootQuery === entry) entry.failed = true; },
            );
          };
          const retireWarmRootQuery = async () => {
            const entry = warmRootQuery;
            if (!entry) return;
            warmRootQuery = undefined;
            const warm = await entry.promise.catch(cause => {
              if (isUnconfirmedRetirement(cause)) throw cause;
              return undefined;
            });
            if (warm?.retireCompiler) await warm.retireCompiler();
          };
          let pendingRefresh: { readonly candidate: LocalNativeFreshExecutionCapability; readonly previous: LocalNativeOperationState } | undefined;
          let rollbackRefresh: { readonly candidate: LocalNativeFreshExecutionCapability;
            readonly previous: LocalNativeOperationState; readonly compiler: LocalNativeCompilerExecutionAuthority } | undefined;
          let readyRevision: number | undefined;
          let readyProcesses: readonly LocalNativeApplicationProcess[] = [];
          if (live) throw new Error('LOCAL_APPLICATION_ALREADY_RUNNING');
          live = active;
          const commit = async (state: LocalNativeOperationState) => {
            await claim.assertCurrent();
            validateApplicationExecution(state);
            if (!await claim.compareAndSet(active.state.revision, state)) throw new Error('LOCAL_APPLICATION_CAS_CONFLICT');
            active.state = state;
            await claim.assertCurrent();
            return state;
          };
          const prepareRefresh = async (selected: ReturnType<typeof validateSelected>): Promise<LocalNativeFreshExecutionCapability> => {
            const previous = active.state;
            if (previous.applicationExecution?.state !== 'ready') throw new Error('LOCAL_APPLICATION_NOT_READY');
            if (selected.selection.selectedPlanDigest !== previous.selection.selectedPlanDigest
              || selected.selection.requirementsDigest !== previous.selection.requirementsDigest
              || canonicalSelectionMembers(selected.selection) !== canonicalSelectionMembers(previous.selection)
              || !selected.executionMaterialization || !selected.compilerExecution?.workloads
              || !selected.selection.workloads) throw new Error('LOCAL_APPLICATION_PROVIDER_UPDATE_REQUIRES_ADMISSION');
            await issuer.prepareApplicationStart?.(selected.compilerExecution.workloads);
            await claim.assertCurrent();
            if (active.state !== previous) throw new Error('LOCAL_APPLICATION_UPDATE_CANDIDATE_STALE');
            const refreshed = Object.freeze({ ...previous, selection: selected.selection,
              selectionDigest: selected.selectionDigest, revision: previous.revision + 1,
              applicationExecution: Object.freeze<LocalNativeApplicationExecution>({ state: 'updating', epoch: claim.epoch,
                workloadDigest: selected.selection.workloads.digest, processes: Object.freeze([]) }) });
            const candidate = Object.freeze({ authority: refreshed, lease: capability.lease,
              materialization: selected.executionMaterialization, compilerExecution: selected.compilerExecution });
            pendingRefresh = { candidate, previous };
            return candidate;
          };
          const readyQueryRoot = () => {
            const { applicationExecution, selection } = active.state;
            const workloads = acceptedCompiler.workloads;
            if (applicationExecution?.state !== 'ready' || !workloads
              || applicationExecution.workloadDigest !== selection.workloads?.digest
              || digestApplicationDeploymentValue(workloads) !== applicationExecution.workloadDigest) {
              throw new Error('LOCAL_APPLICATION_NOT_READY');
            }
            return workloads;
          };
          // The stop record a completed teardown proves, for a clean stop and (Local only) a failed application alike.
          const commitStop = async (completion: LocalNativeApplicationCompletionReceipt, afterFailure: boolean) => {
            if (completion.apiVersion !== 'archimancy.localNativeApplicationCompletion/v1alpha1') {
              throw new Error('LOCAL_APPLICATION_COMPLETION_RECEIPT_INVALID');
            }
            const retainedReceipt = validateFreshExecutionReceipt({ ...completion,
              apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1' }, next.selection);
            let completedStop: LocalNativeApplicationCompletedStop | undefined;
            // The retained data was last Ready in this run, or (a reopen that failed before Ready) at the stop it resumed.
            const dataReadyRevision = readyRevision ?? resumedStop?.readyRevision;
            if (dataReadyRevision !== undefined && completion.completedTeardown) {
              const teardown = await validateApplicationLocalCompletedTeardownProof(completion.completedTeardown, capability.lease);
              if (teardown.selectedPlanDigest !== active.state.selection.selectedPlanDigest) throw new Error('LOCAL_APPLICATION_STOP_SELECTION_CHANGED');
              if (canonicalJsonV1String([...teardown.processIds].sort((a, b) => a - b))
                !== canonicalJsonV1String(readyProcesses.map(value => value.pid).sort((a, b) => a - b))) throw new Error('LOCAL_APPLICATION_STOP_PROCESS_CUSTODY_CHANGED');
              completedStop = Object.freeze({ apiVersion: 'archimancy.localNativeCompletedStop/v1alpha1', readyRevision: dataReadyRevision,
                retainedIdentityDigest: retainedReceipt.retainedIdentityDigest,
                teardownDigest: digestApplicationDeploymentValue(teardown), teardown, ...(afterFailure ? { afterFailure: true as const } : {}) });
            }
            if (afterFailure && !completedStop) throw new Error('LOCAL_APPLICATION_FAILURE_STOP_UNPROVEN');
            await claim.assertCurrent();
            const { epoch: _epoch, pending: _pending, ...retired } = active.state;
            const execution = retired.applicationExecution;
            if (!execution) throw new Error('LOCAL_APPLICATION_FRONTIER_INVALID');
            return await commit(Object.freeze({ ...retired, revision: active.state.revision + 1,
              applicationExecution: Object.freeze({ ...execution, state: 'stopped', processes: Object.freeze([]),
                ...(completedStop ? { completedStop } : {}) }) }));
          };
          // A failed application whose teardown completed (processes stopped, stores kept, restart proof prepared)
          // records the same reopenable stop as a clean stop, marked afterFailure, and still fails: after Ready, or a
          // retained reopen before Ready (an edit that does not start keeps the data it reopened). Without that
          // proof, or if recording it is refused, the failed frontier stays fail-closed as before.
          const failureStopped = async <T>(run: () => Promise<T>): Promise<T> => {
            try { return await run(); }
            catch (cause) {
              const completion = localNativeApplicationCompletionAfterFailure(cause);
              if (completion?.completedTeardown && (readyRevision !== undefined || resumedStop)) {
                try { await commitStop(completion, true); } catch { /* the original failure stands; the frontier stays refused */ }
              }
              throw cause;
            }
          };
          try {
            if (issuer.issueArtifactRefresh && acceptedCompiler.workloads) {
              const boundWorkloads = acceptedCompiler.workloads;
              primedBoundRootQuery = withLocalDevQuerySelectionRequest(() => primeLocalNativeRootQueryCompiler(acceptedCompiler, boundWorkloads, () => claim.assertCurrent()));
              void primedBoundRootQuery.catch(() => {});
            }
            const completion = await failureStopped(() => application(capability, {
              ...(claim.lease?.authorityLost ? { authorityLost: claim.lease.authorityLost } : {}),
              assertCurrent: () => claim.assertCurrent(),
              async reconciling() {
                const execution = active.state.applicationExecution;
                if (!execution) throw new Error('LOCAL_APPLICATION_FRONTIER_INVALID');
                await commit(Object.freeze({ ...active.state, revision: active.state.revision + 1,
                  applicationExecution: Object.freeze({ ...execution, state: 'updating', processes: Object.freeze([]) }) }));
              },
              async recovering(processes) {
                await claim.assertCurrent();
                const declarations = acceptedCompiler.workloads?.processes;
                if (active.state.applicationExecution?.state !== 'updating' || readyRevision === undefined || !declarations
                  || processes.length !== readyProcesses.length || processes.some(process => !Number.isSafeInteger(process.pid) || process.pid < 1
                    || !readyProcesses.some(owned => owned.nodeId === process.nodeId) || !declarations.some(declaration =>
                    declaration.nodeId === process.nodeId && declaration.props.healthUrl === process.healthUrl
                      && declaration.props.configurationDigest === process.configurationDigest))) {
                  throw new Error('LOCAL_APPLICATION_READINESS_RECEIPT_INVALID');
                }
                readyProcesses = Object.freeze(processes.map(process => Object.freeze({ ...process })));
              },
              async ready(processes) {
                const execution = active.state.applicationExecution;
                if (!execution) throw new Error('LOCAL_APPLICATION_FRONTIER_INVALID');
                const declarations = acceptedCompiler.workloads?.processes;
                if (!declarations || processes.some(process => !declarations.some(declaration =>
                  declaration.nodeId === process.nodeId && declaration.props.healthUrl === process.healthUrl
                    && declaration.props.configurationDigest === process.configurationDigest))) {
                  throw new Error('LOCAL_APPLICATION_READINESS_RECEIPT_INVALID');
                }
                const committed = await commit(Object.freeze({ ...active.state, revision: active.state.revision + 1,
                  applicationExecution: Object.freeze({ ...execution, state: 'ready',
                    processes: Object.freeze(processes.map(process => Object.freeze({ ...process }))) }) }));
                rollbackRefresh = undefined;
                // Release old byte references only after apply joined and this
                // current Ready CAS succeeded. Unknown/failed roots stay held.
                await withLocalDevQuerySelectionRequest(() => commitLocalNativeGenerationRetirement(acceptedCompiler, processes, () => claim.assertCurrent()));
                // Only a successful Ready CAS under this still-current claim is evidence.
                readyRevision = committed.revision;
                readyProcesses = committed.applicationExecution?.processes ?? [];
                if (!warmRootCompilers.has(acceptedCompiler)) coldBaselineCompiler = acceptedCompiler;
                primedBoundRootQuery = undefined;
                primeRootQuery(acceptedCompiler);
                return committed;
              },
              async refresh({ sourceRevision, observe } = {}) {
                const previous = acceptedCompiler, revision = active.state.revision;
                const assertCurrent = async () => {
                  await claim.assertCurrent();
                  if (previous !== acceptedCompiler || active.state.revision !== revision || active.state.applicationExecution?.state !== 'ready')
                    throw new Error('LOCAL_APPLICATION_NOT_READY');
                };
                await assertCurrent();
                if (sourceRevision || !issuer.issueArtifactRefresh || !acceptedCompiler.workloads) {
                  await retireWarmRootQuery();
                  await assertCurrent();
                  observe?.({ kind: 'structural', reason: 'serving-root' });
                  const selected = await select(operationId, sourceRevision);
                  await assertCurrent();
                  return prepareRefresh(selected);
                }
                const primed = warmRootQuery;
                if (!warmIneligibleCompilers.has(previous) && primed?.compiler === previous && !primed.failed) {
                  try {
                    const warm = await primed.promise;
                    await assertCurrent();
                    const root = readyQueryRoot();
                    const result = await warm.requestNext();
                    await assertCurrent();
                    if (result.kind === 'candidate') {
                      const prepared = await prepareLocalNativeQueryQualificationCandidate(previous, root, result.candidate);
                      const selected = await selectLocalNativeQueryQualificationCandidate(previous, root, prepared);
                      await assertCurrent();
                      const validated = validateSelected(operationId, selected);
                      if (validated.compilerExecution) warmRootCompilers.add(validated.compilerExecution);
                      const nextProcesses = validated.compilerExecution?.workloads?.processes ?? [];
                      const previousProcesses = root.processes;
                      const changedCount = nextProcesses.filter((process, index) => {
                        const prior = previousProcesses[index];
                        return !prior || prior.nodeId !== process.nodeId
                          || prior.props.configurationDigest !== process.props.configurationDigest
                          || prior.artifact.digest !== process.artifact.digest;
                      }).length;
                      observe?.({ kind: 'artifact-only', count: Math.max(1, changedCount) });
                      return prepareRefresh(validated);
                    }
                    warmIneligibleCompilers.add(previous);
                    await retireWarmRootQuery();
                  } catch (cause) {
                    if (isUnconfirmedRetirement(cause)) throw cause;
                    warmIneligibleCompilers.add(previous);
                    await retireWarmRootQuery();
                    await assertCurrent();
                  }
                }
                await retireWarmRootQuery();
                await assertCurrent();
                const selected = await issuer.issueArtifactRefresh(operationId, { previous: coldBaselineCompiler ?? previous,
                  lease: capability.lease, assertCurrent, ...(observe ? { observe } : {}) });
                await assertCurrent();
                return prepareRefresh(validateSelected(operationId, selected));
              },
              async beginUpdate(candidate) {
                if (pendingRefresh?.candidate !== candidate || pendingRefresh.previous !== active.state || !candidate.compilerExecution) {
                  throw new Error('LOCAL_APPLICATION_UPDATE_CANDIDATE_STALE');
                }
                const previous = pendingRefresh.previous;
                pendingRefresh = undefined;
                await commit(candidate.authority);
                rollbackRefresh = { candidate, previous, compiler: acceptedCompiler };
                acceptedCompiler = candidate.compilerExecution;
              },
              async rollbackUpdate(candidate, processes) {
                const rollback = rollbackRefresh;
                // The restored processes serve the previous declarations. A process
                // relaunched by the rollback (a fenced database consumer) has a new pid.
                const declared = (values: readonly LocalNativeApplicationProcess[]) => canonicalJsonV1String(values
                  .map(({ nodeId, healthUrl, configurationDigest }) => ({ nodeId, healthUrl, configurationDigest })));
                const previousExecution = rollback?.previous.applicationExecution;
                if (!rollback || rollback.candidate !== candidate || active.state !== candidate.authority
                  || previousExecution?.state !== 'ready' || declared(previousExecution.processes) !== declared(processes)) {
                  throw new Error('LOCAL_APPLICATION_ROLLBACK_RECEIPT_INVALID');
                }
                const committed = await commit(Object.freeze({ ...rollback.previous, revision: active.state.revision + 1,
                  applicationExecution: Object.freeze({ ...previousExecution,
                    processes: Object.freeze(processes.map(process => Object.freeze({ ...process }))) }) }));
                acceptedCompiler = rollback.compiler;
                if (rollback.candidate.compilerExecution && warmRootCompilers.has(rollback.candidate.compilerExecution)) {
                  warmIneligibleCompilers.add(acceptedCompiler);
                }
                rollbackRefresh = undefined;
                readyRevision = committed.revision;
                readyProcesses = committed.applicationExecution?.processes ?? [];
              },
              async primeQueryBody(queryNodeId) {
                await retireWarmRootQuery();
                const root = readyQueryRoot(); await claim.assertCurrent();
                const warm = await openLocalNativeQueryQualificationCompiler(acceptedCompiler,root,queryNodeId);
                await claim.assertCurrent();
                const observation = warm.observation();
                const descriptor = observation && typeof observation === 'object' ? Object.getOwnPropertyDescriptor(observation,'processId') : undefined;
                const processId: unknown = descriptor && Object.hasOwn(descriptor,'value') ? descriptor.value : undefined;
                if (typeof processId !== 'number' || !Number.isSafeInteger(processId) || processId<1 || processId>2147483647) throw new Error('LOCAL_NATIVE_QUERY_DEV_CHECKPOINT_REQUIRED');
                // Read-only own-child evidence for the bounded tracer's join
                // receipt. This grants no adoption or permission to signal.
                return Object.freeze({processId});
              },
              async refreshQueryBody(queryNodeId, source) {
                await retireWarmRootQuery();
                const compiler = acceptedCompiler, root = readyQueryRoot(), revision = active.state.revision; await claim.assertCurrent();
                const warm = await openLocalNativeQueryQualificationCompiler(compiler,root,queryNodeId);
                const candidate = await warm.request(source);
                const prepared = await prepareLocalNativeQueryQualificationCandidate(compiler,root,candidate);
                const selected = await selectLocalNativeQueryQualificationCandidate(compiler,root,prepared);
                await claim.assertCurrent();
                if (acceptedCompiler !== compiler || active.state.revision !== revision || active.state.applicationExecution?.state !== 'ready') throw new Error('LOCAL_NATIVE_QUERY_DEV_CHECKPOINT_REQUIRED');
                return prepareRefresh(validateSelected(operationId,selected));
              },
            }));
            return await commitStop(completion, false);
          } finally {
            live = undefined;
            const activeWarm = warmRootQuery;
            warmRootQuery = undefined;
            void activeWarm?.promise.then(warm => warm.retireCompiler?.()).catch(() => {});
            const activeBound = primedBoundRootQuery;
            primedBoundRootQuery = undefined;
            void activeBound?.then(handle => handle?.retireCompiler()).catch(() => {});
          }
  };
  const activateFresh = async (operationId: string,
    dispatch?: (capability: LocalNativeFreshExecutionCapability) => Promise<LocalNativeFreshExecutionReceipt>,
    application?: (capability: LocalNativeFreshExecutionCapability, lifecycle: LocalNativeApplicationLifecycle) => Promise<LocalNativeApplicationCompletionReceipt>,
    observeStep?: (step: LocalNativeFreshAuthorityStep) => void,
  ): Promise<LocalNativeOperationState> => {
      invokeApplicationObserver(observeStep, 'persisted-admission');
      const observed = await store.read(operationId);
      // An existing blocked fresh record already owns admission persistence.
      // Validate it with the FIRST full selection under the original claim,
      // rather than selecting once before the claim and immediately again
      // inside it. This is no cached proof: both under-claim selections, exact
      // record/migration comparisons and the late whole-host observation stay.
      // New records and every other frontier retain the original admit path.
      const validateAdmissionUnderClaim = observed?.apiVersion === 'archimancy.localNativeOperationAuthority/v1alpha1'
        && observed.operationId === operationId && observed.epoch === undefined && observed.pending === undefined
        && observed.execution === undefined && observed.applicationExecution === undefined
        && observed.migration.state === 'blocked' && observed.migration.code === 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF';
      const admitted = validateAdmissionUnderClaim && observed ? observed : await admit(operationId);
      if (admitted.execution) return admitted;
      if (admitted.applicationExecution) throw new Error('LOCAL_APPLICATION_RESTART_REQUIRES_ADMISSION');
      if (admitted.migration.state !== 'blocked'
        || admitted.migration.code !== 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF') {
        throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_ACTIVATION_INELIGIBLE', 'fresh-migration-code');
      }
      if (!freshObserver || !store.withClaim) {
        throw new Error('LOCAL_NATIVE_OPERATION_FRESH_AUTHORITY_UNAVAILABLE');
      }
      invokeApplicationObserver(observeStep, 'claim-acquisition');
      return store.withClaim(operationId, async claim => {
        const current = await claim.read();
        if (!current || current.revision !== admitted.revision
          || current.selectionDigest !== admitted.selectionDigest
          || JSON.stringify(current.selection) !== JSON.stringify(admitted.selection)
          || current.epoch !== undefined || current.pending !== undefined
          || current.migration.state !== 'blocked'
          || current.migration.code !== 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF') {
          throw new Error('LOCAL_NATIVE_OPERATION_FRESH_ADMISSION_CHANGED');
        }
        const migrationCode = current.migration.code;
        const assertSelectionCurrent = async () => {
          const selected = await select(operationId);
          if (validateAdmissionUnderClaim) validateExistingAdmission(operationId, current, selected);
          if (selected.selectionDigest !== current.selectionDigest
            || selected.selectedBytes !== JSON.stringify(current.selection)
            || selected.migration.code !== migrationCode) {
            throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_SELECTION_CHANGED', 'migration');
          }
          return Object.freeze({
            executionMaterialization: selected.executionMaterialization,
            compilerExecution: selected.compilerExecution,
          });
        };
        await claim.assertCurrent();
        invokeApplicationObserver(observeStep, 'selection-before-observation');
        const admittedExecution = await assertSelectionCurrent();
        const admittedExecutionMaterialization = admittedExecution.executionMaterialization;
        if ((dispatch || application) && !admittedExecutionMaterialization) {
          throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_UNAVAILABLE', 'admitted-missing');
        }
        if (application && admittedExecution.compilerExecution?.workloads) {
          await issuer.prepareApplicationStart?.(admittedExecution.compilerExecution.workloads);
        }
        await claim.assertNoOtherRecords();
        invokeApplicationObserver(observeStep, 'fresh-host-observation');
        const observation = validateFreshObservation(await freshObserver.observe({
          operationId,
          selection: current.selection,
          selectionDigest: current.selectionDigest,
          epoch: claim.epoch,
          assertCurrent: claim.assertCurrent,
        }), current.selection);
        await claim.assertCurrent();
        invokeApplicationObserver(observeStep, 'selection-after-observation');
        const currentExecution = await assertSelectionCurrent();
        const executionMaterialization = currentExecution.executionMaterialization;
        if ((executionMaterialization === undefined) !== (admittedExecutionMaterialization === undefined)
          || (executionMaterialization !== undefined && admittedExecutionMaterialization !== undefined
            && digestApplicationDeploymentValue(executionMaterialization)
          !== digestApplicationDeploymentValue(admittedExecutionMaterialization))) {
          throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_SELECTION_CHANGED', 'materialization-digest');
        }
        if (application && currentExecution.compilerExecution?.workloads) {
          await issuer.prepareApplicationStart?.(currentExecution.compilerExecution.workloads);
        }
        await claim.assertNoOtherRecords();
        invokeApplicationObserver(observeStep, 'activation-commit');
        const observationDigest = digest(JSON.stringify({ operationId,
          selectionDigest: current.selectionDigest, epoch: claim.epoch, observation }));
        const next: LocalNativeOperationState = Object.freeze({ ...current,
          revision: current.revision + 1,
          epoch: claim.epoch,
          pending: Object.freeze({ id: `fresh-activation:${observationDigest.slice(7)}`, epoch: claim.epoch }),
          migration: Object.freeze({ state: 'fresh-activated', observationDigest,
            observedAt: observation.observedAt }),
          ...(application ? { applicationExecution: Object.freeze<LocalNativeApplicationExecution>({ state: 'starting',
            epoch: claim.epoch, workloadDigest: current.selection.workloads?.digest ?? '', processes: Object.freeze([]) }) } : {}),
        });
        validateApplicationLocalPostgresFreshAuthority(next, next.revision, {
          operationId,
          application: current.selection.application,
          epoch: claim.epoch,
          selectedPlanDigest: current.selection.selectedPlanDigest,
          implementationIds: current.selection.members.map(member => member.implementationId),
        });
        if (!await claim.compareAndSet(current.revision, next)) {
          throw new Error('LOCAL_NATIVE_OPERATION_FRESH_ACTIVATION_CAS_CONFLICT');
        }
        await claim.assertCurrent();
        if (!dispatch && !application) return next;
        if (!claim.lease) throw new Error('LOCAL_NATIVE_OPERATION_EXECUTION_CAPABILITY_UNAVAILABLE');
        if (!executionMaterialization) throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_UNAVAILABLE', 'capability');
        const capability = Object.freeze({
          authority: next,
          lease: claim.lease,
          materialization: executionMaterialization,
          ...(currentExecution.compilerExecution
            ? { compilerExecution: currentExecution.compilerExecution }
            : {}),
        });
        if (application) {
          if (!current.selection.workloads || !currentExecution.compilerExecution?.workloads) {
            throw new Error('LOCAL_APPLICATION_COMPILER_AUTHORITY_UNAVAILABLE');
          }
          return runActiveApplication(operationId, claim, next, capability, currentExecution.compilerExecution, application);

        }
        if (!dispatch) throw new Error('LOCAL_NATIVE_OPERATION_EXECUTOR_UNAVAILABLE');
        const receipt = validateFreshExecutionReceipt(await dispatch(capability), current.selection);
        await claim.assertCurrent();
        const { epoch: _activeEpoch, pending: _pending, ...activated } = next;
        const completed: LocalNativeOperationState = Object.freeze({
          ...activated,
          revision: next.revision + 1,
          execution: Object.freeze({
            state: 'ready',
            epoch: claim.epoch,
            receiptDigest: digest(JSON.stringify(receipt)),
            retainedIdentityDigest: receipt.retainedIdentityDigest,
            implementations: receipt.implementations,
          }),
        });
        validateReadyExecution(completed);
        if (!await claim.compareAndSet(next.revision, completed)) {
          throw new Error('LOCAL_NATIVE_OPERATION_FRESH_COMPLETION_CAS_CONFLICT');
        }
        await claim.assertCurrent();
        return completed;
      });
    };
  const runApplication = async (operationId: string, allowFresh: boolean,
    application: (capability: LocalNativeFreshExecutionCapability, lifecycle: LocalNativeApplicationLifecycle) => Promise<LocalNativeApplicationCompletionReceipt>,
    observeStep?: (step: LocalNativeFreshAuthorityStep) => void,
  ) => {
    const original = await store.read(operationId);
    const stopped = original?.applicationExecution;
    const completed = stopped?.completedStop;
    if (stopped?.state !== 'stopped' || !completed || !original) {
      if (!allowFresh) throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_ACTIVATION_INELIGIBLE', 'stopped-not-fresh');
      return activateFresh(operationId, undefined, application, observeStep);
    }
    validateApplicationExecution(original);
    if (!store.withReleasedReopenClaim) {
      throw new Error('LOCAL_APPLICATION_REOPEN_FRONTIER_INVALID');
    }
    const selected = await select(operationId);
    const { executionMaterialization, compilerExecution } = selected;
    if (!executionMaterialization || !compilerExecution?.workloads || !selected.selection.workloads) {
      throw new Error('LOCAL_APPLICATION_COMPILER_AUTHORITY_UNAVAILABLE');
    }
    const evidence = completed.teardown.restartEvidence;
    const workload = compilerExecution.workloads;
    // Refuse an incompatible revision before the reopen's first transition, so the stop stays reopenable.
    const retainedChanges = [...retainedStateChanges(original.selection, selected.selection),
      ...localRetainedMigrationJournalChanges(evidence?.migrations ?? [], workload.migrations)];
    if (retainedChanges.length) throw retainedStateChangedError(retainedChanges);
    await issuer.prepareApplicationStart?.(workload);
    if (!evidence) throw new Error('LOCAL_APPLICATION_REOPEN_EVIDENCE_MISSING');
    if (Boolean(workload.localResourceAuthority) !== Boolean(evidence.workflowAuthority)
      || (selected.selection.managedEventLogs?.length ?? 0) + (workload.consumers?.length ?? 0) !== (evidence.retainedEventResources?.length ?? 0)) {
      throw new Error('LOCAL_APPLICATION_REOPEN_PROVIDER_EVIDENCE_MISSING');
    }
    return store.withReleasedReopenClaim(operationId, stopped.epoch, async claim => {
      if (!claim.lease) throw new Error('LOCAL_APPLICATION_REOPEN_CLAIM_UNAVAILABLE');
      const current = await claim.read();
      if (!current || digestApplicationDeploymentValue(current) !== digestApplicationDeploymentValue(original)) {
        throw new Error('LOCAL_APPLICATION_REOPEN_FRONTIER_CHANGED');
      }
      await claim.assertCurrent();
      const admitted = await select(operationId);
      if (admitted.selectedBytes !== selected.selectedBytes
        || !admitted.executionMaterialization
        || digestApplicationDeploymentValue(admitted.executionMaterialization) !== digestApplicationDeploymentValue(executionMaterialization)
        || !admitted.compilerExecution?.workloads) {
        throw new Error('LOCAL_APPLICATION_REOPEN_SELECTION_CHANGED');
      }
      await issuer.prepareApplicationStart?.(admitted.compilerExecution.workloads);
      await claim.assertCurrent();
      const next: LocalNativeOperationState = Object.freeze({ ...original,
        revision: original.revision + 1, selection: selected.selection, selectionDigest: selected.selectionDigest,
        epoch: claim.epoch, pending: Object.freeze({ id: `retained-reopen:${stopped.epoch}`, epoch: claim.epoch }),
        migration: Object.freeze({ state: 'retained-reopened', stoppedEpoch: stopped.epoch,
          stoppedRevision: original.revision, teardownDigest: completed.teardownDigest }),
        applicationExecution: Object.freeze({ state: 'starting', epoch: claim.epoch,
          workloadDigest: selected.selection.workloads?.digest ?? '', processes: Object.freeze([]) }) });
      if (!await claim.compareAndSet(original.revision, next)) throw new Error('LOCAL_APPLICATION_CAS_CONFLICT');
      return runActiveApplication(operationId, claim, next, Object.freeze({ authority: next, lease: claim.lease,
        materialization: admitted.executionMaterialization, compilerExecution: admitted.compilerExecution }), admitted.compilerExecution, application, completed);
    });
  };
  return Object.freeze({
    admit,
    runApplication,
    activateFresh: (operationId: string) => activateFresh(operationId),
    executeFresh: (operationId: string,
      dispatch: (capability: LocalNativeFreshExecutionCapability) => Promise<LocalNativeFreshExecutionReceipt>) =>
      activateFresh(operationId, dispatch),
    async liveApplicationStatus(operationId: string) {
      if (!live || live.operationId !== operationId) return undefined;
      await live.claim.assertCurrent();
      const state = await live.claim.read();
      if (!state || JSON.stringify(state) !== JSON.stringify(live.state)) throw new Error('LOCAL_APPLICATION_AUTHORITY_CHANGED');
      validateApplicationExecution(state);
      return state;
    },
    borrowedEpoch(_state: LocalNativeOperationState) {
      // Blocked migration has no active epoch. This is an explicit capability
      // shape for both future halves, not a license to manufacture one.
      throw new Error('LOCAL_NATIVE_OPERATION_EPOCH_UNAVAILABLE');
    },
  });
}

function canonicalSelectionMembers(selection: LocalNativeSelectionIdentity, includeListeners = true): string {
  const postgres = canonicalJsonV1String({ application: selection.application, profile: selection.profile, members: selection.members });
  return canonicalJsonV1String({ postgres, managedEventLogs: selection.managedEventLogs ?? [], managedObjectStores: selection.managedObjectStores ?? [], managedWorkflows: selection.managedWorkflows ?? [], ...(selection.managedIdentities ? { managedIdentities: selection.managedIdentities } : {}),
    ...(selection.managedActorRuntimes?.length ? { managedActorRuntimes: selection.managedActorRuntimes } : {}), localResourceAuthority: selection.workloads?.localResourceAuthority ?? null,
    ...(includeListeners ? { listenerPorts: selection.workloads?.listenerPorts ?? [] } : {}) });
}

/**
 * What a reopen would change in the application's retained state, named per resource. The retained state is
 * the provider resources that hold data (databases, event logs, object stores, workflow engines, identity
 * providers, actor runtimes, the workflow authority directory) with their physical declarations. The program
 * (selected plan, requirements, workloads, migrations) is a revision over that state: a reopen reconciles it,
 * the same as a deploy of a new revision over retained infrastructure, so it is not compared here.
 */
function retainedStateChanges(original: LocalNativeSelectionIdentity, selected: LocalNativeSelectionIdentity): readonly string[] {
  const changes: string[] = [];
  if (original.application !== selected.application) changes.push('application name');
  if (original.profile !== selected.profile) changes.push('profile');
  const kinds: readonly (readonly [string, readonly { readonly implementationId: string; readonly graphNodeId: string }[],
    readonly { readonly implementationId: string; readonly graphNodeId: string }[]])[] = [
    ['database', original.members, selected.members],
    ['event log', original.managedEventLogs ?? [], selected.managedEventLogs ?? []],
    ['object store', original.managedObjectStores ?? [], selected.managedObjectStores ?? []],
    ['workflow engine', original.managedWorkflows ?? [], selected.managedWorkflows ?? []],
    ['identity provider', original.managedIdentities ?? [], selected.managedIdentities ?? []],
    ['actor runtime', original.managedActorRuntimes ?? [], selected.managedActorRuntimes ?? []],
  ];
  for (const [kind, before, after] of kinds) {
    const ids = [...new Set([...before, ...after].map(row => row.implementationId))].sort();
    for (const id of ids) {
      const rows = (values: typeof before) => values.filter(row => row.implementationId === id)
        .sort((left, right) => left.graphNodeId < right.graphNodeId ? -1 : Number(left.graphNodeId > right.graphNodeId));
      const prior = rows(before), next = rows(after);
      // Named by the application graph's provider node, as the program declares it.
      const name = (prior[0] ?? next[0])?.graphNodeId ?? id;
      if (!prior.length) changes.push(`${kind} ${name} added`);
      else if (!next.length) changes.push(`${kind} ${name} removed`);
      else if (canonicalJsonV1String(prior) !== canonicalJsonV1String(next)) {
        const fields = prior.length === next.length ? prior.flatMap((row, index) => changedFields(row, next[index])) : ['bindings'];
        changes.push(`${kind} ${name} changed (${[...new Set(fields)].join(', ') || 'declaration'})`);
      }
    }
  }
  if (canonicalJsonV1String(original.workloads?.localResourceAuthority ?? null)
    !== canonicalJsonV1String(selected.workloads?.localResourceAuthority ?? null)) changes.push('workflow authority directory');
  return changes;
}

function changedFields(before: unknown, after: unknown, prefix = ''): readonly string[] {
  const isRecord = (value: unknown): value is object => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isRecord(before) || !isRecord(after)) {
    return canonicalJsonV1String(before ?? null) === canonicalJsonV1String(after ?? null) ? [] : [prefix || 'declaration'];
  }
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().flatMap(key => {
    const left: unknown = Reflect.get(before, key), right: unknown = Reflect.get(after, key);
    if (canonicalJsonV1String(left ?? null) === canonicalJsonV1String(right ?? null)) return [];
    // One level of detail names the moved property (physical.image, allocation.port) without echoing values.
    return !prefix && isRecord(left) && isRecord(right) ? changedFields(left, right, key) : [prefix ? `${prefix}.${key}` : key];
  });
}

/** A reopen whose retained resources are declared differently: name each one and the two ways on. */
function retainedStateChangedError(changes: readonly string[]): Error {
  return new Error(`LOCAL_APPLICATION_RETAINED_STATE_CHANGED: ${changes.join('; ')}. Local keeps this application's data in`
    + ' these resources and reopens it only while they are declared as when it was stopped. Restore that declaration to'
    + ' reopen the data, or start fresh, removing it, with archimancy dev --discard-failed-start --confirm-discard-retained');
}

/** @internal Shared store/authority check for active application versus finite provider state. */
export function validateLocalNativeApplicationExecution(state: LocalNativeOperationState): void {
  validateApplicationExecution(state);
}

function validateApplicationExecution(state: LocalNativeOperationState): void {
  const execution = state.applicationExecution;
  if (!execution || !['starting', 'ready', 'updating', 'stopped'].includes(execution.state)
    || !Number.isSafeInteger(execution.epoch) || execution.epoch < 1
    || !/^sha256:[a-f0-9]{64}$/u.test(execution.workloadDigest)
    || execution.workloadDigest !== state.selection.workloads?.digest
    || state.execution !== undefined || !Array.isArray(execution.processes)
    || (state.migration.state !== 'fresh-activated' && state.migration.state !== 'retained-reopened')
    || (state.migration.state === 'retained-reopened' && (
      !Number.isSafeInteger(state.migration.stoppedEpoch) || state.migration.stoppedEpoch < 1
      || state.migration.stoppedEpoch >= execution.epoch || !Number.isSafeInteger(state.migration.stoppedRevision)
      || state.migration.stoppedRevision < 3 || state.migration.stoppedRevision >= state.revision
      || !/^sha256:[a-f0-9]{64}$/u.test(state.migration.teardownDigest)))
    || (execution.state === 'stopped'
      ? state.epoch !== undefined || state.pending !== undefined || state.revision < 3
      : state.epoch !== execution.epoch || state.pending?.epoch !== execution.epoch || state.revision < 2)) {
    throw new Error('LOCAL_APPLICATION_STATE_INVALID');
  }
  const stopped = execution.completedStop;
  if (stopped !== undefined && (execution.state !== 'stopped'
    || stopped.apiVersion !== 'archimancy.localNativeCompletedStop/v1alpha1'
    || !Number.isSafeInteger(stopped.readyRevision) || stopped.readyRevision < 3 || stopped.readyRevision >= state.revision
    || !/^sha256:[a-f0-9]{64}$/u.test(stopped.retainedIdentityDigest)
    || stopped.teardown?.apiVersion !== 'archimancy.localApplicationCompletedTeardown/v1alpha1'
    || stopped.teardown.epoch !== execution.epoch || stopped.teardown.selectedPlanDigest !== state.selection.selectedPlanDigest
    || digestApplicationDeploymentValue(stopped.teardown) !== stopped.teardownDigest)) throw new Error('LOCAL_APPLICATION_STOP_EVIDENCE_INVALID');
  if (stopped !== undefined) {
    const teardown = validateApplicationLocalCompletedTeardownRecord(stopped.teardown);
    const evidence = teardown.restartEvidence;
    if (evidence !== undefined) {
      if (canonicalJsonV1String(evidence.migrations.map(value => value.nodeId))
        !== canonicalJsonV1String([...(state.selection.workloads?.migrationResourceIds ?? [])].sort())) {
        throw new Error('LOCAL_APPLICATION_STOP_MIGRATION_CUSTODY_CHANGED');
      }
      const selected = [...(state.selection.managedObjectStores ?? []), ...(state.selection.managedWorkflows ?? [])];
      if (canonicalJsonV1String(evidence.providerCredentials.map(value => value.implementationId))
        !== canonicalJsonV1String(selected.map(value => value.implementationId).sort())) {
        throw new Error('LOCAL_APPLICATION_STOP_CREDENTIAL_CUSTODY_CHANGED');
      }
    }
  }
  if (execution.state !== 'ready') {
    if (execution.processes.length) throw new Error('LOCAL_APPLICATION_STATE_INVALID');
    return;
  }
  const expected = state.selection.workloads.processResourceIds ?? state.selection.workloads.physicalResourceIds;
  if (execution.processes.length !== expected.length
    || new Set(execution.processes.map(process => process.nodeId)).size !== expected.length
    || new Set(execution.processes.map(process => process.pid)).size !== expected.length
    || execution.processes.some(process => !expected.includes(process.nodeId)
      || !Number.isSafeInteger(process.pid) || process.pid < 1
      || !/^sha256:[a-f0-9]{64}$/u.test(process.configurationDigest)
      || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]*\//u.test(process.healthUrl))) {
    throw new Error('LOCAL_APPLICATION_STATE_INVALID');
  }
}

function validateFreshExecutionReceipt(
  receipt: LocalNativeFreshExecutionReceipt,
  selection: LocalNativeSelectionIdentity,
): LocalNativeFreshExecutionReceipt {
  const implementations = [...new Set(selection.members.map(member => member.implementationId))].sort();
  if (!receipt || typeof receipt !== 'object'
    || receipt.apiVersion !== 'archimancy.localNativeFreshExecutionReceipt/v1alpha1'
    || !/^sha256:[a-f0-9]{64}$/u.test(receipt.retainedIdentityDigest)
    || !Array.isArray(receipt.implementations)
    || new Set(receipt.implementations).size !== receipt.implementations.length
    || JSON.stringify([...receipt.implementations].sort()) !== JSON.stringify(implementations)) {
    throw new Error('LOCAL_NATIVE_OPERATION_EXECUTION_RECEIPT_INVALID');
  }
  return Object.freeze({
    apiVersion: receipt.apiVersion,
    retainedIdentityDigest: receipt.retainedIdentityDigest,
    implementations: Object.freeze([...implementations]),
  });
}

function validateReadyExecution(state: LocalNativeOperationState): void {
  const execution = state.execution;
  const implementations = [...new Set(state.selection.members.map(member => member.implementationId))].sort();
  const expectedReceiptDigest = execution ? digest(JSON.stringify({
    apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
    retainedIdentityDigest: execution.retainedIdentityDigest,
    implementations,
  })) : '';
  if (state.apiVersion !== 'archimancy.localNativeOperationAuthority/v1alpha1'
    || state.revision !== 3 || state.epoch !== undefined || state.pending !== undefined
    || state.migration.state !== 'fresh-activated'
    || !/^sha256:[a-f0-9]{64}$/u.test(state.migration.observationDigest)
    || Number.isNaN(Date.parse(state.migration.observedAt))
    || new Date(state.migration.observedAt).toISOString() !== state.migration.observedAt
    || !execution || execution.state !== 'ready'
    || !Number.isSafeInteger(execution.epoch) || execution.epoch < 1
    || !/^sha256:[a-f0-9]{64}$/u.test(execution.receiptDigest)
    || execution.receiptDigest !== expectedReceiptDigest
    || !/^sha256:[a-f0-9]{64}$/u.test(execution.retainedIdentityDigest)
    || !Array.isArray(execution.implementations)
    || new Set(execution.implementations).size !== execution.implementations.length
    || JSON.stringify([...execution.implementations].sort()) !== JSON.stringify(implementations)) {
    throw new Error('LOCAL_NATIVE_OPERATION_READY_STATE_INVALID');
  }
}

const freshObservationChecks: readonly LocalNativeFreshObservationCheck[] = Object.freeze([
  'alchemy-records', 'artifact-roots', 'containers', 'generic-supervisor-records',
  'host-ports', 'retained-volumes',
]);
const providerFreshObservationChecks: readonly LocalNativeFreshObservationCheck[] = Object.freeze(
  freshObservationChecks.filter(check => check !== 'alchemy-records'),
);

function validateFreshObservation(
  observation: LocalNativeFreshObservation,
  selection: LocalNativeSelectionIdentity,
): LocalNativeFreshObservation {
  if (!observation || typeof observation !== 'object'
    || observation.apiVersion !== 'archimancy.localNativeFreshObservation/v1alpha1'
    || Number.isNaN(Date.parse(observation.observedAt))
    || new Date(observation.observedAt).toISOString() !== observation.observedAt
    || !Array.isArray(observation.checks)
    || !Array.isArray(observation.implementations)
    || !Array.isArray(observation.genericSupervisorRecordPaths)
    || !Array.isArray(observation.daemonContexts)
    || !Array.isArray(observation.collisions)
    // The atomic claim owns the Alchemy record inventory and checks it before
    // and after this provider observation. A physical observer cannot claim
    // that authority-owned evidence on its own.
    || JSON.stringify([...observation.checks].sort()) !== JSON.stringify([...providerFreshObservationChecks, ...((selection.managedWorkflows?.length ?? 0) ? ['networks'] : [])].sort())
    || observation.collisions.length !== 0) {
    throw new Error('LOCAL_NATIVE_OPERATION_FRESH_OBSERVATION_INVALID');
  }
  const workflows = selection.managedWorkflows ?? [];
  const physicalMembers = [...selection.members, ...(selection.managedEventLogs ?? []), ...(selection.managedObjectStores ?? []),
    ...(selection.managedActorRuntimes ?? []).map(({ implementationId, allocation }) => ({ implementationId, physical: { dockerContext: allocation.context,
      containerName: allocation.containerName, volumeName: allocation.volumeName, loopbackPort: allocation.port } }))];
  const implementations = [...new Set([...physicalMembers, ...workflows].map(member => member.implementationId))].sort();
  if (JSON.stringify([...observation.implementations].sort()) !== JSON.stringify(implementations)
    || new Set(observation.implementations).size !== observation.implementations.length) {
    throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_OBSERVATION_INCOMPLETE', 'implementations');
  }
  if (JSON.stringify([...observation.genericSupervisorRecordPaths].sort())
    !== JSON.stringify([...selection.freshObservation.genericSupervisorRecordPaths].sort())) {
    throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_OBSERVATION_INCOMPLETE', 'supervisor-record-paths');
  }
  const contexts = [...new Set([...physicalMembers.map(member => member.physical.dockerContext), ...workflows.map(member => member.allocation.context)])].sort();
  const observedContexts = [...observation.daemonContexts]
    .sort((left, right) => left.context.localeCompare(right.context));
  if (JSON.stringify(observedContexts.map(entry => entry.context)) !== JSON.stringify(contexts)
    || new Set(observedContexts.map(entry => entry.context)).size !== observedContexts.length
    || observedContexts.some(entry => !entry.daemonId.trim() || /[\r\n\0]/u.test(entry.daemonId))) {
    throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_DAEMON_OBSERVATION_INVALID', 'daemon-contexts');
  }
  const daemonByContext = new Map(observedContexts.map(entry => [entry.context, entry.daemonId]));
  const daemonClaims = new Map<string, string>();
  const observedImplementations = new Set<string>();
  for (const member of physicalMembers) {
    if (observedImplementations.has(member.implementationId)) continue;
    observedImplementations.add(member.implementationId);
    const daemonId = daemonByContext.get(member.physical.dockerContext);
    if (!daemonId) throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_DAEMON_OBSERVATION_INVALID', 'member-context');
    for (const [kind, name] of [['container', member.physical.containerName],
      ['retained-volume', member.physical.volumeName], ['loopback-port', String(member.physical.loopbackPort)]] as const) {
      const key = JSON.stringify([daemonId, kind, name]);
      const owner = daemonClaims.get(key);
      if (owner && owner !== member.implementationId) {
        throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_DAEMON_CLAIM_COLLISION', 'member-claim');
      }
      daemonClaims.set(key, member.implementationId);
    }
  }
  for (const workflow of workflows) {
    const a = workflow.allocation, daemonId = daemonByContext.get(a.context);
    if (!daemonId) throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_DAEMON_OBSERVATION_INVALID', 'workflow-context');
    const claims = [['container', a.databaseContainerName], ['container', a.liteContainerName],
      ['retained-volume', a.databaseVolumeName], ['network', a.networkName],
      ...[a.databasePort, a.apiPort, a.grpcPort].map(port => ['loopback-port', String(port)])];
    for (const [kind, name] of claims) {
      const key = JSON.stringify([daemonId, kind, name]), owner = daemonClaims.get(key);
      if (owner && owner !== workflow.implementationId) throw refusalError('LOCAL_NATIVE_OPERATION_FRESH_DAEMON_CLAIM_COLLISION', 'workflow-claim');
      daemonClaims.set(key, workflow.implementationId);
    }
  }
  return Object.freeze({ apiVersion: observation.apiVersion, observedAt: observation.observedAt,
    // typecast: Snapshot elements are checked for numeric port bounds and uniqueness before typed immutable capture.
    checks: Object.freeze([...freshObservationChecks, ...(workflows.length ? ['networks' as const] : [])]),
    implementations: Object.freeze(implementations),
    genericSupervisorRecordPaths: Object.freeze([...observation.genericSupervisorRecordPaths].sort()),
    daemonContexts: Object.freeze(observedContexts.map(entry => Object.freeze({
      context: entry.context, daemonId: entry.daemonId,
    }))),
    collisions: Object.freeze([]),
  });
}

/** @internal Verify existing historical evidence; never observe freshness or grant effects. */
export function verifyLocalNativePendingDaemonCommitment(
  state: LocalNativeOperationState,
  candidates: LocalNativeFreshObservation['daemonContexts'],
): LocalNativeFreshObservation['daemonContexts'] {
  let check: 'frontier' | 'selection-layout' | 'daemon-vector' | 'commitment' = 'frontier';
  const fail = (): never => { throw new Error(`LOCAL_NATIVE_PARTIAL_RETIREMENT_DAEMON_COMMITMENT_INVALID: check=${check}`); };
  try {
    validateApplicationExecution(state);
    if (state.revision !== 2 || state.execution !== undefined || state.applicationExecution?.state !== 'starting'
      || state.applicationExecution.processes.length !== 0 || state.migration.state !== 'fresh-activated'
      || !state.epoch || state.pending?.epoch !== state.epoch
      || state.pending.id !== `fresh-activation:${state.migration.observationDigest.slice(7)}`
      || digest(JSON.stringify(state.selection)) !== state.selectionDigest) return fail();
    // This codec deliberately preserves the old plain-JSON commitment's field
    // order. A current clock, canonical key sort or new epoch is not a witness.
    check = 'selection-layout';
    const selection = validateSelection(state.selection);
    if (JSON.stringify(selection) !== JSON.stringify(state.selection)
      || !Array.isArray(candidates) || candidates.some(entry => typeof entry?.context !== 'string'
        || typeof entry.daemonId !== 'string' || entry.daemonId.length > 1024)) return fail();
    const workflows = selection.managedWorkflows ?? [];
    const members = [...selection.members, ...(selection.managedEventLogs ?? []),
      ...(selection.managedObjectStores ?? []), ...(selection.managedActorRuntimes ?? []), ...workflows];
    check = 'daemon-vector';
    const observation = validateFreshObservation({
      apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1', observedAt: state.migration.observedAt,
      // typecast: The fixed optional network check is the historical codec's literal discriminant.
      checks: [...providerFreshObservationChecks, ...(workflows.length ? ['networks' as const] : [])],
      implementations: [...new Set(members.map(member => member.implementationId))].sort(),
      genericSupervisorRecordPaths: [...selection.freshObservation.genericSupervisorRecordPaths].sort(),
      daemonContexts: candidates.map(entry => ({ context: entry.context, daemonId: entry.daemonId })), collisions: [],
    }, selection);
    check = 'commitment';
    if (digest(JSON.stringify({ operationId: state.operationId, selectionDigest: state.selectionDigest,
      epoch: state.epoch, observation })) !== state.migration.observationDigest) return fail();
    return observation.daemonContexts;
  } catch { return fail(); }
}

function digest(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

/** A refusal that names the failed check, for codes thrown from several sites. */
function refusalError(code: string, check: string): Error {
  return new Error(`${code}: check=${check}`);
}

function validateExecutionMaterialization(
  materialization: LocalNativeFreshExecutionMaterialization,
  selection: LocalNativeSelectionIdentity,
): LocalNativeFreshExecutionMaterialization {
  const root = snapshotExactRecord(materialization, 'root',
    ['apiVersion', 'selectedPlanDigest', 'requirementsDigest', 'runtimeConnections', 'localPostgres'], ['workloadDigest', 'managedEventLogs', 'managedObjectStores', 'managedWorkflows', 'managedIdentities', 'managedActorRuntimes']);
  if (root.apiVersion !== 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1'
    || root.selectedPlanDigest !== selection.selectedPlanDigest
    || root.requirementsDigest !== selection.requirementsDigest
    || !selection.executionMaterializationDigest
    || root.workloadDigest !== selection.workloads?.digest) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'root-identity');
  }
  const issuedLocalPostgres = snapshotExactArray(root.localPostgres, 'localPostgres');
  const membersByImplementation = new Map<string, LocalNativeSelectionIdentity['members'][number]>();
  for (const member of selection.members) {
    const prior = membersByImplementation.get(member.implementationId);
    if (prior && (prior.configurationDigest !== member.configurationDigest
      || JSON.stringify(prior.physical) !== JSON.stringify(member.physical)
      || JSON.stringify(prior.administratorCredentialSource) !== JSON.stringify(member.administratorCredentialSource)
      || JSON.stringify(prior.runtimeCredentialSource) !== JSON.stringify(member.runtimeCredentialSource))) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'member-duplicate-differs');
    }
    membersByImplementation.set(member.implementationId, member);
  }
  const seen = new Set<string>();
  const localPostgres = issuedLocalPostgres.map(value => {
    const entry = snapshotExactRecord(value, 'localPostgres',
      ['implementationId', 'configurationDigest', 'resources', 'administratorCredential', 'runtimeCredential']);
    if (typeof entry.implementationId !== 'string' || seen.has(entry.implementationId)) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'local-postgres-duplicate');
    }
    seen.add(entry.implementationId);
    const member = membersByImplementation.get(entry.implementationId);
    const resources = snapshotExactRecord(entry.resources, 'localPostgres.resources',
      ['implementationId', 'context', 'containerName', 'volumeName', 'image', 'port', 'credentialFile', 'runtimeBootstrap'],
      ['maxConnections']);
    const bootstrap = snapshotExactRecord(resources.runtimeBootstrap, 'localPostgres.runtimeBootstrap', ['credentialFile', 'scriptFile']);
    const maxConnections = postgresConnectionCapacity(resources.maxConnections);
    if (!member || entry.configurationDigest !== member.configurationDigest
      || resources.implementationId !== member.implementationId
      || resources.context !== member.physical.dockerContext
      || resources.containerName !== member.physical.containerName
      || resources.volumeName !== member.physical.volumeName
      || resources.image !== member.physical.image
      || resources.port !== member.physical.loopbackPort
      || resources.credentialFile !== join(member.physical.artifactRoot, 'administrator-password')
      || bootstrap.credentialFile !== join(member.physical.artifactRoot, 'runtime-password')
      || bootstrap.scriptFile !== join(member.physical.artifactRoot, 'runtime-bootstrap.sh')) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'local-postgres-resources');
    }
    // typecast: validateCredentialSource checks the decoded credential source.
    const administratorCredential = validateCredentialSource(entry.administratorCredential as LocalNativeCredentialSource);
    // typecast: validateCredentialSource checks the decoded credential source.
    const runtimeCredential = validateCredentialSource(entry.runtimeCredential as LocalNativeCredentialSource);
    if (JSON.stringify(administratorCredential) !== JSON.stringify(member.administratorCredentialSource)
      || JSON.stringify(runtimeCredential) !== JSON.stringify(member.runtimeCredentialSource)) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'local-postgres-credentials');
    }
    return Object.freeze({
      implementationId: member.implementationId,
      configurationDigest: member.configurationDigest,
      resources: Object.freeze({
        implementationId: member.implementationId,
        context: member.physical.dockerContext,
        containerName: member.physical.containerName,
        volumeName: member.physical.volumeName,
        image: member.physical.image,
        port: member.physical.loopbackPort,
        ...(maxConnections === undefined ? {} : { maxConnections }),
        // typecast: the decoded resource fields were checked as strings above.
        credentialFile: resources.credentialFile as string,
        runtimeBootstrap: Object.freeze({
          // typecast: the decoded bootstrap fields were checked as strings above.
          credentialFile: bootstrap.credentialFile as string,
          // typecast: the decoded bootstrap fields were checked as strings above.
          scriptFile: bootstrap.scriptFile as string,
        }),
      }),
      administratorCredential,
      runtimeCredential,
    });
  }).sort((left, right) => left.implementationId.localeCompare(right.implementationId));
  if (seen.size !== membersByImplementation.size
    || [...membersByImplementation.keys()].some(implementationId => !seen.has(implementationId))) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'local-postgres-members');
  }
  const connectionKeys = new Set<string>();
  const runtimeConnections = snapshotExactArray(root.runtimeConnections, 'runtimeConnections').map(value => {
    const entry = snapshotExactRecord(value, 'runtimeConnections', [
      'consumerNodeId', 'consumerKind', 'connectionEnvName', 'providerNodeId',
      'aliasPath', 'bindingId', 'implementationId', 'configurationDigest', 'runtimeAdapter',
    ]);
    const member = typeof entry.implementationId === 'string'
      ? membersByImplementation.get(entry.implementationId)
      : undefined;
    const aliasPath = snapshotExactArray(entry.aliasPath, 'runtimeConnections.aliasPath');
    const key = JSON.stringify([entry.consumerNodeId, entry.connectionEnvName, entry.implementationId]);
    if (!member || entry.configurationDigest !== member.configurationDigest
      || typeof entry.consumerNodeId !== 'string' || !entry.consumerNodeId
      || !applicationImplementationRuntimeConnectionConsumerKinds.some(kind => kind === entry.consumerKind)
      || typeof entry.connectionEnvName !== 'string'
      || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(entry.connectionEnvName)
      || typeof entry.providerNodeId !== 'string' || !entry.providerNodeId
      || typeof entry.bindingId !== 'string' || !entry.bindingId
      || typeof entry.runtimeAdapter !== 'string' || !entry.runtimeAdapter
      || aliasPath.length === 0 || aliasPath.some(alias => typeof alias !== 'string' || !alias)
      || connectionKeys.has(key)) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'runtime-connection');
    }
    connectionKeys.add(key);
    // typecast: the alias path elements were checked as strings above.
    return Object.freeze({
      consumerNodeId: entry.consumerNodeId,
      consumerKind: entry.consumerKind,
      connectionEnvName: entry.connectionEnvName,
      providerNodeId: entry.providerNodeId,
      // typecast: the alias path elements were checked as strings above.
      aliasPath: Object.freeze(aliasPath as string[]),
      bindingId: entry.bindingId,
      implementationId: member.implementationId,
      configurationDigest: member.configurationDigest,
      runtimeAdapter: entry.runtimeAdapter,
    }) as ApplicationImplementationRuntimeConnection;
  }).sort((left, right) => left.consumerNodeId.localeCompare(right.consumerNodeId)
    || left.connectionEnvName.localeCompare(right.connectionEnvName));
  const managedEventLogs = root.managedEventLogs === undefined ? [] : snapshotExactArray(root.managedEventLogs, 'managedEventLogs').map(value => {
    const entry = snapshotExactRecord(value, 'managedEventLogs', ['implementationId', 'configurationDigest', 'context', 'image', 'port', 'containerName', 'volumeName'], ['fixedCapacityBacking']);
    const admitted = selection.managedEventLogs?.find(member => member.implementationId === entry.implementationId);
    if (!admitted) throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'event-log-unadmitted');
    const fixedCapacityBacking = snapshotBackingProperty(entry, admitted.implementationId);
    if (entry.configurationDigest !== admitted.configurationDigest
      || entry.context !== admitted.physical.dockerContext || entry.image !== admitted.physical.image
      || entry.port !== admitted.physical.loopbackPort || entry.containerName !== admitted.physical.containerName
      || entry.volumeName !== admitted.physical.volumeName
      || canonicalJsonV1String(fixedCapacityBacking ?? null) !== canonicalJsonV1String(admitted.physical.fixedCapacityBacking ?? null)) throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'event-log-physical');
    return Object.freeze({ implementationId: admitted.implementationId, configurationDigest: admitted.configurationDigest,
      context: admitted.physical.dockerContext, image: admitted.physical.image, port: admitted.physical.loopbackPort,
      containerName: admitted.physical.containerName, volumeName: admitted.physical.volumeName,
      ...(fixedCapacityBacking ? { fixedCapacityBacking } : {}) });
  });
  if (managedEventLogs.length !== (selection.managedEventLogs?.length ?? 0)
    || new Set(managedEventLogs.map(value => value.implementationId)).size !== managedEventLogs.length) throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'event-log-set');
  const managedObjectStores = root.managedObjectStores === undefined ? [] : snapshotExactArray(root.managedObjectStores, 'managedObjectStores').map(value => {
    const entry = snapshotExactRecord(value, 'managedObjectStores', ['implementationId', 'configurationDigest', 'context', 'image', 'port', 'containerName', 'volumeName', 'artifactDirectory'], ['fixedCapacityBacking']);
    const admitted = selection.managedObjectStores?.find(member => member.implementationId === entry.implementationId);
    if (!admitted) throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'object-store-unadmitted');
    const fixedCapacityBacking = snapshotBackingProperty(entry, admitted.implementationId);
    if (entry.configurationDigest !== admitted.configurationDigest
      || entry.context !== admitted.physical.dockerContext || entry.image !== admitted.physical.image
      || entry.port !== admitted.physical.loopbackPort || entry.containerName !== admitted.physical.containerName
      || entry.volumeName !== admitted.physical.volumeName || entry.artifactDirectory !== admitted.physical.artifactRoot
      || canonicalJsonV1String(fixedCapacityBacking ?? null) !== canonicalJsonV1String(admitted.physical.fixedCapacityBacking ?? null)) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'object-store-physical');
    }
    return Object.freeze({ implementationId: admitted.implementationId, configurationDigest: admitted.configurationDigest,
      context: admitted.physical.dockerContext, image: admitted.physical.image, port: admitted.physical.loopbackPort,
      containerName: admitted.physical.containerName, volumeName: admitted.physical.volumeName, artifactDirectory: admitted.physical.artifactRoot,
      ...(fixedCapacityBacking ? { fixedCapacityBacking } : {}) });
  });
  if (managedObjectStores.length !== (selection.managedObjectStores?.length ?? 0)
    || new Set(managedObjectStores.map(value => value.implementationId)).size !== managedObjectStores.length) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'object-store-set');
  }
  const managedWorkflows = root.managedWorkflows === undefined ? [] : snapshotWorkflowArray(root.managedWorkflows).map(value => {
    const allocation = snapshotLocalNativeHatchetAllocation(value);
    const admitted = selection.managedWorkflows?.find(member => member.implementationId === allocation.implementationId);
    if (!admitted || canonicalJsonV1String(allocation) !== canonicalJsonV1String(admitted.allocation)) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'workflow-allocation');
    }
    return allocation;
  });
  if (managedWorkflows.length !== (selection.managedWorkflows?.length ?? 0)
    || new Set(managedWorkflows.map(value => value.implementationId)).size !== managedWorkflows.length) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'workflow-set');
  }
  const managedIdentities = root.managedIdentities === undefined ? [] : snapshotExactArray(root.managedIdentities, 'managedIdentities').map(value => {
    // typecast: the snapshot below refuses any field outside the exact allocation shape.
    const allocation = snapshotApplicationLocalOryAllocation(value as ApplicationLocalOryAllocation);
    const admitted = selection.managedIdentities?.find(member => member.implementationId === allocation.implementationId);
    if (!admitted || canonicalJsonV1String(allocation) !== canonicalJsonV1String(admitted.allocation)) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'identity-allocation');
    }
    return allocation;
  });
  if (managedIdentities.length !== (selection.managedIdentities?.length ?? 0)
    || new Set(managedIdentities.map(value => value.implementationId)).size !== managedIdentities.length) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'identity-set');
  }
  const managedActorRuntimes = root.managedActorRuntimes === undefined ? [] : snapshotWorkflowArray(root.managedActorRuntimes).map(value => {
    const allocation = snapshotLocalNativeRivetEngineAllocation(value);
    const admitted = selection.managedActorRuntimes?.find(member => member.implementationId === allocation.implementationId);
    if (!admitted || canonicalJsonV1String(allocation) !== canonicalJsonV1String(admitted.allocation)) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'actor-runtime-allocation');
    }
    return allocation;
  });
  if (managedActorRuntimes.length !== (selection.managedActorRuntimes?.length ?? 0)
    || new Set(managedActorRuntimes.map(value => value.implementationId)).size !== managedActorRuntimes.length) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'actor-runtime-set');
  }
  // typecast: Exact materialization fields and selected resource identities were validated before the immutable projection.
  const normalized = Object.freeze({
    apiVersion: root.apiVersion,
    selectedPlanDigest: selection.selectedPlanDigest,
    requirementsDigest: selection.requirementsDigest,
    runtimeConnections: Object.freeze(runtimeConnections),
    localPostgres: Object.freeze(localPostgres),
    ...(typeof root.workloadDigest === 'string' ? { workloadDigest: root.workloadDigest } : {}),
    ...(root.managedEventLogs !== undefined ? { managedEventLogs: Object.freeze(managedEventLogs) } : {}),
    ...(root.managedObjectStores !== undefined ? { managedObjectStores: Object.freeze(managedObjectStores) } : {}),
    ...(root.managedWorkflows !== undefined ? { managedWorkflows: Object.freeze(managedWorkflows) } : {}),
    ...(root.managedIdentities !== undefined ? { managedIdentities: Object.freeze(managedIdentities) } : {}),
    ...(root.managedActorRuntimes !== undefined ? { managedActorRuntimes: Object.freeze(managedActorRuntimes) } : {}),
  }) as LocalNativeFreshExecutionMaterialization;
  if (digestApplicationDeploymentValue(normalized) !== selection.executionMaterializationDigest) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', 'digest');
  }
  return normalized;
}

function snapshotExactArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', `exact-array-${field}-type`);
  }
  const length = Reflect.get(value, 'length');
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', `exact-array-${field}-length`);
  }
  const keys = Reflect.ownKeys(value);
  const expectedKeys = new Set<PropertyKey>(['length', ...Array.from({ length }, (_, index) => String(index))]);
  if (keys.length !== expectedKeys.size || keys.some(key => !expectedKeys.has(key))) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', `exact-array-${field}-keys`);
  }
  const snapshot: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const key = String(index);
    if (!Object.hasOwn(value, key)) {
      throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', `exact-array-${field}-hole`);
    }
    snapshot.push(Reflect.get(value, key));
  }
  return Object.freeze(snapshot);
}

function snapshotExactRecord(
  value: unknown,
  field: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', `exact-record-${field}-type`);
  }
  const keys = Object.keys(value);
  const allowed = new Set([...required, ...optional]);
  if (required.some(key => !keys.includes(key)) || keys.some(key => !allowed.has(key))) {
    throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', `exact-record-${field}-keys`);
  }
  const snapshot: Record<string, unknown> = {};
  for (const key of keys) {
    if (key === 'fixedCapacityBacking') {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true) {
        throw refusalError('LOCAL_NATIVE_OPERATION_EXECUTION_MATERIALIZATION_INVALID', `exact-record-${field}-backing`);
      }
      snapshot[key] = descriptor.value;
    } else snapshot[key] = Reflect.get(value, key);
  }
  return Object.freeze(snapshot);
}

function snapshotManagedObjectStorageRecord(value: unknown, required: readonly string[], optional: readonly string[] = []): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'object-store-record-type');
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (required.some(key => !keys.includes(key))
    || keys.some(key => typeof key !== 'string' || ![...required, ...optional].includes(key))) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'object-store-record-keys');
  const snapshot: Record<string, unknown> = {};
  for (const key of [...required, ...optional.filter(key => keys.includes(key))]) {
    const descriptor = descriptors[key];
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'object-store-record-field');
    snapshot[key] = descriptor.value;
  }
  return Object.freeze(snapshot);
}

/** Exact public snapshot only; it grants no mounted-filesystem authority. */
function snapshotBackingProperty(value: unknown, implementationId: string): ApplicationLocalFixedCapacityBacking | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'backing-holder');
  const descriptor = Object.getOwnPropertyDescriptor(value, 'fixedCapacityBacking');
  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true || descriptor.value === undefined) {
    throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'backing-descriptor');
  }
  return snapshotApplicationLocalFixedCapacityBacking(descriptor.value, implementationId);
}

function validateSelection(selection: LocalNativeSelectionIdentity): LocalNativeSelectionIdentity {
  const digest = (value: string) => /^sha256:[a-f0-9]{64}$/u.test(value);
  if (!selection || typeof selection !== 'object' || !selection.application?.trim() || !selection.profile?.trim()
    || !digest(selection.selectedPlanDigest) || !digest(selection.applicationPlanDigest)
    || (selection.executionMaterializationDigest !== undefined
      && !digest(selection.executionMaterializationDigest))
    || !Array.isArray(selection.physicalResourceIds) || selection.physicalResourceIds.length === 0
    || selection.physicalResourceIds.some(id => typeof id !== 'string' || !id.trim())
    || new Set(selection.physicalResourceIds).size !== selection.physicalResourceIds.length
    || !digest(selection.requirementsDigest)
    || !digest(selection.cohortDigest) || !selection.freshObservation
    || !Array.isArray(selection.freshObservation.genericSupervisorRecordPaths)
    || selection.freshObservation.genericSupervisorRecordPaths.length === 0
    || new Set(selection.freshObservation.genericSupervisorRecordPaths).size
      !== selection.freshObservation.genericSupervisorRecordPaths.length
    || selection.freshObservation.genericSupervisorRecordPaths.some(path => !isAbsolute(path)
      || resolve(path) !== path || path === sep || /[\r\n\0]/u.test(path))
    || !Array.isArray(selection.members) || selection.members.length === 0) {
    throw new Error('LOCAL_NATIVE_OPERATION_SELECTION_INVALID');
  }
  const nodes = new Set<string>(), bindings = new Set<string>();
  const implementations = new Map<string, string>();
  const physicalClaims = new Map<string, string>();
  for (const member of selection.members) {
    const physical = member.physical;
    const administrator = validateCredentialSource(member.administratorCredentialSource);
    const runtime = validateCredentialSource(member.runtimeCredentialSource);
    // Keep the native authority's explicit repository boundary and exact identity.
    // Name the check and supported official spelling; never infer a registry.
    if (!physical || typeof physical.image !== 'string' || /\s/u.test(physical.image)
      || !/^[^\s@/]+\/[^\s@]+@sha256:[a-f0-9]{64}$/u.test(physical.image)) {
      throw new Error('LOCAL_NATIVE_OPERATION_COHORT_INVALID: check=postgres-image-reference; member='
        + localNativeDiagnosticMember(member.implementationId)
        + '; required=explicit-repository/name@sha256; official=docker.io/library/<name>@sha256');
    }
    if (!member.graphNodeId?.trim() || !member.bindingId?.trim() || !member.implementationId?.trim()
      || !digest(member.configurationDigest) || !digest(member.physicalDeclarationDigest)
      || !physical.dockerContext?.trim() || !physical.containerName?.trim() || !physical.volumeName?.trim()
      || !Number.isInteger(physical.loopbackPort) || physical.loopbackPort < 1 || physical.loopbackPort > 65535
      || !physical.artifactRoot?.startsWith('/') || physical.artifactRoot === '/'
      || physical.artifactRoot.includes('..')
      || (administrator.source === 'environment' && runtime.source === 'environment'
        && administrator.reference === runtime.reference)
      || nodes.has(member.graphNodeId) || bindings.has(member.bindingId)) {
      throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'member-identity');
    }
    nodes.add(member.graphNodeId); bindings.add(member.bindingId);
    const physicalIdentity = [physical.image, physical.dockerContext, physical.containerName,
      physical.volumeName, physical.loopbackPort, physical.artifactRoot];
    const identity = JSON.stringify([member.configurationDigest, member.physicalDeclarationDigest, physicalIdentity,
      administrator, runtime]);
    const prior = implementations.get(member.implementationId);
    if (prior && prior !== identity) throw new Error('LOCAL_NATIVE_OPERATION_ALIAS_MISMATCH');
    implementations.set(member.implementationId, identity);
    for (const claim of [`name:${physical.containerName}`, `volume:${physical.volumeName}`]) {
      const key = `${physical.dockerContext}:${claim}`;
      const owner = physicalClaims.get(key);
      if (owner && owner !== member.implementationId) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'member-physical');
      physicalClaims.set(key, member.implementationId);
    }
    // Context names can alias one daemon and published loopback ports share
    // the host, so this reservation is global even before daemon observation.
    const portKey = `port:${physical.loopbackPort}`;
    const portOwner = physicalClaims.get(portKey);
    if (portOwner && portOwner !== member.implementationId) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'member-port');
    physicalClaims.set(portKey, member.implementationId);
    const artifactKey = `artifact:${physical.artifactRoot}`;
    const artifactOwner = physicalClaims.get(artifactKey);
    if (artifactOwner && artifactOwner !== member.implementationId) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'member-artifact-root');
    physicalClaims.set(artifactKey, member.implementationId);
  }
  // The current blocked issuer supports only native PostgreSQL. Its selected
  // Alchemy plan must name both resources of every distinct implementation,
  // with aliases sharing that pair and no unaccounted resource admitted into
  // the future effect frontier. A wider local graph needs an explicit authority
  // inventory before the API can activate it.
  const expectedResourceIds = [...implementations.keys()]
    .flatMap(id => [`${id}.data`, `${id}.container`]);
  const managedInput = selection.managedEventLogs ?? [];
  if (!Array.isArray(managedInput)) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'event-logs-array');
  const managed = managedInput.map(value => {
    const entry = snapshotManagedObjectStorageRecord(value, ['graphNodeId', 'bindingId', 'implementationId', 'configurationDigest', 'physicalDeclarationDigest', 'physical']);
    const physical = snapshotManagedObjectStorageRecord(entry.physical, ['image', 'dockerContext', 'containerName', 'volumeName', 'loopbackPort'], ['fixedCapacityBacking']);
    if (typeof entry.graphNodeId !== 'string' || typeof entry.bindingId !== 'string' || typeof entry.implementationId !== 'string'
      || typeof entry.configurationDigest !== 'string' || typeof entry.physicalDeclarationDigest !== 'string'
      || typeof physical.image !== 'string' || typeof physical.dockerContext !== 'string'
      || typeof physical.containerName !== 'string' || typeof physical.volumeName !== 'string' || typeof physical.loopbackPort !== 'number') throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'event-log-physical');
    const fixedCapacityBacking = snapshotBackingProperty(physical, entry.implementationId);
    return { graphNodeId: entry.graphNodeId, bindingId: entry.bindingId, implementationId: entry.implementationId,
      configurationDigest: entry.configurationDigest, physicalDeclarationDigest: entry.physicalDeclarationDigest,
      physical: { image: physical.image, dockerContext: physical.dockerContext, containerName: physical.containerName,
        volumeName: physical.volumeName, loopbackPort: physical.loopbackPort,
        ...(fixedCapacityBacking ? { fixedCapacityBacking } : {}) } };
  });
  const claimBacking = (implementationId: string, context: string, backing: ApplicationLocalFixedCapacityBacking | undefined) => {
    if (!backing) return;
    // Portable selection decoding proves only the owner/hash/path shape. The
    // dispatcher and fresh observer use the actual source-issued private root.
    const captured = snapshotApplicationLocalFixedCapacityBacking(backing, implementationId);
    if (!applicationLocalFixedCapacityDockerContextSupported(captured.kind, context)) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'backing-context');
    for (const path of [captured.rootPath, captured.imagePath, captured.mountPath]) {
      const key = `artifact:${path}`;
      if (physicalClaims.has(key)) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'backing-path');
      physicalClaims.set(key, implementationId);
    }
    // Named adapter only: existing .data remains a real claimed Docker volume.
    expectedResourceIds.push(`${implementationId}.backing-image`, `${implementationId}.backing-mount`);
  };
  const managedIds = new Set<string>();
  for (const entry of managed) {
    const physical = entry.physical;
    if (!entry.graphNodeId?.trim() || !entry.bindingId?.trim() || !entry.implementationId?.trim()
      || managedIds.has(entry.implementationId) || implementations.has(entry.implementationId)
      || nodes.has(entry.graphNodeId) || bindings.has(entry.bindingId)
      || !digest(entry.configurationDigest) || !digest(entry.physicalDeclarationDigest)
      || !physical || !/^[^\s]+@sha256:[a-f0-9]{64}$/u.test(physical.image)
      || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(physical.dockerContext)
      || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(physical.containerName)
      || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(physical.volumeName)
      || !Number.isSafeInteger(physical.loopbackPort) || physical.loopbackPort < 1 || physical.loopbackPort > 65535) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'event-log-names');
    for (const key of [`${physical.dockerContext}:name:${physical.containerName}`, `${physical.dockerContext}:volume:${physical.volumeName}`, `port:${physical.loopbackPort}`]) {
      if (physicalClaims.has(key)) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'event-log-claim');
      physicalClaims.set(key, entry.implementationId);
    }
    managedIds.add(entry.implementationId); nodes.add(entry.graphNodeId); bindings.add(entry.bindingId);
    expectedResourceIds.push(`${entry.implementationId}.data`, `${entry.implementationId}.container`, `${entry.implementationId}.stream`);
    claimBacking(entry.implementationId, physical.dockerContext, physical.fixedCapacityBacking);
  }
  const objectDescriptor = Object.getOwnPropertyDescriptor(selection, 'managedObjectStores');
  if (objectDescriptor && !Object.hasOwn(objectDescriptor, 'value')) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'object-stores-descriptor');
  const objectsWereDeclared = objectDescriptor?.value !== undefined;
  const managedObjectStores: NonNullable<LocalNativeSelectionIdentity['managedObjectStores']> = objectsWereDeclared
    ? snapshotExactArray(objectDescriptor?.value, 'managedObjectStores').map(value => {
      const entry = snapshotManagedObjectStorageRecord(value, ['graphNodeId', 'bindingId', 'implementationId', 'configurationDigest', 'physicalDeclarationDigest', 'physical']);
      const physical = snapshotManagedObjectStorageRecord(entry.physical, ['image', 'dockerContext', 'containerName', 'volumeName', 'loopbackPort', 'artifactRoot'], ['fixedCapacityBacking']);
      if (typeof entry.graphNodeId !== 'string' || typeof entry.bindingId !== 'string' || typeof entry.implementationId !== 'string'
        || typeof entry.configurationDigest !== 'string' || typeof entry.physicalDeclarationDigest !== 'string'
        || typeof physical.image !== 'string' || typeof physical.dockerContext !== 'string'
        || typeof physical.containerName !== 'string' || typeof physical.volumeName !== 'string'
        || typeof physical.loopbackPort !== 'number' || typeof physical.artifactRoot !== 'string') throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'object-store-physical');
      const fixedCapacityBacking = snapshotBackingProperty(physical, entry.implementationId);
      return { graphNodeId: entry.graphNodeId, bindingId: entry.bindingId, implementationId: entry.implementationId,
        configurationDigest: entry.configurationDigest, physicalDeclarationDigest: entry.physicalDeclarationDigest,
        physical: { image: physical.image, dockerContext: physical.dockerContext, containerName: physical.containerName,
          volumeName: physical.volumeName, loopbackPort: physical.loopbackPort, artifactRoot: physical.artifactRoot,
          ...(fixedCapacityBacking ? { fixedCapacityBacking } : {}) } };
    }) : [];
  for (const entry of managedObjectStores) {
    const physical = entry.physical;
    if (!entry.graphNodeId?.trim() || !entry.bindingId?.trim() || !entry.implementationId?.trim()
      || managedIds.has(entry.implementationId) || implementations.has(entry.implementationId)
      || nodes.has(entry.graphNodeId) || bindings.has(entry.bindingId)
      || !digest(entry.configurationDigest) || !digest(entry.physicalDeclarationDigest)
      || !physical || physical.image !== localSeaweedFsImage
      || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(physical.dockerContext)
      || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(physical.containerName)
      || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(physical.volumeName)
      || !Number.isSafeInteger(physical.loopbackPort) || physical.loopbackPort < 1 || physical.loopbackPort > 65535
      || !physical.artifactRoot?.startsWith('/') || physical.artifactRoot === '/'
      || resolve(physical.artifactRoot) !== physical.artifactRoot || /[\r\n\0:]/u.test(physical.artifactRoot)
      || physical.artifactRoot.split('/').some((part: string) => part === '.' || part === '..')) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'object-store-names');
    for (const key of [`${physical.dockerContext}:name:${physical.containerName}`, `${physical.dockerContext}:volume:${physical.volumeName}`,
      `port:${physical.loopbackPort}`, `artifact:${physical.artifactRoot}`]) {
      if (physicalClaims.has(key)) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'object-store-claim');
      physicalClaims.set(key, entry.implementationId);
    }
    managedIds.add(entry.implementationId); nodes.add(entry.graphNodeId); bindings.add(entry.bindingId);
    expectedResourceIds.push(`${entry.implementationId}.data`, `${entry.implementationId}.container`, `${entry.implementationId}.bucket-ready`);
    claimBacking(entry.implementationId, physical.dockerContext, physical.fixedCapacityBacking);
  }
  const workflowDescriptor = Object.getOwnPropertyDescriptor(selection, 'managedWorkflows');
  if (workflowDescriptor && !Object.hasOwn(workflowDescriptor, 'value')) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'workflows-descriptor');
  const workflowsWereDeclared = workflowDescriptor?.value !== undefined;
  const managedWorkflows: NonNullable<LocalNativeSelectionIdentity['managedWorkflows']> = workflowsWereDeclared
    ? snapshotWorkflowArray(workflowDescriptor?.value).map(value => {
      const entry = snapshotManagedObjectStorageRecord(value,
        ['graphNodeId', 'bindingId', 'implementationId', 'configurationDigest', 'physicalDeclarationDigest', 'allocation']);
      if (typeof entry.graphNodeId !== 'string' || typeof entry.bindingId !== 'string' || typeof entry.implementationId !== 'string'
        || typeof entry.configurationDigest !== 'string' || typeof entry.physicalDeclarationDigest !== 'string') throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'workflow-identity');
      const allocation = snapshotLocalNativeHatchetAllocation(entry.allocation);
      if (allocation.implementationId !== entry.implementationId || allocation.configurationDigest !== entry.configurationDigest) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'workflow-allocation');
      return Object.freeze({ graphNodeId: entry.graphNodeId, bindingId: entry.bindingId, implementationId: entry.implementationId,
        configurationDigest: entry.configurationDigest, physicalDeclarationDigest: entry.physicalDeclarationDigest, allocation });
    }) : [];
  for (const entry of managedWorkflows) {
    const a = entry.allocation;
    if (!entry.graphNodeId.trim() || !entry.bindingId.trim() || !entry.implementationId.trim()
      || !digest(entry.configurationDigest) || !digest(entry.physicalDeclarationDigest)
      || managedIds.has(entry.implementationId) || implementations.has(entry.implementationId)
      || nodes.has(entry.graphNodeId) || bindings.has(entry.bindingId)) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'workflow-unique');
    const claims = [`${a.context}:name:${a.databaseContainerName}`, `${a.context}:name:${a.liteContainerName}`,
      `${a.context}:volume:${a.databaseVolumeName}`, `${a.context}:network:${a.networkName}`,
      ...[a.databasePort, a.apiPort, a.grpcPort].map(port => `port:${port}`), `artifact:${a.artifactDirectory}`];
    for (const key of claims) {
      if (physicalClaims.has(key)) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'workflow-claim');
      physicalClaims.set(key, entry.implementationId);
    }
    managedIds.add(entry.implementationId); nodes.add(entry.graphNodeId); bindings.add(entry.bindingId);
    expectedResourceIds.push(...['network', 'database-data', 'database-container', 'database-ready', 'container', 'ready']
      .map(suffix => `${entry.implementationId}.${suffix}`));
  }
  const identityDescriptor = Object.getOwnPropertyDescriptor(selection, 'managedIdentities');
  if (identityDescriptor && !Object.hasOwn(identityDescriptor, 'value')) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'identities-descriptor');
  const identitiesWereDeclared = identityDescriptor?.value !== undefined;
  const managedIdentities: NonNullable<LocalNativeSelectionIdentity['managedIdentities']> = identitiesWereDeclared
    ? snapshotWorkflowArray(identityDescriptor?.value).map(value => {
      const entry = snapshotManagedObjectStorageRecord(value,
        ['graphNodeId', 'bindingId', 'implementationId', 'configurationDigest', 'physicalDeclarationDigest', 'allocation']);
      if (typeof entry.graphNodeId !== 'string' || typeof entry.bindingId !== 'string' || typeof entry.implementationId !== 'string'
        || typeof entry.configurationDigest !== 'string' || typeof entry.physicalDeclarationDigest !== 'string') throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'identity-identity');
      // typecast: the snapshot refuses any field outside the exact allocation shape.
      const allocation = snapshotApplicationLocalOryAllocation(entry.allocation as ApplicationLocalOryAllocation);
      if (allocation.implementationId !== entry.implementationId || allocation.configurationDigest !== entry.configurationDigest) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'identity-allocation');
      return Object.freeze({ graphNodeId: entry.graphNodeId, bindingId: entry.bindingId, implementationId: entry.implementationId,
        configurationDigest: entry.configurationDigest, physicalDeclarationDigest: entry.physicalDeclarationDigest, allocation });
    }) : [];
  for (const entry of managedIdentities) {
    if (!entry.graphNodeId.trim() || !entry.bindingId.trim() || !digest(entry.configurationDigest) || !digest(entry.physicalDeclarationDigest)
      || managedIds.has(entry.implementationId) || implementations.has(entry.implementationId)
      || nodes.has(entry.graphNodeId) || bindings.has(entry.bindingId)) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'identity-unique');
    for (const key of applicationLocalOryPhysicalClaims(entry.allocation)) {
      if (physicalClaims.has(key)) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'identity-claim');
      physicalClaims.set(key, entry.implementationId);
    }
    managedIds.add(entry.implementationId); nodes.add(entry.graphNodeId); bindings.add(entry.bindingId);
    expectedResourceIds.push(...applicationLocalOryResourceIds(entry.allocation));
  }
  const actorDescriptor = Object.getOwnPropertyDescriptor(selection, 'managedActorRuntimes');
  if (actorDescriptor && !Object.hasOwn(actorDescriptor, 'value')) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'actor-runtimes-descriptor');
  const actorRuntimesWereDeclared = actorDescriptor?.value !== undefined;
  const managedActorRuntimes: NonNullable<LocalNativeSelectionIdentity['managedActorRuntimes']> = actorRuntimesWereDeclared
    ? snapshotWorkflowArray(actorDescriptor?.value).map(value => {
      const entry = snapshotManagedObjectStorageRecord(value,
        ['graphNodeId', 'bindingId', 'implementationId', 'configurationDigest', 'physicalDeclarationDigest', 'allocation']);
      if (typeof entry.graphNodeId !== 'string' || typeof entry.bindingId !== 'string' || typeof entry.implementationId !== 'string'
        || typeof entry.configurationDigest !== 'string' || typeof entry.physicalDeclarationDigest !== 'string') throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'actor-runtime-identity');
      const allocation = snapshotLocalNativeRivetEngineAllocation(entry.allocation);
      if (allocation.implementationId !== entry.implementationId || allocation.configurationDigest !== entry.configurationDigest) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'actor-runtime-allocation');
      return Object.freeze({ graphNodeId: entry.graphNodeId, bindingId: entry.bindingId, implementationId: entry.implementationId,
        configurationDigest: entry.configurationDigest, physicalDeclarationDigest: entry.physicalDeclarationDigest, allocation });
    }) : [];
  for (const entry of managedActorRuntimes) {
    const a = entry.allocation;
    if (!entry.graphNodeId.trim() || !entry.bindingId.trim() || !entry.implementationId.trim()
      || !digest(entry.configurationDigest) || !digest(entry.physicalDeclarationDigest)
      || managedIds.has(entry.implementationId) || implementations.has(entry.implementationId)
      || nodes.has(entry.graphNodeId) || bindings.has(entry.bindingId)) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'actor-runtime-unique');
    for (const key of [`${a.context}:name:${a.containerName}`, `${a.context}:volume:${a.volumeName}`, `port:${a.port}`, `artifact:${a.artifactDirectory}`]) {
      if (physicalClaims.has(key)) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'actor-runtime-claim');
      physicalClaims.set(key, entry.implementationId);
    }
    managedIds.add(entry.implementationId); nodes.add(entry.graphNodeId); bindings.add(entry.bindingId);
    expectedResourceIds.push(`${entry.implementationId}.data`, `${entry.implementationId}.container`, `${entry.implementationId}.engine-ready`);
  }
  const workloads = selection.workloads;
  let listenerPorts: readonly number[] | undefined;
  if ((managedObjectStores.length || managedWorkflows.length || managedActorRuntimes.length) && !workloads) throw refusalError('LOCAL_NATIVE_OPERATION_WORKLOAD_INVENTORY_INVALID', 'workloads-missing');
  if (workloads !== undefined) {
    if (!digest(workloads.digest) || !Array.isArray(workloads.physicalResourceIds)
      || !workloads.physicalResourceIds.length
      || workloads.physicalResourceIds.some(id => typeof id !== 'string' || (!id.startsWith('runtime:') && !id.startsWith('migration:') && !id.startsWith('consumer:')))
      || new Set(workloads.physicalResourceIds).size !== workloads.physicalResourceIds.length) {
      throw refusalError('LOCAL_NATIVE_OPERATION_WORKLOAD_INVENTORY_INVALID', 'workload-resources');
    }
    const processIds = workloads.processResourceIds ?? workloads.physicalResourceIds;
    const migrationIds = workloads.migrationResourceIds ?? [];
    const consumerIds = workloads.consumerResourceIds ?? [];
    if (!Array.isArray(processIds) || !Array.isArray(migrationIds) || !Array.isArray(consumerIds) || !processIds.length
      || processIds.some(id => !id.startsWith('runtime:') || !id.slice(8).trim())
      || migrationIds.some(id => !id.startsWith('migration:') || !id.slice(10).trim())
      || consumerIds.some(id => !id.startsWith('consumer:') || !id.slice(9).trim())
      || canonicalJsonV1String([...processIds, ...migrationIds, ...consumerIds].sort()) !== canonicalJsonV1String([...workloads.physicalResourceIds].sort())) {
      throw refusalError('LOCAL_NATIVE_OPERATION_WORKLOAD_INVENTORY_INVALID', 'workload-processes');
    }
    const listenerDescriptor = Object.getOwnPropertyDescriptor(workloads, 'listenerPorts');
    if (listenerDescriptor && !Object.hasOwn(listenerDescriptor, 'value')) throw refusalError('LOCAL_NATIVE_OPERATION_WORKLOAD_LISTENER_INVENTORY_INVALID', 'listener-descriptor');
    if (listenerDescriptor?.value !== undefined) {
      const values = snapshotWorkflowArray(listenerDescriptor.value);
      if (values.length < processIds.length || values.some(value => typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 65535)
        || new Set(values).size !== values.length) throw refusalError('LOCAL_NATIVE_OPERATION_WORKLOAD_LISTENER_INVENTORY_INVALID', 'listener-ports');
      // typecast: Snapshot elements are checked for numeric port bounds and uniqueness before typed immutable capture.
      listenerPorts = Object.freeze([...(values as readonly number[])].sort((left, right) => left - right));
      for (const port of listenerPorts) {
        const key = `port:${port}`;
        if (physicalClaims.has(key)) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'listener-port-claim');
        physicalClaims.set(key, `runtime:listener:${port}`);
      }
    }
    if (workloads.localResourceAuthority !== undefined) {
      const authority = snapshotManagedObjectStorageRecord(workloads.localResourceAuthority, ['workloadIdentity', 'statePath']);
      if (typeof authority.workloadIdentity !== 'string' || !processIds.includes(authority.workloadIdentity)
        || typeof authority.statePath !== 'string' || !isAbsolute(authority.statePath) || resolve(authority.statePath) !== authority.statePath
        || !authority.statePath.endsWith('/workflow-authority/state.json') || /[\r\n\0:]/u.test(authority.statePath)) throw refusalError('LOCAL_NATIVE_OPERATION_WORKLOAD_INVENTORY_INVALID', 'workflow-authority-path');
      const key = `artifact:${dirname(authority.statePath)}`;
      if (physicalClaims.has(key)) throw refusalError('LOCAL_NATIVE_OPERATION_PHYSICAL_CLAIM_COLLISION', 'workflow-authority-claim');
      physicalClaims.set(key, authority.workloadIdentity);
    }
    expectedResourceIds.push(...workloads.physicalResourceIds);
  }
  expectedResourceIds.sort();
  if (JSON.stringify([...selection.physicalResourceIds].sort()) !== JSON.stringify(expectedResourceIds)) {
    throw new Error('LOCAL_NATIVE_OPERATION_PHYSICAL_PLAN_INCOMPLETE');
  }
  return Object.freeze({ application: selection.application, profile: selection.profile,
    selectedPlanDigest: selection.selectedPlanDigest, applicationPlanDigest: selection.applicationPlanDigest,
    ...(selection.executionMaterializationDigest === undefined ? {}
      : { executionMaterializationDigest: selection.executionMaterializationDigest }),
    physicalResourceIds: Object.freeze([...selection.physicalResourceIds].sort()),
    ...(workloads ? { workloads: Object.freeze({ digest: workloads.digest,
      physicalResourceIds: Object.freeze([...workloads.physicalResourceIds].sort()),
      ...(workloads.processResourceIds ? { processResourceIds: Object.freeze([...workloads.processResourceIds].sort()) } : {}),
      ...(workloads.migrationResourceIds ? { migrationResourceIds: Object.freeze([...workloads.migrationResourceIds].sort()) } : {}),
      ...(workloads.consumerResourceIds ? { consumerResourceIds: Object.freeze([...workloads.consumerResourceIds].sort()) } : {}),
      ...(listenerPorts ? { listenerPorts } : {}),
      ...(workloads.localResourceAuthority ? { localResourceAuthority: Object.freeze({ workloadIdentity: workloads.localResourceAuthority.workloadIdentity, statePath: workloads.localResourceAuthority.statePath }) } : {}) }) } : {}),
    ...(selection.managedEventLogs ? { managedEventLogs: Object.freeze(managed.map(value => Object.freeze({ ...value, physical: Object.freeze({ ...value.physical }) }))) } : {}),
    ...(objectsWereDeclared ? { managedObjectStores: Object.freeze(managedObjectStores.map(value => Object.freeze({ ...value, physical: Object.freeze({ ...value.physical }) }))) } : {}),
    ...(workflowsWereDeclared ? { managedWorkflows: Object.freeze(managedWorkflows) } : {}),
    ...(identitiesWereDeclared ? { managedIdentities: Object.freeze(managedIdentities) } : {}),
    ...(actorRuntimesWereDeclared ? { managedActorRuntimes: Object.freeze(managedActorRuntimes) } : {}),
    requirementsDigest: selection.requirementsDigest,
    cohortDigest: selection.cohortDigest,
    freshObservation: Object.freeze({ genericSupervisorRecordPaths:
      Object.freeze([...selection.freshObservation.genericSupervisorRecordPaths].sort()) }),
    members: Object.freeze(selection.members.map(member => Object.freeze({
    graphNodeId: member.graphNodeId, bindingId: member.bindingId,
    implementationId: member.implementationId, configurationDigest: member.configurationDigest,
    physicalDeclarationDigest: member.physicalDeclarationDigest,
    physical: Object.freeze({ image: member.physical.image, dockerContext: member.physical.dockerContext,
      containerName: member.physical.containerName, volumeName: member.physical.volumeName,
      loopbackPort: member.physical.loopbackPort, artifactRoot: member.physical.artifactRoot }),
    administratorCredentialSource: validateCredentialSource(member.administratorCredentialSource),
    runtimeCredentialSource: validateCredentialSource(member.runtimeCredentialSource),
  })).sort((a, b) => a.graphNodeId.localeCompare(b.graphNodeId))) });
}

function validateCredentialSource(source: LocalNativeCredentialSource): LocalNativeCredentialSource {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw refusalError('LOCAL_NATIVE_OPERATION_CREDENTIAL_SOURCE_INVALID', 'type');
  }
  const keys = Object.keys(source);
  const snapshot: Record<string, unknown> = {};
  for (const key of keys) snapshot[key] = Reflect.get(source, key);
  if (snapshot.source === 'generated' && keys.length === 1 && keys[0] === 'source') {
    return Object.freeze({ source: 'generated' });
  }
  if (snapshot.source === 'environment' && keys.sort().join(',') === 'reference,source'
    && typeof snapshot.reference === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(snapshot.reference)) {
    return Object.freeze({ source: 'environment', reference: snapshot.reference });
  }
  throw refusalError('LOCAL_NATIVE_OPERATION_CREDENTIAL_SOURCE_INVALID', 'fields');
}

function validateMigration(migration: TrustedLocalNativeSelection['migration']): TrustedLocalNativeSelection['migration'] {
  if (migration?.state !== 'blocked' || ![
    'V071_SOURCE_CODEC_UNAVAILABLE', 'V071_SOURCE_RECEIPT_MISSING',
    'V071_SOURCE_IDENTITY_AMBIGUOUS', 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF',
  ].includes(migration.code) || Object.keys(migration).some(key => !['state', 'code', 'assessmentDigest'].includes(key))
    || (migration.assessmentDigest !== undefined && !/^sha256:[a-f0-9]{64}$/u.test(migration.assessmentDigest))) {
    throw new Error('LOCAL_NATIVE_OPERATION_MIGRATION_UNTRUSTED');
  }
  return Object.freeze({ state: 'blocked', code: migration.code,
    ...(migration.assessmentDigest ? { assessmentDigest: migration.assessmentDigest } : {}) });
}

/** @internal Exact public allocation snapshot; this decoder grants no lifecycle authority. */
export function snapshotLocalNativeHatchetAllocation(value: unknown): ApplicationLocalHatchetAllocation {
  const entry = snapshotManagedObjectStorageRecord(value, ['implementationId', 'configurationDigest', 'context', 'postgresImage', 'liteImage',
    'networkName', 'databaseAlias', 'databaseVolumeName', 'databaseContainerName', 'liteContainerName', 'databasePort', 'apiPort', 'grpcPort',
    'artifactDirectory', 'artifactUid', 'artifactGid', 'operationalDatabase', 'tokenLifetimeSeconds']);
  const limits = snapshotManagedObjectStorageRecord(entry.operationalDatabase,
    ['maxConnections', 'poolMaxConnections', 'queueMaxConnections', 'ddlMaxConnections']);
  const text = (value: unknown): string => { if (typeof value !== 'string') throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'allocation-text'); return value; };
  const number = (value: unknown): number => { if (typeof value !== 'number') throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'allocation-number'); return value; };
  const allocation: ApplicationLocalHatchetAllocation = Object.freeze({ implementationId: text(entry.implementationId), configurationDigest: text(entry.configurationDigest),
    context: text(entry.context), postgresImage: text(entry.postgresImage), liteImage: text(entry.liteImage), networkName: text(entry.networkName),
    databaseAlias: text(entry.databaseAlias), databaseVolumeName: text(entry.databaseVolumeName), databaseContainerName: text(entry.databaseContainerName),
    liteContainerName: text(entry.liteContainerName), databasePort: number(entry.databasePort), apiPort: number(entry.apiPort), grpcPort: number(entry.grpcPort),
    artifactDirectory: text(entry.artifactDirectory), artifactUid: number(entry.artifactUid), artifactGid: number(entry.artifactGid),
    tokenLifetimeSeconds: number(entry.tokenLifetimeSeconds), operationalDatabase: Object.freeze({ maxConnections: number(limits.maxConnections),
      poolMaxConnections: number(limits.poolMaxConnections), queueMaxConnections: number(limits.queueMaxConnections), ddlMaxConnections: number(limits.ddlMaxConnections) }) });
  try { applicationLocalHatchetContributor([allocation], { postgresImage: localHatchetPostgresImage, liteImage: localHatchetLiteImage }); }
  catch { throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'allocation-contributor'); }
  return allocation;
}

export function snapshotLocalNativeRivetEngineAllocation(value: unknown): ApplicationLocalRivetEngineAllocation {
  const entry = snapshotManagedObjectStorageRecord(
    value,
    ['implementationId', 'configurationDigest', 'context', 'image', 'containerName', 'volumeName', 'port', 'artifactDirectory'],
    ['additionalPools'],
  );
  const text = (value: unknown): string => { if (typeof value !== 'string') throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'allocation-text'); return value; };
  if (typeof entry.port !== 'number') throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'allocation-number');
  const additionalPools = entry.additionalPools === undefined
    ? undefined
    : Object.freeze(snapshotWorkflowArray(entry.additionalPools).map(text));
  const allocation: ApplicationLocalRivetEngineAllocation = Object.freeze({ implementationId: text(entry.implementationId),
    configurationDigest: text(entry.configurationDigest), context: text(entry.context), image: text(entry.image),
    containerName: text(entry.containerName), volumeName: text(entry.volumeName), port: entry.port, artifactDirectory: text(entry.artifactDirectory),
    ...(additionalPools !== undefined ? { additionalPools } : {}) });
  try { applicationLocalRivetEngineContributor([allocation]); }
  catch { throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'allocation-contributor'); }
  return allocation;
}

function snapshotWorkflowArray(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'workflow-array-type');
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (keys.length !== value.length + 1 || keys.some(key => typeof key !== 'string'
    || (key !== 'length' && !/^(?:0|[1-9][0-9]*)$/u.test(key)))) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'workflow-array-keys');
  const entries: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || descriptor.enumerable !== true) throw refusalError('LOCAL_NATIVE_OPERATION_COHORT_INVALID', 'workflow-array-element');
    entries.push(descriptor.value);
  }
  return Object.freeze(entries);
}
