import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { canonicalJsonV1String } from '@archimancy/core';
import { type ApplicationLocalRecoveryExecution, type ApplicationLocalPostgresRetainedIdentity,
  type ApplicationLocalPostgresRuntimeBindingCapability, type ApplicationProcessStartupHostPolicy,
  assertApplicationLocalPostgresBorrowedFreshAuthority,
  executeApplicationLocalPostgresWithAlchemy,
  isLocalPostgresRuntimeRole,
  observeApplicationLocalPostgresRestrictedRuntime,
  observeApplicationLocalPostgresRetained,
  resolveApplicationProcessStartupHostPolicy,
  validateApplicationLocalPostgresFreshAuthority,
  withApplicationLocalPostgresAlchemyApplication, applicationLocalStopAfterFailure, markApplicationLocalHostRestartNotReady,
  type ApplicationLocalPostgresAlchemyExecutionResult } from '@archimancy/deployment-alchemy/local-postgres';
import { applicationLocalHatchetAllocationFromContribution,
  applicationLocalJetStreamContributor, applicationLocalObjectStorageContributor, applicationLocalOryAllocationFromContribution, applicationLocalRivetEngineContributor, applicationLocalOryProvisioned, isIssuedApplicationImplementationExecutionRequirements,isIssuedSelectedApplicationImplementationExecution } from '@archimancy/deployment-compiler/implementation-contributions';
import { type ApplicationLocalProcessManifest, type ApplicationLocalRuntimeWorkloadContract, applicationDeploymentCanonicalJsonV1Policy, applicationLocalProcessManifest, applicationLocalProcessManifestEntries, applicationLocalProcessManifestFileName, applicationLocalRuntimeListenerPorts, assertApplicationLocalFixedCapacityBackingRoot } from '@archimancy/deployment-contract';
import { digestLocalNativeValue } from './local-native-value-digest.js';

const digestApplicationDeploymentValue = (value: unknown): string =>
  digestLocalNativeValue(value, applicationDeploymentCanonicalJsonV1Policy);
import { isApiCompilerIssuedLocalWorkloads } from './local-native-compiler-issuer.js';
import { invokeApplicationObserver } from './observer-callback.js';
import type { LocalNativeApplicationCompletionReceipt, LocalNativeApplicationProcess, LocalNativeFreshExecutionCapability,
  LocalNativeFreshExecutionReceipt } from './local-native-operation-authority.js';
import { type LocalNativeOperationStore, snapshotLocalNativeHatchetAllocation, validateLocalNativeApplicationExecution, verifyLocalNativePendingDaemonCommitment, withLocalNativeApplicationCompletionAfterFailure } from './local-native-operation-authority.js';

type NativeExecutor = typeof executeApplicationLocalPostgresWithAlchemy;
type NativeRetainedObserver = typeof observeApplicationLocalPostgresRetained;
type NativeRuntimeObserver = typeof observeApplicationLocalPostgresRestrictedRuntime;

export interface LocalNativeFreshDispatchResult {
  readonly receipt: LocalNativeFreshExecutionReceipt;
  /** Ephemeral compiler-slot to restricted-provider binding; never persisted. */
  readonly runtimeEnvironment: readonly {
    readonly consumerNodeId: string;
    readonly environmentName: string;
    readonly implementationId: string;
    readonly binding: ApplicationLocalPostgresRuntimeBindingCapability;
  }[];
}

export interface LocalNativeRunningApplication {
  /** Existing private host callback only; no public controller DTO or new lease. */
  artifactKeepSet?(): Promise<import('@archimancy/deployment-alchemy').ApplicationAlchemyOperationalArtifactKeepSet>;
  readonly processes: readonly LocalNativeApplicationProcess[];
  /** The live processes with their kind, layout group, member units and workload; also written to the run's state directory. */
  processManifest?(): ApplicationLocalProcessManifest;
  update(capability: LocalNativeFreshExecutionCapability, beginApply: () => Promise<void>): Promise<readonly LocalNativeApplicationProcess[]>;
  restartHost(nodeId: string, execution: ApplicationLocalRecoveryExecution): Promise<readonly LocalNativeApplicationProcess[]>;
  reconcile(execution?: ApplicationLocalRecoveryExecution): Promise<readonly LocalNativeApplicationProcess[]>;
  recoveryObservation(): Readonly<{ phase: 'process-liveness' | 'runtime-readiness' | 'runtime-reconcile' | 'post-reconcile-readiness'; elapsedMs: number; nodeId?: string; pid?: number;
    backend?: ReturnType<import('@archimancy/deployment-alchemy/local-postgres').ApplicationLocalAlchemyApplicationRuntime['recoveryObservation']> }> | undefined;
  observeWorkflowRun?(bindingId: string, workflowRunId: string): Promise<import('@archimancy/deployment-alchemy/local-postgres').LocalHatchetWorkflowRunObservation>;
  checkReady(): Promise<void>;
}

/** @internal One source-owned API lifetime: native readiness, complete root and awaited teardown. */
/** Local only: the application's failure is rethrown unchanged, but when its teardown completed with the retained
 * stop proof the error also carries the completion receipt the clean stop would have returned, so the authority
 * can record a reopenable stop (localNativeApplicationCompletionAfterFailure). */
export async function runApiLocalApplicationFreshCapability(
  ...args: Parameters<typeof runApiLocalApplicationFreshCapabilityWithin>
): Promise<LocalNativeApplicationCompletionReceipt> {
  try { return await runApiLocalApplicationFreshCapabilityWithin(...args); }
  catch (cause) {
    // Only the Local execution attaches a stop: its own execution result. A partial result records nothing.
    // typecast: both fields used here are checked before use.
    const stopped = applicationLocalStopAfterFailure(cause) as Partial<ApplicationLocalPostgresAlchemyExecutionResult> | undefined;
    if (!stopped?.completedTeardown || !Array.isArray(stopped.retained)) throw cause;
    let completion: LocalNativeApplicationCompletionReceipt | undefined;
    try {
      completion = Object.freeze({ ...receipt(stopped.retained, stopped.retained.map(entry => entry.implementationId)),
        apiVersion: 'archimancy.localNativeApplicationCompletion/v1alpha1', completedTeardown: stopped.completedTeardown });
    } catch { /* an incomplete result records nothing */ }
    if (!completion) throw cause;
    throw withLocalNativeApplicationCompletionAfterFailure(cause, completion);
  }
}

async function runApiLocalApplicationFreshCapabilityWithin(
  capability: LocalNativeFreshExecutionCapability,
  input: { readonly stateRoot: string; readonly startupHostPolicy?: ApplicationProcessStartupHostPolicy;
    readonly observeInitialProcesses?: (read: NonNullable<import('@archimancy/deployment-alchemy/local-postgres').ApplicationLocalAlchemyApplicationRuntime['initialProcessObservation']> | undefined) => void },
  use: (application: LocalNativeRunningApplication) => Promise<void>,
): Promise<LocalNativeApplicationCompletionReceipt> {
  const startupHostPolicy = resolveApplicationProcessStartupHostPolicy(input.startupHostPolicy);
  const validated = validatedNativeExecution(capability.authority, capability.materialization, capability.compilerExecution);
  const { compiler, materialization, entries, implementationIds } = validated;
  if (!compiler.workloads) throw new Error('LOCAL_APPLICATION_COMPILER_AUTHORITY_UNAVAILABLE');
  const initialWorkloads = compiler.workloads;
  const lease = await nativeBorrowedLease(capability, validated);
  const executed = await withApplicationLocalPostgresAlchemyApplication({
    stateRoot: input.stateRoot, startupHostPolicy, application: capability.authority.selection.application,
    deploymentName: capability.authority.operationId, selectionDigest: materialization.selectedPlanDigest,
    resources: entries.map(entry => entry.resources), contributions: compiler.contributions,
    selectedPlan: compiler.selectedPlan, selectionAuthority: compiler.selectionAuthority,
    requirements: compiler.requirements, requirementsDigest: compiler.requirementsDigest,
    artifactDirectories: compiler.artifactDirectories, lease,
    ...(capability.authority.migration.state === 'retained-reopened' ? { reopen: true as const } : {}),
  }, initialWorkloads, async runtime => {
    let current: ApplicationLocalRuntimeWorkloadContract = initialWorkloads;
    let currentCompiler = compiler;
    let processes: Awaited<ReturnType<typeof runtime.apply>>;
    let manifestSequence = 0;
    const manifestPath = join(input.stateRoot, applicationLocalProcessManifestFileName);
    const buildManifest = () => applicationLocalProcessManifest({
      application: capability.authority.selection.application, profile: current.profile ?? '', sequence: manifestSequence,
      entries: currentCompiler.processManifest ?? applicationLocalProcessManifestEntries(undefined, current.processes),
      live: processes.map(value => ({ nodeId: value.nodeId, pid: value.pid })) });
    // Written at every Ready (start, update, host restart, reconcile), so the file lists the processes that are live.
    const writeManifest = async () => {
      manifestSequence += 1;
      const temporary = `${manifestPath}.${globalThis.process.pid}.tmp`;
      await writeFile(temporary, `${JSON.stringify(buildManifest(), null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, manifestPath);
    };
    await mkdir(input.stateRoot, { recursive: true });
    await rm(manifestPath, { force: true });
    invokeApplicationObserver(input.observeInitialProcesses, runtime.initialProcessObservation);
    try { processes = await runtime.apply(current); }
    finally { invokeApplicationObserver(input.observeInitialProcesses, undefined); }
    let observedRecovery: { phase: NonNullable<ReturnType<LocalNativeRunningApplication['recoveryObservation']>>['phase']; began: number; nodeId?: string; pid?: number } | undefined;
    const observeRecovery = (phase: NonNullable<ReturnType<LocalNativeRunningApplication['recoveryObservation']>>['phase'], process?: LocalNativeApplicationProcess) => {
      observedRecovery = { phase, began: performance.now(), ...(process ? { nodeId: process.nodeId.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?'), pid: process.pid } : {}) };
    };
    const checkReady = async (readinessPhase: 'runtime-readiness' | 'post-reconcile-readiness' = 'runtime-readiness') => {
      observeRecovery('process-liveness');
      for (const process of processes) {
        observeRecovery('process-liveness', process);
        await lease.assertCurrent();
        // LocalProvider can replace a failed child before the next HTTP poll.
        // A healthy listener must not keep the API's dead PID receipt Ready.
        try { globalThis.process.kill(process.pid, 0); }
        catch (cause) {
          if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ESRCH') {
            throw new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID', {
              cause: new Error(`Owned application process ${process.pid} exited`),
            });
          }
          throw cause;
        }

      }
      // The owning runtime holds exact private readiness credentials.
      observeRecovery(readinessPhase);
      await runtime.checkReady();
    };
    // One process's liveness and health; the other processes are not probed.
    const checkProcessReady = async (process: LocalNativeApplicationProcess, readinessPhase: 'runtime-readiness' | 'post-reconcile-readiness') => {
      if (!runtime.checkProcessReady) throw new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
      observeRecovery('process-liveness', process);
      await lease.assertCurrent();
      try { globalThis.process.kill(process.pid, 0); }
      catch (cause) {
        if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ESRCH') {
          throw new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID', { cause: new Error(`Owned application process ${process.pid} exited`) });
        }
        throw cause;
      }
      observeRecovery(readinessPhase, process);
      await runtime.checkProcessReady(process.nodeId);
    };
    await checkReady();
    await writeManifest();
    try {
      await use(Object.freeze({ get processes() { return processes; },
        processManifest: buildManifest,
        async artifactKeepSet() {
          await lease.assertCurrent();
          if (!runtime.artifactKeepSet) throw new Error('LOCAL_APPLICATION_ARTIFACT_KEEP_SET_UNAVAILABLE');
          const result = await runtime.artifactKeepSet();
          await lease.assertCurrent(); return result;
        },
        async observeWorkflowRun(bindingId: string, workflowRunId: string) {
          await lease.assertCurrent();
          if (!runtime.observeWorkflowRun) throw new Error('LOCAL_HATCHET_WORKFLOW_OBSERVATION_UNAVAILABLE');
          const observation = await runtime.observeWorkflowRun(bindingId, workflowRunId);
          await lease.assertCurrent(); return observation;
        },
        recoveryObservation() {
          return observedRecovery ? Object.freeze({ phase: observedRecovery.phase,
            elapsedMs: Math.max(0, Math.floor(performance.now() - observedRecovery.began)),
            ...(observedRecovery.nodeId ? { nodeId: observedRecovery.nodeId } : {}),
            ...(observedRecovery.pid === undefined ? {} : { pid: observedRecovery.pid }), backend: runtime.recoveryObservation() }) : undefined;
        },
        async update(next: LocalNativeFreshExecutionCapability, beginApply: () => Promise<void>) {
          const refreshed = validatedNativeExecution(next.authority, next.materialization, next.compilerExecution);
          if (!refreshed.compiler.workloads
            || refreshed.materialization.selectedPlanDigest !== materialization.selectedPlanDigest
            || refreshed.materialization.requirementsDigest !== materialization.requirementsDigest
            || canonicalJsonV1String(refreshed.entries) !== canonicalJsonV1String(entries)
            || canonicalJsonV1String(refreshed.materialization.managedWorkflows ?? []) !== canonicalJsonV1String(materialization.managedWorkflows ?? [])
            || canonicalJsonV1String(refreshed.materialization.managedActorRuntimes ?? []) !== canonicalJsonV1String(materialization.managedActorRuntimes ?? [])) {
            throw new Error('LOCAL_APPLICATION_PROVIDER_UPDATE_REQUIRES_ADMISSION');
          }
          const updated = await runtime.apply(refreshed.compiler.workloads, beginApply);
          const changed = localUpdatedProcesses(processes, updated);
          current = refreshed.compiler.workloads;
          currentCompiler = refreshed.compiler;
          processes = updated;
          // Apply has joined startup and provider readiness. Recheck this
          // revision's changed processes; the passive monitor still checks all.
          if (runtime.checkProcessReady) {
            for (const process of changed) await checkProcessReady(process, 'runtime-readiness');
          } else await checkReady();
          await writeManifest();
          return updated;
        },
        async restartHost(nodeId: string, execution: ApplicationLocalRecoveryExecution) {
          await lease.assertCurrent(); await execution.assertCurrent();
          const previous = processes.find(value => value.nodeId === nodeId);
          if (!previous) throw new Error('LOCAL_APPLICATION_HOST_RESTART_UNAVAILABLE');
          observeRecovery('runtime-reconcile', previous);
          processes = await runtime.restartHost(nodeId, execution);
          await execution.assertCurrent();
          // Restarting one host changes no other process: re-check only it. The
          // passive monitor keeps observing the rest under its confirmation policy.
          const restarted = processes.find(value => value.nodeId === nodeId);
          if (!restarted) throw new Error('LOCAL_APPLICATION_HOST_RESTART_UNAVAILABLE');
          try {
            if (runtime.checkProcessReady) await checkProcessReady(restarted, 'post-reconcile-readiness');
            else await checkReady('post-reconcile-readiness');
          } catch (cause) {
            // The replacement started but did not answer ready: the same member, still running, may recover.
            if (cause instanceof Error && cause.message === 'LOCAL_APPLICATION_HTTP_READINESS_INVALID') markApplicationLocalHostRestartNotReady(cause, [nodeId]);
            throw cause;
          }
          await execution.assertCurrent();
          await writeManifest();
          return processes;
        },
        async reconcile(execution?: ApplicationLocalRecoveryExecution) {
          observeRecovery('runtime-reconcile');
          processes = await runtime.reconcile(current, execution);
          await execution?.assertCurrent();
          await checkReady('post-reconcile-readiness');
          await execution?.assertCurrent();
          await writeManifest();
          return processes;
        },
        checkReady,
      }));
    } finally { await rm(manifestPath, { force: true }); }
  });
  const retained = receipt(executed.retained, implementationIds);
  return Object.freeze({ ...retained, apiVersion: 'archimancy.localNativeApplicationCompletion/v1alpha1',
    ...(executed.completedTeardown ? { completedTeardown: executed.completedTeardown } : {}) });
}

/**
 * Source-owned bridge from the API's one borrowed capability into the existing
 * native Alchemy executor. It accepts no caller plan, resource, credential,
 * lease or receipt input. The configured private operation controller invokes
 * this bridge; no HTTP execution action or caller executor is exposed.
 */
export async function executeApiLocalNativeFreshCapability(
  capability: LocalNativeFreshExecutionCapability,
  input: { readonly stateRoot: string },
  execute: NativeExecutor = executeApplicationLocalPostgresWithAlchemy,
): Promise<LocalNativeFreshDispatchResult> {
  const authority = capability.authority;
  const validated = validatedNativeExecution(
    authority,
    capability.materialization,
    capability.compilerExecution,
  );
  const { compiler, materialization, entries, implementationIds } = validated;
  if (compiler.workloads) throw new Error('LOCAL_APPLICATION_LIFETIME_REQUIRED');
  const lease = await nativeBorrowedLease(capability, validated);
  const executed = await execute({
    stateRoot: input.stateRoot,
    application: authority.selection.application,
    deploymentName: authority.operationId,
    selectionDigest: materialization.selectedPlanDigest,
    resources: entries.map(entry => entry.resources),
    contributions: compiler.contributions,
    selectedPlan: compiler.selectedPlan,
    selectionAuthority: compiler.selectionAuthority,
    requirements: compiler.requirements,
    requirementsDigest: compiler.requirementsDigest,
    artifactDirectories: compiler.artifactDirectories,
    lease,
  });
  const runtimeEnvironment = projectRuntimeEnvironment(validated, executed.runtime);
  return Object.freeze({ receipt: receipt(executed.retained, implementationIds), runtimeEnvironment });
}

async function nativeBorrowedLease(capability: LocalNativeFreshExecutionCapability,
  validated: ReturnType<typeof validatedNativeExecution>) {
  const { authority, materialization, implementationIds } = validated;
  const borrowedLease = capability.lease;
  const epoch = authority.epoch;
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || !borrowedLease) {
    throw new Error('LOCAL_NATIVE_EXECUTION_BORROWED_AUTHORITY_INVALID');
  }
  if (authority.migration.state === 'retained-reopened') {
    await borrowedLease.assertCurrent();
    const row = await borrowedLease.readRecord('local-native-operation/v1alpha1');
    if (borrowedLease.epoch !== epoch || !row || row.revision !== authority.revision
      || digestApplicationDeploymentValue(row.value) !== digestApplicationDeploymentValue(authority)) {
      throw new Error('LOCAL_APPLICATION_REOPEN_AUTHORITY_CHANGED');
    }
    await borrowedLease.assertCurrent();
    return borrowedLease;
  }
  const borrowedExpectation = {
    operationId: authority.operationId,
    application: authority.selection.application,
    epoch,
    selectedPlanDigest: materialization.selectedPlanDigest,
    implementationIds,
  };
  try {
    validateApplicationLocalPostgresFreshAuthority(authority, authority.revision, borrowedExpectation);
  } catch {
    throw new Error('LOCAL_NATIVE_EXECUTION_BORROWED_AUTHORITY_INVALID');
  }
  let lease: Awaited<ReturnType<typeof assertApplicationLocalPostgresBorrowedFreshAuthority>>;
  try {
    lease = await assertApplicationLocalPostgresBorrowedFreshAuthority(
      borrowedLease,
      borrowedExpectation,
    );
  } catch {
    throw new Error('LOCAL_NATIVE_EXECUTION_BORROWED_AUTHORITY_INVALID');
  }
  return lease;
}

export async function observeApiLocalNativeRetainedCapabilities(
  capability: Omit<LocalNativeFreshExecutionCapability, 'lease'>,
  input: { readonly stateRoot: string },
  observe: NativeRetainedObserver = observeApplicationLocalPostgresRetained,
  observeRuntime: NativeRuntimeObserver = observeApplicationLocalPostgresRestrictedRuntime,
): Promise<LocalNativeFreshDispatchResult['runtimeEnvironment']> {
  const authority = capability.authority;
  const validated = validatedNativeExecution(
    authority,
    capability.materialization,
    capability.compilerExecution,
  );
  const execution = authority.execution;
  if (authority.revision !== 3 || authority.epoch !== undefined || authority.pending !== undefined
    || authority.migration.state !== 'fresh-activated' || execution?.state !== 'ready'
    || JSON.stringify([...execution.implementations].sort())
      !== JSON.stringify([...validated.implementationIds].sort())) {
    throw new Error('LOCAL_NATIVE_RETAINED_AUTHORITY_INVALID');
  }
  const runtime = new Map<string, ApplicationLocalPostgresRuntimeBindingCapability>();
  const retained = await observe({
    stateRoot: input.stateRoot,
    application: authority.selection.application,
    deploymentName: authority.operationId,
    selectionDigest: validated.materialization.selectedPlanDigest,
    resources: validated.entries.map(entry => entry.resources),
    async ready(resource, _identity, assertCurrent) {
      const entry = validated.entries.find(candidate => candidate.implementationId === resource.implementationId);
      if (!entry || runtime.has(entry.implementationId)) {
        throw new Error('LOCAL_NATIVE_RUNTIME_PROJECTION_INVALID');
      }
      await assertCurrent();
      const binding = await observeRuntime({
        artifactDirectory: dirname(entry.resources.credentialFile),
        hostname: '127.0.0.1',
        port: entry.resources.port,
      });
      await assertCurrent();
      runtime.set(entry.implementationId, binding);
    },
  });
  if (digestApplicationDeploymentValue(retained) !== execution.retainedIdentityDigest) {
    throw new Error('LOCAL_NATIVE_RETAINED_IDENTITY_CHANGED');
  }
  return projectRuntimeEnvironment(validated, [...runtime].map(([implementationId, binding]) => ({
    implementationId,
    binding,
  })));
}

function validatedNativeExecution(
  authority: LocalNativeFreshExecutionCapability['authority'],
  materialization: LocalNativeFreshExecutionCapability['materialization'],
  compiler: LocalNativeFreshExecutionCapability['compilerExecution'],
) {
  const rootDescriptor = compiler && Object.getOwnPropertyDescriptor(compiler, 'privateArtifactRoot');
  const privateArtifactRoot: unknown = rootDescriptor?.value;
  if (!rootDescriptor || !Object.hasOwn(rootDescriptor, 'value') || rootDescriptor.enumerable !== true
    || typeof privateArtifactRoot !== 'string' || !isAbsolute(privateArtifactRoot)
    || resolve(privateArtifactRoot) !== privateArtifactRoot || privateArtifactRoot === sep
    || /[\r\n\0]/u.test(privateArtifactRoot)) {
    throw new Error('LOCAL_NATIVE_COMPILER_EXECUTION_AUTHORITY_INVALID');
  }
  if (!compiler
    || digestApplicationDeploymentValue(materialization) !== authority.selection.executionMaterializationDigest
    || materialization.selectedPlanDigest !== authority.selection.selectedPlanDigest
    || materialization.requirementsDigest !== authority.selection.requirementsDigest
    || digestApplicationDeploymentValue(compiler.selectedPlan) !== materialization.selectedPlanDigest
    || compiler.requirementsDigest !== materialization.requirementsDigest
    || canonicalJsonV1String(compiler.runtimeConnections)
      !== canonicalJsonV1String(materialization.runtimeConnections)
    || !isIssuedApplicationImplementationExecutionRequirements(
      compiler.requirements,
      compiler.requirementsDigest,
    )
    || !isIssuedSelectedApplicationImplementationExecution(
      compiler.selectionAuthority,
      compiler.selectedPlan,
      compiler.requirements,
      compiler.requirementsDigest,
    )
    || (compiler.workloads !== undefined) !== (authority.selection.workloads !== undefined)
    || (compiler.workloads !== undefined && (
      !isApiCompilerIssuedLocalWorkloads(compiler.workloads)
      || compiler.workloads.requirementsDigest !== compiler.requirementsDigest
      || digestApplicationDeploymentValue(compiler.workloads) !== materialization.workloadDigest
      || materialization.workloadDigest !== authority.selection.workloads?.digest
      || canonicalJsonV1String(compiler.workloads.contribution.nodes.map(node => node.id).sort())
        !== canonicalJsonV1String(authority.selection.workloads?.physicalResourceIds)
      || canonicalJsonV1String(compiler.workloads.processes.map(value => value.nodeId).sort())
        !== canonicalJsonV1String(authority.selection.workloads?.processResourceIds ?? authority.selection.workloads?.physicalResourceIds)
      || canonicalJsonV1String(compiler.workloads.migrations.map(value => value.nodeId).sort())
        !== canonicalJsonV1String(authority.selection.workloads?.migrationResourceIds ?? [])
      || canonicalJsonV1String(applicationLocalRuntimeListenerPorts(compiler.workloads)) !== canonicalJsonV1String(authority.selection.workloads?.listenerPorts ?? [])
      || canonicalJsonV1String(compiler.workloads.localResourceAuthority ?? null) !== canonicalJsonV1String(authority.selection.workloads?.localResourceAuthority ?? null)
      || canonicalJsonV1String((compiler.workloads.consumers ?? []).map(value => value.nodeId).sort())
        !== canonicalJsonV1String(authority.selection.workloads?.consumerResourceIds ?? [])
    ))) {
    throw new Error('LOCAL_NATIVE_COMPILER_EXECUTION_AUTHORITY_INVALID');
  }
  const entries = [...materialization.localPostgres].sort((left, right) =>
    left.implementationId.localeCompare(right.implementationId));
  const implementationIds = entries.map(entry => entry.implementationId);
  const contributionIds = compiler.contributions.map(entry => entry.implementationId).sort();
  const artifactIds = compiler.artifactDirectories.map(entry => entry.implementationId).sort();
  if (!entries.length
    || new Set(implementationIds).size !== implementationIds.length
    || JSON.stringify(contributionIds) !== JSON.stringify(implementationIds)
    || JSON.stringify(artifactIds) !== JSON.stringify(implementationIds)
    || compiler.artifactDirectories.some(entry => {
      const materialized = entries.find(candidate => candidate.implementationId === entry.implementationId);
      return !materialized || dirname(materialized.resources.credentialFile) !== entry.directory;
    })) {
    throw new Error('LOCAL_NATIVE_COMPILER_EXECUTION_AUTHORITY_INVALID');
  }
  const assertBackingRoot = (allocation: { readonly implementationId: string; readonly fixedCapacityBacking?: import('@archimancy/deployment-contract').ApplicationLocalFixedCapacityBacking }) => {
    if (allocation.fixedCapacityBacking === undefined) return;
    assertApplicationLocalFixedCapacityBackingRoot(allocation.fixedCapacityBacking, allocation.implementationId, privateArtifactRoot);
  };
  const managed = materialization.managedEventLogs ?? [];
  const selectedManaged = compiler.requirements.contributions.filter(value => value.implementation.identity.provider.export === 'EventLog.jetStream'
    && value.implementation.lifecycle === 'application');
  if (managed.length !== selectedManaged.length || (authority.selection.managedEventLogs?.length ?? 0) !== managed.length
    || new Set(managed.map(value => value.implementationId)).size !== managed.length
    || managed.some(allocation => {
      assertBackingRoot(allocation);
      const contribution = selectedManaged.find(value => value.implementation.id === allocation.implementationId);
      const admitted = authority.selection.managedEventLogs?.find(value => value.implementationId === allocation.implementationId);
      if (!contribution || !admitted || allocation.configurationDigest !== contribution.implementation.identity.configurationDigest
        || admitted.physicalDeclarationDigest !== digestApplicationDeploymentValue({ configuration: contribution.implementation.configuration, physical: allocation })
        || canonicalJsonV1String(admitted.physical) !== canonicalJsonV1String({ image: allocation.image,
          dockerContext: allocation.context, containerName: allocation.containerName, volumeName: allocation.volumeName, loopbackPort: allocation.port,
          ...(allocation.fixedCapacityBacking ? { fixedCapacityBacking: allocation.fixedCapacityBacking } : {}) })) return true;
      return digestApplicationDeploymentValue(applicationLocalJetStreamContributor([allocation]).contribute(contribution.implementation, []))
        !== digestApplicationDeploymentValue(contribution.contribution);
    })) throw new Error('LOCAL_NATIVE_MANAGED_EXECUTION_AUTHORITY_INVALID');
  const objectStores = materialization.managedObjectStores ?? [];
  const selectedObjects = compiler.requirements.contributions.filter(value => value.implementation.identity.provider.export === 'ObjectStorage.s3'
    && value.implementation.lifecycle === 'application');
  if (objectStores.length !== selectedObjects.length || (authority.selection.managedObjectStores?.length ?? 0) !== objectStores.length
    || new Set(objectStores.map(value => value.implementationId)).size !== objectStores.length
    || objectStores.some(allocation => {
      assertBackingRoot(allocation);
      const contribution = selectedObjects.find(value => value.implementation.id === allocation.implementationId);
      const admitted = authority.selection.managedObjectStores?.find(value => value.implementationId === allocation.implementationId);
      if (!contribution || !admitted || allocation.configurationDigest !== contribution.implementation.identity.configurationDigest
        || admitted.physicalDeclarationDigest !== digestApplicationDeploymentValue({ configuration: contribution.implementation.configuration, physical: allocation })
        || canonicalJsonV1String(admitted.physical) !== canonicalJsonV1String({ image: allocation.image,
          dockerContext: allocation.context, containerName: allocation.containerName, volumeName: allocation.volumeName,
          loopbackPort: allocation.port, artifactRoot: allocation.artifactDirectory,
          ...(allocation.fixedCapacityBacking ? { fixedCapacityBacking: allocation.fixedCapacityBacking } : {}) })) return true;
      return digestApplicationDeploymentValue(applicationLocalObjectStorageContributor([allocation]).contribute(contribution.implementation, []))
        !== digestApplicationDeploymentValue(contribution.contribution);
    })) throw new Error('LOCAL_NATIVE_MANAGED_EXECUTION_AUTHORITY_INVALID');
  const workflows = (materialization.managedWorkflows ?? []).map(snapshotLocalNativeHatchetAllocation);
  const selectedWorkflows = compiler.requirements.contributions.filter(value => value.implementation.identity.provider.export === 'WorkflowEngine.hatchet'
    && value.implementation.lifecycle === 'application');
  if (workflows.length !== selectedWorkflows.length || (authority.selection.managedWorkflows?.length ?? 0) !== workflows.length
    || new Set(workflows.map(value => value.implementationId)).size !== workflows.length
    || (workflows.length > 0 && !compiler.workloads)
    || workflows.some(allocation => {
      const selected = selectedWorkflows.find(value => value.implementation.id === allocation.implementationId);
      const admitted = authority.selection.managedWorkflows?.find(value => value.implementationId === allocation.implementationId);
      const binding = compiler.selectedPlan.bindings.find(value => value.id === admitted?.bindingId && value.implementation === allocation.implementationId);
      if (!selected || !admitted || !binding || !compiler.selectionAuthority.selectedBindingIds.includes(binding.id)
        || admitted.configurationDigest !== allocation.configurationDigest
        || allocation.configurationDigest !== selected.implementation.identity.configurationDigest
        || admitted.physicalDeclarationDigest !== digestApplicationDeploymentValue({ configuration: selected.implementation.configuration, physical: allocation })
        || canonicalJsonV1String(admitted.allocation) !== canonicalJsonV1String(allocation)) return true;
      return canonicalJsonV1String(applicationLocalHatchetAllocationFromContribution(selected.implementation, selected.contribution))
        !== canonicalJsonV1String(allocation);
    })) throw new Error('LOCAL_NATIVE_MANAGED_WORKFLOW_EXECUTION_AUTHORITY_INVALID');
  const identities = materialization.managedIdentities ?? [];
  const selectedIdentities = compiler.requirements.contributions.filter(value => applicationLocalOryProvisioned(value.implementation));
  if (identities.length !== selectedIdentities.length || (authority.selection.managedIdentities?.length ?? 0) !== identities.length
    || new Set(identities.map(value => value.implementationId)).size !== identities.length
    || identities.some(allocation => {
      const selected = selectedIdentities.find(value => value.implementation.id === allocation.implementationId);
      const admitted = authority.selection.managedIdentities?.find(value => value.implementationId === allocation.implementationId);
      const binding = compiler.selectedPlan.bindings.find(value => value.id === admitted?.bindingId && value.implementation === allocation.implementationId);
      if (!selected || !admitted || !binding || !compiler.selectionAuthority.selectedBindingIds.includes(binding.id)
        || admitted.configurationDigest !== allocation.configurationDigest
        || allocation.configurationDigest !== selected.implementation.identity.configurationDigest
        || admitted.physicalDeclarationDigest !== digestApplicationDeploymentValue({ configuration: selected.implementation.configuration, physical: allocation })
        || canonicalJsonV1String(admitted.allocation) !== canonicalJsonV1String(allocation)) return true;
      return canonicalJsonV1String(applicationLocalOryAllocationFromContribution(selected.implementation, selected.contribution))
        !== canonicalJsonV1String(allocation);
    })) throw new Error('LOCAL_NATIVE_MANAGED_IDENTITY_EXECUTION_AUTHORITY_INVALID');
  const actorRuntimes = materialization.managedActorRuntimes ?? [];
  const selectedActorRuntimes = compiler.requirements.contributions.filter(value => value.implementation.identity.provider.export === 'ActorRuntime.rivet'
    && value.implementation.lifecycle === 'application');
  if (actorRuntimes.length !== selectedActorRuntimes.length || (authority.selection.managedActorRuntimes?.length ?? 0) !== actorRuntimes.length
    || new Set(actorRuntimes.map(value => value.implementationId)).size !== actorRuntimes.length
    || (actorRuntimes.length > 0 && !compiler.workloads)
    || actorRuntimes.some(allocation => {
      const selected = selectedActorRuntimes.find(value => value.implementation.id === allocation.implementationId);
      const admitted = authority.selection.managedActorRuntimes?.find(value => value.implementationId === allocation.implementationId);
      if (!selected || !admitted || admitted.configurationDigest !== allocation.configurationDigest
        || allocation.configurationDigest !== selected.implementation.identity.configurationDigest
        || admitted.physicalDeclarationDigest !== digestApplicationDeploymentValue({ configuration: selected.implementation.configuration, physical: allocation })
        || canonicalJsonV1String(admitted.allocation) !== canonicalJsonV1String(allocation)) return true;
      return digestApplicationDeploymentValue(applicationLocalRivetEngineContributor([allocation]).contribute(selected.implementation, []))
        !== digestApplicationDeploymentValue(selected.contribution);
    })) throw new Error('LOCAL_NATIVE_MANAGED_EXECUTION_AUTHORITY_INVALID');
  return { authority, compiler, materialization, entries, implementationIds } as const;
}

function projectRuntimeEnvironment(
  validated: ReturnType<typeof validatedNativeExecution>,
  runtime: readonly {
    readonly implementationId: string;
    readonly binding: ApplicationLocalPostgresRuntimeBindingCapability;
  }[],
): LocalNativeFreshDispatchResult['runtimeEnvironment'] {
  const runtimeByImplementation = new Map<string, ApplicationLocalPostgresRuntimeBindingCapability>();
  for (const entry of runtime) {
    const resource = validated.entries.find(candidate => candidate.implementationId === entry.implementationId);
    const binding = entry.binding;
    const endpoint = binding.endpoint;
    const { apiVersion, role, database } = binding;
    const { protocol, hostname, port } = endpoint;
    const environmentValue = binding.environmentValue;
    if (!resource || runtimeByImplementation.has(entry.implementationId)
      || apiVersion !== 'archimancy.localPostgresRuntimeBinding/v1alpha1'
      || protocol !== 'postgresql' || hostname !== '127.0.0.1'
      || port !== resource.resources.port || !isLocalPostgresRuntimeRole(role)
      || database !== 'archimancy' || typeof environmentValue !== 'function') {
      throw new Error('LOCAL_NATIVE_RUNTIME_PROJECTION_INVALID');
    }
    // typecast: each field of the runtime binding was validated above.
    const verified = {
      apiVersion,
      endpoint: Object.freeze({ protocol, hostname, port }),
      role,
      database,
    } as ApplicationLocalPostgresRuntimeBindingCapability;
    Object.defineProperty(verified, 'environmentValue', {
      enumerable: false,
      configurable: false,
      writable: false,
      value: () => environmentValue.call(binding),
    });
    runtimeByImplementation.set(entry.implementationId, Object.freeze(verified));
  }
  if (runtimeByImplementation.size !== validated.implementationIds.length) {
    throw new Error('LOCAL_NATIVE_RUNTIME_PROJECTION_INCOMPLETE');
  }
  return Object.freeze(validated.materialization.runtimeConnections.map(connection => {
    const binding = runtimeByImplementation.get(connection.implementationId);
    if (!binding) throw new Error('LOCAL_NATIVE_RUNTIME_PROJECTION_INCOMPLETE');
    return Object.freeze({
      consumerNodeId: connection.consumerNodeId,
      environmentName: connection.connectionEnvName,
      implementationId: connection.implementationId,
      binding,
    });
  }));
}

function receipt(
  retained: readonly ApplicationLocalPostgresRetainedIdentity[],
  implementationIds: readonly string[],
): LocalNativeFreshExecutionReceipt {
  const retainedIds = retained.map(entry => entry.implementationId).sort();
  if (new Set(retainedIds).size !== retainedIds.length
    || JSON.stringify(retainedIds) !== JSON.stringify([...implementationIds].sort())) {
    throw new Error('LOCAL_NATIVE_EXECUTION_RESULT_INCOMPLETE');
  }
  return Object.freeze({
    apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
    retainedIdentityDigest: digestApplicationDeploymentValue(retained),
    implementations: Object.freeze([...retainedIds]),
  });
}

/** @internal A member swap can change serving content without changing the PID. */
export function localUpdatedProcesses(previous: readonly LocalNativeApplicationProcess[],
  candidate: readonly LocalNativeApplicationProcess[]): readonly LocalNativeApplicationProcess[] {
  const serving = new Map(previous.map(process => [process.nodeId, process]));
  return candidate.filter(process => {
    const before = serving.get(process.nodeId);
    return !before || before.pid !== process.pid || before.healthUrl !== process.healthUrl
      || before.configurationDigest !== process.configurationDigest;
  });
}
