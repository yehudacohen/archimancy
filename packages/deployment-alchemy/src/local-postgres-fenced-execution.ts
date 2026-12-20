import { withApplicationLocalStopAfterFailure } from './local-application-failure-stop.js';
import { applicationLocalProcessWorkloadId, applicationLocalStartupReadinessFailures, markApplicationLocalHostRestartNotReady } from './local-application-host-restart.js';
import { applicationLocalNativeClaimDomains, applicationLocalNativeClaimToken } from './local-owned-docker-claims.js';
import { applicationPostgresRoleNames } from '@archimancy/operations/postgres-privileged-setup';
import { createApplicationArtifactKeepOwner } from './application-artifact-keep-owner.js';
import type { ApplicationAlchemyOperationalArtifactKeepSet } from './operational-state.js';
import { applicationProcessRestartReleased, assertApplicationProcessRestartReplacement, closeApplicationProcessRestartOwner, createApplicationProcessRestartOwner, retireSelectedApplicationProcess, selectApplicationProcessRestart } from './application-process-restart-owner.js';
import { applicationLocalMemberUpdateHandles, applyApplicationLocalMemberUpdate, canDeferLocalProviderChecksForMemberUpdate, loadApplicationLocalMemberUpdateResource, localApplicationMemberUpdateStage } from './local-member-update.js';
import { localProviderProbeObservation, registerLocalProviderProbeObservation, type LocalProviderReadinessFamily, type LocalProviderProbeObservation, type LocalRunningProviderReadinessObservation } from './local-provider-readiness-observation.js';
import { createHmac } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bindLocalRuntimeLaunchIdentities, localRuntimeLaunchRestartIdentity } from '@archimancy/compiler/local-runtime-launch-identity';
import { type ApplicationImplementationPlan, canonicalJsonV1String, isApplicationConfigurationBinding, type JsonObject, type JsonValue } from '@archimancy/core';
import type { ApplicationDeploymentContribution } from '@archimancy/deployment-compiler';
import { applicationLocalHatchetAllocationFromContribution, applicationLocalOryProvisioned } from '@archimancy/deployment-compiler';
import { type ApplicationImplementationExecutionRequirements, type ApplicationSelectedImplementationExecution, applicationInProcessImplementationDependencies, applicationLocalHatchetSchedulerDependency, isIssuedApplicationImplementationExecutionRequirements, isIssuedSelectedApplicationImplementationExecution } from '@archimancy/deployment-compiler/implementation-contributions';
import { isIssuedLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { isRetainedLocalRuntimeProcess, localRuntimeRelocatedLaunchIds, rebindLocalRuntimeWorkloadArtifacts } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { localDevelopmentMemberProcess } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { localDevelopmentMemberUpdateResource } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { localRuntimeMemberUpdates } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationLocalRuntimeMigration, type ApplicationLocalRuntimeWorkloadContract, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import type { Providers } from 'alchemy/Docker/Providers';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import * as Output from 'alchemy/Output';
import { Resource } from 'alchemy/Resource';
import { ConfigError } from 'effect/Config';
import * as ConfigProvider from 'effect/ConfigProvider';
import { SourceError } from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { type ApplicationRecoveryCheck, applicationReaggregateFailure, registerApplicationRecoveryCancellation, registerApplicationRecoveryFailureDiagnostic } from './application-failure-diagnostics.js';
import type { ApplicationParentRuntimeObservation } from './application-parent-runtime-observation.js';
import type { ApplicationProcessReadinessObservation } from './application-process-readiness-observation.js';
import { ApplicationProcess, applicationProcessesFromCompiledRuntime, applicationProcessProvider, applicationProcessRecoveryReadiness, type StartupReadinessValue } from './application-process-resource.js';
import { selectApplicationProcessRollout } from './application-process-rollout.js';
import { type ApplicationProcessStartupHostPolicy, resolveApplicationProcessStartupHostPolicy } from './application-process-startup-policy.js';
import { type ApplicationAlchemyStackRuntime, withConfiguredApplicationAlchemyStack } from './application-stack-runtime.js';
import { type ApplicationInitialProcessObservation, createApplicationInitialProcessCustody } from './initial-process-custody.js';
import { ApplicationJetStreamConsumer, applicationJetStreamConsumerProvider, jetStreamConsumerCustodyDigest } from './jetstream-consumer.js';
import { retain } from 'alchemy/RemovalPolicy';
import { type ApplicationJetStreamStreamState, applicationJetStreamStreamProviderLayer } from './jetstream-stream.js';
import { createLocalApplicationEnvironment } from './local-application-environment.js';
import { readApplicationLocalPrivateCredentials } from './local-application-private-credentials.js';
import { localApplicationRevision } from './local-application-revision.js';
import { diffApplicationRevisions } from './application-revision.js';
import { localApplicationBuildStage } from './local-application-build.js';
import { prepareLocalApplicationFrameworkSchema } from './local-application-framework-schema.js';
import { type ApplicationLocalCompletedTeardownProof, captureLocalRetainedProviderCredentials, prepareApplicationLocalCompletedTeardown } from './local-application-stop-custody.js';
import { createLocalCompletedMigrationContinuation, type LocalAdditivePostgresMigration, localScopedDatabaseReplacementPlan,
  localScopedDatabaseReplacements } from './local-completed-migration-continuation.js';
import type { FixedBackingAllocation } from './local-fixed-capacity-custody.js';
import { applicationLocalFixedCapacityProviders } from './local-fixed-capacity-resources.js';
import { fixedBackingReadinessObservationDeadlineMs } from './local-fixed-capacity-command.js';
import { type ApplicationLocalHatchetCredentialCapability, createApplicationLocalHatchetArtifacts, readApplicationLocalHatchetArtifacts } from './local-hatchet-artifacts.js';
import { type ApplicationLocalHatchetRetainedIdentity, assertLocalHatchetPhysicalReady } from './local-hatchet-physical-readiness.js';
import { applicationLocalHatchetDatabaseReadinessProvider, applicationLocalHatchetReadinessProvider, type LocalHatchetRunningDatabaseFailureObservation } from './local-hatchet-readiness.js';
import { applicationLocalHatchetResourceProps, applicationLocalHatchetResourcesFromPlan } from './local-hatchet-resources.js';
import { type LocalHatchetWorkflowRunObservation, observeLocalHatchetWorkflowRun } from './local-hatchet-workflow-observation.js';
import { bindSelectedLocalHatchetRootRecordOwner } from './local-hatchet-root-record-selected-owner.js';
import { assertLocalJetStreamReady } from './local-jetstream-readiness.js';
import { assertApplicationLocalOryConfigurationCurrent, type ApplicationLocalOrySecrets, createApplicationLocalOryArtifacts, readApplicationLocalOryArtifacts, writeApplicationLocalOryConfiguration } from './local-ory-artifacts.js';
import { applicationLocalOryMigrationProvider, applicationLocalOryReadinessProvider, applicationLocalOryResourceProps, applicationLocalOryResourcesFromPlan } from './local-ory-resources.js';
import { applicationLocalJetStreamResourceProps, applicationLocalJetStreamResourcesFromPlan } from './local-jetstream-resources.js';
import { type ApplicationLocalPostgresCredentialSource, type ApplicationLocalPostgresCredentialSources,
  assertApplicationLocalPostgresCredentialSources, createApplicationLocalPostgresArtifacts } from './local-postgres-artifacts.js';
import { type ApplicationLocalPostgresRuntimeBindingCapability,
  observeApplicationLocalPostgresRestrictedRuntime } from './local-postgres-connection.js';
import type { ApplicationLocalPostgresRetainedIdentity } from './local-postgres-docker-authority.js';
import { observeApplicationLocalPostgresDockerReconciliationAuthorities } from './local-postgres-docker-authority.js';
import { type ApplicationLocalPostgresExecutionInput, type ApplicationLocalPostgresReadyRecordReference, assertApplicationLocalPostgresReadyRecordReference, executeApplicationLocalPostgresWithinScope } from './local-postgres-execution.js';
import { type ApplicationLocalContainerClaim, type ApplicationLocalPostgresVolumeClaim, applicationLocalPostgresFencedProviders } from './local-postgres-fenced-docker.js';
import { assertApplicationLocalPostgresBorrowedFreshAuthority } from './local-postgres-fresh-authority.js';
import { ensureApplicationLocalPostgresNetwork } from './local-postgres-network.js';
import { type ApplicationLocalPostgresResourceInput, applicationLocalPostgresCohortResourcesFromPlan, applicationLocalPostgresResourceInputFromPlan, applicationLocalPostgresResourceProps, applicationLocalPostgresResourcesFromPlan } from './local-postgres-resources.js';
import { type ApplicationLocalPostgresStartupWaitSnapshot, collectApplicationLocalPostgresStartupWaitSnapshot } from './local-postgres-startup-wait-snapshot.js';
import { type ApplicationLocalS3CredentialCapability, applicationLocalS3CredentialsAreIdentical, createApplicationLocalS3Artifacts, readApplicationLocalS3Artifacts } from './local-s3-artifacts.js';
import { assertLocalObjectStorageArtifactCreationIsFresh, assertLocalObjectStorageReady } from './local-s3-physical-readiness.js';
import { applicationLocalS3ReadinessProvider } from './local-s3-readiness.js';
import { applicationLocalObjectStorageResourceProps, applicationLocalObjectStorageResourcesFromPlan } from './local-s3-resources.js';
import { type ApplicationLocalRivetEngineCredentialCapability, applicationLocalRivetEngineCredentialsAreIdentical, createApplicationLocalRivetEngineArtifacts, readApplicationLocalRivetEngineArtifacts } from './local-rivet-engine-artifacts.js';
import { applicationLocalRivetEngineReadinessProvider, assertLocalRivetEngineArtifactCreationIsFresh, assertLocalRivetEngineOwnedReady } from './local-rivet-engine-readiness.js';
import { applicationLocalRivetEngineResourceProps, applicationLocalRivetEngineResourcesFromPlan } from './local-rivet-engine-resources.js';
import { assertApplicationLocalFreshPrivateDirectoryAbsent, assertLocalWorkflowAuthorityDirectory, captureLocalWorkflowAuthorityStopEvidence,
  createLocalWorkflowAuthorityDirectory, reopenLocalWorkflowAuthorityDirectory, type LocalWorkflowAuthorityDirectory } from './local-workflow-authority-directory.js';
import { applicationAlchemyOperationalState } from './operational-state.js';
import { reconcileApplicationLocalPostgresMigrationDeployment } from './postgres-retained-migration-executor.js';
import { applicationLocalPostgresPrivilegedSetupProvider, createApplicationLocalPostgresPrivilegedSetups, LocalPostgresPrivilegedSetup } from './local-postgres-privileged-setup.js';
import { applicationLocalPostgresWorkloadGrantsProvider, createApplicationLocalPostgresWorkloadGrants, LocalPostgresWorkloadGrants } from './local-postgres-workload-grants.js';

interface LocalPostgresMigration extends Resource<'Archimancy.Local.PostgresMigration', {
  readonly configurationDigest: string;
  readonly dependencyValues: readonly string[];
}, { readonly receiptId: string }> {}
const LocalPostgresMigration = Resource<LocalPostgresMigration>('Archimancy.Local.PostgresMigration');

export interface ApplicationLocalRecoveryExecution {
  /** Keep execution fences through the controller Ready CAS, then retire them. */
  onJoined?(finalizer: () => void): void;
  readonly signal: AbortSignal;
  assertCurrent(): Promise<void>;
  /** A host restart's startup readiness budget, chosen by the owning controller's host policy (host load, attempt).
   * Absent: the batch-scaled startup bounds apply. */
  readonly startupTimeoutMs?: number;
}

type LocalProcessOutput = { readonly nodeId: string; readonly pid: number; readonly healthUrl: string; readonly configurationDigest: string };
const rejectedLocalRollouts = new WeakMap<object, readonly LocalProcessOutput[]>();

/** @internal Only the original native execution can issue this proof. */
export function applicationLocalRolledBackProcesses(cause: unknown): readonly LocalProcessOutput[] | undefined {
  return cause && typeof cause === 'object' ? rejectedLocalRollouts.get(cause) : undefined;
}

/** Supported preview API-owned lifetime handle, not an application authoring API. @experimental */
export interface ApplicationLocalAlchemyApplicationRuntime {
  readonly native: ApplicationLocalPostgresAlchemyExecutionResult;
  /** Passive aggregate from the initial apply, with no process identities. */
  initialProcessObservation?(): ApplicationInitialProcessObservation | undefined;
  /** Original-owner private preservation readback; not a public admission DTO. */
  artifactKeepSet?(): Promise<ApplicationAlchemyOperationalArtifactKeepSet>;
  apply(workloads: ApplicationLocalRuntimeWorkloadContract, beginUpdate?: () => Promise<void>): Promise<readonly LocalProcessOutput[]>;
  /** Passive same-lifetime wait observation; no probe or authority grant. */
  recoveryObservation(): Readonly<{ phase: 'providers' | 'authority-directory' | 'recovery-apply' | 'restricted-sql' | 'framework-schema' | 'application-apply' | 'post-providers' | 'http-readiness'; elapsedMs: number; nodeId?: string; check?: ApplicationRecoveryCheck; processReadiness?: ApplicationProcessReadinessObservation; processReadinessBody?: Readonly<Record<string, StartupReadinessValue>>; providerDatabase?: LocalHatchetRunningDatabaseFailureObservation; providerReadiness?: LocalRunningProviderReadinessObservation; parentRuntime?: ApplicationParentRuntimeObservation }> | undefined;
  /** Privileged selected-binding read; no provider mutation or HTTP endpoint. */
  observeWorkflowRun?(bindingId: string, workflowRunId: string): Promise<LocalHatchetWorkflowRunObservation>;
  /** Restart one current owned process via its existing Alchemy instance; no provider replacement. */
  restartHost(nodeId: string, execution: ApplicationLocalRecoveryExecution): ReturnType<ApplicationLocalAlchemyApplicationRuntime['apply']>;
  checkReady(): Promise<void>;
  /** One HTTP readiness check of one current process. */
  checkProcessReady?(nodeId: string): Promise<void>;
  reconcile(workloads: ApplicationLocalRuntimeWorkloadContract, execution?: ApplicationLocalRecoveryExecution): ReturnType<ApplicationLocalAlchemyApplicationRuntime['apply']>;
  /** Await Alchemy's dependency-ordered workload and container deletion; retain declared data volumes. */
  teardown(): Promise<void>;
}

/** Supported preview contributor output for one selected implementation; data alone grants no authority. @experimental */
export interface ApplicationLocalPostgresSelectedContribution {
  readonly implementationId: string;
  readonly contribution: ApplicationDeploymentContribution;
}

export interface ApplicationLocalPostgresAlchemyExecutionResult {
  /** Source-issued successful application teardown evidence; never a restart grant. */
  readonly completedTeardown?: ApplicationLocalCompletedTeardownProof;
  readonly retained: readonly ApplicationLocalPostgresRetainedIdentity[];
  readonly runtime: readonly {
    readonly implementationId: string;
    readonly binding: ApplicationLocalPostgresRuntimeBindingCapability;
  }[];
}

/**
 * Concrete source-owned Alchemy callsite borrowing the *same* sibling epoch.
 * It does not invoke the generic operational-method dispatcher (which would
 * acquire an independent lease). The focused Alchemy Docker providers receive
 * a guarded Docker service below Volume/Container, so every read/create/start/
 * stop/delete/connect command, including replacement, is checked separately.
 * Pending effect state survives any thrown/late/unknown outcome. Public CLI
 * activation additionally requires exact selected input/Secret materialization,
 * SQL readiness and released-state migration; this supported preview bridge grants
 * none of those by itself.
 * @experimental
 */
export async function executeApplicationLocalPostgresWithAlchemy(input: Omit<ApplicationLocalPostgresExecutionInput, 'apply' | 'ready'> & {
  readonly startupHostPolicy?: ApplicationProcessStartupHostPolicy;
  readonly contributions: readonly ApplicationLocalPostgresSelectedContribution[];
  /** The exact compiler input selected by the graph/profile preflight. */
  readonly selectedPlan: ApplicationImplementationPlan;
  /** In-process, graph/profile/binding-complete CLI preflight handoff. */
  readonly selectionAuthority: ApplicationSelectedImplementationExecution;
  /** Exact selected compiler artifact supplied by the trusted caller. */
  readonly requirements: ApplicationImplementationExecutionRequirements;
  readonly requirementsDigest: string;
  /** Complete private fresh artifact authorities, one per implementation. */
  readonly artifactDirectories: readonly { readonly implementationId: string; readonly directory: string }[];
}): Promise<ApplicationLocalPostgresAlchemyExecutionResult> {
  return executeApplicationLocalPostgresAlchemyScope(input);
}

/** Supported preview API-owned complete root; no caller provider/execute override. @experimental */
export function withApplicationLocalPostgresAlchemyApplication(
  input: Parameters<typeof executeApplicationLocalPostgresWithAlchemy>[0],
  workloads: ApplicationLocalRuntimeWorkloadContract,
  use: (runtime: ApplicationLocalAlchemyApplicationRuntime) => Promise<void>,
): Promise<ApplicationLocalPostgresAlchemyExecutionResult> {
  return executeApplicationLocalPostgresAlchemyScope(input, { workloads, use });
}

async function executeApplicationLocalPostgresAlchemyScope(
  input: Parameters<typeof executeApplicationLocalPostgresWithAlchemy>[0],
  application?: { readonly workloads: ApplicationLocalRuntimeWorkloadContract;
    readonly use: (runtime: ApplicationLocalAlchemyApplicationRuntime) => Promise<void> },
): Promise<ApplicationLocalPostgresAlchemyExecutionResult> {
  if (Object.hasOwn(input, 'ready') || Object.hasOwn(input, 'apply') || Object.hasOwn(input, 'configuration')) {
    throw new Error('LOCAL_POSTGRES_SOURCE_OWNED_EFFECT_REQUIRED');
  }
  const startupHostPolicy = resolveApplicationProcessStartupHostPolicy(input.startupHostPolicy);
  let startupWorkloadCount = 1;
  const { startupHostPolicy: _startupHostPolicy, contributions, selectedPlan, selectionAuthority, requirements, requirementsDigest, artifactDirectories, ...execution } = input;
  if (application && (!isIssuedLocalRuntimeWorkloadContributions(application.workloads)
    || application.workloads.requirementsDigest !== requirementsDigest)) {
    throw new Error('LOCAL_APPLICATION_COMPILER_AUTHORITY_INVALID');
  }
  if (application) startupWorkloadCount = application.workloads.processes.length;
  if (execution.prepareFresh) throw new Error('LOCAL_POSTGRES_ARTIFACT_AUTHORITY_DUPLICATE');
  const nativeImplementations = selectedPlan.implementations.filter(implementation =>
    implementation.identity.provider.package === '@archimancy/archimancy'
    && implementation.identity.provider.export === 'Database.postgres.local'
    && implementation.identity.provider.version === '0.1.0');
  if (!isIssuedApplicationImplementationExecutionRequirements(requirements, requirementsDigest)
    || !isIssuedSelectedApplicationImplementationExecution(selectionAuthority, selectedPlan, requirements, requirementsDigest)
    || selectedPlan.schemaVersion !== 'archimancy.implementationPlan/v1alpha1'
    || selectedPlan.application !== execution.application
    || digestApplicationDeploymentValue(selectedPlan) !== execution.selectionDigest
    || nativeImplementations.length !== execution.resources.length
    || requirements.schemaVersion !== 'archimancy.implementationExecutionRequirements/v1alpha1'
    || digestApplicationDeploymentValue(requirements) !== requirementsDigest
    || requirements.application !== execution.application
    || requirements.implementationPlanDigest !== execution.selectionDigest
    || requirements.contributions.filter(entry =>
      entry.implementation.identity.provider.package === '@archimancy/archimancy'
      && entry.implementation.identity.provider.export === 'Database.postgres.local'
      && entry.implementation.identity.provider.version === '0.1.0').length !== execution.resources.length
    || canonicalJsonV1String(requirements.dependencies) !== canonicalJsonV1String(selectedPlan.dependencies)
    // Contributions follow dependency (topological) order, not plan order; the
    // exact implementation set must still match one-for-one.
    || canonicalJsonV1String(byImplementationId(requirements.contributions.map(entry => entry.implementation)))
      !== canonicalJsonV1String(byImplementationId(selectedPlan.implementations))
    || !completeNativeRequirements(requirements, application?.workloads)) {
    throw new Error('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
  }
  const managed = requirements.contributions.filter(entry => entry.implementation.identity.provider.export === 'EventLog.jetStream'
    && entry.implementation.lifecycle === 'application').map(entry => ({ ...entry,
      props: applicationLocalJetStreamResourceProps(entry.contribution) }));
  const objects = requirements.contributions.filter(entry => entry.implementation.identity.provider.export === 'ObjectStorage.s3'
    && entry.implementation.lifecycle === 'application').map(entry => ({ ...entry, props: applicationLocalObjectStorageResourceProps(entry.contribution) }));
  // Only retain-policy object storage keeps its volume and bucket across a stop;
  // a delete-policy one starts again empty, so reopen recreates its bucket.
  const retainedObjects = objects.filter(entry => entry.props.retention === 'retain');
  const reopenedObject = (entry: (typeof objects)[number]) => Boolean(execution.reopen) && entry.props.retention === 'retain';
  const rivets = requirements.contributions.filter(entry => entry.implementation.identity.provider.export === 'ActorRuntime.rivet'
    && entry.implementation.lifecycle === 'application').map(entry => ({ ...entry, props: applicationLocalRivetEngineResourceProps(entry.contribution) }));
  const workflows = requirements.contributions.filter(entry => entry.implementation.identity.provider.export === 'WorkflowEngine.hatchet'
    && entry.implementation.lifecycle === 'application').map(entry => {
      const allocation = applicationLocalHatchetAllocationFromContribution(entry.implementation, entry.contribution);
      const images = { postgresImage: allocation.postgresImage, liteImage: allocation.liteImage };
      return { ...entry, allocation, images, props: applicationLocalHatchetResourceProps(entry.contribution, entry.implementation, allocation, images, execution.reopen) };
    });
  const identities = requirements.contributions.filter(entry => applicationLocalOryProvisioned(entry.implementation))
    .map(entry => ({ ...entry, props: applicationLocalOryResourceProps(entry.contribution, entry.implementation) }));
  const hosts = selectedPlan.implementations.filter(value => value.identity.provider.export === 'ApplicationHost.managed');
  if (hosts.length && (!application || hosts.length !== 1
    || application.workloads.processes.filter(value => value.props.environmentNames.includes('HOST')
      && value.artifact.readiness?.path === '/__archimancy/v1/readyz').length !== hosts.length)) {
    throw new Error('LOCAL_MANAGED_HOST_ARTIFACT_UNRESOLVED');
  }
  const retainedStreams = new Set(managed.filter(entry => entry.props.streamRetentionPolicy === 'retain').map(entry => entry.props.streamNodeId));
  if (execution.reopen && (!application || retainedStreams.size !== managed.length
    || application.workloads.consumers?.some(consumer => !retainedStreams.has(consumer.streamNodeId)))) {
    throw new Error('LOCAL_APPLICATION_REOPEN_TOPOLOGY_UNSUPPORTED');
  }
  if (managed.length || objects.length || workflows.length || identities.length || application?.workloads.localResourceAuthority) {
    if (!application || !execution.lease) throw new Error(workflows.length ? 'LOCAL_HATCHET_APPLICATION_AUTHORITY_REQUIRED' : objects.length ? 'LOCAL_OBJECT_STORAGE_APPLICATION_AUTHORITY_REQUIRED' : application?.workloads.localResourceAuthority ? 'LOCAL_WORKFLOW_GATEWAY_APPLICATION_AUTHORITY_REQUIRED' : 'LOCAL_JETSTREAM_APPLICATION_AUTHORITY_REQUIRED');
    if (!execution.reopen) await assertApplicationLocalPostgresBorrowedFreshAuthority(execution.lease, { operationId: execution.deploymentName,
      application: execution.application, epoch: execution.lease.epoch, selectedPlanDigest: execution.selectionDigest,
      implementationIds: nativeImplementations.map(value => value.id) });
    const persisted = await execution.lease.readRecord('local-native-operation/v1alpha1');
    const value = record(persisted?.value), selection = record(value?.selection);
    const admitted = Array.isArray(selection?.managedEventLogs) ? selection.managedEventLogs.map(record) : [];
    if (admitted.length !== managed.length || new Set(admitted.map(entry => entry?.implementationId)).size !== managed.length
      || managed.some(entry => {
        const actual = admitted.find(value => value?.implementationId === entry.implementation.id);
        const physical = record(actual?.physical);
        const binding = selectedPlan.bindings.find(value => value.id === actual?.bindingId && value.implementation === entry.implementation.id);
        return !binding || !physical || !selectionAuthority.selectedBindingIds.includes(binding.id)
          || actual?.configurationDigest !== entry.implementation.identity.configurationDigest
          || physical.dockerContext !== entry.props.container.context || physical.image !== entry.props.container.image
          || physical.containerName !== entry.props.container.name || physical.volumeName !== entry.props.volume.name
          || String(physical.loopbackPort) !== new URL(entry.props.endpoint).port
          || canonicalJsonV1String(physical.fixedCapacityBacking ?? null) !== canonicalJsonV1String(entry.props.fixedCapacityBacking ?? null);
      })) throw new Error('LOCAL_JETSTREAM_APPLICATION_AUTHORITY_INVALID');
    const objectIdentities = Array.isArray(selection?.managedObjectStores) ? selection.managedObjectStores.map(record) : [];
    if (objectIdentities.length !== objects.length || new Set(objectIdentities.map(entry => entry?.implementationId)).size !== objects.length
      || objects.some(entry => {
        const actual = objectIdentities.find(value => value?.implementationId === entry.implementation.id), physical = record(actual?.physical);
        const binding = selectedPlan.bindings.find(value => value.id === actual?.bindingId && value.implementation === entry.implementation.id);
        return !binding || !physical || !selectionAuthority.selectedBindingIds.includes(binding.id)
          || actual?.configurationDigest !== entry.implementation.identity.configurationDigest
          || physical.dockerContext !== entry.props.container.context || physical.image !== entry.props.container.image
          || physical.containerName !== entry.props.container.name || physical.volumeName !== entry.props.volume.name
          || physical.artifactRoot !== entry.props.artifactDirectory || String(physical.loopbackPort) !== new URL(entry.props.endpoint).port
          || canonicalJsonV1String(physical.fixedCapacityBacking ?? null) !== canonicalJsonV1String(entry.props.fixedCapacityBacking ?? null);
      })) throw new Error('LOCAL_OBJECT_STORAGE_APPLICATION_AUTHORITY_INVALID');
    const workflowIdentities = Array.isArray(selection?.managedWorkflows) ? selection.managedWorkflows.map(record) : [];
    if (workflowIdentities.length !== workflows.length || new Set(workflowIdentities.map(entry => entry?.implementationId)).size !== workflows.length
      || workflows.some(entry => {
        const actual = workflowIdentities.find(value => value?.implementationId === entry.implementation.id);
        const allocation = record(actual?.allocation);
        const binding = selectedPlan.bindings.find(value => value.id === actual?.bindingId && value.implementation === entry.implementation.id);
        return !actual || !allocation || !binding || !selectionAuthority.selectedBindingIds.includes(binding.id)
          || typeof actual.graphNodeId !== 'string' || !actual.graphNodeId.trim()
          || actual.configurationDigest !== entry.implementation.identity.configurationDigest
          || actual.physicalDeclarationDigest !== digestApplicationDeploymentValue({ configuration: entry.implementation.configuration, physical: entry.allocation })
          || canonicalJsonV1String(allocation) !== canonicalJsonV1String(entry.allocation);
      })) throw new Error('LOCAL_HATCHET_APPLICATION_AUTHORITY_INVALID');
    const identityRecords = Array.isArray(selection?.managedIdentities) ? selection.managedIdentities.map(record) : [];
    if (identityRecords.length !== identities.length || new Set(identityRecords.map(entry => entry?.implementationId)).size !== identities.length
      || identities.some(entry => {
        const actual = identityRecords.find(value => value?.implementationId === entry.implementation.id);
        const binding = selectedPlan.bindings.find(value => value.id === actual?.bindingId && value.implementation === entry.implementation.id);
        return !actual || !binding || !selectionAuthority.selectedBindingIds.includes(binding.id)
          || actual.configurationDigest !== entry.implementation.identity.configurationDigest
          || actual.physicalDeclarationDigest !== digestApplicationDeploymentValue({ configuration: entry.implementation.configuration, physical: entry.props.allocation })
          || canonicalJsonV1String(actual.allocation) !== canonicalJsonV1String(entry.props.allocation);
      })) throw new Error('LOCAL_ORY_APPLICATION_AUTHORITY_INVALID');
    const admittedAuthority = record(selection?.workloads)?.localResourceAuthority;
    if (canonicalJsonV1String(admittedAuthority ?? null) !== canonicalJsonV1String(application.workloads.localResourceAuthority ?? null)) throw new Error('LOCAL_WORKFLOW_GATEWAY_APPLICATION_AUTHORITY_INVALID');
    const lease = execution.lease;
    if (!lease) throw new Error('LOCAL_HATCHET_APPLICATION_AUTHORITY_INVALID');
    const current = () => lease.assertCurrent();
    if (!execution.reopen) {
      for (const entry of workflows) await assertApplicationLocalFreshPrivateDirectoryAbsent(entry.allocation.artifactDirectory, current);
      for (const entry of identities) await assertApplicationLocalFreshPrivateDirectoryAbsent(entry.props.allocation.artifactDirectory, current);
      if (application.workloads.localResourceAuthority) await assertApplicationLocalFreshPrivateDirectoryAbsent(dirname(application.workloads.localResourceAuthority.statePath), current);
    }

  }
  const artifactById = new Map<string, string>();
  for (const entry of artifactDirectories) {
    if (artifactById.has(entry.implementationId)) throw new Error('LOCAL_POSTGRES_ARTIFACT_AUTHORITY_INVALID');
    artifactById.set(entry.implementationId, entry.directory);
  }
  if (artifactById.size !== execution.resources.length) throw new Error('LOCAL_POSTGRES_ARTIFACT_AUTHORITY_INVALID');
  const captured = new Map<string, ApplicationDeploymentContribution>();
  for (const entry of contributions) {
    if (captured.has(entry.implementationId)) throw new Error('LOCAL_POSTGRES_CONTRIBUTION_SET_INVALID');
    captured.set(entry.implementationId, structuredClone(entry.contribution));
  }
  if (captured.size !== execution.resources.length) throw new Error('LOCAL_POSTGRES_CONTRIBUTION_SET_INVALID');
  const credentialSources = new Map<string, ApplicationLocalPostgresCredentialSources>();
  for (const resource of execution.resources) {
    const contribution = captured.get(resource.implementationId);
    const selected = requirements.contributions.filter(entry => entry.implementation.id === resource.implementationId);
    const obligations = requirements.requirements.filter(entry => entry.implementationId === resource.implementationId);
    const digest = contribution && digestApplicationDeploymentValue(contribution);
    if (selected.length !== 1 || !digest || digestApplicationDeploymentValue(selected[0]?.contribution) !== digest
      || obligations.length !== 2 || new Set(obligations.map(entry => entry.phase)).size !== 2
      || obligations.some(entry => entry.contributionDigest !== digest || !entry.contract.trim())) {
      throw new Error('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
    }
    if (!contribution || canonicalJsonV1String(applicationLocalPostgresResourceInputFromPlan(contribution))
      !== canonicalJsonV1String(resource)) throw new Error('LOCAL_POSTGRES_CONTRIBUTION_SET_INVALID');
    const configuration = selectedPlan.implementations.find(entry => entry.id === resource.implementationId)?.configuration;
    if (!isConfigurationObject(configuration)) {
      throw new Error('LOCAL_POSTGRES_CREDENTIAL_SOURCE_INVALID');
    }
    const sources = Object.freeze({
      administrator: selectedCredentialSource(configuration.administratorCredential),
      runtime: selectedCredentialSource(configuration.runtimeCredential),
    });
    // Presence, shape and separation are checked before lease/state/Docker IO.
    assertApplicationLocalPostgresCredentialSources(sources);
    credentialSources.set(resource.implementationId, sources);
    // This rejects added/removed nodes, claims, edges, lifecycle or fragments
    // before the sibling executor acquires an epoch or performs a Docker read.
    applicationLocalPostgresResourcesFromPlan(contribution);
    const directory = artifactById.get(resource.implementationId);
    if (!directory || !resource.runtimeBootstrap
      || resource.credentialFile !== join(directory, 'administrator-password')
      || resource.runtimeBootstrap.credentialFile !== join(directory, 'runtime-password')
      || resource.runtimeBootstrap.scriptFile !== join(directory, 'runtime-bootstrap.sh')) {
      throw new Error('LOCAL_POSTGRES_ARTIFACT_AUTHORITY_INVALID');
    }
  }
  const runtime = new Map<string, ApplicationLocalPostgresRuntimeBindingCapability>();
  let completedTeardown: ApplicationLocalCompletedTeardownProof | undefined;
  const migrationsByDigest = new Map<string, {
    readonly migration: ApplicationLocalRuntimeMigration;
    readonly additive?: LocalAdditivePostgresMigration;
  }>();
  let nativeRetained: readonly ApplicationLocalPostgresRetainedIdentity[] = [];
  const objectCredentials = new Map<string, ApplicationLocalS3CredentialCapability>();
  const workflowCredentials = new Map<string, ApplicationLocalHatchetCredentialCapability>();
  const identitySecrets = new Map<string, ApplicationLocalOrySecrets>();
  const rivetCredentials = new Map<string, ApplicationLocalRivetEngineCredentialCapability>();
  let readinessAuthorityLost: AbortSignal | undefined;
  let readPrivateCredentials: Parameters<typeof createLocalApplicationEnvironment>[3];
  const environment = createLocalApplicationEnvironment(runtime, objectCredentials, workflowCredentials,
    async (workloads, workloadIdentity) => {
      if (!readPrivateCredentials) throw new Error('LOCAL_PRIVATE_CREDENTIAL_ROOT_UNREADY');
      return readPrivateCredentials(workloads, workloadIdentity);
    }, { root: input.stateRoot, application: selectedPlan.application, profile: selectedPlan.profile.id }, rivetCredentials);
  if (application) environment.select(application.workloads);
  let processLaunchWorkloads: ApplicationLocalRuntimeWorkloadContract | undefined;
  const launchWorkloads = () => processLaunchWorkloads ?? environment.current();
  let authorityDirectory: LocalWorkflowAuthorityDirectory | undefined;
  let stackRuntime: ApplicationAlchemyStackRuntime<Providers> | undefined;
  const createdContainers = new Map<string, string>();
  const retained = await executeApplicationLocalPostgresWithinScope({ ...execution,
    async prepareFresh(resource, assertCurrent) {
      const directory = artifactById.get(resource.implementationId);
      const sources = credentialSources.get(resource.implementationId);
      if (!directory || !sources) throw new Error('LOCAL_POSTGRES_ARTIFACT_AUTHORITY_INVALID');
      // A fresh database's runtime role is named for this application environment.
      const { runtimeRole } = applicationPostgresRoleNames(selectedPlan.application, selectedPlan.profile.id);
      await createApplicationLocalPostgresArtifacts(directory, runtimeRole, assertCurrent, sources);
      if (application?.workloads.localResourceAuthority && !authorityDirectory) {
        authorityDirectory = await createLocalWorkflowAuthorityDirectory(application.workloads.localResourceAuthority.statePath, assertCurrent);
      }
      await assertCurrent();
    },
    async apply(resource, assertCurrent) {
      const contribution = captured.get(resource.implementationId);
      if (!contribution) throw new Error('LOCAL_POSTGRES_CONTRIBUTION_SET_INVALID');
      // Readiness already verified each earlier member under this same epoch.
      // Keep them in the desired root when introducing the next sibling;
      // Alchemy's stack program is authoritative, not a per-resource patch.
      const prefix = [...new Set([...runtime.keys(), resource.implementationId])].sort().map(id => {
        const member = captured.get(id);
        if (!member) throw new Error('LOCAL_POSTGRES_CONTRIBUTION_SET_INVALID');
        return member;
      });
      await assertCurrent();
      if (!stackRuntime) throw new Error('LOCAL_POSTGRES_ALCHEMY_SCOPE_UNAVAILABLE');
      const applied = await stackRuntime.apply(applicationLocalPostgresCohortResourcesFromPlan(prefix, Boolean(execution.reopen)).pipe(
        Effect.mapError(() => new ConfigError(new SourceError({ message: 'Native PostgreSQL artifact admission failed.' }))),
      ));
      await assertCurrent();
      const current = applied[resource.implementationId];
      if (!current) throw new Error('LOCAL_POSTGRES_COHORT_OUTPUT_MISSING');
      for (const [id, output] of Object.entries(applied)) {
        const selected = execution.resources.find(entry => entry.implementationId === id);
        if (!selected || !/^[a-f0-9]{64}$/u.test(output.container.id)) throw new Error('LOCAL_POSTGRES_CONTAINER_IDENTITY_INVALID');
        const key = JSON.stringify([selected.context, selected.containerName]), previous = createdContainers.get(key);
        if (previous && previous !== output.container.id) throw new Error('LOCAL_NATIVE_INITIAL_PREFIX_IDENTITY_CHANGED');
        createdContainers.set(key, output.container.id);
      }
      await ensureApplicationLocalPostgresNetwork({ ...resource, containerId: current.container.id }, undefined, assertCurrent);
      await assertCurrent();
      return { containerId: current.container.id };
    },
    async ready(resource, _identity, assertCurrent) {
      const directory = artifactById.get(resource.implementationId);
      if (!directory) throw new Error('LOCAL_POSTGRES_ARTIFACT_AUTHORITY_INVALID');
      await assertCurrent();
      const binding = await awaitRestrictedRuntime({ artifactDirectory: directory,
        hostname: '127.0.0.1', port: resource.port }, assertCurrent, readinessAuthorityLost);
      await assertCurrent();
      runtime.set(resource.implementationId, binding);
    },
  }, async ({ lease, volumeClaimToken, execute, readyReference, freshRecordCreated, reopen }) => {
    const state = applicationAlchemyOperationalState(lease);
    // Capture the already-proven borrowed signal, never a later caller field.
    readinessAuthorityLost = lease.authorityLost;
    let startupWaitSnapshot: Promise<ApplicationLocalPostgresStartupWaitSnapshot> | undefined;
    // The startup readiness budget of the host restart now applying, chosen by the owning controller.
    let recoveryStartupTimeoutMs: number | undefined;
    const assertCurrent = () => lease.assertCurrent();
    // Attempt cancellation is terminal for new execution in this root, while
    // original-lease retirement remains available. Never swap the borrowed lease.
    const executionCancellation = new AbortController();
    const executionSignal = lease.authorityLost ? AbortSignal.any([lease.authorityLost, executionCancellation.signal]) : executionCancellation.signal;
    let recoveryExecution: ApplicationLocalRecoveryExecution | undefined;
    // A cancelled recovery attempt (close, deadline) aborts every in-flight step
    // with this one reason; name it before any step can misreport it.
    const cancelRecoveryExecution = (reason: unknown) => {
      if (executionCancellation.signal.aborted) return;
      registerApplicationRecoveryCancellation(reason);
      executionCancellation.abort(reason);
    };
    const assertCanExecute = async () => {
      await lease.assertCurrent(); executionSignal.throwIfAborted();
      if (recoveryExecution) { await recoveryExecution.assertCurrent(); await lease.assertCurrent(); }
      executionSignal.throwIfAborted();
    };

    let migrationReadyOrigin: ApplicationLocalPostgresReadyRecordReference | undefined;
    const migrationContinuation = createLocalCompletedMigrationContinuation(async () => {
      if (!migrationReadyOrigin) throw new Error('LOCAL_RUNTIME_MIGRATION_CONTINUATION_SCOPE_UNAVAILABLE');
      await assertApplicationLocalPostgresReadyRecordReference(migrationReadyOrigin, lease);
      await assertCurrent();
    });

    const processRestartOwner = createApplicationProcessRestartOwner(assertCanExecute);
    let currentProcessOutputs: readonly LocalProcessOutput[] = [];
    let listenerHandoff: ReturnType<typeof selectApplicationProcessRollout>;
    const initialProcessCustody = application ? createApplicationInitialProcessCustody(lease, application.workloads) : undefined;
    readPrivateCredentials = (workloads, workloadIdentity) =>
      readApplicationLocalPrivateCredentials(workloads, workloadIdentity, assertCanExecute);
    // Source-owned invocation fact plus empty prior Alchemy inventory; retained
    // readiness failure cannot obtain a fresh-prefix destruction grant.
    const statePrefix = `${JSON.stringify(['alchemy-state/v1', lease.identity.key]).slice(0, -1)},`;
    const buildPrefix = `${JSON.stringify(['alchemy-state/v1', lease.identity.key, localApplicationBuildStage]).slice(0, -1)},`;
    const memberUpdatePrefix = `${JSON.stringify(['alchemy-state/v1', lease.identity.key, localApplicationMemberUpdateStage]).slice(0, -1)},`;
    const resourcesOutput = JSON.stringify(['alchemy-state/v1', lease.identity.key, 'resources', 'output', '']);
    const priorAlchemyRecords = await lease.listRecordKeys(statePrefix);
    const emptyPriorRoot = priorAlchemyRecords.length === 0;
    const freshRootEmpty = freshRecordCreated && emptyPriorRoot;
    const reopenRootEmpty = Boolean(reopen) && priorAlchemyRecords.every(key =>
      key === resourcesOutput || key.startsWith(buildPrefix) || key.startsWith(memberUpdatePrefix));
    const eventDigests = reopen && new Map(reopen.teardown.restartEvidence?.retainedEventResources?.map(row => [row.nodeId, row.digest]));
    if (reopen) {
      const proof = reopen.teardown.restartEvidence;
      if (!reopenRootEmpty || !proof || !application
        || reopen.teardown.retainedVolumes.length !== execution.resources.length + retainedObjects.length + managed.length + rivets.length + workflows.length
          + identities.filter(entry => entry.props.deletion !== 'delete').reduce((count, entry) => count + entry.props.services.length, 0)) {
        throw new Error('LOCAL_APPLICATION_REOPEN_RETAINED_STATE_INVALID');
      }
      const expectedEvents = [...retainedStreams, ...(application.workloads.consumers ?? []).map(consumer => consumer.nodeId)].sort();
      // typecast: reopen with retained streams always creates the event digest map first.
      if (canonicalJsonV1String(expectedEvents) !== canonicalJsonV1String([...eventDigests!.keys()].sort())) {
        throw new Error('LOCAL_APPLICATION_REOPEN_EVENT_RESOURCES_CHANGED');
      }
      const authority = application.workloads.localResourceAuthority;
      if (Boolean(authority) !== Boolean(proof.workflowAuthority)) throw new Error('LOCAL_APPLICATION_REOPEN_WORKFLOW_AUTHORITY_CHANGED');
      if (authority && proof.workflowAuthority) {
        authorityDirectory = await reopenLocalWorkflowAuthorityDirectory(authority.statePath, proof.workflowAuthority, assertCanExecute);
      }
      for (const entry of objects) {
        objectCredentials.set(entry.implementation.id, await readApplicationLocalS3Artifacts(entry.props.artifactDirectory, assertCanExecute));
      }
      for (const entry of workflows) {
        workflowCredentials.set(entry.implementation.id, await readApplicationLocalHatchetArtifacts(entry.props.artifacts, assertCanExecute));
      }
      for (const entry of rivets) {
        rivetCredentials.set(entry.implementation.id, await readApplicationLocalRivetEngineArtifacts(entry.props.artifactDirectory, entry.props.port, assertCanExecute));
      }
      if (digestApplicationDeploymentValue(captureLocalRetainedProviderCredentials(objectCredentials, workflowCredentials, volumeClaimToken))
        !== digestApplicationDeploymentValue(proof.providerCredentials)) {
        throw new Error('LOCAL_APPLICATION_REOPEN_CREDENTIALS_CHANGED');
      }
    }
    let retiringFreshPrefix = false;
    const assertContainerPinned = async (claim: ApplicationLocalContainerClaim, actual: { readonly Id: string }) => {
      if (!retiringFreshPrefix) return;
      const expected = createdContainers.get(JSON.stringify([claim.context, claim.name]));
      if (!expected || actual.Id !== expected) throw new Error('LOCAL_NATIVE_INITIAL_PREFIX_IDENTITY_CHANGED');
      await assertCurrent();
    };
    const captureCreatedContainer = async (claim: ApplicationLocalContainerClaim, actual: { readonly Id: string }) => {
      const key = JSON.stringify([claim.context, claim.name]), previous = createdContainers.get(key);
      if (!/^[a-f0-9]{64}$/u.test(actual.Id) || (previous && previous !== actual.Id)) throw new Error('LOCAL_NATIVE_INITIAL_PREFIX_IDENTITY_CHANGED');
      createdContainers.set(key, actual.Id);
      await assertCurrent();
    };
    const claims = execution.resources.map(resource => applicationLocalPostgresVolumeClaim(resource, volumeClaimToken));
    const postgresContainerClaims = execution.resources.map(resource => applicationLocalPostgresContainerClaim(resource, volumeClaimToken));
    // The same domains a failed-start discard derives its claims from (applicationLocalOwnedDockerClaims).
    const domains = applicationLocalNativeClaimDomains;
    const nativeClaims = [...managed.map(entry => ({ ...entry, claimDomain: domains.eventLog, deleteData: false })),
      ...objects.map(entry => ({ ...entry, claimDomain: domains.objectStore, deleteData: entry.props.retention === 'delete' })),
      ...rivets.map(entry => ({ ...entry, claimDomain: domains.actorRuntime, deleteData: false }))].map(entry => {
      const context = entry.props.container.context, name = entry.props.container.name, volumeName = entry.props.volume.name;
      if (typeof context !== 'string' || typeof name !== 'string' || typeof volumeName !== 'string') throw new Error('LOCAL_JETSTREAM_NATIVE_IDENTITY_INVALID');
      if (JSON.stringify(entry.props.container.networks) !== JSON.stringify([{ name: 'bridge' }])) throw new Error('LOCAL_NATIVE_CONTAINER_CLAIM_INVALID');
      const token = (domain: string, physicalName: string) => applicationLocalNativeClaimToken(volumeClaimToken, domain, entry.implementation.id, physicalName);
      return { implementationId: entry.implementation.id,
        volume: { name: volumeName, context, token: token(`${entry.claimDomain}-volume`, volumeName),
          // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
          ...(entry.deleteData ? { deletion: 'delete' as const } : {}) },
        // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
        container: { name, context, token: token(`${entry.claimDomain}-container`, name), defaultBridge: true as const } };
    });
    const workflowClaims = workflows.map(entry => {
      const token = (kind: string, name: string) => applicationLocalNativeClaimToken(volumeClaimToken, `hatchet-${kind}`, entry.implementation.id, name);
      const allocation = entry.allocation, context = allocation.context;
      return { implementationId: entry.implementation.id,
        volume: { context, name: allocation.databaseVolumeName, token: token('volume', allocation.databaseVolumeName) },
        network: { context, name: allocation.networkName, token: token('network', allocation.networkName) },
        containers: [allocation.databaseContainerName, allocation.liteContainerName].map(name => ({ context, name, token: token('container', name) })) };
    });
    const identityClaims = identities.flatMap(entry => entry.props.services.map(service => {
      const context = entry.props.allocation.context, name = service.container.name, volumeName = service.volume.name;
      if (typeof name !== 'string' || typeof volumeName !== 'string') throw new Error('LOCAL_ORY_NATIVE_IDENTITY_INVALID');
      const token = (kind: string, physicalName: string) => applicationLocalNativeClaimToken(volumeClaimToken, `ory-${kind}`, entry.implementation.id, physicalName);
      return { implementationId: entry.implementation.id,
        volume: { context, name: volumeName, token: token('volume', volumeName),
          // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
          ...(entry.props.deletion === 'delete' ? { deletion: 'delete' as const } : {}) },
        // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
        container: { context, name, token: token('container', name), defaultBridge: true as const } };
    }));
    claims.push(...workflowClaims.map(value => value.volume));
    claims.push(...identityClaims.map(value => value.volume));
    claims.push(...nativeClaims.map(value => value.volume));
    const backingAllocations: { readonly allocation: FixedBackingAllocation; readonly privateCustodyKey: Uint8Array }[] = [];
    // typecast: Managed NATS data has the source-owned retain policy; keep that literal when combining it with authored S3 deletion policies.
    for (const entry of [...managed.map(value => ({ ...value, deletion: 'retain' as const })),
      ...objects.map(value => ({ ...value, deletion: value.props.retention }))]) {
      const backing = entry.props.fixedCapacityBacking;
      if (!backing) continue;
      backingAllocations.push({ allocation: { bindingId: entry.implementation.id,
        imagePath: backing.imagePath, mountPath: backing.mountPath, capacityBytes: backing.capacityBytes, deletion: entry.deletion },
      privateCustodyKey: createHmac('sha256', volumeClaimToken).update('archimancy-fixed-backing/v1').update('\0')
        .update(entry.implementation.id).digest() });
    }
    const backing = applicationLocalFixedCapacityProviders({ allocations: backingAllocations, lease, assertExecutionCurrent: assertCanExecute,
      ...(reopen ? { retainedBackings: reopen.teardown.detachedBackings } : {}),
      commandScope: { assertCurrent, signal: lease.authorityLost ?? new AbortController().signal } });
    if (reopen) {
      // Delete-policy data was destroyed at stop; reopen recreates it empty.
      for (const claim of claims) if (claim.deletion !== 'delete') await reopen.readVolume(claim);
      await backing.verifyRetainedBackings();
    }
    const boundedIds = new Set(backingAllocations.map(value => value.allocation.bindingId));
    const assertDataMounted = async (claim: ApplicationLocalContainerClaim | ApplicationLocalPostgresVolumeClaim) => {
      const selected = nativeClaims.find(value => value.container.context === claim.context
        && (value.container.name === claim.name || value.volume.name === claim.name));
      if (reopen) {
        const volume = applicationLocalReopenVolume<ApplicationLocalPostgresVolumeClaim>(claim, {
          owned: [...nativeClaims, ...identityClaims], shared: workflowClaims, resources: execution.resources, claims });
        if (!volume) throw new Error('LOCAL_APPLICATION_REOPEN_VOLUME_UNSELECTED');
        if (volume.deletion !== 'delete') await reopen.readVolume(volume);
      }
      if (selected && boundedIds.has(selected.implementationId)) await backing.assertMounted(selected.implementationId);
    };
    const managedRetained = new Map<string, { readonly containerId: string; readonly stream: ApplicationJetStreamStreamState }>();
    const objectRetained = new Map<string, { readonly containerId: string }>();
    const rivetRetained = new Map<string, { readonly containerId: string }>();
    const workflowRetained = new Map<string, ApplicationLocalHatchetRetainedIdentity>();
    // Bindings whose consumers are stopped for a scoped replacement, and those
    // whose fenced suffix committed.
    const fencedBindings = new Set<string>(), committedTransfers = new Set<string>();
    const migrationProvider = LocalProvider.make(LocalPostgresMigration, import.meta.url, Effect.succeed({
      start: ({ news }: LocalProvider.StartContext<LocalPostgresMigration, LocalProvider.DefaultLocalConfig<LocalPostgresMigration>>) =>
        Effect.gen(function* () {
          yield* Effect.promise(assertCanExecute);
          // Recovery may continue only the completed identical migration resource.
          // It cannot start new SQL under a recovery-attempt cancellation scope.
          if (recoveryExecution) throw new Error('LOCAL_RUNTIME_MIGRATION_RECOVERY_REEXECUTION_UNSUPPORTED');
          const registered = migrationsByDigest.get(news.configurationDigest);
          const migration = registered?.migration;
          const resource = execution.resources.find(value => value.implementationId === migration?.implementationId);
          const retained = nativeRetained.find(value => value.implementationId === migration?.implementationId);
          if (!migration || !resource || !retained
            || digestApplicationDeploymentValue(migration) !== news.configurationDigest) {
            throw new Error('LOCAL_RUNTIME_MIGRATION_AUTHORITY_INVALID');
          }
          const fencedSuffix = registered?.additive?.fenced !== undefined;
          const result = yield* Effect.promise(() => reconcileApplicationLocalPostgresMigrationDeployment({
            artifact: migration.artifact, resource, retained, lease,
            ...(registered?.additive ? { additive: registered.additive } : reopen ? { reopened: true as const } : {}),
            ...(fencedSuffix && fencedBindings.has(migration.implementationId) ? { consumersFenced: true as const } : {}),
            freshAuthority: { operationId: execution.deploymentName, application: execution.application,
              epoch: lease.epoch, selectedPlanDigest: execution.selectionDigest,
              implementationIds: nativeImplementations.map(value => value.id) },
          }));
          // A committed fenced suffix cannot be rolled back by relaunching the
          // previous consumers; it is recorded before any later check.
          if (fencedSuffix && result.ready) committedTransfers.add(migration.implementationId);
          yield* Effect.promise(assertCurrent);
          if (!result.ready) throw new Error('LOCAL_RUNTIME_MIGRATION_READINESS_INVALID');
          yield* Effect.promise(() => migrationContinuation.completed(migration));
          return { receiptId: news.configurationDigest };
        }),
    }));
    // Versioned privileged setup (owner role, definer functions, request
    // keys) runs in each owned database before migrations and workloads.
    const privilegedSetups = createApplicationLocalPostgresPrivilegedSetups(selectedPlan.application);
    const privilegedSetupProvider = applicationLocalPostgresPrivilegedSetupProvider({
      assertCurrent: assertCanExecute, setups: privilegedSetups,
      container: implementationId => {
        const resource = execution.resources.find(value => value.implementationId === implementationId);
        const retained = nativeRetained.find(value => value.implementationId === implementationId);
        return resource && retained ? { context: resource.context, containerId: retained.containerId } : undefined;
      },
    });
    // Each workload's own login role gets exactly its tables after migrations.
    const workloadGrants = createApplicationLocalPostgresWorkloadGrants(selectedPlan.application);
    const workloadGrantsProvider = applicationLocalPostgresWorkloadGrantsProvider({
      assertCurrent: assertCanExecute, grants: workloadGrants, authorityLost: executionSignal,
      roleUrl: (implementationId, role) => environment.workloadRoleUrl(implementationId, role),
      container: implementationId => {
        const resource = execution.resources.find(value => value.implementationId === implementationId);
        const retained = nativeRetained.find(value => value.implementationId === implementationId);
        return resource && retained ? { context: resource.context, containerId: retained.containerId } : undefined;
      },
    });
    // Local development only: the profile's stack-side member update resource.
    const memberUpdateReference = localDevelopmentMemberUpdateResource(application?.workloads);
    const memberUpdateResource = memberUpdateReference ? await loadApplicationLocalMemberUpdateResource(memberUpdateReference) : undefined;
    // typecast: the selected resource's layer is structurally typed; its resource runs only inside this lifetime's stacks.
    const memberUpdateLayer = memberUpdateResource ? memberUpdateResource.provider(applicationLocalMemberUpdateHandles(processRestartOwner)) as typeof migrationProvider : undefined;
    return withConfiguredApplicationAlchemyStack({
      name: lease.identity.key, stage: 'resources', force: true,
      providers: Layer.mergeAll(applicationLocalPostgresFencedProviders(assertCurrent, claims, [...postgresContainerClaims, ...nativeClaims.map(value => value.container), ...workflowClaims.flatMap(value => value.containers), ...identityClaims.map(value => value.container)], workflowClaims.map(value => value.network), assertDataMounted, assertContainerPinned, captureCreatedContainer,
        reopen ? reopen.readVolume : undefined, assertCanExecute),
        backing.providers,
        applicationJetStreamStreamProviderLayer(undefined, assertCanExecute, assertCurrent, eventDigests),
        applicationJetStreamConsumerProvider(assertCanExecute, assertCurrent, eventDigests),
        applicationLocalS3ReadinessProvider(assertCanExecute),
        applicationLocalOryMigrationProvider(assertCanExecute), applicationLocalOryReadinessProvider(assertCanExecute),
        applicationLocalRivetEngineReadinessProvider(assertCanExecute),
        applicationLocalHatchetDatabaseReadinessProvider(assertCanExecute, executionSignal),
        applicationLocalHatchetReadinessProvider(assertCanExecute, async (props, capability) => {
          const entry = workflows.find(entry => entry.allocation.artifactDirectory === props.directory && entry.allocation.configurationDigest === props.configurationDigest);
          if (!entry) throw new Error('LOCAL_HATCHET_CREDENTIAL_AUTHORITY_INVALID');
          await assertCurrent();
          const previous = workflowCredentials.get(entry.implementation.id);
          const checked = await readApplicationLocalHatchetArtifacts(entry.props.artifacts, assertCurrent, previous);
          if (checked.credentials().token !== capability.credentials().token) throw new Error('LOCAL_HATCHET_CREDENTIAL_IDENTITY_CHANGED');
          workflowCredentials.set(entry.implementation.id, checked);
        }),
        applicationProcessProvider({ restartOwner: processRestartOwner, assertCurrent: assertCanExecute, assertRetirementCurrent: () => lease.assertCurrent(), authorityLost: executionSignal,
          applicationName: selectedPlan.application,
          stageListenerHandoff: (nodeId, listener) => listenerHandoff?.stage(nodeId, listener) ?? false,
          listenerReplacement: (nodeId, reason) => console.info('[LOCAL_APPLICATION_PROCESS_REPLACEMENT]', { nodeId, reason }),
          selectMemberChannel: (id, props) => localDevelopmentMemberProcess(launchWorkloads(), id, props.configurationDigest),
          restartIdentity: (props, phase) => localRuntimeLaunchRestartIdentity(launchWorkloads(), props, phase),
          reuseReadyArtifact: props => isRetainedLocalRuntimeProcess(launchWorkloads(), props),
          ...(initialProcessCustody ? { initialStartCustody: initialProcessCustody.custody } : {}), startupHostPolicy, workloadCount: () => startupWorkloadCount, recoveryStartupTimeoutMs: () => recoveryStartupTimeoutMs, startupFailure: async cause => {
          // One snapshot per admitted apply wave, shared by concurrent failures.
          // Exact selected runtime bindings already exist before workloads spawn.
          startupWaitSnapshot ??= (async () => {
            const members = execution.resources.flatMap((resource, memberOrdinal) => {
              const binding = runtime.get(resource.implementationId);
              return binding ? [{ memberOrdinal, binding }] : [];
            });
            const snapshot = await collectApplicationLocalPostgresStartupWaitSnapshot(members, async signal => {
              signal.throwIfAborted();
              await assertCurrent();
              signal.throwIfAborted();
              const physical = await observeApplicationLocalPostgresDockerReconciliationAuthorities(
                execution.resources, nativeRetained, execution.dockerCommand, signal);
              signal.throwIfAborted();
              if (physical.some(value => value.stopped)) throw new Error('LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED');
              await assertCurrent();
              signal.throwIfAborted();
            });
            // Closed numeric/enum catalog projection only; no query text, names,
            // endpoints, application payloads or connection credentials.
            console.info('[LOCAL_POSTGRES_STARTUP_WAIT_SNAPSHOT]', JSON.stringify(snapshot));
            return snapshot;
          })();
          const snapshot = await startupWaitSnapshot;
          if (cause && typeof cause === 'object') {
            try { Object.defineProperty(cause, 'privatePostgresStartupWaits', { value: snapshot.members, enumerable: false });
              Object.defineProperty(cause, 'privatePostgresStartupWaitSnapshot', { value: snapshot, enumerable: false }); }
            catch { /* Frozen/foreign errors retain their original identity. */ }
          }
        }, environment: async props => {
          if (application?.workloads.localResourceAuthority) {
            if (!authorityDirectory) throw new Error('LOCAL_WORKFLOW_AUTHORITY_DIRECTORY_UNREADY');
            await assertLocalWorkflowAuthorityDirectory(authorityDirectory, assertCurrent);
          }
          return environment.resolve(props);
        }, redactedValues: props => environment.redactedValues(props) }), migrationProvider,
        privilegedSetupProvider, workloadGrantsProvider,
        ...(memberUpdateLayer ? [memberUpdateLayer] : [])),
      runtime: { state, configuration: ConfigProvider.fromUnknown({}) }, assertCurrent, assertExecutionCurrent: assertCanExecute,
    }, async stack => {
      stackRuntime = stack;
      try {
        let retained: readonly ApplicationLocalPostgresRetainedIdentity[];
        try { retained = await execute(); }
        catch (primary) {
          // The API application owns this admitted native prefix even before
          // SQL readiness can issue its complete Ready origin/Root handle.
          // Retire only through this same stack and original borrowed claim.
          if (!application || (!(freshRecordCreated && freshRootEmpty) && !reopenRootEmpty)) throw primary;
          try {
            await assertCurrent();
            retiringFreshPrefix = true;
            await stack.destroy();
            await assertCurrent();
          } catch (cleanup) {
            if (Object.is(primary, cleanup)) throw primary;
            throw applicationReaggregateFailure([primary], [cleanup],
              'Native application startup and owned prefix retirement failed.');
          }
          // Keep the native effect-pending journal unknown; no retry/adoption
          // or successful stopped/Ready receipt is manufactured by retirement.
          throw primary;
        }
        nativeRetained = retained;
        // Accepted retained native members were re-proven by the executor's
        // original journal and physical observer; pin their same recorded IDs too.
        for (const identity of retained) {
          const resource = execution.resources.find(value => value.implementationId === identity.implementationId);
          if (!resource) throw new Error('LOCAL_POSTGRES_COHORT_OUTPUT_MISSING');
          const key = JSON.stringify([resource.context, resource.containerName]), previous = createdContainers.get(key);
          if (previous && previous !== identity.containerId) throw new Error('LOCAL_NATIVE_INITIAL_PREFIX_IDENTITY_CHANGED');
          createdContainers.set(key, identity.containerId);
        }
        if (application) {
          const nativeReadyOrigin = await readyReference();
          migrationReadyOrigin = nativeReadyOrigin;
          let processIds: readonly number[] = [];
          let appliedGenerationComplete = false, applyObservationGeneration = 0;
          // Hosts whose recovery restart did not become ready. Their failed start is the only thing incomplete about
          // the applied generation (the same workloads as the last completed one), so a later restart may retry them.
          const notReadyRestarts = new Set<string>();
          // While a host restart applies: names the restarted (or pending) members when a failure is only their own
          // startup readiness, which their provider already withdrew, so the stack stays consistent and usable.
          let restartContainment: ((failure: unknown) => readonly string[] | undefined) | undefined;
          // The workloads of the last generation whose apply completed. A recovery that re-applies exactly these and
          // fails leaves the stores as that generation left them, so its restart evidence still holds.
          let completedGenerationDigest: string | undefined;
          // The workloads whose stores stage completed: every provider, migration, grant and retained consumer is
          // applied, before any process starts. A reopen whose processes then fail leaves its stores as that stage
          // left them, so its restart evidence holds and the stop stays reopenable.
          let storesGenerationDigest: string | undefined;
          const native = nativeResult(retained, runtime);
          let currentWorkloads = application.workloads;
          // The workloads whose launch configurations are running. An in-place
          // member update leaves them unchanged while currentWorkloads moves on.
          let launchedWorkloads = application.workloads;
          // A worker that installed a member update in place keeps its launch
          // identity (pid, launch configuration) but serves the candidate's
          // configuration. Readiness receipts name what each worker serves.
          let servedInPlace = new Map<string, { readonly launched: string; readonly served: string }>();
          let reconciliationGeneration = 0;
          let active = true;
          let teardown: Promise<void> | undefined;
          const artifactKeeps = createApplicationArtifactKeepOwner(lease, () => ({
            active: active && !teardown, complete: appliedGenerationComplete, generation: applyObservationGeneration,
          }));
          const initialized = new Set<string>();
          const completeProviders = [...captured.values()];
          let continuedMigrations: ReadonlyMap<string, ApplicationLocalRuntimeMigration> = new Map();
          let additiveMigrations: ReadonlyMap<string, LocalAdditivePostgresMigration> = new Map();
          let retainedEventResources: readonly { readonly nodeId: string; readonly digest: string }[] = [];
          const declare = (workloads: ApplicationLocalRuntimeWorkloadContract, liveSourceUpdate = false,
            fenced: ReadonlySet<string> = new Set()) => Effect.gen(function* () {
            if (!isIssuedLocalRuntimeWorkloadContributions(workloads)) throw new Error('LOCAL_APPLICATION_COMPILER_AUTHORITY_INVALID');
            const providers = yield* applicationLocalPostgresCohortResourcesFromPlan(completeProviders, Boolean(reopen)).pipe(
              Effect.mapError(() => new ConfigError(new SourceError({ message: 'Native PostgreSQL artifact admission failed.' }))),
            );
            const dependencies = Object.fromEntries(Object.entries(providers).flatMap(([id, output]) =>
              [[`${id}.container`, output.container.id], [`${id}.data`, output.volume.name]]));
            // Everything that depends on a database container waits for its
            // privileged setup, whose output is that same container id.
            for (const [id, output] of Object.entries(providers)) {
              const setup = yield* LocalPostgresPrivilegedSetup(`${id}.privileged-setup`,
                privilegedSetups.declare(id, output.container.id, environment.postgresRoles(id), environment.runtimeSecretRequestKeys(workloads, id), environment.workloadRoles(workloads, id)));
              dependencies[`${id}.container`] = setup.containerId;
            }
            const transports: Record<string, Effect.Success<ReturnType<typeof applicationLocalJetStreamResourcesFromPlan>>> = {};
            for (const entry of managed) {
              const output = yield* applicationLocalJetStreamResourcesFromPlan(entry.contribution);
              dependencies[`${entry.implementation.id}.stream`] = output.stream.stream;
              transports[entry.implementation.id] = output;
            }
            const objectTransports: Record<string, Effect.Success<ReturnType<typeof applicationLocalObjectStorageResourcesFromPlan>>> = {};
            for (const entry of objects) {
              yield* Effect.promise(async () => {
                await assertCanExecute();
                let absent = false;
                try { await lstat(entry.props.artifactDirectory); }
                catch (cause) { if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') absent = true; else throw cause; }
                await assertCanExecute();
                if (absent) {
                  if (liveSourceUpdate || reopenedObject(entry) || objectRetained.has(entry.implementation.id)) throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION');
                  await assertLocalObjectStorageArtifactCreationIsFresh(entry.contribution, assertCanExecute, execution.dockerCommand);
                }
                const capability = absent ? await createApplicationLocalS3Artifacts(entry.props.artifactDirectory, assertCanExecute)
                  : await readApplicationLocalS3Artifacts(entry.props.artifactDirectory, assertCanExecute);
                const original = objectCredentials.get(entry.implementation.id);
                if (original && !applicationLocalS3CredentialsAreIdentical(original, capability)) throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_CREDENTIAL_IDENTITY_CHANGED');
                objectCredentials.set(entry.implementation.id, capability);
              });
              const output = yield* applicationLocalObjectStorageResourcesFromPlan(entry.contribution, reopenedObject(entry));
              dependencies[entry.props.readinessNodeId] = output.readiness.name;
              objectTransports[entry.implementation.id] = output;
            }
            const rivetTransports: Record<string, Effect.Success<ReturnType<typeof applicationLocalRivetEngineResourcesFromPlan>>> = {};
            for (const entry of rivets) {
              yield* Effect.promise(async () => {
                await assertCanExecute();
                let absent = false;
                try { await lstat(entry.props.artifactDirectory); }
                catch (cause) { if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') absent = true; else throw cause; }
                await assertCanExecute();
                if (absent) {
                  if (reopen || rivetRetained.has(entry.implementation.id)) throw new Error('LOCAL_RIVET_ENGINE_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION');
                  await assertLocalRivetEngineArtifactCreationIsFresh(entry.contribution, assertCanExecute, execution.dockerCommand);
                }
                const capability = absent ? await createApplicationLocalRivetEngineArtifacts(entry.props.artifactDirectory, entry.props.port, assertCanExecute)
                  : await readApplicationLocalRivetEngineArtifacts(entry.props.artifactDirectory, entry.props.port, assertCanExecute);
                const original = rivetCredentials.get(entry.implementation.id);
                if (original && !applicationLocalRivetEngineCredentialsAreIdentical(original, capability)) throw new Error('LOCAL_RIVET_ENGINE_RETAINED_CREDENTIAL_IDENTITY_CHANGED');
                rivetCredentials.set(entry.implementation.id, capability);
              });
              const output = yield* applicationLocalRivetEngineResourcesFromPlan(entry.contribution);
              dependencies[entry.props.readinessNodeId] = output.readiness.name;
              rivetTransports[entry.implementation.id] = output;
            }
            const workflowTransports: Record<string, Effect.Success<ReturnType<typeof applicationLocalHatchetResourcesFromPlan>>> = {};
            for (const entry of workflows) {
              yield* Effect.promise(async () => {
                await assertCanExecute(); let absent = false;
                try { await lstat(entry.allocation.artifactDirectory); } catch (cause) {
                  if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') absent = true; else throw cause;
                }
                await assertCanExecute();
                if (absent) {
                  if (liveSourceUpdate || reopen || workflowCredentials.has(entry.implementation.id)) throw new Error('LOCAL_HATCHET_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION');
                  await createApplicationLocalHatchetArtifacts(entry.props.artifacts, assertCanExecute);
                } else if (workflowCredentials.has(entry.implementation.id)) {
                  await readApplicationLocalHatchetArtifacts(entry.props.artifacts, assertCanExecute, workflowCredentials.get(entry.implementation.id));
                } else throw new Error('LOCAL_HATCHET_RETAINED_ARTIFACTS_INVALID_NO_ADOPTION');
              });
              const output = yield* applicationLocalHatchetResourcesFromPlan(entry.contribution, entry.implementation, entry.allocation, entry.images, Boolean(reopen));
              dependencies[entry.props.readinessNodeId] = output.readiness.ready;
              workflowTransports[entry.implementation.id] = output;
            }
            for (const entry of identities) {
              yield* Effect.promise(async () => {
                await assertCanExecute(); let absent = false;
                try { await lstat(entry.props.allocation.artifactDirectory); } catch (cause) {
                  if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') absent = true; else throw cause;
                }
                await assertCanExecute();
                if (absent && (liveSourceUpdate || reopen || identitySecrets.has(entry.implementation.id))) throw new Error('LOCAL_ORY_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION');
                const secrets = absent ? await createApplicationLocalOryArtifacts(entry.props.allocation.artifactDirectory, assertCanExecute)
                  : await readApplicationLocalOryArtifacts(entry.props.allocation.artifactDirectory, assertCanExecute);
                const previous = identitySecrets.get(entry.implementation.id);
                if (previous && canonicalJsonV1String(previous) !== canonicalJsonV1String(secrets)) throw new Error('LOCAL_ORY_RETAINED_CREDENTIAL_IDENTITY_CHANGED');
                identitySecrets.set(entry.implementation.id, secrets);
                const configuration = localOryConfigurationFor(entry.implementation.id, entry.props, workloads);
                if (liveSourceUpdate) await assertApplicationLocalOryConfigurationCurrent(configuration, secrets, assertCanExecute);
                else await writeApplicationLocalOryConfiguration(configuration, secrets, assertCanExecute);
              });
              const output = yield* applicationLocalOryResourcesFromPlan(entry.props);
              dependencies[entry.props.readinessNodeId] = output.readiness.ready;
            }
            for (const requestedMigration of workloads.migrations) {
              const migration = continuedMigrations.get(requestedMigration.nodeId) ?? requestedMigration;
              const configurationDigest = digestApplicationDeploymentValue(migration);
              const additive = liveSourceUpdate ? additiveMigrations.get(migration.nodeId) : undefined;
              migrationsByDigest.set(configurationDigest, { migration, ...(additive ? { additive } : {}) });
              const dependencyValues = migration.dependencyNodeIds.map(id => {
                const value = dependencies[id];
                if (value === undefined) throw new Error('LOCAL_RUNTIME_MIGRATION_PROVIDER_UNRESOLVED');
                return value;
              });
              const receipt = yield* LocalPostgresMigration(migration.nodeId, { configurationDigest, dependencyValues });
              dependencies[migration.nodeId] = receipt.receiptId;
            }
            // Workloads wait for their database's grants, which follow its migrations.
            for (const id of Object.keys(providers)) {
              const migrations = workloads.migrations.filter(migration => migration.implementationId === id).map(migration => {
                const receipt = dependencies[migration.nodeId];
                if (receipt === undefined) throw new Error('LOCAL_RUNTIME_MIGRATION_PROVIDER_UNRESOLVED');
                return receipt;
              });
              const containerId = dependencies[`${id}.container`];
              if (containerId === undefined) throw new Error('LOCAL_POSTGRES_COHORT_OUTPUT_MISSING');
              const grants = yield* LocalPostgresWorkloadGrants(`${id}.workload-grants`, workloadGrants.declare(id, containerId,
                environment.postgresRoles(id).ownerRole, environment.workloadRoles(workloads, id), environment.deferredWorkloadRoles(workloads, id), migrations));
              dependencies[`${id}.container`] = grants.containerId;
            }
            // The migration revision changes what grants must be proved. It
            // is a readiness edge for a running process, whose launch config
            // remains stable if neither the executable nor its bindings changed.
            for (const migration of workloads.migrations) {
              const receipt = dependencies[migration.nodeId];
              if (!receipt) throw new Error('LOCAL_RUNTIME_MIGRATION_PROVIDER_UNRESOLVED');
              dependencies[migration.nodeId] = Output.map(receipt, () => migration.nodeId);
            }
            const consumers: Record<string, Effect.Success<ReturnType<typeof ApplicationJetStreamConsumer>>> = {};
            for (const consumer of workloads.consumers ?? []) {
              const stream = dependencies[consumer.streamNodeId];
              if (stream === undefined) throw new Error('LOCAL_RUNTIME_EVENT_CONSUMER_STREAM_UNRESOLVED');
              const consumerResource = ApplicationJetStreamConsumer(consumer.nodeId, {
                servers: consumer.servers, stream, name: consumer.name, filterSubjects: consumer.filterSubjects,
                ackWaitMs: consumer.ackWaitMs, maxDeliver: consumer.maxDeliver,
                maxAckPending: consumer.maxAckPending, ownershipId: consumer.ownershipId });
              const retainedConsumer = retainedStreams.has(consumer.streamNodeId);
              const output = yield* (retainedConsumer ? consumerResource.pipe(retain()) : consumerResource);
              if (retainedConsumer) consumers[consumer.nodeId] = output;
              dependencies[consumer.nodeId] = output.name;
            }
            const processes = yield* applicationProcessesFromCompiledRuntime(workloads, dependencies, reconciliationGeneration, fenced);
            return { processes, transports, objectTransports, rivetTransports, workflowTransports, consumers };
          });
          // Readiness reads a mounted backing under its own observation deadline.
          const backingReadinessObservation = Object.freeze({ deadlineMs: fixedBackingReadinessObservationDeadlineMs });
          const checkManaged = async (allowStopped: boolean, passive = false) => {
            for (const entry of managed) {
              observeCheck('jetstream-readiness', entry.implementation.id);
              const retained = managedRetained.get(entry.implementation.id);
              const claim = nativeClaims.find(value => value.implementationId === entry.implementation.id);
              if (!retained || !claim) throw new Error('LOCAL_JETSTREAM_RETAINED_IDENTITY_UNAVAILABLE');
              await observeProviderProbe('event-log', entry.implementation.id, () => assertLocalJetStreamReady({ contribution: entry.contribution, ...retained,
                volumeClaimToken: claim.volume.token, containerClaimToken: claim.container.token,
                assertCurrent, allowStopped, ...(entry.props.fixedCapacityBacking ? { assertBackingMounted: async () => { await backing.assertMounted(entry.implementation.id, backingReadinessObservation); } } : {}),
                ...(execution.dockerCommand ? { command: execution.dockerCommand } : {}) }), passive);
            }
          };
          const checkObjects = async (allowStopped: boolean, passive = false) => {
            for (const entry of objects) {
              observeCheck('object-storage-readiness', entry.implementation.id);
              const retained = objectRetained.get(entry.implementation.id), claim = nativeClaims.find(value => value.implementationId === entry.implementation.id);
              if (!retained || !claim) throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_UNAVAILABLE');
              await observeProviderProbe('object-storage', entry.implementation.id, () => assertLocalObjectStorageReady({ contribution: entry.contribution, ...retained,
                volumeClaimToken: claim.volume.token, containerClaimToken: claim.container.token, assertCurrent, allowStopped,
                reopen: reopenedObject(entry),
                ...(entry.props.fixedCapacityBacking ? { assertBackingMounted: async () => { await backing.assertMounted(entry.implementation.id, backingReadinessObservation); } } : {}),
                ...(execution.dockerCommand ? { command: execution.dockerCommand } : {}) }), passive);
            }
          };
          const checkRivets = async (allowStopped: boolean, passive = false) => {
            for (const entry of rivets) {
              observeCheck('actor-runtime-readiness', entry.implementation.id);
              const retained = rivetRetained.get(entry.implementation.id), claim = nativeClaims.find(value => value.implementationId === entry.implementation.id);
              if (!retained || !claim) throw new Error('LOCAL_RIVET_ENGINE_RETAINED_IDENTITY_UNAVAILABLE');
              await observeProviderProbe('actor-runtime', entry.implementation.id, () => assertLocalRivetEngineOwnedReady({ contribution: entry.contribution,
                ...retained, volumeClaimToken: claim.volume.token, containerClaimToken: claim.container.token, assertCurrent, allowStopped,
                ...(execution.dockerCommand ? { command: execution.dockerCommand } : {}) }), passive);
            }
          };
          const checkWorkflows = async (allowStopped: boolean, passive = false) => {
            for (const entry of workflows) {
              observeCheck('workflow-engine-readiness', entry.implementation.id);
              const retained = workflowRetained.get(entry.implementation.id);
              const credential = workflowCredentials.get(entry.implementation.id);
              const claim = workflowClaims.find(value => value.implementationId === entry.implementation.id);
              const databaseClaim = claim?.containers.find(value => value.name === entry.allocation.databaseContainerName);
              const engineClaim = claim?.containers.find(value => value.name === entry.allocation.liteContainerName);
              if (!retained || !credential || !claim || !databaseClaim || !engineClaim) {
                throw new Error('LOCAL_HATCHET_RETAINED_IDENTITY_UNAVAILABLE');
              }
              await observeProviderProbe('workflow-engine', entry.implementation.id, () => assertLocalHatchetPhysicalReady({ contribution: entry.contribution, implementation: entry.implementation,
                allocation: entry.allocation, images: entry.images, retained, credential,
                networkClaimToken: claim.network.token, volumeClaimToken: claim.volume.token,
                databaseContainerClaimToken: databaseClaim.token, containerClaimToken: engineClaim.token,
                assertCurrent, ...(lease.authorityLost ? { authorityLost: lease.authorityLost } : {}), allowStopped, reopen: Boolean(reopen),
                observeDatabaseFailure: providerDatabase => { if (observedRecovery) observedRecovery = { ...observedRecovery, providerDatabase }; }, ...(execution.dockerCommand ? { command: execution.dockerCommand } : {}) }), passive);
            }
          };
          const checkNative = async (wait: boolean, passive = false) => {
            observeCheck('claim-currentness');
            await assertCurrent();
            observeCheck('postgres-physical-identity');
            const physical = await observeApplicationLocalPostgresDockerReconciliationAuthorities(execution.resources, retained, execution.dockerCommand);
            if (physical.some(observation => observation.stopped)) throw new Error('LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED');
            for (const resource of execution.resources) {
              observeCheck('postgres-restricted-ready', resource.implementationId);
              const directory = artifactById.get(resource.implementationId);
              if (!directory) throw new Error('LOCAL_POSTGRES_ARTIFACT_AUTHORITY_INVALID');
              const input: Parameters<typeof observeApplicationLocalPostgresRestrictedRuntime>[0] = {
                artifactDirectory: directory, hostname: '127.0.0.1', port: resource.port };
              observeCheck('claim-currentness', resource.implementationId);
              await assertCurrent();
              observeCheck('postgres-restricted-ready', resource.implementationId);
              const binding = wait ? await awaitRestrictedRuntime(input, assertCanExecute, executionSignal)
                : await observeProviderProbe('postgres', resource.implementationId,
                  () => observeApplicationLocalPostgresRestrictedRuntime(input, executionSignal), passive);
              runtime.set(resource.implementationId, binding);
              observeCheck('claim-currentness', resource.implementationId);
              await assertCurrent();
            }
          };
          let observedRecovery: { phase: NonNullable<ReturnType<ApplicationLocalAlchemyApplicationRuntime['recoveryObservation']>>['phase']; began: number; nodeId?: string; check: ApplicationRecoveryCheck; processReadiness?: ApplicationProcessReadinessObservation; processReadinessBody?: Readonly<Record<string, StartupReadinessValue>>; providerDatabase?: LocalHatchetRunningDatabaseFailureObservation; providerReadiness?: LocalRunningProviderReadinessObservation } | undefined;
          const observeRecovery = (phase: NonNullable<ReturnType<ApplicationLocalAlchemyApplicationRuntime['recoveryObservation']>>['phase'], nodeId?: string) => {
            const check: ApplicationRecoveryCheck = phase === 'authority-directory' ? 'workflow-authority-directory' : phase === 'recovery-apply' ? 'stack-recovery-apply'
              : phase === 'restricted-sql' ? 'postgres-restricted-ready' : phase === 'framework-schema' ? 'framework-schema'
              : phase === 'application-apply' ? 'stack-application-apply' : phase === 'http-readiness' ? 'process-readiness' : 'provider-readiness';
            observedRecovery = { phase, check, began: performance.now(), ...(nodeId ? { nodeId: nodeId.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?') } : {}) };
          };
          const observeCheck = (check: ApplicationRecoveryCheck, nodeId?: string) => {
            if (observedRecovery) observedRecovery = { phase: observedRecovery.phase, check, began: performance.now(),
              ...(nodeId ? { nodeId: nodeId.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?') } : {}) };
          };
          const passiveProbes: Readonly<Record<LocalProviderReadinessFamily, {
            code: string; physicalCode: string; check: LocalProviderProbeObservation['check']; deadlineMs: number;
          }>> = {
            'object-storage': { code: 'LOCAL_OBJECT_STORAGE_BUCKET_UNREADY', physicalCode: 'LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED', check: 'bucket-head', deadlineMs: 5000 },
            'event-log': { code: 'LOCAL_JETSTREAM_STREAM_UNREADY', physicalCode: 'LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED', check: 'stream-read', deadlineMs: 5000 },
            'actor-runtime': { code: 'LOCAL_RIVET_ENGINE_UNREADY', physicalCode: 'LOCAL_RIVET_ENGINE_PHYSICAL_OBSERVATION_FAILED', check: 'authenticated-engine', deadlineMs: 5000 },
            'workflow-engine': { code: 'LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY', physicalCode: 'LOCAL_HATCHET_PHYSICAL_OBSERVATION_FAILED', check: 'authenticated-engine', deadlineMs: 15000 },
            postgres: { code: 'LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID', physicalCode: 'LOCAL_POSTGRES_DOCKER_INVENTORY_UNAVAILABLE', check: 'restricted-role', deadlineMs: 7000 },
          };
          const observeProviderProbe = async <T>(family: LocalProviderReadinessFamily, member: string,
            action: () => Promise<T>, passive: boolean): Promise<T> => {
            const spec = passiveProbes[family], began = performance.now();
            try {
              const result = await action();
              if (passive && performance.now() - began >= spec.deadlineMs) {
                const cause = new Error(spec.code);
                registerLocalProviderProbeObservation(cause, { check: spec.check, outcome: 'late-success',
                  elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - began))), deadlineMs: spec.deadlineMs });
                throw cause;
              }
              return result;
            } catch (cause) {
              if (!(cause instanceof Error) || (cause.message !== spec.code && cause.message !== spec.physicalCode)) throw cause;
              const phase = Object.getOwnPropertyDescriptor(cause, 'phase')?.value;
              if (family === 'postgres' && (phase === 'role-policy' || phase === 'row-count')) throw cause;
              const rawState = Object.getOwnPropertyDescriptor(cause, 'sqlState')?.value;
              const sqlState = typeof rawState === 'string' && /^(?:08|28|53|57)[0-9A-Z]{3}$/u.test(rawState) ? rawState : undefined;
              const probe: LocalProviderProbeObservation = localProviderProbeObservation(cause) ?? { check: spec.check,
                outcome: sqlState === '57014' ? 'timed-out' : sqlState?.startsWith('08') ? 'connection-unavailable' : 'probe-unavailable',
                elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - began))), deadlineMs: spec.deadlineMs,
                ...(sqlState ? { sqlState } : {}) };
              if (observedRecovery) observedRecovery = { ...observedRecovery, providerReadiness: Object.freeze({ ...probe, family,
                physicalState: cause.message === spec.code ? 'running' : 'unobserved',
                memberDigest: digestApplicationDeploymentValue({ family, member }).slice(7) }) };
              throw cause;
            }
          };
          // One process's readiness confirmation under the host policy's deadline
          // (bounded retry), recording the last probe and failed answer for the
          // recovery diagnostic of the node being checked.
          const confirmProcessReady = (props: ApplicationLocalRuntimeWorkloadContract['processes'][number]['props'], values: Readonly<Record<string, string>>) =>
            applicationProcessRecoveryReadiness(props, values, { timeoutMs: startupHostPolicy.recoveryReadinessTimeoutMs, current: assertCurrent,
              authorityLost: executionSignal,
              onObservation: value => { if (observedRecovery) observedRecovery = { ...observedRecovery, processReadiness: value }; },
              onReadinessBody: value => { if (observedRecovery) observedRecovery = { ...observedRecovery, processReadinessBody: value }; } });
          const recoveryBoundary = async <T>(action: () => Promise<T>): Promise<T> => {
            try { return await action(); }
            catch (cause) {
              try { if (observedRecovery) registerApplicationRecoveryFailureDiagnostic(cause, { phase: observedRecovery.phase, check: observedRecovery.check,
                elapsedMs: Math.max(0, Math.floor(performance.now() - observedRecovery.began)), ...(observedRecovery.nodeId ? { resourceId: observedRecovery.nodeId } : {}),
                ...(observedRecovery.processReadiness ? { processReadiness: observedRecovery.processReadiness } : {}),
                ...(observedRecovery.processReadinessBody ? { readiness: observedRecovery.processReadinessBody } : {}),
                ...(observedRecovery.providerDatabase ? { providerDatabase: observedRecovery.providerDatabase } : {}),
                ...(observedRecovery.providerReadiness ? { providerReadiness: observedRecovery.providerReadiness } : {}) }); }
              catch { /* Reporting cannot replace the exact recovery failure. */ }
              throw cause;
            }
          };
          // Record the delivery outcome for each worker with a member offer.
          const observeMemberUpdate = (outcome: string) => console.info('[LOCAL_DEV_MEMBER_UPDATE]', outcome);
          // Report each scoped database replacement before its effects.
          const observeScopedReplacement = (plan: ReturnType<typeof localScopedDatabaseReplacements>[number]) => console.info(
            '[LOCAL_DEV_SCOPED_DATABASE_REPLACEMENT]', `binding=${plan.implementationId} reason=${plan.reason} transfer=${plan.transfer}`
              + ` migrations=${plan.migrationNodeIds.join(',')} consumers=${plan.consumerNodeIds.join(',')}`);
          const applyRootStack = (declared: ApplicationLocalRuntimeWorkloadContract, liveSourceUpdate: boolean, options?: Parameters<typeof stack.apply>[1]) =>
            stack.apply(declare(declared, liveSourceUpdate), options);
          let lastApplyOutputs: Awaited<ReturnType<typeof applyRootStack>> | undefined;
          // The retained identities a completed apply proved for each provider: the same containers, streams and
          // consumers for the life of this execution.
          const recordProviderOutputs = (outputs: Awaited<ReturnType<typeof applyRootStack>>) => {
            const eventEvidence = Object.entries(outputs.consumers).map(([nodeId, consumer]) =>
              ({ nodeId, digest: jetStreamConsumerCustodyDigest(consumer) }));
            for (const entry of managed) {
              const output = outputs.transports[entry.implementation.id];
              const previous = managedRetained.get(entry.implementation.id);
              if (!output || (previous && previous.containerId !== output.container.id)) throw new Error('LOCAL_JETSTREAM_RETAINED_IDENTITY_CHANGED');
              managedRetained.set(entry.implementation.id, { containerId: output.container.id, stream: output.stream });
              if (retainedStreams.has(entry.props.streamNodeId)) eventEvidence.push({
                nodeId: entry.props.streamNodeId, digest: digestApplicationDeploymentValue(output.stream),
              });
            }
            retainedEventResources = eventEvidence.sort((left, right) => left.nodeId < right.nodeId ? -1 : Number(left.nodeId > right.nodeId));
            for (const entry of objects) {
              const output = outputs.objectTransports[entry.implementation.id], previous = objectRetained.get(entry.implementation.id);
              if (!output || (previous && previous.containerId !== output.container.id)) throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_CHANGED');
              objectRetained.set(entry.implementation.id, { containerId: output.container.id });
            }
            for (const entry of rivets) {
              const output = outputs.rivetTransports[entry.implementation.id], previous = rivetRetained.get(entry.implementation.id);
              if (!output || (previous && previous.containerId !== output.container.id)) throw new Error('LOCAL_RIVET_ENGINE_RETAINED_IDENTITY_CHANGED');
              rivetRetained.set(entry.implementation.id, { containerId: output.container.id });
            }
            for (const entry of workflows) {
              const output = outputs.workflowTransports[entry.implementation.id];
              const previous = workflowRetained.get(entry.implementation.id);
              const resource = execution.resources.find(value => value.context === entry.allocation.context);
              const daemonId = retained.find(value => value.implementationId === resource?.implementationId)?.daemonId;
              if (!output || !daemonId || (previous && (previous.daemonId !== daemonId
                || previous.networkId !== output.network.id || previous.databaseContainerId !== output.database.id
                || previous.containerId !== output.engine.id))) throw new Error('LOCAL_HATCHET_RETAINED_IDENTITY_CHANGED');
              workflowRetained.set(entry.implementation.id, Object.freeze({ daemonId, networkId: output.network.id,
                databaseContainerId: output.database.id, containerId: output.engine.id }));
            }
          };
          const reconcile = async (workloads: ApplicationLocalRuntimeWorkloadContract, recovering: boolean, beginUpdate?: () => Promise<void>) => {
            if (recovering) { observeRecovery('providers'); observeCheck('runtime-authority'); }
            if (!active || teardown) throw new Error('LOCAL_APPLICATION_RUNTIME_RETIRED');
            const priorGenerationComplete = appliedGenerationComplete;
            const previousWorkloads = currentWorkloads;
            if (!isIssuedLocalRuntimeWorkloadContributions(workloads) || workloads.requirementsDigest !== requirementsDigest) {
              throw new Error('LOCAL_APPLICATION_COMPILER_AUTHORITY_INVALID');
            }
            if (beginUpdate && identities.some(entry =>
              canonicalJsonV1String(localOryConfigurationFor(entry.implementation.id, entry.props, currentWorkloads))
                !== canonicalJsonV1String(localOryConfigurationFor(entry.implementation.id, entry.props, workloads)))) {
              throw new Error('LOCAL_ORY_CONFIGURATION_UPDATE_REQUIRES_ADMISSION');
            }
            const changes = priorGenerationComplete && workloads !== currentWorkloads && isIssuedLocalRuntimeWorkloadContributions(currentWorkloads)
              ? diffApplicationRevisions(localApplicationRevision(currentWorkloads), localApplicationRevision(workloads)) : undefined;
            if (recovering) observeCheck('claim-currentness');
            await assertCanExecute();
            // Verify unchanged sources or qualify an additive journal suffix
            // in this same open provider and lease before applying the root.
            if (recovering) { observeRecovery('recovery-apply'); observeCheck('migration-continuation'); }
            const preparedAdditive = new Map<string, LocalAdditivePostgresMigration>();
            // A recovery that re-applies exactly the last completed generation continues its migrations even when an
            // earlier recovery of it stopped after apply (for example a provider still starting after an engine restart).
            const continuesCompleted = priorGenerationComplete || (recovering && completedGenerationDigest !== undefined
              && digestApplicationDeploymentValue(workloads) === completedGenerationDigest);
            const migrations = await migrationContinuation.prepare(workloads.migrations, continuesCompleted,
              beginUpdate && !recovering ? preparedAdditive : undefined).catch((cause: unknown) => {
              // Name the scoped replacement before any effect: the binding, its
              // migrations and the connected processes. Other nodes keep serving.
              const plan = localScopedDatabaseReplacementPlan(cause, workloads);
              throw plan && cause instanceof Error ? Object.assign(new Error(`${cause.message} scope=${plan.implementationId}`
                + ` transfer=${plan.transfer} migrations=${plan.migrationNodeIds.length} consumers=${plan.consumerNodeIds.length}`, { cause }),
              { code: Reflect.get(cause, 'code'), replacementOnly: true, reason: plan.reason, replacementPlan: plan }) : cause;
            });
            // A suffix not proven additive replaces only its binding's scope: its
            // running consumers stop before the suffix and relaunch after it.
            const scoped = localScopedDatabaseReplacements(preparedAdditive, launchedWorkloads, workloads);
            const fenced = new Set(scoped.flatMap(plan => plan.consumerNodeIds)
              .filter(id => launchedWorkloads.processes.some(process => process.nodeId === id)));
            for (const plan of scoped) observeScopedReplacement(plan);
            const canContinue = !recovering && changes !== undefined;
            const changedWorkers = new Set(changes?.filter(change => change.action === 'update').map(change => change.id));
            const retainedMembers = new Map(workloads.processes.flatMap(process => {
              const state = canContinue && !fenced.has(process.nodeId) && servedInPlace.get(process.nodeId);
              return state && state.served === process.props.configurationDigest ? [[process.nodeId, state] as const] : [];
            }));
            const offers = canContinue && memberUpdateResource ? localRuntimeMemberUpdates(workloads) : [];
            const workers = currentProcessOutputs.flatMap(current => {
              if (!changedWorkers.has(current.nodeId) || fenced.has(current.nodeId)) return [];
              const updates = offers.filter(offer => offer.nodeId === current.nodeId);
              const launched = launchedWorkloads.processes.find(process => process.nodeId === current.nodeId);
              const candidate = workloads.processes.find(process => process.nodeId === current.nodeId);
              if (!updates.length || updates.some(offer => !offer.callback) || !launched || !candidate
                || launched.props.configurationDigest !== current.configurationDigest || launched.props.healthUrl !== candidate.props.healthUrl) return [];
              return [{ current, candidate, memberIds: updates.map(update => update.memberId) }];
            });
            // Unchanged processes whose candidate differs only by the generation
            // location of byte-identical artifacts keep their running launch.
            const changedIds = new Set(changes?.map(change => change.id));
            const relocated = canContinue
              ? localRuntimeRelocatedLaunchIds(launchedWorkloads, workloads).filter(id => !changedIds.has(id) && !fenced.has(id)) : [];
            const launchesFor = (members: ReadonlySet<string>) =>
              keepLocalRuntimeLaunches(launchedWorkloads, workloads, new Set([...members, ...relocated]));
            let launch = launchesFor(new Set([...retainedMembers.keys(), ...workers.map(worker => worker.current.nodeId)]));
            const deferProviderChecks = canDeferLocalProviderChecksForMemberUpdate({
              recovering: recovering || Boolean(recoveryExecution),
              liveSourceUpdate: beginUpdate !== undefined,
              priorGenerationComplete,
              hasMemberUpdateResource: memberUpdateResource !== undefined,
              fencedCount: fenced.size,
              additiveMigrationCount: preparedAdditive.size,
              changes,
              eligibleWorkerIds: new Set(workers.map(worker => worker.current.nodeId)),
              launchedWorkloads,
              candidateWorkloads: workloads,
              prospectiveLaunch: launch,
              initializedDatabaseIds: initialized,
              continuedMigrations: migrations,
              previousContinuedMigrations: continuedMigrations,
            });
            const verifyBackingProviders = async () => {
              if (recovering) { observeRecovery('providers'); observeCheck('postgres-physical-identity'); }
              await observeApplicationLocalPostgresDockerReconciliationAuthorities(execution.resources, retained, execution.dockerCommand);
              if (managedRetained.size) await checkManaged(recovering);
              if (objectRetained.size) await checkObjects(recovering);
              if (rivetRetained.size) await checkRivets(recovering);
              if (workflowRetained.size) await checkWorkflows(recovering);
            };
            if (!deferProviderChecks) await verifyBackingProviders();
            if (canonicalJsonV1String(workloads.localResourceAuthority ?? null) !== canonicalJsonV1String(application.workloads.localResourceAuthority ?? null)) throw new Error('LOCAL_WORKFLOW_GATEWAY_AUTHORITY_BINDING_CHANGED');
            if (recovering) observeRecovery('authority-directory');
            if (authorityDirectory) await assertLocalWorkflowAuthorityDirectory(authorityDirectory, assertCurrent);
            let observedApply: number | undefined;
            const enterApply = async () => {
              if (observedApply !== undefined) return;
              await beginUpdate?.();
              observedApply = ++applyObservationGeneration;
              appliedGenerationComplete = false;
              startupWaitSnapshot = undefined;
              startupWorkloadCount = workloads.processes.length;
              currentWorkloads = workloads;
            };
            if (!beginUpdate) await enterApply();
            const previousMigrations = continuedMigrations;
            const previousAdditive = additiveMigrations;
            const previousEnvironment = environment.current();
            const previousLaunchWorkloads = processLaunchWorkloads;
            const previousLaunched = launchedWorkloads;
            committedTransfers.clear();
            try {
              if (fenced.size) {
                // The fence applies the running revision without the consumers,
                // before the candidate's migrations or environment are selected.
                await enterApply();
                await assertCanExecute();
                await stack.apply(declare(launchedWorkloads, true, fenced), { force: false,
                  async beforeEffects() {}, isJoinedRefusal: () => true });
                for (const plan of scoped) fencedBindings.add(plan.implementationId);
              }
              continuedMigrations = migrations;
              additiveMigrations = preparedAdditive;
              environment.select(workloads);
              processLaunchWorkloads = workloads;
              // Recovery re-applies the already admitted complete root, allowing
              // Alchemy to restart an owned stopped container. No new identity,
              // source generation or credential is adopted by this path.
              if (recovering) {
                // Recreate dependent SDK/process sessions after an owned outage,
                // while preserving the admitted graph, state and credentials.
                reconciliationGeneration += 1;
                observeRecovery('recovery-apply');
                await stack.apply(declare(workloads));
              }
              if (!deferProviderChecks) {
                if (recovering || recoveryExecution) observeRecovery('restricted-sql');
                await checkNative(true);
              }
              for (const id of new Set(workloads.connections.map(connection => connection.implementationId))) {
                // Its canonical migration owns before/framework/after ordering.
                if (workloads.migrations.some(migration => migration.implementationId === id)) continue;
                if (initialized.has(id)) continue;
                const binding = runtime.get(id);
                if (!binding) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_DATABASE_UNREADY');
                if (recovering) observeRecovery('framework-schema', id);
                await enterApply();
                await prepareLocalApplicationFrameworkSchema(binding, assertCanExecute, executionSignal);
                initialized.add(id);
              }
              if (recovering) observeRecovery('application-apply');
              // Source updates keep the complete desired graph so its provider and
              // dependency lifetimes remain owned. Alchemy should leave no-ops out
              // of reconciliation. Recovery still explicitly re-observes the root.
              const eligible = canContinue && workers.length === 0 && fenced.size === 0 && changes.every(change => change.action !== 'remove'
                && workloads.processes.some(process => process.nodeId === change.id && process.props.listenerHandoff === 'loopback-http')
                && (change.action === 'add' || launchedWorkloads.processes.some(process => process.nodeId === change.id
                  && process.props.listenerHandoff === 'loopback-http'))) ? changes : [];
              const applyOptions = beginUpdate ? {
                force: false,
                async beforeEffects(plan: import('alchemy/Plan').Plan) {
                  await enterApply();
                  listenerHandoff = selectApplicationProcessRollout(plan, ApplicationProcess.Type,
                    new Set(eligible.filter(change => change.action === 'update').map(change => change.id)),
                    new Set(eligible.filter(change => change.action === 'add').map(change => change.id)));
                },
                // A scoped replacement that failed before its suffix committed
                // is restored below from the running revision.
                isJoinedRefusal: () => listenerHandoff !== undefined
                  || (fenced.size > 0 && !scoped.some(plan => committedTransfers.has(plan.implementationId))),
              } : undefined;
              const applyDeclared = async (declared: ApplicationLocalRuntimeWorkloadContract) => {
                processLaunchWorkloads = declared;
                const contained = restartContainment;
                return applyRootStack(declared, beginUpdate !== undefined, contained
                  ? { ...applyOptions, isContainedFailure: failure => contained(failure) !== undefined } : applyOptions);
              };
              let outputs: Awaited<ReturnType<typeof applyDeclared>> | undefined;
              const installed = new Set<string>();
              processLaunchWorkloads = launch;
              const runMemberUpdates = async (
                targetStack: { readonly apply: (program: never, options?: typeof applyOptions) => Promise<unknown> },
                declareLaunched: Effect.Effect<unknown, unknown, unknown>,
              ) => {
                if (!memberUpdateResource) return;
                for (const worker of workers) {
                  const result = await applyApplicationLocalMemberUpdate({
                    resource: memberUpdateResource, owner: processRestartOwner, current: worker.current, memberIds: worker.memberIds, candidate: workloads,
                    declareLaunched, assertCurrent: assertCanExecute,
                    // typecast: the target stack holds the selected member update provider and returns the admitted launch outputs alongside delivery results.
                    apply: program => targetStack.apply(program as never, applyOptions) as Promise<{ readonly outputs: Awaited<ReturnType<typeof applyDeclared>>; readonly delivered: unknown }>,
                  });
                  if ('outputs' in result) {
                    outputs = result.outputs;
                    installed.add(worker.current.nodeId);
                    retainedMembers.set(worker.current.nodeId, { launched: worker.current.configurationDigest, served: worker.candidate.props.configurationDigest });
                    observeMemberUpdate('in place');
                  } else observeMemberUpdate(`process replacement: worker did not install: ${result.declined}`);
                }
              };
              if (memberUpdateResource && workers.length > 0) {
                if (deferProviderChecks && memberUpdateLayer && lastApplyOutputs !== undefined) {
                  const priorOutputs = lastApplyOutputs;
                  await withConfiguredApplicationAlchemyStack({
                    name: lease.identity.key, stage: localApplicationMemberUpdateStage, force: false,
                    providers: memberUpdateLayer,
                    runtime: { state, configuration: ConfigProvider.fromUnknown({}) },
                    assertCurrent, assertExecutionCurrent: assertCanExecute,
                  }, scopedStack => runMemberUpdates(scopedStack, Effect.succeed(priorOutputs)));
                } else {
                  await runMemberUpdates(stack, declare(launch, beginUpdate !== undefined));
                }
              }
              if (!outputs || installed.size < workers.length) {
                if (deferProviderChecks) {
                  await verifyBackingProviders();
                  await checkNative(true);
                }
                launch = launchesFor(new Set(retainedMembers.keys()));
                if (reopen && !beginUpdate && !recovering && !priorGenerationComplete && launch.processes.length) {
                  // A reopen applies its stores stage first: providers, migrations, grants and retained consumers,
                  // no process. If the reopened program then fails before Ready, its stores are proved as they are.
                  const stores = await stack.apply(declare(launch, false, new Set(launch.processes.map(process => process.nodeId))));
                  recordProviderOutputs(stores);
                  storesGenerationDigest = digestApplicationDeploymentValue(workloads);
                }
                outputs = await applyDeclared(launch);
              }
              lastApplyOutputs = outputs;
              if (listenerHandoff) {
                await assertCanExecute();
                const published = listenerHandoff.cutover();
                listenerHandoff = undefined;
                const retired = await Promise.allSettled(published.map(listener => listener.retirePrevious()));
                const failures = retired.filter(result => result.status === 'rejected').map(result => result.reason);
                if (failures.length) throw new AggregateError(failures, 'LOCAL_APPLICATION_PROCESS_ROLLOUT_RETIREMENT_FAILED');
              }
              const memberOnly = installed.size > 0 && changes?.every(change => change.action === 'update' && installed.has(change.id))
                && launch.processes.length === launchedWorkloads.processes.length
                && launch.processes.every(process => launchedWorkloads.processes.some(previous => previous.nodeId === process.nodeId
                  && previous.props.configurationDigest === process.props.configurationDigest));
              launchedWorkloads = launch;
              servedInPlace = retainedMembers;
              recordProviderOutputs(outputs);
              if (recovering) observeRecovery('post-providers');
              // An in-place member update launched nothing and declared every
              // provider unchanged in the same apply; its readiness is the member
              // acknowledgement plus one health check of that worker.
              if (!memberOnly) {
                await checkWorkflows(false);
                await checkObjects(false);
                await checkRivets(false);
                await checkManaged(false);
              }
              if (recovering) observeCheck('claim-currentness');
              await assertCanExecute();
              processIds = Object.values(outputs.processes).map(value => value.pid);
              if (observedApply === undefined) throw new Error('LOCAL_APPLICATION_UPDATE_NOT_APPLIED');
              if (observedApply === applyObservationGeneration) appliedGenerationComplete = canonicalJsonV1String(Object.keys(outputs.processes).sort())
                === canonicalJsonV1String(workloads.processes.map(value => value.nodeId).sort());
              if (appliedGenerationComplete) initialProcessCustody?.finishInitialApply();
              if (appliedGenerationComplete) completedGenerationDigest = digestApplicationDeploymentValue(workloads);
              if (appliedGenerationComplete) notReadyRestarts.clear();
              currentProcessOutputs = Object.freeze(Object.entries(outputs.processes).map(([nodeId, output]) => Object.freeze({ nodeId, ...output })));
              // Normal producer invocation after this actual apply: original lease
              // and real state keys, no FQNs/UUIDs from a public request. Metadata
              // refusal leaves cleanup coverage unavailable, not application Ready.
              if (appliedGenerationComplete) await artifactKeeps.capture(observedApply);
              await assertCanExecute();
              return applicationLocalServedProcesses(currentProcessOutputs, servedInPlace);
            } catch (cause) {
              const refused = listenerHandoff;
              listenerHandoff = undefined;
              if (fenced.size && observedApply !== undefined && !refused) {
                // Before the suffix commits, the binding still holds the prior
                // ledger: relaunch the fenced consumers from the running revision.
                // After it commits, only forward recovery applies.
                if (scoped.some(plan => committedTransfers.has(plan.implementationId))) throw cause;
                try {
                  continuedMigrations = previousMigrations;
                  additiveMigrations = new Map([...previousAdditive, ...previousLaunched.migrations
                    .filter(migration => scoped.some(plan => plan.implementationId === migration.implementationId))
                    .map(migration => [migration.nodeId, migrationContinuation.restore(previousMigrations.get(migration.nodeId) ?? migration)] as const)]);
                  if (previousEnvironment) environment.select(previousEnvironment);
                  const restoreLaunch = keepLocalRuntimeLaunches(previousLaunched, previousWorkloads, new Set(previousLaunched.processes
                    .map(process => process.nodeId).filter(id => !fenced.has(id))));
                  processLaunchWorkloads = restoreLaunch;
                  const restored = await applyRootStack(restoreLaunch, true, { force: false });
                  lastApplyOutputs = restored;
                  for (const nodeId of fenced) {
                    const declaration = restoreLaunch.processes.find(process => process.nodeId === nodeId);
                    if (!declaration) throw new Error('LOCAL_APPLICATION_ROLLBACK_PROCESS_UNAVAILABLE');
                    const values = await environment.resolve(declaration.props);
                    if (!await applicationProcessRecoveryReadiness(declaration.props, values, { timeoutMs: startupHostPolicy.recoveryReadinessTimeoutMs,
                      current: assertCanExecute, authorityLost: executionSignal })) throw new Error('LOCAL_APPLICATION_ROLLBACK_PROCESS_UNAVAILABLE');
                  }
                  additiveMigrations = previousAdditive;
                  launchedWorkloads = restoreLaunch;
                  servedInPlace = new Map([...servedInPlace].filter(([nodeId]) => !fenced.has(nodeId)));
                  currentProcessOutputs = Object.freeze(Object.entries(restored.processes).map(([nodeId, output]) => Object.freeze({ nodeId, ...output })));
                  processIds = currentProcessOutputs.map(value => value.pid);
                  currentWorkloads = previousWorkloads;
                  appliedGenerationComplete = priorGenerationComplete;
                  await artifactKeeps.capture(observedApply);
                } catch (rollbackFailure) {
                  throw applicationReaggregateFailure([cause, rollbackFailure], [], 'Local scoped database replacement and rollback failed.');
                }
                const rejected = new Error('LOCAL_APPLICATION_UPDATE_ROLLED_BACK', { cause });
                rejectedLocalRollouts.set(rejected, applicationLocalServedProcesses(currentProcessOutputs, servedInPlace));
                throw rejected;
              }
              if (observedApply === undefined || refused) {
                continuedMigrations = previousMigrations;
                additiveMigrations = previousAdditive;
                if (previousEnvironment) environment.select(previousEnvironment);
                processLaunchWorkloads = previousLaunchWorkloads;
              }
              if (refused) {
                try {
                  await refused.discard();
                  const restored = await applyRootStack(launchedWorkloads, true, { force: false });
                  lastApplyOutputs = restored;
                  const receipts = Object.entries(restored.processes).map(([nodeId, output]) => ({ nodeId, ...output }));
                  if (canonicalJsonV1String(receipts) !== canonicalJsonV1String(currentProcessOutputs)) {
                    throw new Error('LOCAL_APPLICATION_ROLLBACK_PROCESS_CHANGED');
                  }
                  for (const nodeId of refused.ids) {
                    const declaration = previousWorkloads.processes.find(process => process.nodeId === nodeId);
                    if (!declaration) throw new Error('LOCAL_APPLICATION_ROLLBACK_PROCESS_UNAVAILABLE');
                    const values = await environment.resolve(declaration.props);
                    if (!await applicationProcessRecoveryReadiness(declaration.props, values, { timeoutMs: startupHostPolicy.recoveryReadinessTimeoutMs,
                      current: assertCanExecute, authorityLost: executionSignal })) throw new Error('LOCAL_APPLICATION_ROLLBACK_PROCESS_UNAVAILABLE');
                  }
                  currentWorkloads = previousWorkloads;
                  appliedGenerationComplete = priorGenerationComplete;
                  if (observedApply !== undefined) await artifactKeeps.capture(observedApply);
                } catch (rollbackFailure) {
                  throw applicationReaggregateFailure([cause, rollbackFailure], [], 'Local process apply and rollback failed.');
                }
                const rejected = new Error('LOCAL_APPLICATION_UPDATE_ROLLED_BACK', { cause });
                rejectedLocalRollouts.set(rejected, applicationLocalServedProcesses(currentProcessOutputs, servedInPlace));
                throw rejected;
              }
              throw cause;
            } finally {
              fencedBindings.clear();
            }
          };
          let rootRecordOwner: ReturnType<typeof bindSelectedLocalHatchetRootRecordOwner> | undefined;
          const handle: ApplicationLocalAlchemyApplicationRuntime = Object.freeze({ native,
            initialProcessObservation: () => initialProcessCustody?.observation(),
            artifactKeepSet: () => artifactKeeps.read(),
            recoveryObservation() {
              return observedRecovery ? Object.freeze({ phase: observedRecovery.phase,
                elapsedMs: Math.max(0, Math.floor(performance.now() - observedRecovery.began)),
                check: observedRecovery.check, parentRuntime: stack.observation(), ...(observedRecovery.nodeId ? { nodeId: observedRecovery.nodeId } : {}),
                ...(observedRecovery.processReadiness ? { processReadiness: observedRecovery.processReadiness } : {}),
                ...(observedRecovery.processReadinessBody ? { processReadinessBody: observedRecovery.processReadinessBody } : {}),
                ...(observedRecovery.providerDatabase ? { providerDatabase: observedRecovery.providerDatabase } : {}),
                ...(observedRecovery.providerReadiness ? { providerReadiness: observedRecovery.providerReadiness } : {}) }) : undefined;
            },
            async observeWorkflowRun(bindingId: string, workflowRunId: string) {
              const binding = selectedPlan.bindings.find(value => value.id === bindingId
                && selectionAuthority.selectedBindingIds.includes(value.id));
              const entry = workflows.find(value => value.implementation.id === binding?.implementation);
              const credential = entry && workflowCredentials.get(entry.implementation.id);
              if (!entry || !credential || !workflowRetained.has(entry.implementation.id)) throw new Error('LOCAL_HATCHET_WORKFLOW_OBSERVATION_BINDING_UNAVAILABLE');
              const current = async () => {
                if (!active || teardown) throw new Error('LOCAL_APPLICATION_RUNTIME_RETIRED');
                await assertCurrent();
                if (!active || teardown) throw new Error('LOCAL_APPLICATION_RUNTIME_RETIRED');
              };
              return observeLocalHatchetWorkflowRun(entry.props.artifacts, credential, workflowRunId, current);
            },
            apply: (workloads: ApplicationLocalRuntimeWorkloadContract, beginUpdate?: () => Promise<void>) => reconcile(workloads, false, beginUpdate),
            reconcile: (workloads: ApplicationLocalRuntimeWorkloadContract, execution?: ApplicationLocalRecoveryExecution) => recoveryBoundary(async () => {
              if (!execution) return reconcile(workloads, true);
              if (recoveryExecution) throw new Error('LOCAL_APPLICATION_RECOVERY_ATTEMPT_ALREADY_ACTIVE');
              const captured = Object.freeze({ signal: execution.signal, assertCurrent: execution.assertCurrent });
              recoveryExecution = captured;
              const cancel = () => cancelRecoveryExecution(captured.signal.reason);
              captured.signal.addEventListener('abort', cancel, { once: true });
              if (captured.signal.aborted) cancel();
              const finish = () => { captured.signal.removeEventListener('abort', cancel); if (recoveryExecution === captured) recoveryExecution = undefined; };
              const onJoined = execution.onJoined;
              if (onJoined) onJoined(finish);
              try { await assertCanExecute(); return await reconcile(workloads, true); }
              finally { if (!onJoined) finish(); }
            }),
            restartHost: (nodeId: string, execution: ApplicationLocalRecoveryExecution) => recoveryBoundary(async () => {
              const retryable = !appliedGenerationComplete && notReadyRestarts.size > 0 && completedGenerationDigest !== undefined
                && digestApplicationDeploymentValue(currentWorkloads) === completedGenerationDigest;
              if (!active || teardown || recoveryExecution || (!appliedGenerationComplete && !retryable)) throw new Error('LOCAL_APPLICATION_HOST_RESTART_UNAVAILABLE');
              const budget = execution.startupTimeoutMs;
              if (budget !== undefined && (!Number.isSafeInteger(budget) || budget < 1 || budget > 600_000)) throw new Error('LOCAL_APPLICATION_HOST_RESTART_UNAVAILABLE');
              await assertCanExecute(); await execution.assertCurrent();
              const output = currentProcessOutputs.find(value => value.nodeId === nodeId);
              const declaration = launchedWorkloads.processes.find(value => value.nodeId === nodeId);
              if (!output || !declaration || output.configurationDigest !== declaration.props.configurationDigest
                || output.healthUrl !== declaration.props.healthUrl) throw new Error('LOCAL_APPLICATION_HOST_RESTART_UNAVAILABLE');
              // An exited child already retired itself and released its handle;
              // there is nothing to stop, and the re-apply below starts only it.
              const selected = applicationProcessRestartReleased(processRestartOwner, output)
                ? undefined : selectApplicationProcessRestart(processRestartOwner, output);
              const captured = Object.freeze({ signal: execution.signal, assertCurrent: execution.assertCurrent });
              recoveryExecution = captured;
              const cancel = () => cancelRecoveryExecution(captured.signal.reason);
              captured.signal.addEventListener('abort', cancel, { once: true });
              if (captured.signal.aborted) cancel();
              const finish = () => { captured.signal.removeEventListener('abort', cancel); if (recoveryExecution === captured) recoveryExecution = undefined; };
              execution.onJoined?.(finish);
              try {
                await assertCanExecute();
                if (selected) await retireSelectedApplicationProcess(processRestartOwner, selected);
                await assertCanExecute();
                // Alchemy's identity-guarded invalidation forces only this host
                // through its existing diff; no global reconciliation-generation bump.
                // A host whose earlier restart did not become ready has no instance, so the same diff starts it again.
                // Only these hosts' own startup readiness failed: every other process keeps serving and the applied
                // generation is the last completed one, so the owner may degrade these members and retry them.
                const candidates = new Map([nodeId, ...notReadyRestarts].map(id => [applicationLocalProcessWorkloadId(id), id] as const));
                const generationDigest = completedGenerationDigest;
                const containedMembers = (failure: unknown): readonly string[] | undefined => {
                  const failures = applicationLocalStartupReadinessFailures(failure);
                  const failed = [...failures.workloads].map(workload => candidates.get(workload));
                  if (failures.other || failed.length === 0 || !failed.every(id => id !== undefined) || generationDigest === undefined
                    || digestApplicationDeploymentValue(currentWorkloads) !== generationDigest) return undefined;
                  return failed.filter((id): id is string => id !== undefined).sort();
                };
                let replaced: Awaited<ReturnType<typeof reconcile>>;
                recoveryStartupTimeoutMs = budget; restartContainment = containedMembers;
                try { replaced = await reconcile(currentWorkloads, false); }
                catch (cause) {
                  const members = active && !teardown && !captured.signal.aborted && !executionSignal.aborted ? containedMembers(cause) : undefined;
                  if (members) {
                    // A pending host that started this time is no longer pending; the restarted host's new instance is
                    // found again by the next apply's diff even when its output was not returned.
                    notReadyRestarts.clear();
                    for (const id of members) notReadyRestarts.add(id);
                    markApplicationLocalHostRestartNotReady(cause, members);
                  }
                  throw cause;
                } finally { recoveryStartupTimeoutMs = undefined; restartContainment = undefined; }
                const next = replaced.find(value => value.nodeId === nodeId);
                if (!next) throw new Error('LOCAL_APPLICATION_HOST_RESTART_UNAVAILABLE');
                if (selected) assertApplicationProcessRestartReplacement(processRestartOwner, selected, next);
                else if (next.pid === output.pid) throw new Error('LOCAL_APPLICATION_HOST_RESTART_UNAVAILABLE');
                await assertCanExecute();
                return replaced;
              } finally { if (!execution.onJoined) finish(); }
            }),
            checkProcessReady: (nodeId: string) => recoveryBoundary(async () => {
              await assertCanExecute();
              const declaration = currentWorkloads.processes.find(value => value.nodeId === nodeId);
              if (!declaration) throw new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
              observeRecovery('http-readiness', declaration.nodeId);
              observeCheck('process-environment', declaration.nodeId);
              const values = await environment.resolve(declaration.props);
              observeCheck('process-readiness', declaration.nodeId);
              if (!await confirmProcessReady(declaration.props, values)) throw new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
            }),
            checkReady: () => recoveryBoundary(async () => {
              await assertCanExecute();
              observeRecovery('restricted-sql');
              await checkNative(false, true);
              observeRecovery('providers');
              await Promise.all([
                checkManaged(false, true),
                checkObjects(false, true),
                checkRivets(false, true),
                checkWorkflows(false, true),
              ]);
              observeRecovery('authority-directory');
              if (authorityDirectory) await assertLocalWorkflowAuthorityDirectory(authorityDirectory, assertCurrent);
              const processDeclarations = currentWorkloads.processes;
              if (processDeclarations.length <= 1) {
                for (const declaration of processDeclarations) {
                  await assertCanExecute();
                  observeRecovery('http-readiness', declaration.nodeId);
                  observeCheck('process-environment', declaration.nodeId);
                  const values = await environment.resolve(declaration.props);
                  observeCheck('process-readiness', declaration.nodeId);
                  if (!await confirmProcessReady(declaration.props, values)) throw new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
                }
                return;
              }
              const workerCount = Math.min(16, processDeclarations.length);
              let cursor = 0;
              let firstFailure: { readonly cause: unknown; readonly nodeId: string } | undefined;
              const runWorker = async () => {
                while (firstFailure === undefined) {
                  const index = cursor++;
                  const declaration = processDeclarations[index];
                  if (!declaration) return;
                  try {
                    await assertCanExecute();
                    observeRecovery('http-readiness', declaration.nodeId);
                    observeCheck('process-environment', declaration.nodeId);
                    const values = await environment.resolve(declaration.props);
                    observeCheck('process-readiness', declaration.nodeId);
                    if (!await confirmProcessReady(declaration.props, values)) {
                      throw new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
                    }
                  } catch (cause) {
                    if (firstFailure === undefined) firstFailure = { cause, nodeId: declaration.nodeId };
                    return;
                  }
                }
              };
              await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
              if (firstFailure !== undefined) {
                observeRecovery('http-readiness', firstFailure.nodeId);
                throw firstFailure.cause;
              }
            }),
            teardown() {
              if (!teardown) teardown = (async () => {
                // Join only this handle's private diagnostic pool before any
                // physical custody observation/destruction or credential clear.
                await artifactKeeps.close();
                await rootRecordOwner?.close();
                let restartRetirementFailure: { readonly cause: unknown } | undefined;
                try { await closeApplicationProcessRestartOwner(processRestartOwner); }
                catch (cause) { restartRetirementFailure = { cause }; }
                await assertCurrent();
                await assertApplicationLocalPostgresReadyRecordReference(nativeReadyOrigin, lease);
                let complete: (() => Promise<ApplicationLocalCompletedTeardownProof>) | undefined;
                let preparationFailure: { readonly cause: unknown } | undefined;
                // Delete-policy data is not retained restart custody. Its existing
                // teardown behavior stays supported without an adoption receipt.
                // Delete-policy volumes are destroyed with the root; the stop
                // retains only retain-policy volumes and reopen recreates the rest.
                // Restart evidence: the current generation completed, or its stores did: a failed recovery of exactly the
                // last completed generation, or a reopen whose stores stage completed before its processes failed. The
                // migration evidence itself refuses anything incomplete.
                let evidenceGeneration = appliedGenerationComplete;
                const currentDigest = digestApplicationDeploymentValue(currentWorkloads);
                if (!evidenceGeneration && (currentDigest === completedGenerationDigest || currentDigest === storesGenerationDigest)) {
                  try { migrationContinuation.completedSelection(currentWorkloads.migrations); evidenceGeneration = true; }
                  catch { /* an incomplete migration frontier keeps no restart evidence */ }
                }
                if (backingAllocations.every(value => value.allocation.deletion === 'retain')
                  && [...claims, ...workflowClaims.map(value => value.network)].every(claim => execution.resources.some(resource => resource.context === claim.context))) {
                  try {
                    const detachedBackings = await backing.stoppedObservation();
                    const stoppedDirectory = authorityDirectory;
                    complete = await prepareApplicationLocalCompletedTeardown({ lease, native: nativeReadyOrigin,
                      containers: [...postgresContainerClaims, ...nativeClaims.map(value => value.container),
                        ...workflowClaims.flatMap(value => value.containers), ...identityClaims.map(value => value.container)],
                      networks: workflowClaims.map(value => value.network), volumes: claims.filter(claim => claim.deletion !== 'delete'), pids: processIds,
                      ...(evidenceGeneration ? { restartEvidence: {
                        migrations: migrationContinuation.completedSelection(currentWorkloads.migrations),
                        providerCredentials: captureLocalRetainedProviderCredentials(objectCredentials, workflowCredentials, volumeClaimToken),
                        ...(retainedEventResources.length ? { retainedEventResources } : {}),
                      } } : {}),
                      ...(evidenceGeneration && stoppedDirectory ? {
                        stoppedWorkflowAuthority: () => captureLocalWorkflowAuthorityStopEvidence(stoppedDirectory, assertCurrent),
                      } : {}),
                      detachedBackings,
                      daemonContexts: [...new Map(execution.resources.map(resource => {
                        const identity = nativeRetained.find(value => value.implementationId === resource.implementationId);
                        if (!identity) throw new Error('LOCAL_APPLICATION_STOP_DAEMON_ORIGIN_MISSING');
                        return [resource.context, { context: resource.context, daemonId: identity.daemonId }];
                      })).values()], ...(execution.dockerCommand ? { command: execution.dockerCommand } : {}) });
                  } catch (cause) { preparationFailure = { cause }; }
                }
                retiringFreshPrefix = true;
                try {
                  await stack.destroy();
                  if (restartRetirementFailure) throw restartRetirementFailure.cause;
                }
                catch (cause) {
                  if (preparationFailure && !Object.is(preparationFailure.cause, cause)) throw applicationReaggregateFailure(
                    [], [preparationFailure.cause, cause], 'Application custody observation and teardown failed.');
                  throw cause;
                }
                await assertCurrent();
                await assertApplicationLocalPostgresReadyRecordReference(nativeReadyOrigin, lease);
                if (preparationFailure) throw preparationFailure.cause;
                if (complete) completedTeardown = await complete();
                objectCredentials.clear();
                workflowCredentials.clear();
              })();
              return teardown;
            },
          });
          const bindRootRecordOwner = () => bindSelectedLocalHatchetRootRecordOwner(handle, {
            bindings: selectedPlan.bindings.flatMap(binding => {
              if (!selectionAuthority.selectedBindingIds.includes(binding.id)) return [];
              const entry = workflows.find(value => value.implementation.id === binding.implementation);
              const claim = entry && workflowClaims.find(value => value.implementationId === entry.implementation.id);
              const databaseClaim = claim?.containers.find(value => value.name === entry?.allocation.databaseContainerName);
              const engineClaim = claim?.containers.find(value => value.name === entry?.allocation.liteContainerName);
              if (!entry || !claim || !databaseClaim || !engineClaim) return [];
              return [{ bindingId: binding.id, selected: { contribution: entry.contribution, implementation: entry.implementation,
                allocation: entry.allocation, images: entry.images, networkClaimToken: claim.network.token, volumeClaimToken: claim.volume.token,
                databaseContainerClaimToken: databaseClaim.token, containerClaimToken: engineClaim.token, reopen: Boolean(reopen) } }];
            }),
            snapshot: implementationId => {
              const retained = workflowRetained.get(implementationId), credential = workflowCredentials.get(implementationId);
              return retained && credential ? { generation: applyObservationGeneration, complete: appliedGenerationComplete, retained, credential } : undefined;
            },
            isActive: () => active && !teardown, assertCurrent: assertCanExecute, signal: executionSignal,
            ...(execution.dockerCommand ? { command: execution.dockerCommand } : {}),
          });
          const operationFailures: unknown[] = [], retirementFailures: unknown[] = [];
          try { rootRecordOwner = bindRootRecordOwner(); await application.use(handle); } catch (cause) {
            operationFailures.push(cause);
          }
          finally {
            active = false;
            try { await handle.teardown(); }
            catch (cause) { retirementFailures.push(cause); }
          }
          if (operationFailures.length || retirementFailures.length) {
            const failure = applicationReaggregateFailure(
              operationFailures, retirementFailures, 'Local application execution and teardown failed.');
            // The application failed but its own teardown completed with the retained-stop proof: report that stop
            // with the failure, so the owning authority can record a reopenable stop instead of losing the stores.
            if (!retirementFailures.length && completedTeardown) {
              let stopped: ApplicationLocalPostgresAlchemyExecutionResult | undefined;
              try { stopped = nativeResult(retained, runtime, completedTeardown); } catch { /* the failure stands alone */ }
              if (stopped) throw withApplicationLocalStopAfterFailure(failure, stopped);
            }
            throw failure;
          }
        }
        return retained;
      }
      finally { stackRuntime = undefined; }
    });
  });
  return nativeResult(retained, runtime, completedTeardown);
}

async function awaitRestrictedRuntime(input: Parameters<typeof observeApplicationLocalPostgresRestrictedRuntime>[0],
  assertCurrent: () => Promise<void>, authorityLost?: AbortSignal): Promise<ApplicationLocalPostgresRuntimeBindingCapability> {
  const deadline = performance.now() + 30_000;
  for (;;) {
    authorityLost?.throwIfAborted();
    await assertCurrent();
    try {
      const binding = await observeApplicationLocalPostgresRestrictedRuntime(input, authorityLost);
      await assertCurrent();
      return binding;
    } catch (cause) {
      if (authorityLost?.aborted || !(cause instanceof Error) || cause.message !== 'LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID'
        || performance.now() >= deadline) throw cause;
    }
    await assertCurrent();
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

function nativeResult(retained: readonly ApplicationLocalPostgresRetainedIdentity[],
  runtime: ReadonlyMap<string, ApplicationLocalPostgresRuntimeBindingCapability>,
  completedTeardown?: ApplicationLocalCompletedTeardownProof): ApplicationLocalPostgresAlchemyExecutionResult {
  const runtimeEntries = [...runtime].sort(([left], [right]) => left.localeCompare(right));
  const retainedIds = retained.map(entry => entry.implementationId).sort();
  if (runtimeEntries.length !== retained.length
    || JSON.stringify(runtimeEntries.map(([implementationId]) => implementationId))
      !== JSON.stringify(retainedIds)) {
    throw new Error('LOCAL_POSTGRES_RUNTIME_PROJECTION_INCOMPLETE');
  }
  return Object.freeze({
    retained,
    ...(completedTeardown ? { completedTeardown } : {}),
    runtime: Object.freeze(runtimeEntries.map(([implementationId, binding]) =>
      Object.freeze({ implementationId, binding }))),
  });
}

function isConfigurationObject(value: JsonValue | undefined): value is JsonObject {
  return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
}

function selectedCredentialSource(value: unknown): ApplicationLocalPostgresCredentialSource {
  if (value === undefined) return Object.freeze({ source: 'generated' });
  if (!isApplicationConfigurationBinding(value) || value.kind !== 'secret'
    || value.source !== 'environment' || value.required !== true
    || typeof value.reference !== 'string'
    || Object.keys(value).some(key => !['apiVersion', 'kind', 'source', 'reference', 'required', 'contract'].includes(key))) {
    throw new Error('LOCAL_POSTGRES_CREDENTIAL_SOURCE_INVALID');
  }
  return Object.freeze({ source: 'environment', reference: value.reference });
}

interface ApplicationLocalReopenOwnedVolume {
  readonly context?: string;
  readonly name: string;
}

/**
 * The retained volume a reopened Local start reads before one of its containers mounts it, or undefined when no
 * selected resource owns the claim. Owners are matched by context and by container or volume name:
 * - `owned`: one container with its own volume (event log, object store, actor runtime, each identity service);
 * - `shared`: several containers on one volume (a workflow engine stack);
 * - `resources` and `claims`: a database resource of this execution and its volume claim.
 */
export function applicationLocalReopenVolume<TVolume extends ApplicationLocalReopenOwnedVolume>(
  claim: { readonly context?: string; readonly name: string },
  owners: {
    readonly owned: readonly { readonly container: { readonly context?: string; readonly name: string }; readonly volume: TVolume }[];
    readonly shared: readonly { readonly volume: TVolume; readonly containers: readonly { readonly name: string }[] }[];
    readonly resources: readonly { readonly context?: string; readonly containerName?: string; readonly volumeName?: string }[];
    readonly claims: readonly TVolume[];
  },
): TVolume | undefined {
  const owned = owners.owned.find(value => value.container.context === claim.context
    && (value.container.name === claim.name || value.volume.name === claim.name));
  if (owned) return owned.volume;
  const shared = owners.shared.find(value => value.volume.context === claim.context
    && (value.volume.name === claim.name || value.containers.some(member => member.name === claim.name)));
  if (shared) return shared.volume;
  const resource = owners.resources.find(value => value.context === claim.context
    && (value.containerName === claim.name || value.volumeName === claim.name));
  return resource ? owners.claims.find(value => value.context === resource.context && value.name === resource.volumeName) : undefined;
}

/** @internal A visible label for one volume must not reveal its sibling's claim. */
export function applicationLocalPostgresVolumeClaim(resource: ApplicationLocalPostgresResourceInput, nonce: string): ApplicationLocalPostgresVolumeClaim {
  if (!/^[a-f0-9]{64}$/u.test(nonce)) throw new Error('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
  return Object.freeze({ name: resource.volumeName, context: resource.context, token: createHmac('sha256', nonce)
    .update(resource.implementationId).update('\0').update(resource.volumeName).digest('hex') });
}

function byImplementationId<T extends { readonly id: string }>(values: readonly T[]): readonly T[] {
  return [...values].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function completeNativeRequirements(artifact: ApplicationImplementationExecutionRequirements, workloads?: ApplicationLocalRuntimeWorkloadContract): boolean {
  const id = (implementationId: string, phase: 'apply' | 'readiness') =>
    `execution:${digestApplicationDeploymentValue({ implementationId, phase })}`;
  // In-process members may depend on an admitted native database, or (for
  // EventLog.rivet) join an admitted application-owned Rivet engine.
  const nativeDatabaseIds = new Set<string>(artifact.contributions.filter(({ implementation: { identity: { provider } } }) =>
    provider.package === '@archimancy/archimancy' && provider.export === 'Database.postgres.local' && provider.version === '0.1.0')
    .map(({ implementation }) => implementation.id));
  const rivetEngineIds = new Set<string>(artifact.contributions.filter(({ implementation }) =>
    implementation.identity.provider.package === '@archimancy/archimancy'
    && implementation.identity.provider.export === 'ActorRuntime.rivet'
    && implementation.identity.provider.version === '0.1.0'
    && implementation.lifecycle === 'application')
    .map(({ implementation }) => implementation.id));
  // Only nominal, digest-current application workloads may supply their selected
  // private connections. A bare provider execution keeps the closed empty set.
  const privatePostgresConnections = workloads && isIssuedLocalRuntimeWorkloadContributions(workloads)
    ? workloads.connections.flatMap(binding => binding.consumers.map(consumer => consumer.connection))
      .filter(connection => nativeDatabaseIds.has(connection.implementationId)) : [];
  const expected = artifact.contributions.flatMap<ApplicationImplementationExecutionRequirements['requirements'][number]>(({ implementation, contribution }) => {
    const dependencies = [...new Set(artifact.dependencies.filter(edge => edge.consumer === implementation.id)
      .map(edge => id(edge.dependency, 'readiness')))].sort();
    const managedNats = implementation.identity.provider.package === '@archimancy/archimancy'
      && implementation.identity.provider.export === 'EventLog.jetStream' && implementation.identity.provider.version === '0.1.0'
      && implementation.deploymentContributor === '@archimancy/deployment-compiler/providers/nats-jetstream'
      && implementation.readiness === 'archimancy.event-log.jetstream.readiness/v1alpha1' && implementation.lifecycle === 'application';
    if (managedNats) applicationLocalJetStreamResourceProps(contribution);
    const managedObjects = implementation.identity.provider.package === '@archimancy/archimancy'
      && implementation.identity.provider.export === 'ObjectStorage.s3' && implementation.identity.provider.version === '0.1.0'
      && implementation.deploymentContributor === '@archimancy/deployment-compiler/providers/object-storage'
      && implementation.readiness === 'archimancy.object-storage.s3.readiness/v1alpha1' && implementation.lifecycle === 'application'
      && implementation.privateRuntime === undefined && implementation.callableRuntime === undefined;
    if (managedObjects) applicationLocalObjectStorageResourceProps(contribution);
    const managedRivet = implementation.identity.provider.package === '@archimancy/archimancy'
      && implementation.identity.provider.export === 'ActorRuntime.rivet' && implementation.identity.provider.version === '0.1.0'
      && implementation.deploymentContributor === '@archimancy/deployment-compiler/providers/rivet-engine'
      && implementation.readiness === 'archimancy.actor.rivet.readiness/v1alpha1' && implementation.lifecycle === 'application'
      && implementation.privateRuntime === undefined && implementation.callableRuntime === undefined;
    if (managedRivet) applicationLocalRivetEngineResourceProps(contribution);

    const managedWorkflow = implementation.identity.provider.package === '@archimancy/archimancy' && implementation.identity.provider.version === '0.1.0'
      && implementation.identity.provider.export === 'WorkflowEngine.hatchet' && implementation.lifecycle === 'application'
      && implementation.deploymentContributor === '@archimancy/deployment-compiler/providers/hatchet'
      && implementation.readiness === 'archimancy.workflow.hatchet.readiness/v1alpha1';
    if (managedWorkflow) applicationLocalHatchetAllocationFromContribution(implementation, contribution);
    const managedIdentity = applicationLocalOryProvisioned(implementation) && implementation.readiness === 'archimancy.identity.callback.readiness/v1alpha1';
    if (managedIdentity) applicationLocalOryResourceProps(contribution, implementation);

    const managedHost = implementation.identity.provider.package === '@archimancy/archimancy'
      && implementation.identity.provider.export === 'ApplicationHost.managed' && implementation.identity.provider.version === '0.1.0'
      && implementation.deploymentContributor === '@archimancy/deployment-compiler/providers/managed-application-host'
      && implementation.readiness === 'archimancy.application-host.managed.readiness/v1alpha1' && implementation.lifecycle === 'application';
    if (managedHost && contribution.nodes.length === 0 && contribution.edges.length === 0
      && contribution.compositionFragments.length === 0 && !contribution.physicalClaims?.length) {
      return [{ id: id(implementation.id, 'readiness'), implementationId: implementation.id,
        phase: 'readiness', contract: implementation.readiness,
        contributionDigest: digestApplicationDeploymentValue(contribution), coveredNodes: [], prerequisites: dependencies }];
    }
    if (!managedNats && !managedObjects && !managedRivet && !managedWorkflow && !managedIdentity) {
    if (implementation.identity.provider.package !== '@archimancy/archimancy'
      || implementation.identity.provider.export !== 'Database.postgres.local'
      || implementation.identity.provider.version !== '0.1.0'
      || implementation.deploymentContributor !== '@archimancy/deployment-alchemy/providers/local-postgres'
      || implementation.readiness !== 'archimancy.database.postgres.local-readiness/v1alpha1'
      || implementation.lifecycle !== 'retained'
      || contribution.compositionFragments.length !== 0
      || contribution.nodes.some(node => node.lifecycle.ownership === 'external')) {
      const runtimeOnly = Boolean(applicationLocalHatchetSchedulerDependency(implementation, {
        implementations: artifact.contributions.map(value => value.implementation), dependencies: artifact.dependencies }))
        || (implementation.lifecycle === 'external' && !implementation.deploymentContributor)
        || applicationInProcessImplementationDependencies(implementation, artifact.dependencies, privatePostgresConnections)
          ?.every(edge => nativeDatabaseIds.has(edge.dependency)
            || (edge.slot === 'actor-runtime' && rivetEngineIds.has(edge.dependency))) === true;
      if (!runtimeOnly || contribution.nodes.length || contribution.edges.length
        || contribution.compositionFragments.length || contribution.physicalClaims?.length) return [];
      return [{ id: id(implementation.id, 'readiness'), implementationId: implementation.id,
        phase: 'readiness', contract: implementation.readiness,
        contributionDigest: digestApplicationDeploymentValue(contribution),
        coveredNodes: [], prerequisites: dependencies }];
    }
    }
    const contributionDigest = digestApplicationDeploymentValue(contribution);
    const coveredNodes = contribution.nodes.map(node => node.id).sort();
    const contract = implementation.deploymentContributor;
    if (!contract) return [];
    return [{ id: id(implementation.id, 'apply'), implementationId: implementation.id,
      phase: 'apply', contract, contributionDigest,
      coveredNodes, prerequisites: dependencies },
    { id: id(implementation.id, 'readiness'), implementationId: implementation.id,
      phase: 'readiness', contract: implementation.readiness, contributionDigest,
      coveredNodes: [], prerequisites: [...dependencies, id(implementation.id, 'apply')].sort() }];
  });
  return expected.length === artifact.requirements.length
    && canonicalJsonV1String(expected) === canonicalJsonV1String(artifact.requirements);
}

/**
 * Configuration inputs that depend on the compiled workloads: the loopback
 * origin of the workload serving the identity routes (the managed host when
 * there is one) and the origins a browser flow may return to.
 */
function localOryConfigurationFor(implementationId: string, props: ReturnType<typeof applicationLocalOryResourceProps>,
  workloads: ApplicationLocalRuntimeWorkloadContract): Parameters<typeof writeApplicationLocalOryConfiguration>[0] {
  const reached = workloads.processes.filter(process => process.artifact.role === 'http'
    && process.configuration?.some(entry => entry.implementationId === implementationId && entry.environmentName === 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL'));
  const origins = [...new Set(reached.map(process => new URL(process.props.healthUrl).origin))].sort();
  const hosts = reached.filter(process => process.props.environmentNames.includes('HOST'));
  const routes = hosts.length === 1 ? hosts[0] : reached.length === 1 ? reached[0] : undefined;
  const { allocation } = props;
  return { directory: allocation.artifactDirectory, identitySchema: props.identitySchema,
    kratos: { publicUrl: `http://127.0.0.1:${allocation.kratos.publicPort}`, adminUrl: `http://127.0.0.1:${allocation.kratos.adminPort}` },
    ...(allocation.hydra ? { hydra: { publicUrl: `http://127.0.0.1:${allocation.hydra.publicPort}`, adminUrl: `http://127.0.0.1:${allocation.hydra.adminPort}` } } : {}),
    ...(routes ? { identityRoutesOrigin: new URL(routes.props.healthUrl).origin } : {}),
    returnOrigins: origins };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @internal Native PostgreSQL selected bridge, with a domain-separated sibling container claim. */
export function applicationLocalPostgresContainerClaim(resource: ApplicationLocalPostgresResourceInput,
  nonce: string): ApplicationLocalContainerClaim {
  if (!/^[a-f0-9]{64}$/u.test(nonce)) throw new Error('LOCAL_NATIVE_CONTAINER_CLAIM_INVALID');
  const props = applicationLocalPostgresResourceProps(resource).container;
  if (props.name !== resource.containerName || props.context !== resource.context
    || JSON.stringify(props.networks) !== JSON.stringify([{ name: 'bridge' }])) throw new Error('LOCAL_NATIVE_CONTAINER_CLAIM_INVALID');
  // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
  return Object.freeze({ name: resource.containerName, context: resource.context, defaultBridge: true as const,
    token: applicationLocalNativeClaimToken(nonce, 'postgres-container', resource.implementationId, resource.containerName) });
}

/** @internal The readiness receipt for each running worker: the launch output,
 * except a worker that installed a member update in place reports the
 * configuration it now serves. Its pid and health URL stay the launch's. */
/** @internal Declare the candidate root with the running launches of `members`.
 * Each kept process must rebind to exactly its running declaration, so Alchemy
 * sees no change for it and the process keeps serving. */
export function keepLocalRuntimeLaunches(launched: ApplicationLocalRuntimeWorkloadContract,
  candidate: ApplicationLocalRuntimeWorkloadContract, members: ReadonlySet<string>): ReturnType<typeof rebindLocalRuntimeWorkloadArtifacts> {
  if (!isIssuedLocalRuntimeWorkloadContributions(candidate)) throw new Error('LOCAL_RUNTIME_WORKLOAD_REBIND_INVALID');
  const selected = launched.processes.filter(process => members.has(process.nodeId));
  if (!selected.length) return candidate;
  if (selected.length !== members.size || !isIssuedLocalRuntimeWorkloadContributions(launched)) throw new Error('LOCAL_RUNTIME_WORKLOAD_REBIND_INVALID');
  const rebound = rebindLocalRuntimeWorkloadArtifacts(candidate, new Map(selected.map(process =>
    [applicationRuntimeArtifactId(process.artifact), process.artifact])), [], launched);
  bindLocalRuntimeLaunchIdentities(rebound, [], [launched, candidate]);
  return rebound;
}

export function applicationLocalServedProcesses<T extends { readonly nodeId: string; readonly configurationDigest: string }>(
  outputs: readonly T[], servedInPlace: ReadonlyMap<string, { readonly launched: string; readonly served: string }>): readonly T[] {
  return Object.freeze(outputs.map(output => {
    const served = servedInPlace.get(output.nodeId);
    return served && served.launched === output.configurationDigest ? Object.freeze({ ...output, configurationDigest: served.served }) : output;
  }));
}
