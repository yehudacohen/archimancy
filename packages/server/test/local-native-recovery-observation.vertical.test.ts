import { inspectApplicationAlchemyOperationalArtifactKeepSet } from '../../deployment-alchemy/src/operational-state.js';
import { applicationAlchemyOperationalIdentity } from '../../deployment-alchemy/src/operational-identity.js';
import { createM2ReadyIncarnationObserver } from './fixtures/m2-query-incarnation-observation.js';
import { primeLocalNativeQueryDevController, updateLocalNativeQueryDevController } from '../src/local-native-query-dev-controller.js';
import { recordLocalRuntimeRootReferenceObservation } from '../../compiler/src/pipeline/compilation-observation.js';
import { registerLocalNativeGenerationRetirement } from '../src/local-native-generation-retirement.js';
import { observeCompilationPhase } from '@archimancy/compiler';
import * as observationSinks from '../src/local-native-admission-observation-sink.js';
import { liveS3Probe } from './fixtures/live-s3-probe.js';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applicationLocalRolledBackProcesses, markApplicationLocalHostRestartNotReady } from '@archimancy/deployment-alchemy/local-postgres';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { applicationRuntimeArtifactId, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { afterEach, expect, it, vi } from 'vitest';
import { applicationLocalPostgresResourceInputFromPlan } from '../../deployment-alchemy/src/local-postgres-resources.js';
import { compileLocalRuntimeWorkloadContributions } from '../../deployment-compiler/src/local-runtime-workload-contributions.js';
import { issueSelectedApplicationImplementationExecution } from '../../deployment-compiler/src/selected-implementation-execution.js';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import * as issuer from '../src/local-native-compiler-issuer.js';
import * as executor from '../src/local-native-execution-dispatch.js';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { type ApiLocalNativeStartupObservation, openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';
import type { LocalNativeSourceRevision } from '../src/local-native-source-revision.js';
import { createLocalNativeOperationAuthority,
  type LocalNativeArtifactRefresh, type LocalNativeCompilerExecutionAuthority, type LocalNativeFreshExecutionMaterialization,
  type LocalNativeOperationState, type LocalNativeOperationStore, type LocalNativeOperationClaim, type LocalNativeSelectionIdentity, proposeLocalNativeV071Mapping} from '../src/local-native-operation-authority.js';
import { liveRecoveryAuthority } from './fixtures/live-recovery-authority.js';
const liveRecoveryPolicyEnabled = process.env.ARCHIMANCY_RECOVERY_POLICY_LIVE === '1';

// Real controller, authority, compiler workload lowering and operational SQLite.
// Inert seams: compiler issuance, freshness observation and provider execution.
// Default provider seams are inert; labelled LIVE cases own real authority children.
// No Docker or SQL backend; no copied controller callback.
vi.mock('../src/local-native-compiler-issuer.js', async original => ({
  ...await original<typeof import('../src/local-native-compiler-issuer.js')>(), createApiLocalNativeOperationAuthority: vi.fn(),
}));
vi.mock('../src/local-native-execution-dispatch.js', async original => ({
  ...await original<typeof import('../src/local-native-execution-dispatch.js')>(), runApiLocalApplicationFreshCapability: vi.fn(),
}));
vi.mock('@archimancy/deployment-alchemy/local-postgres', async original => {
  const actual = await original<typeof import('@archimancy/deployment-alchemy/local-postgres')>();
  return { ...actual, applicationLocalRolledBackProcesses: vi.fn(actual.applicationLocalRolledBackProcesses) };
});
// Extra neutral runtime roles beside the fixture gateway: one process each.
let extraProcessRoles: readonly ('processor' | 'http')[] | undefined;
// Member retry back-off for the degraded-member cases (privileged host policy).
let memberRetryFixture: { readonly memberRetryInitialDelayMs: number; readonly memberRetryMaximumDelayMs: number } | undefined;
let queryTracerFixture: { events: string[]; processId?: number; duringRequest?: () => Promise<void> } | undefined;
let artifactRefreshFixture: ((refresh: LocalNativeArtifactRefresh) => Promise<void>) | undefined;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); vi.resetAllMocks(); vi.restoreAllMocks(); queryTracerFixture=undefined; artifactRefreshFixture=undefined; extraProcessRoles=undefined; memberRetryFixture=undefined; });
const deferred = () => { let resolve = () => {}; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };

const confirmationClock = vi.hoisted(() => ({ now: 0, live: false }));
vi.mock('../src/local-application-recovery-confirmation.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-application-recovery-confirmation.js')>();
  return { ...actual, createLocalApplicationRecoveryConfirmation: () => confirmationClock.live ? actual.createLocalApplicationRecoveryConfirmation() : actual.createLocalApplicationRecoveryConfirmation(() => confirmationClock.now) };
});

async function fixture(frontierKind: 'dead' | 'http' = 'dead', live?: Awaited<ReturnType<typeof liveRecoveryAuthority>>, syntheticConfirmationClock = false, probeOverride?: Pick<executor.LocalNativeRunningApplication, 'checkReady' | 'recoveryObservation'>, attemptTimeoutMs?: number, afterReadyCommit?: (state: LocalNativeOperationState) => Promise<void>, issuerStep?: () => Promise<void>, retireGeneration?: () => Promise<void>, readyCommitFault?: 'cas-conflict' | 'claim-lost') {
  confirmationClock.now = 0; confirmationClock.live = live !== undefined && !syntheticConfirmationClock;
  const root = await mkdtemp(join(tmpdir(), 'archimancy-recovery-projection-'));
  const input = localRuntimeWorkloadFixture(undefined, undefined, { nativePostgresImage: `registry.invalid/postgres@sha256:${'a'.repeat(64)}` });
  const artifact = live ? { ...input.artifact, readiness: { path: '/healthz', port: Number(new URL(live.origin).port) } } : input.artifact;
  const extraArtifacts = (extraProcessRoles ?? []).map((role, index) => ({ ...input.artifact, role, name: `neutral-${role}`, digest: `sha256:${String(index + 1).repeat(64)}` as const }));
  const allArtifacts = [input.artifact, ...extraArtifacts];
  const workloads = compileLocalRuntimeWorkloadContributions(live ? { ...input, artifacts: [artifact],
    ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: Number(new URL(live.origin).port) }] }
    : extraArtifacts.length ? { ...input, artifacts: allArtifacts, ports: allArtifacts.map((value, index) => ({ artifactId: applicationRuntimeArtifactId(value), port: 24340 + index })) } : input);
  const selected = input.plan.bindings.map(binding => {
    const node = input.graph.nodes.find(node => node.kind === 'provider' && node.config?.assemblyBinding
      && typeof node.config.assemblyBinding === 'object' && Reflect.get(node.config.assemblyBinding, 'bindingId') === binding.id);
    const implementation = input.plan.implementations.find(entry => entry.id === binding.implementation);
    if (!node || !implementation) throw new Error('Missing neutral selected binding');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest };
  });
  const selectionAuthority = issueSelectedApplicationImplementationExecution({ graph: input.graph, profile: input.plan.profile.id,
    selectedPlan: input.plan, requirements: input.requirements, requirementsDigest: input.requirementsDigest, selected });
  const native = input.requirements.contributions.filter(entry => entry.implementation.identity.provider.export === 'Database.postgres.local');
  const resources = native.map(entry => applicationLocalPostgresResourceInputFromPlan(entry.contribution));
  const runtimeConnections = applicationImplementationRuntimeConnections(input.graph, input.plan).filter(binding => native.some(entry => entry.implementation.id === binding.implementationId));
  const generated = { source: 'generated' as const };
  const members = selected.filter(binding => native.some(entry => entry.implementation.id === binding.implementationId)).map(binding => {
    const entry = native.find(entry => entry.implementation.id === binding.implementationId);
    const resource = resources.find(resource => resource.implementationId === binding.implementationId);
    if (!entry || !resource) throw new Error('Missing neutral physical binding');
    return { graphNodeId: binding.graphNodeId, bindingId: binding.bindingId, implementationId: binding.implementationId,
      configurationDigest: entry.implementation.identity.configurationDigest, physicalDeclarationDigest: digestApplicationDeploymentValue(entry.contribution),
      physical: { image: resource.image, dockerContext: resource.context, containerName: resource.containerName, volumeName: resource.volumeName,
        loopbackPort: resource.port, artifactRoot: dirname(resource.credentialFile) }, administratorCredentialSource: generated, runtimeCredentialSource: generated };
  });
  const selectedPlanDigest = digestApplicationDeploymentValue(input.plan);
  const materialization: LocalNativeFreshExecutionMaterialization = {
    apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1', selectedPlanDigest, requirementsDigest: input.requirementsDigest,
    workloadDigest: digestApplicationDeploymentValue(workloads), runtimeConnections,
    localPostgres: resources.map(resource => {
      const entry = native.find(entry => entry.implementation.id === resource.implementationId);
      if (!entry) throw new Error('Missing neutral implementation');
      return { implementationId: resource.implementationId, configurationDigest: entry.implementation.identity.configurationDigest,
        resources: resource, administratorCredential: generated, runtimeCredential: generated };
    }),
  };
  const selection: LocalNativeSelectionIdentity = {
    application: input.graph.metadata.name, profile: input.plan.profile.id, selectedPlanDigest,
    applicationPlanDigest: digestApplicationDeploymentValue({ selectedPlan: input.plan, workloads }), requirementsDigest: input.requirementsDigest,
    cohortDigest: digestApplicationDeploymentValue(members), executionMaterializationDigest: digestApplicationDeploymentValue(materialization),
    physicalResourceIds: [...native.flatMap(entry => entry.contribution.nodes.map(node => node.id)), ...workloads.contribution.nodes.map(node => node.id)], members,
    freshObservation: { genericSupervisorRecordPaths: [join(root, 'supervisor.json')] },
    workloads: { digest: digestApplicationDeploymentValue(workloads), physicalResourceIds: workloads.contribution.nodes.map(node => node.id),
      processResourceIds: workloads.processes.map(process => process.nodeId) },
  };
  const compilerExecution: LocalNativeCompilerExecutionAuthority = { privateArtifactRoot: join(root, 'artifacts'), workloads, selectedPlan: input.plan,
    selectionAuthority, requirements: input.requirements, requirementsDigest: input.requirementsDigest, contributions: native.map(entry => ({ implementationId: entry.implementation.id, contribution: entry.contribution })),
    runtimeConnections, artifactDirectories: resources.map(resource => ({ implementationId: resource.implementationId, directory: dirname(resource.credentialFile) })) };
  if (retireGeneration) registerLocalNativeGenerationRetirement(Object.freeze(compilerExecution), retireGeneration);
  const queryFixture = queryTracerFixture, refreshArtifact = artifactRefreshFixture;
  let issuanceCount = 0;
  if(queryFixture)registerLocalNativeGenerationRetirement(Object.freeze(compilerExecution),async current=>current(),async()=>{},undefined,undefined,{
    open:async(queryNodeId,current)=>{await current();queryFixture.events.push(`prime:${queryNodeId}`);return {observation:()=>({processId:queryFixture.processId??12345}),request:async source=>{await current();queryFixture.events.push(`request:${source}`);await queryFixture.duringRequest?.();await current();return {kind:'inert-warm-candidate'};}};},
    prepare:async(_candidate,current)=>{await current();queryFixture.events.push('prepare');return Object.freeze({kind:'inert-warm-preparation'});},
    reprove:async(_token,current)=>{await current();return workloads;},
    select:async(_token,current)=>{await current();queryFixture.events.push('select');return {operationId:'development',selection,executionMaterialization:materialization,compilerExecution,migration:proposeLocalNativeV071Mapping({environment:'fresh'})};},
  });
  let nextLifecycleCurrent: (() => Promise<void>) | undefined;
  const preparedSelections: LocalNativeSourceRevision[] = [];
  const adoptSourceRevision = vi.fn<(revision: LocalNativeSourceRevision) => void>();
  vi.mocked(issuer.createApiLocalNativeOperationAuthority).mockImplementation(store => {
    const controlledStore: LocalNativeOperationStore = readyCommitFault ? { ...store,
      withClaim: async <T>(operationId: string, use: (claim: LocalNativeOperationClaim) => Promise<T>) => {
        if (!store.withClaim) throw new Error('MISSING_REAL_CLAIM');
        return store.withClaim(operationId, async claim => {
          let lost = false;
          return use({ ...claim,
            async assertCurrent() { await claim.assertCurrent(); if (lost) throw new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST'); },
            async compareAndSet(expected, next) {
              const ready = next.applicationExecution?.state === 'ready';
              if (ready && readyCommitFault === 'cas-conflict') return false;
              const accepted = await claim.compareAndSet(expected, next);
              if (ready && accepted && readyCommitFault === 'claim-lost') lost = true;
              return accepted;
            },
          });
        });
      },
    } : store;
    const selected = (operationId: string) => ({ operationId, selection, executionMaterialization: materialization,
      compilerExecution, migration: proposeLocalNativeV071Mapping({ environment: 'fresh' }) });
    const authority = createLocalNativeOperationAuthority(controlledStore, {
      async issue(operationId, revision) {
        issuanceCount++;
        if (revision) preparedSelections.push(revision);
        await issuerStep?.();
        return selected(operationId);
      },
      ...(refreshArtifact ? { async issueArtifactRefresh(operationId: string, refresh: LocalNativeArtifactRefresh) {
        await refreshArtifact(refresh);
        return selected(operationId);
      } } : {}),
    }, {
      async observe() { return { apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1', observedAt: new Date().toISOString(),
        checks: ['artifact-roots', 'containers', 'generic-supervisor-records', 'host-ports', 'retained-volumes'], implementations: members.map(member => member.implementationId),
        genericSupervisorRecordPaths: selection.freshObservation.genericSupervisorRecordPaths,
        daemonContexts: [...new Set(members.map(member => member.physical.dockerContext))].map(context => ({ context, daemonId: 'neutral-daemon' })), collisions: [] }; },
    });
    return { ...authority,
      bindProtectedCredentialSources() { throw new Error('NEUTRAL_CREDENTIAL_BINDING_UNUSED'); },
      protectedCredentialStatus: () => [],
      runApplication: (operationId: string, allowFresh: boolean, use: Parameters<typeof authority.runApplication>[2]) =>
        authority.runApplication(operationId, allowFresh, (capability, lifecycle) => use(capability, { ...lifecycle,
          async assertCurrent() {
            await lifecycle.assertCurrent();
            const hook = nextLifecycleCurrent; nextLifecycleCurrent = undefined; await hook?.();
          },
          ...(afterReadyCommit ? { async ready(processes: Parameters<typeof lifecycle.ready>[0]) {
            const committed = await lifecycle.ready(processes);
            await afterReadyCommit(committed); return committed;
          } } : {}),
        })),
      async retireCompilerWriters() {}, async closeCompiler() {}, adoptSourceRevision, async admittedDiscovery() { throw new Error('NEUTRAL_DISCOVERY_UNUSED'); }, async runtimeConnections() { return []; }, async retainedRuntimeCapabilities() { return []; } };
  });
  const processes = workloads.processes.map((process, index) => ({ nodeId: process.nodeId, pid: 12000 + index, healthUrl: process.props.healthUrl, configurationDigest: process.props.configurationDigest }));
  const first = processes[0]; if (!first) throw new Error('Missing neutral process');
  const firstFrontier = Object.freeze<NonNullable<ReturnType<executor.LocalNativeRunningApplication['recoveryObservation']>>>({
    phase: frontierKind === 'dead' ? 'process-liveness' : 'runtime-readiness', elapsedMs: 2,
    ...(frontierKind === 'dead' ? { nodeId: first.nodeId, pid: first.pid } : {}),
    backend: Object.freeze({ phase: 'http-readiness', check: 'process-readiness', nodeId: first.nodeId, elapsedMs: 2,
      processReadiness: Object.freeze({ checkIndex: 0, step: 'completed', outcome: 'http-not-ready',
        elapsedMs: 1001, deadlineAtUnixMs: 1100, deadlineRemainingMs: 99, httpStatus: 503, probeSignalAborted: false }) }) });
  let frontier: ReturnType<executor.LocalNativeRunningApplication['recoveryObservation']> = firstFrontier;
  const checkReady = vi.fn(async () => {}), reconciliation = deferred(), update = deferred();
  const reconcile = vi.fn<executor.LocalNativeRunningApplication['reconcile']>(async () => { frontier = { phase: 'runtime-reconcile', elapsedMs: 7 }; await reconciliation.promise; return processes; });
  const restartHost = vi.fn<executor.LocalNativeRunningApplication['restartHost']>(async nodeId => {
    frontier = { phase: 'runtime-reconcile', elapsedMs: 7 }; await reconciliation.promise;
    return processes.map(value => value.nodeId === nodeId ? { ...value, pid: value.pid + 100 } : value);
  });
  const workflowObservation = Object.freeze({ workflowRunId: '11111111-1111-1111-1111-111111111111',
    root: Object.freeze({ id: '11111111-1111-1111-1111-111111111111', name: 'neutral-root', state: 'running' as const, code: 'none' as const }), tasks: Object.freeze([]), truncated: false });
  const observeWorkflowRun = vi.fn(async (_bindingId: string, _runId: string) => workflowObservation);
  // Real issued leaf result from an EMPTY inert original-journal test owner.
  // This is not the application's native/provider lease or integration proof.
  const keepIdentity = applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'controller-keep-fixture' });
  const artifactSnapshot = await inspectApplicationAlchemyOperationalArtifactKeepSet({
    identity: keepIdentity, owner: 'neutral', token: 'inert-original', acquiredAt: '2026-01-01T00:00:00Z', epoch: 1,
    async assertCurrent() {}, async heartbeat() {}, async readRecord() { return undefined; },
    async listRecordKeys() { return []; }, async commitRecord() { throw Error('NEUTRAL_WRITE_UNSELECTED'); },
  }, { stage: 'resources', resourceFqns: [] });
  // A private read failure is enough to test forwarding/owner joining without
  // manufacturing an issued artifact snapshot or substituting a lease.
  const artifactKeepSet = vi.fn(async (): Promise<import('@archimancy/deployment-alchemy').ApplicationAlchemyOperationalArtifactKeepSet> => {
    throw Error('NEUTRAL_KEEP_METADATA_UNAVAILABLE');
  });
  const inertRuntime: executor.LocalNativeRunningApplication = { processes, checkReady, reconcile, restartHost, observeWorkflowRun, artifactKeepSet,
    async update(_candidate, beginApply) { await beginApply(); await update.promise; return processes; }, recoveryObservation: () => frontier };
  if (live && processes.length !== 1) throw Error('NEUTRAL_LIVE_TOPOLOGY_UNEXPECTED');
  live?.setNodeId(first.nodeId);
  const liveProcesses = () => processes.map(process => ({ ...process, pid: live?.pid ?? process.pid }));
  const runtime: executor.LocalNativeRunningApplication = live ? { get processes() { return liveProcesses(); },
    checkReady: () => (probeOverride ?? live.runtime).checkReady(), recoveryObservation: () => (probeOverride ?? live.runtime).recoveryObservation(),
    async reconcile() { await live.restart(); return liveProcesses(); },
    async restartHost() { throw Error('NEUTRAL_LIVE_CONTROLLED_HOST_RESTART_UNSELECTED'); },
    async update() { throw Error('NEUTRAL_LIVE_UPDATE_UNSELECTED'); } } : inertRuntime;
  vi.mocked(executor.runApiLocalApplicationFreshCapability).mockImplementation(async (_capability, _options, use) => {
    try {
      await use(runtime); return { apiVersion: 'archimancy.localNativeApplicationCompletion/v1alpha1', retainedIdentityDigest: `sha256:${'b'.repeat(64)}`, implementations: members.map(member => member.implementationId) };
    } finally { await live?.close(); }
  });
  const controllerOptions = { operationId: 'development', application: selection.application, entrypoint: 'unused-neutral.ts',
    compositionName: 'application', profile: selection.profile, stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'),
    // typecast: explicit inert host DEV discriminator, never caller/graph authority.
    ...(attemptTimeoutMs || memberRetryFixture ? { recoveryHostPolicy: { attemptTimeoutMs: attemptTimeoutMs ?? 1_800_000, ...memberRetryFixture } } : {}),
    ...(refreshArtifact ? { localDevQueryRefresh: 'root-query-body' as const } : {}),
    releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: selection.freshObservation.genericSupervisorRecordPaths, apiOwner: 'neutral-observation-owner' } satisfies Parameters<typeof openApiLocalNativeOperationController>[0];
  const controller = await openApiLocalNativeOperationController(controllerOptions);
  let expectedCloseFailure: unknown;
  cleanup.push(async () => { reconciliation.resolve(); update.resolve(); try { await controller.close(); } catch (cause) { if (!Object.is(cause, expectedCloseFailure)) throw cause; } await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  return { controller, root, runtime, issuanceCount:()=>issuanceCount, checkReady, reconcile, restartHost, processes, reconciliation, update, firstFrontier,
    preparedSelections, adoptSourceRevision,
    openSameRootController: () => openApiLocalNativeOperationController({ ...controllerOptions, apiOwner: 'neutral-successor-owner' }),
    async readRetainedState() {
      const reader = await openLocalNativeAtomicOperationStore(join(root, 'authority'), {
        operationId: 'development', application: selection.application, apiOwner: 'neutral-read-only-cas-observer' });
      try { return await reader.read('development'); } finally { reader.close(); }
    },
    expectCloseFailure(cause: unknown) { expectedCloseFailure = cause; }, observeWorkflowRun, workflowObservation, artifactKeepSet, artifactSnapshot,
    onNextLifecycleCurrent(hook: () => Promise<void>) { nextLifecycleCurrent = hook; },
    setFrontier(value: ReturnType<executor.LocalNativeRunningApplication['recoveryObservation']>) { frontier = value; } };
}

async function prepareSource(root: string) {
  const entrypoint = join(await realpath(root), 'candidate', 'application.ts');
  const source = dirname(entrypoint);
  await mkdir(source);
  await Promise.all([
    writeFile(entrypoint, 'export const application = {};\n'),
    writeFile(join(source, 'package.json'), '{"name":"candidate"}\n'),
    writeFile(join(source, 'bun.lock'), '{"lockfileVersion":1}\n'),
  ]);
  return { entrypoint, source };
}

it('adopts a separately installed source only after the same claim commits Ready', async () => {
  const f = await fixture();
  const { entrypoint, source } = await prepareSource(f.root);
  await mkdir(join(source, 'node_modules'));
  await f.controller.startApplication();
  const original = await f.readRetainedState();
  const updating = f.controller.updateApplication({ preparedEntrypoint: entrypoint });
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ applicationState: 'updating' }));
  expect(f.preparedSelections).toHaveLength(1);
  expect(f.preparedSelections[0]?.entrypoint).toBe(entrypoint);
  expect(f.adoptSourceRevision).not.toHaveBeenCalled();
  f.update.resolve();
  await expect(updating).resolves.toMatchObject({ applicationState: 'ready', revision: 5 });
  const ready = await f.readRetainedState();
  expect(ready?.applicationExecution?.epoch).toBe(original?.applicationExecution?.epoch);
  expect(f.adoptSourceRevision).toHaveBeenCalledExactlyOnceWith(f.preparedSelections[0]);
});

it('keeps a prepared source Ready when the next watched edit fails before apply', async () => {
  const failure = new Error('NEUTRAL_ARTIFACT_PROOF_REFUSED');
  const refreshArtifact = vi.fn(async (refresh: LocalNativeArtifactRefresh) => {
    await refresh.assertCurrent();
    refresh.observe?.({ kind: 'artifact-only', count: 1 });
  }).mockRejectedValueOnce(failure);
  artifactRefreshFixture = refreshArtifact;
  const f = await fixture();
  const { entrypoint, source } = await prepareSource(f.root);
  await mkdir(join(source, 'node_modules'));
  await f.controller.startApplication();
  const original = await f.readRetainedState();
  f.update.resolve();
  await expect(f.controller.updateApplication({ preparedEntrypoint: entrypoint }))
    .resolves.toMatchObject({ applicationState: 'ready', revision: 5 });
  expect(refreshArtifact).not.toHaveBeenCalled();
  await expect(f.controller.updateApplication()).rejects.toBe(failure);
  expect(f.controller.updateObservation()).toMatchObject({ state: 'failed', phase: 'preparation' });
  await expect(f.controller.status()).resolves.toMatchObject({ applicationState: 'ready', revision: 5 });
  expect((await f.readRetainedState())?.applicationExecution?.epoch).toBe(original?.applicationExecution?.epoch);
  expect(f.adoptSourceRevision).toHaveBeenCalledExactlyOnceWith(f.preparedSelections[0]);
  await expect(f.controller.updateApplication()).resolves.toMatchObject({ applicationState: 'ready', revision: 7 });
  expect(refreshArtifact).toHaveBeenCalledTimes(2);
});

it('refuses a borrowed installation or a changed lockfile before applying a source revision', async () => {
  const f = await fixture();
  const { entrypoint, source } = await prepareSource(f.root);
  const borrowed = join(f.root, 'borrowed');
  await mkdir(borrowed);
  const modules = join(source, 'node_modules');
  await symlink(borrowed, modules);
  await f.controller.startApplication();
  await expect(f.controller.updateApplication({ preparedEntrypoint: entrypoint })).rejects.toThrow('LOCAL_APPLICATION_PREPARED_SOURCE_INVALID');
  expect(f.preparedSelections).toHaveLength(0);
  await rm(modules);
  await mkdir(modules);
  const update = vi.spyOn(f.runtime, 'update').mockImplementationOnce(async (_candidate, begin) => {
    await writeFile(join(source, 'bun.lock'), '{"lockfileVersion":2}\n');
    await begin();
    return f.processes;
  });
  await expect(f.controller.updateApplication({ preparedEntrypoint: entrypoint })).rejects.toThrow('LOCAL_APPLICATION_PREPARED_SOURCE_CHANGED');
  expect(update).toHaveBeenCalledTimes(1);
  expect(f.adoptSourceRevision).not.toHaveBeenCalled();
  await expect(f.controller.status()).resolves.toMatchObject({ applicationState: 'ready', revision: 3 });
});

it('projects the first passive trigger through actual controller status and clears it on Ready and explicit update', async () => {
  const f = await fixture(); f.checkReady.mockRejectedValueOnce(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  expect(await f.controller.startApplication()).toMatchObject({ applicationState: 'ready', revision: 3 });
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ applicationState: 'updating', recoveryObservation: {
    state: 'active', phase: 'reconcile', reconciliationAttempt: 1, trigger: { origin: 'passive-readiness-monitor', code: 'LOCAL_APPLICATION_HTTP_READINESS_INVALID', runtime: f.firstFrontier } } }), { timeout: 4000 });
  expect(f.controller.recoveryObservation()?.trigger?.runtime).toEqual(f.firstFrontier);
  f.reconciliation.resolve();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ applicationState: 'ready', revision: 5 }));
  expect(f.controller.recoveryObservation()).toBeUndefined(); expect(await f.controller.status()).not.toHaveProperty('recoveryObservation');
  const updating = f.controller.updateApplication();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ applicationState: 'updating', revision: 6 }));
  expect(f.controller.recoveryObservation()).toBeUndefined(); expect(await f.controller.status()).not.toHaveProperty('recoveryObservation');
  f.update.resolve(); expect(await updating).toMatchObject({ applicationState: 'ready', revision: 7 });
});

it('keeps a frozen first trigger after reconcile fails and close, preserving error identity and unresolved status refusal', async () => {
  const f = await fixture(), failure = new Error('neutral-reconcile-failure');
  f.checkReady.mockRejectedValueOnce(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  f.restartHost.mockImplementationOnce(async () => { await f.reconciliation.promise; throw failure; });
  await f.controller.startApplication();
  await vi.waitFor(() => expect(f.restartHost).toHaveBeenCalledOnce(), { timeout: 4000 });
  f.reconciliation.resolve(); expect(await f.controller.failed).toBe(failure);
  const snapshot = f.controller.recoveryObservation();
  expect(snapshot).toMatchObject({ state: 'failed', phase: 'reconcile', trigger: { code: 'LOCAL_APPLICATION_HTTP_READINESS_INVALID', runtime: f.firstFrontier },
    ending: { reason: 'recovery-failed' } });
  expect(Object.isFrozen(snapshot)).toBe(true); expect(Object.isFrozen(snapshot?.trigger)).toBe(true);
  await expect(f.controller.status()).rejects.toThrow('FRONTIER_UNRESOLVED');
  await f.controller.close(); expect(f.controller.recoveryObservation()).toBe(snapshot);
});

it('does not manufacture a recovery trigger or reconcile after an unknown readiness exception', async () => {
  const f = await fixture(), failure = new Error('neutral-unknown-readiness'); f.checkReady.mockRejectedValueOnce(failure);
  await f.controller.startApplication(); expect(await f.controller.failed).toBe(failure);
  expect(f.reconcile).not.toHaveBeenCalled(); expect(f.controller.recoveryObservation()).toMatchObject({ state: 'failed', phase: 'readiness-check',
    ending: { reason: 'readiness-observation-failed' } });
  expect(f.controller.recoveryObservation()).not.toHaveProperty('trigger');
  expect(f.controller.recoveryObservation()?.ending).not.toHaveProperty('code');
});

it('names the reason and code whenever it ends a started application', async () => {
  const f = await fixture(), failure = new Error('LOCAL_FIXED_BACKING_DEVICE_IDENTITY_CHANGED');
  f.checkReady.mockRejectedValueOnce(failure);
  await f.controller.startApplication(); expect(await f.controller.failed).toBe(failure);
  expect(f.controller.recoveryObservation()).toMatchObject({ state: 'failed', phase: 'readiness-check',
    ending: { reason: 'readiness-observation-failed', code: 'LOCAL_FIXED_BACKING_DEVICE_IDENTITY_CHANGED' } });
});

it('keeps serving through slow (CPU-starved) provider reads, then still repairs a dead process on its first sample', async () => {
  const f = await fixture('http'), first = f.processes[0];
  if (!first) throw Error('NEUTRAL_PROCESS_MISSING');
  // The event log's mounted-backing read ran out of its observation deadline:
  // the provider is unobserved, not proven down.
  f.setFrontier({ phase: 'runtime-readiness', elapsedMs: 15000, backend: { phase: 'providers', check: 'jetstream-readiness',
    nodeId: 'provider:neutral-events', elapsedMs: 15000, providerReadiness: { family: 'event-log', check: 'backing-mount', outcome: 'timed-out',
      memberDigest: 'a'.repeat(64), physicalState: 'unobserved', elapsedMs: 15000, deadlineMs: 15000 } } });
  f.checkReady.mockRejectedValue(new Error('LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED'));
  await f.controller.startApplication();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', applicationReadiness: 'unavailable', revision: 3,
    recoveryObservation: { state: 'active', confirmation: { state: 'pending', reason: 'probe-overdue', failureCount: 0 } } }), { timeout: 4000 });
  confirmationClock.now = 45_000;
  await vi.waitFor(() => expect(f.controller.recoveryObservation()?.confirmation).toMatchObject({ state: 'pending', unreadyElapsedMs: 45_000 }), { timeout: 4000 });
  const outcome = await Promise.race([f.controller.failed.then(() => 'failed', () => 'failed'), new Promise(done => setTimeout(() => done('open'), 1500))]);
  expect(outcome).toBe('open');
  expect(f.reconcile).not.toHaveBeenCalled(); expect(f.restartHost).not.toHaveBeenCalled();
  // The next timely read returns the same lifetime to Ready.
  f.checkReady.mockResolvedValue(undefined);
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 3 }), { timeout: 4000 });
  // A dead process is still confirmed at once and only that host is restarted.
  f.setFrontier({ phase: 'process-liveness', elapsedMs: 1, nodeId: first.nodeId, pid: first.pid });
  f.checkReady.mockRejectedValue(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  await vi.waitFor(() => expect(f.restartHost).toHaveBeenCalledOnce(), { timeout: 4000 });
  expect(f.restartHost.mock.calls[0]?.[0]).toBe(first.nodeId);
  expect(f.controller.recoveryObservation()).toMatchObject({ confirmation: { state: 'confirmed', reason: 'owned-process-exited' }, scope: { kind: 'host', nodeId: first.nodeId } });
  f.checkReady.mockResolvedValue(undefined); f.reconciliation.resolve();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 5 }), { timeout: 4000 });
  expect(f.reconcile).not.toHaveBeenCalled();
  await f.controller.close();
}, 20000);

it('withdraws Ready/endpoints without reapplying on one transient HTTP failure, then restores on healthy', async () => {
  const f = await fixture('http');
  f.checkReady.mockRejectedValue(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  await f.controller.startApplication();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', applicationReadiness: 'unavailable',
    revision: 3, recoveryObservation: { phase: 'readiness-confirmation', confirmation: { state: 'pending', failureCount: 1 } } }), { timeout: 4000 });
  expect(await f.controller.status()).not.toHaveProperty('endpoints');
  expect(await f.controller.startApplication()).toMatchObject({ phase: 'blocked', applicationReadiness: 'unavailable' });
  expect(f.reconcile).not.toHaveBeenCalled();
  f.checkReady.mockResolvedValue();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 3 }), { timeout: 4000 });
  expect(await f.controller.status()).toHaveProperty('endpoints'); expect(f.reconcile).not.toHaveBeenCalled();
});
it('confirms persistent same-frontier failure before committing updating and clears only after new Ready', async () => {
  const f = await fixture('http'); f.checkReady.mockRejectedValue(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  await f.controller.startApplication();
  await vi.waitFor(() => expect(f.checkReady).toHaveBeenCalledTimes(2), { timeout: 5000 });
  expect(f.restartHost).not.toHaveBeenCalled(); confirmationClock.now = 10001;
  await vi.waitFor(() => expect(f.restartHost).toHaveBeenCalledOnce(), { timeout: 4000 });
  expect(f.reconcile).not.toHaveBeenCalled();
  expect(await f.controller.status()).toMatchObject({ phase: 'blocked', applicationState: 'updating', revision: 4,
    recoveryObservation: { confirmation: { state: 'confirmed', failureCount: 3 } } });
  f.checkReady.mockResolvedValue(); f.reconciliation.resolve();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 5 }), { timeout: 4000 });
  expect(f.controller.recoveryObservation()).toBeUndefined();
});

// Several processes, one of which keeps failing its readiness probe under
// load. Before: one confirmed probe re-applied the complete root and restarted
// every process. Now only the named host restarts; a provider outage still
// re-applies the complete root (see the database-reset case below).
it('restarts only the one process whose probe failure is confirmed, never the complete application', async () => {
  extraProcessRoles = ['processor', 'http'];
  const f = await fixture('http');
  expect(f.processes.length).toBe(3);
  const failing = f.processes[1]; if (!failing) throw Error('NEUTRAL_PROCESS_MISSING');
  const backend = f.firstFrontier.backend; if (!backend) throw Error('NEUTRAL_FRONTIER_MISSING');
  f.setFrontier({ ...f.firstFrontier, backend: { ...backend, nodeId: failing.nodeId } });
  f.reconcile.mockImplementation(async () => { throw Error('NEUTRAL_COMPLETE_ROOT_RECONCILE_UNSELECTED'); });
  f.checkReady.mockRejectedValue(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  await f.controller.startApplication();
  await vi.waitFor(() => expect(f.checkReady).toHaveBeenCalledTimes(2), { timeout: 5000 });
  confirmationClock.now = 10001;
  await vi.waitFor(() => expect(f.restartHost).toHaveBeenCalledOnce(), { timeout: 4000 });
  expect(f.restartHost.mock.calls[0]?.[0]).toBe(failing.nodeId);
  expect(f.controller.recoveryObservation()).toMatchObject({ phase: 'reconcile', scope: { kind: 'host', nodeId: failing.nodeId },
    confirmation: { state: 'confirmed', reason: 'http-outage', failureCount: 3 } });
  f.checkReady.mockResolvedValue(); f.reconciliation.resolve();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 5 }), { timeout: 4000 });
  expect(f.reconcile).not.toHaveBeenCalled();
  // The other processes kept their Ready incarnations; only the failing host was replaced.
  const stored = (await f.readRetainedState())?.applicationExecution?.processes ?? [];
  for (const process of f.processes) {
    expect(stored.find(value => value.nodeId === process.nodeId)?.pid).toBe(process.nodeId === failing.nodeId ? process.pid + 100 : process.pid);
  }
});

// A worker restarted during recovery never answers ready (a loaded host, a stuck start). The rest of the
// application keeps serving: the controller degrades that one member, retries it with back-off under a
// load-scaled startup budget, never ends the lifetime, and a stop still commits from the recovering record.
it('degrades a member whose recovery restart never becomes ready, keeps the application up and retries with back-off', async () => {
  extraProcessRoles = ['processor'];
  memberRetryFixture = { memberRetryInitialDelayMs: 1500, memberRetryMaximumDelayMs: 3000 };
  const f = await fixture('http');
  const failing = f.processes[1]; if (!failing) throw Error('NEUTRAL_PROCESS_MISSING');
  f.setFrontier({ phase: 'process-liveness', elapsedMs: 1, nodeId: failing.nodeId, pid: failing.pid });
  f.reconcile.mockImplementation(async () => { throw Error('NEUTRAL_COMPLETE_ROOT_RECONCILE_UNSELECTED'); });
  f.restartHost.mockImplementation(async nodeId => {
    const timeout = Object.assign(new Error('APPLICATION_PROCESS_READINESS_TIMEOUT'), { code: 'APPLICATION_PROCESS_READINESS_TIMEOUT' });
    markApplicationLocalHostRestartNotReady(timeout, [nodeId]); throw timeout;
  });
  f.checkReady.mockRejectedValue(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  let failed = false; void f.controller.failed.then(() => { failed = true; });
  await f.controller.startApplication();
  await vi.waitFor(() => expect(f.restartHost).toHaveBeenCalledOnce(), { timeout: 4000 });
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', applicationState: 'updating',
    code: 'LOCAL_APPLICATION_MEMBER_DEGRADED', recoveryObservation: { state: 'active', scope: { kind: 'host', nodeId: failing.nodeId },
      degraded: [{ nodeId: failing.nodeId, failedAttempts: 1, lastCode: 'APPLICATION_PROCESS_READINESS_TIMEOUT' }] } }), { timeout: 4000 });
  // Back-off: the next sample still sees the member down, but no restart is due yet.
  const waiting = (await f.controller.status())?.recoveryObservation?.degraded?.[0];
  expect(waiting?.nextAttemptInMs).toBeGreaterThan(0);
  expect(f.restartHost).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(f.restartHost).toHaveBeenCalledTimes(2), { timeout: 6000 });
  await vi.waitFor(async () => expect((await f.controller.status())?.recoveryObservation?.degraded?.[0]?.failedAttempts).toBe(2), { timeout: 4000 });
  // Each restart carries its own startup budget: never below the host's startup ceiling, larger on a retry.
  const budgets = f.restartHost.mock.calls.map(call => call[1].startupTimeoutMs ?? 0);
  expect(budgets[0]).toBeGreaterThanOrEqual(120_000);
  expect(budgets[1]).toBeGreaterThanOrEqual(240_000);
  expect(f.restartHost.mock.calls.every(call => call[0] === failing.nodeId)).toBe(true);
  expect(f.reconcile).not.toHaveBeenCalled();
  expect(failed).toBe(false);
  // Stop while degraded: the lifetime ends by request and the record leaves the recovering state.
  expect(await f.controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
  expect(failed).toBe(false);
  expect((await f.readRetainedState())?.applicationExecution?.state).toBe('stopped');
}, 30000);

it('returns a degraded member to Ready once a retried restart answers, without ending or re-applying the application', async () => {
  extraProcessRoles = ['processor'];
  memberRetryFixture = { memberRetryInitialDelayMs: 200, memberRetryMaximumDelayMs: 400 };
  const f = await fixture('http');
  const failing = f.processes[1]; if (!failing) throw Error('NEUTRAL_PROCESS_MISSING');
  f.setFrontier({ phase: 'process-liveness', elapsedMs: 1, nodeId: failing.nodeId, pid: failing.pid });
  const replaced = f.processes.map(value => value.nodeId === failing.nodeId ? { ...value, pid: value.pid + 100 } : value);
  f.restartHost.mockImplementationOnce(async nodeId => {
    const exited = Object.assign(new Error('APPLICATION_PROCESS_EXITED_BEFORE_READY'), { code: 'APPLICATION_PROCESS_EXITED_BEFORE_READY' });
    markApplicationLocalHostRestartNotReady(exited, [nodeId]); throw exited;
  }).mockImplementationOnce(async () => { f.checkReady.mockResolvedValue(); return replaced; });
  f.checkReady.mockRejectedValue(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  let failed = false; void f.controller.failed.then(() => { failed = true; });
  await f.controller.startApplication();
  await vi.waitFor(() => expect(f.restartHost).toHaveBeenCalledTimes(2), { timeout: 8000 });
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', applicationState: 'ready' }), { timeout: 4000 });
  expect(await f.controller.status()).not.toHaveProperty('recoveryObservation');
  expect(f.controller.recoveryObservation()).toBeUndefined();
  const stored = (await f.readRetainedState())?.applicationExecution?.processes ?? [];
  expect(stored.find(value => value.nodeId === failing.nodeId)?.pid).toBe(failing.pid + 100);
  expect(f.reconcile).not.toHaveBeenCalled(); expect(failed).toBe(false);
}, 30000);

// An engine restart (Docker or OrbStack) stops every provider container; they come back as the same containers,
// volumes and claims. A complete-root recovery that finds one still stopped or not yet ready is retried after a
// back-off instead of ending the application. A custody change still ends it.
const stoppedProviderFrontier = (): NonNullable<ReturnType<executor.LocalNativeRunningApplication['recoveryObservation']>> => ({
  phase: 'runtime-readiness', elapsedMs: 2, backend: { phase: 'providers', check: 'jetstream-readiness', nodeId: 'provider:neutral-events', elapsedMs: 2 } });
it('re-applies the complete root again, after a back-off, when a provider is still stopped after an engine restart', async () => {
  extraProcessRoles = ['processor'];
  memberRetryFixture = { memberRetryInitialDelayMs: 1500, memberRetryMaximumDelayMs: 3000 };
  const f = await fixture('http'); f.setFrontier(stoppedProviderFrontier());
  f.checkReady.mockRejectedValue(new Error('LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED'));
  f.reconcile.mockImplementationOnce(async () => { throw new Error('LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED'); })
    .mockImplementationOnce(async () => { f.checkReady.mockResolvedValue(); return f.processes; });
  let failed = false; void f.controller.failed.then(() => { failed = true; });
  await f.controller.startApplication();
  await vi.waitFor(() => expect(f.reconcile).toHaveBeenCalledOnce(), { timeout: 4000 });
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', applicationState: 'updating',
    code: 'LOCAL_APPLICATION_MEMBER_DEGRADED', recoveryObservation: { scope: { kind: 'application' },
      degraded: [{ kind: 'provider', nodeId: 'provider:neutral-events', failedAttempts: 1, lastCode: 'LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED' }] } }), { timeout: 4000 });
  expect(f.reconcile).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(f.reconcile).toHaveBeenCalledTimes(2), { timeout: 6000 });
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', applicationState: 'ready' }), { timeout: 4000 });
  expect(f.controller.recoveryObservation()).toBeUndefined();
  expect(f.restartHost).not.toHaveBeenCalled(); expect(failed).toBe(false);
}, 30000);

it('still ends the application when a complete-root recovery finds a provider whose custody changed', async () => {
  const f = await fixture('http'); f.setFrontier(stoppedProviderFrontier());
  const changed = new Error('LOCAL_JETSTREAM_RETAINED_IDENTITY_INVALID');
  f.checkReady.mockRejectedValue(new Error('LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED'));
  f.reconcile.mockImplementation(async () => { throw changed; });
  await f.controller.startApplication();
  expect(await f.controller.failed).toBe(changed);
  expect(f.controller.recoveryObservation()).toMatchObject({ state: 'failed', ending: { reason: 'recovery-failed', code: 'LOCAL_JETSTREAM_RETAINED_IDENTITY_INVALID' } });
  expect(f.reconcile).toHaveBeenCalledOnce();
});

it('a confirmed provider outage still re-applies the complete root, recorded as application scope', async () => {
  extraProcessRoles = ['processor'];
  const f = await fixture('http'); f.setFrontier(databaseFrontier());
  f.checkReady.mockRejectedValue(new Error('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY')); await f.controller.startApplication();
  await vi.waitFor(() => expect(f.checkReady).toHaveBeenCalledTimes(2), { timeout: 5000 });
  confirmationClock.now = 10001;
  await vi.waitFor(() => expect(f.reconcile).toHaveBeenCalledOnce(), { timeout: 4000 });
  expect(f.restartHost).not.toHaveBeenCalled();
  expect(f.controller.recoveryObservation()).toMatchObject({ scope: { kind: 'application' } });
  f.checkReady.mockResolvedValue(); f.reconciliation.resolve();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 5 }), { timeout: 4000 });
});

// LIVE framework authority and child replacement through the ACTUAL controller
// monitor/SQLite lifecycle/default monotonic confirmation policy. Compiler
// issuance, freshness/provider effects remain labelled inert; no SQL/Docker root.
it.runIf(liveRecoveryPolicyEnabled)('LIVE busy authority withholds serving Ready without global repair, then a dead child actually recovers', async () => {
  const live = await liveRecoveryAuthority(5000);
  let controller: Awaited<ReturnType<typeof fixture>>['controller'] | undefined;
  try {
    const f = await fixture('http', live), original = live.pid; controller = f.controller;
    expect(await f.controller.startApplication()).toMatchObject({ phase: 'ready', revision: 3 });
    const call = live.busy(); await call.started;
    await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', revision: 3,
      recoveryObservation: { confirmation: { state: 'pending', reason: 'probe-overdue' } } }), { timeout: 4000 });
    expect(await f.controller.status()).not.toHaveProperty('endpoints');
    expect(live.repairs).toBe(0); expect(live.pid).toBe(original); expect(() => process.kill(original, 0)).not.toThrow();
    const response = await call.request; expect(response.status).toBe(201); await response.body?.cancel();
    await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 3 }), { timeout: 4000 });
    expect(live.repairs).toBe(0); expect(live.pid).toBe(original);
    await live.crash();
    await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 5 }), { timeout: 6000 });
    expect(live.repairs).toBe(1); expect(live.pid).not.toBe(original); expect(live.lastFailurePhase).toBe('process-liveness'); await live.runtime.checkReady();
    await f.controller.close();
  } finally { try { await controller?.close(); } finally { await live.close(); } }
}, 20000);

it.runIf(liveRecoveryPolicyEnabled)('LIVE consecutive explicit negative readiness responses recover the actual child only after the production confirmation window', async () => {
  const live = await liveRecoveryAuthority(14000, 'negative-readiness');
  let controller: Awaited<ReturnType<typeof fixture>>['controller'] | undefined;
  try {
    const f = await fixture('http', live), original = live.pid; controller = f.controller;
    await f.controller.startApplication(); const call = live.busy(); await call.started;
    await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', revision: 3,
      recoveryObservation: { confirmation: { state: 'pending', failureCount: 3 } } }), { timeout: 6000 });
    expect(live.repairs).toBe(0); expect(live.pid).toBe(original);
    await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ applicationState: 'updating', revision: 4,
      recoveryObservation: { confirmation: { state: 'confirmed', reason: 'http-outage' } } }), { timeout: 12000 });
    const confirmed = f.controller.recoveryObservation()?.confirmation;
    expect(confirmed?.failureCount).toBeGreaterThanOrEqual(3); expect(confirmed?.elapsedMs).toBeGreaterThanOrEqual(10000);
    await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 5 }), { timeout: 6000 });
    expect(live.repairs).toBe(1); expect(live.pid).not.toBe(original); expect(live.lastFailurePhase).toBe('runtime-readiness'); await live.runtime.checkReady();
    const response = await call.request; await response.body?.cancel(); await f.controller.close();
  } finally { try { await controller?.close(); } finally { await live.close(); } }
}, 30000);

it.each(['overdue', 'unobserved'] as const)('keeps serving, blocked and unrepaired, past the unavailable-observation ceiling and returns to Ready: %s', async kind => { // typecast: fixed neutral fixture modes.
  const f = await fixture('http');
  if (kind === 'unobserved') f.setFrontier({ phase: 'runtime-readiness', elapsedMs: 0 });
  else {
    const backend = f.firstFrontier.backend, probe = backend?.processReadiness;
    if (!backend || !probe) throw Error('NEUTRAL_FRONTIER_MISSING');
    f.setFrontier({ ...f.firstFrontier, backend: { ...backend, processReadiness: { ...probe, outcome: 'deadline-before-probe' } } });
  }
  f.checkReady.mockRejectedValue(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  await f.controller.startApplication();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', revision: 3,
    recoveryObservation: { confirmation: { state: 'pending', failureCount: 0, unreadyElapsedMs: 0 } } }), { timeout: 4000 });
  confirmationClock.now = 59999;
  await vi.waitFor(() => expect(f.controller.recoveryObservation()?.confirmation).toMatchObject({ state: 'pending', unreadyElapsedMs: 59999 }), { timeout: 4000 });
  expect(f.reconcile).not.toHaveBeenCalled();
  confirmationClock.now = 60000;
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked',
    code: 'LOCAL_APPLICATION_READINESS_OBSERVATION_CEILING_EXCEEDED',
    recoveryObservation: { state: 'active', phase: 'readiness-confirmation', reconciliationAttempt: 0,
      confirmation: { state: 'exhausted', failureCount: 0, unreadyElapsedMs: 60000, ceilingMs: 60000 } } }), { timeout: 4000 });
  // Far past the ceiling the lifetime is still open: no reconcile, no failure, no close.
  confirmationClock.now = 3_600_000;
  await vi.waitFor(() => expect(f.controller.recoveryObservation()?.confirmation).toMatchObject({ state: 'exhausted', unreadyElapsedMs: 3_600_000 }), { timeout: 4000 });
  expect(f.reconcile).not.toHaveBeenCalled();
  const outcome = await Promise.race([f.controller.failed.then(() => 'failed', () => 'failed'), new Promise(done => setTimeout(() => done('open'), 1500))]);
  expect(outcome).toBe('open');
  // The next healthy sample returns the same lifetime to Ready.
  f.checkReady.mockResolvedValue(undefined);
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready' }), { timeout: 4000 });
  expect(f.controller.recoveryObservation()).toBeUndefined();
  expect(f.reconcile).not.toHaveBeenCalled();
  await f.controller.close();
}, 20000);

// Real authority/probe/child retirement; only the 60s policy clock is accelerated.
// Existing LIVE busy/dead/sustained cases above retain the default monotonic clock.
it.runIf(liveRecoveryPolicyEnabled)('LIVE missing frontier keeps the real child serving, blocked and unreplaced, past the ceiling', async () => {
  const live = await liveRecoveryAuthority(14000);
  let controller: Awaited<ReturnType<typeof fixture>>['controller'] | undefined;
  try {
    live.runtime.recoveryObservation = () => undefined;
    const f = await fixture('http', live, true), original = live.pid; controller = f.controller;
    await f.controller.startApplication(); const call = live.busy(); await call.started;
    await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', revision: 3,
      recoveryObservation: { confirmation: { state: 'pending', reason: 'unobserved', unreadyElapsedMs: 0 } } }), { timeout: 4000 });
    confirmationClock.now = 59999;
    await vi.waitFor(() => expect(f.controller.recoveryObservation()?.confirmation).toMatchObject({ state: 'pending', unreadyElapsedMs: 59999 }), { timeout: 4000 });
    expect(live.repairs).toBe(0); expect(live.pid).toBe(original);
    confirmationClock.now = 60000;
    await vi.waitFor(() => expect(f.controller.recoveryObservation()).toMatchObject({ state: 'active', phase: 'readiness-confirmation',
      reconciliationAttempt: 0, confirmation: { state: 'exhausted', reason: 'unobserved', unreadyElapsedMs: 60000 } }), { timeout: 4000 });
    expect(live.repairs).toBe(0);
    expect(() => process.kill(original, 0)).not.toThrow();
    const response = await call.request; await response.body?.cancel();
    await f.controller.close();
  } finally { try { await controller?.close(); } finally { await live.close(); } }
}, 25000);

function databaseFrontier(): NonNullable<ReturnType<executor.LocalNativeRunningApplication['recoveryObservation']>> {
  return { phase: 'runtime-readiness', elapsedMs: 2, backend: { phase: 'providers', check: 'workflow-engine-readiness', nodeId: 'provider:neutral-workflows', elapsedMs: 2,
    providerDatabase: { phase: 'operational-database', check: 'session-identity', physicalState: 'running', memberDigest: 'a'.repeat(64), failureClass: 'connection-reset', elapsedMs: 2, deadlineMs: 5000 } } };
}
it('withholds Ready on one running database reset, preserves the named frontier, and resumes without any global repair', async () => {
  const f = await fixture('http'); f.setFrontier(databaseFrontier());
  f.checkReady.mockRejectedValue(new Error('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY'));
  await f.controller.startApplication();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', revision: 3, applicationReadiness: 'unavailable',
    recoveryObservation: { confirmation: { state: 'pending', reason: 'provider-database-outage' }, trigger: {
      code: 'LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY', runtime: { backend: { nodeId: 'provider:neutral-workflows', providerDatabase: { failureClass: 'connection-reset' } } } } } }), { timeout: 4000 });
  expect(await f.controller.status()).not.toHaveProperty('endpoints'); expect(f.reconcile).not.toHaveBeenCalled();
  f.checkReady.mockResolvedValue();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 3 }), { timeout: 4000 });
  expect(f.reconcile).not.toHaveBeenCalled(); expect(f.controller.recoveryObservation()).toBeUndefined();
});
it('confirms consecutive database resets through the real controller before recovery before any recovery commit', async () => {
  const f = await fixture('http'); f.setFrontier(databaseFrontier());
  f.checkReady.mockRejectedValue(new Error('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY')); await f.controller.startApplication();
  await vi.waitFor(() => expect(f.checkReady).toHaveBeenCalledTimes(2), { timeout: 5000 });
  expect(f.reconcile).not.toHaveBeenCalled(); confirmationClock.now = 10001;
  await vi.waitFor(() => expect(f.reconcile).toHaveBeenCalledOnce(), { timeout: 4000 });
  expect(await f.controller.status()).toMatchObject({ applicationState: 'updating', revision: 4, recoveryObservation: { confirmation: { state: 'confirmed', reason: 'provider-database-outage', failureCount: 3 } } });
  f.checkReady.mockResolvedValue(); f.reconciliation.resolve();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 5 }), { timeout: 4000 });
});

it('reads a pending workflow through the real active controller during Ready/update and joins a closing observation', async () => {
  const f = await fixture(); const runId = f.workflowObservation.workflowRunId, bindingId = 'binding:neutral-workflow';
  await expect(f.controller.observeWorkflowRun(bindingId, runId)).rejects.toThrow('LIFETIME_UNAVAILABLE');
  expect(f.observeWorkflowRun).not.toHaveBeenCalled();
  await expect(f.controller.workflowObservationBindings()).rejects.toThrow('LIFETIME_UNAVAILABLE');
  await f.controller.startApplication();
  // This inert provider fixture selects no Hatchet engine. The production
  // executor separately rejects a binding absent from its selected engine set.
  expect(await f.controller.workflowObservationBindings()).toEqual([]);
  expect(await f.controller.observeWorkflowRun(bindingId, runId)).toBe(f.workflowObservation);
  expect(f.observeWorkflowRun).toHaveBeenCalledWith(bindingId, runId);
  const update = f.controller.updateApplication();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ applicationState: 'updating' }));
  // Owner diagnostics must remain readable while apply is pending, without
  // joining the update queue or mutating its state/revision.
  expect(await f.controller.observeWorkflowRun(bindingId, runId)).toBe(f.workflowObservation);
  f.update.resolve(); await update;
  const read = deferred(), entered = deferred();
  f.observeWorkflowRun.mockImplementationOnce(async () => { entered.resolve(); await read.promise; return f.workflowObservation; });
  const pending = f.controller.observeWorkflowRun(bindingId, runId);
  await entered.promise;
  // Waiting for the owner-observation join below proves the lifetime released
  // its claim; the deferred read must fail its original currentness recheck.
  const rejected = expect(pending).rejects.toThrow('LOCAL_NATIVE_OPERATION_CLAIM_LOST check=assert-current');
  const closing = f.controller.close();
  try {
    await vi.waitFor(() => expect(f.controller.closeObservation()).toMatchObject({ state: 'closing', stage: 'owner-observations', pendingOwnerObservations: 1 }));
    expect(await f.controller.closeWithin(5)).toMatchObject({ outcome: 'close-incomplete', observation: { stage: 'owner-observations' } });
    expect(f.controller.close()).toBe(closing);
    read.resolve(); await rejected; await closing;
    expect(f.controller.closeObservation()).toMatchObject({ state: 'closed', stage: 'complete', pendingOwnerObservations: 0 });
  } finally { read.resolve(); }
  await expect(f.controller.observeWorkflowRun(bindingId, runId)).rejects.toThrow('CONTROLLER_RETIRED');
});


it('exposes a held recovery join without claiming that the bounded wait cancelled apply', async () => {
  const f = await fixture();
  f.checkReady.mockRejectedValueOnce(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  await f.controller.startApplication();
  await vi.waitFor(() => expect(f.restartHost).toHaveBeenCalledOnce(), { timeout: 4000 });
  try {
    expect(f.controller.recoveryObservation()).toMatchObject({ state: 'active', phase: 'reconcile' });
    expect(await f.controller.closeWithin(5)).toMatchObject({ outcome: 'close-incomplete', observation: { state: 'closing', stage: 'pending-operations', pendingOperations: 1 } });
    expect(f.restartHost).toHaveBeenCalledOnce();
    const closing = f.controller.close();
    await expect(f.controller.updateApplication()).rejects.toThrow('CONTROLLER_RETIRED');
    expect(f.controller.recoveryObservation()).toMatchObject({ attempt: { state: 'cancelled', reason: 'close' } });
    f.reconciliation.resolve(); const cause = await closing.catch(cause => cause); f.expectCloseFailure(cause);
    expect(cause).toMatchObject({ message: 'LOCAL_NATIVE_RECOVERY_ATTEMPT_CANCELLED_ON_CLOSE' });
    expect(f.controller.closeObservation()).toMatchObject({ state: 'failed', stage: 'complete', pendingOperations: 0 });
  } finally { f.reconciliation.resolve(); const cause = await f.controller.close().catch(cause => cause); if (cause) f.expectCloseFailure(cause); }
});


it.runIf(liveRecoveryPolicyEnabled)('LIVE one delayed signed S3 HEAD under parent-loop stall does not globally recover or terminate the owning controller', async () => {
  const live = await liveRecoveryAuthority(10), s3 = await liveS3Probe(2600);
  let controller: Awaited<ReturnType<typeof fixture>>['controller'] | undefined;
  try {
    await s3.runtime.checkReady();
    const f = await fixture('http', live, false, s3.runtime), original = live.pid; controller = f.controller;
    expect(await controller.startApplication()).toMatchObject({ phase: 'ready', revision: 3 });
    await s3.stallNext();
    await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'blocked', revision: 3,
      recoveryObservation: { confirmation: { state: 'pending', reason: 'probe-overdue', failureCount: 0 },
        trigger: { code: 'LOCAL_OBJECT_STORAGE_BUCKET_UNREADY', runtime: { backend: { providerReadiness: { family: 'object-storage', deadlineMs: 2000 } } } } } }),
      { timeout: 7000, interval: 20 });
    expect(s3.stalled).toBe(true); expect(live.repairs).toBe(0); expect(live.pid).toBe(original);
    expect(() => process.kill(original, 0)).not.toThrow();
    expect(s3.failures).toHaveLength(1);
    expect(['timed-out', 'late-success']).toContain(s3.failures[0]?.outcome);
    expect(s3.failures[0]?.elapsedMs).toBeGreaterThanOrEqual(2500);
    expect(s3.parentLoopMaxMs).toBeGreaterThanOrEqual(2500);
    await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ phase: 'ready', revision: 3 }), { timeout: 5000 });
    expect(live.repairs).toBe(0); expect(live.pid).toBe(original);
    await controller.close();
  } finally { try { await controller?.close(); } finally { await live.close(); await s3.close(); } }
}, 20000);


it('cancels a cooperative pending recovery outside the update queue and preserves the failed frontier', async () => {
  const f = await fixture();
  let active: Parameters<executor.LocalNativeRunningApplication['restartHost']>[1] | undefined;
  f.restartHost.mockImplementation(async (_nodeId, execution) => {
    if (!execution) throw Error('NEUTRAL_RECOVERY_CONTEXT_MISSING'); active = execution;
    await Promise.race([f.reconciliation.promise, new Promise<void>((_resolve, reject) => execution.signal.addEventListener('abort', () => reject(execution.signal.reason), { once: true }))]);
    await execution.assertCurrent(); return [];
  });
  f.checkReady.mockRejectedValueOnce(Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  await f.controller.startApplication(); await vi.waitFor(() => expect(f.restartHost).toHaveBeenCalledOnce(), { timeout: 4000 });
  const closing = f.controller.close().then(() => undefined, cause => cause);
  try {
    await vi.waitFor(() => expect(active?.signal.aborted).toBe(true), { timeout: 1000 });
    const cause = await closing; f.expectCloseFailure(cause);
    expect(cause).toMatchObject({ message: 'LOCAL_NATIVE_RECOVERY_ATTEMPT_CANCELLED_ON_CLOSE' });
    expect(f.controller.recoveryObservation()).toMatchObject({ state: 'failed', phase: 'reconcile', attempt: { reason: 'close' } });
    expect(f.controller.closeObservation()).toMatchObject({ state: 'failed', stage: 'complete', pendingOperations: 0 });
  } finally { f.reconciliation.resolve(); const cause = await closing; if (cause) f.expectCloseFailure(cause); }
});
it('a recovery deadline cancels cooperative apply without a late Ready commit', async () => {
  const f = await fixture('dead', undefined, false, undefined, 500);
  f.restartHost.mockImplementation(async (_nodeId, execution) => {
    if (!execution) throw Error('NEUTRAL_RECOVERY_CONTEXT_MISSING');
    await new Promise<void>((_resolve, reject) => execution.signal.addEventListener('abort', () => reject(execution.signal.reason), { once: true }));
    throw Error('NEUTRAL_CANCELLED_RECOVERY_CONTINUED');
  });
  f.checkReady.mockRejectedValueOnce(Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
  await f.controller.startApplication();
  const cause = await f.controller.failed;
  expect(cause).toMatchObject({ message: 'LOCAL_NATIVE_RECOVERY_ATTEMPT_DEADLINE_EXCEEDED' });
  expect(f.controller.recoveryObservation()).toMatchObject({ state: 'failed', phase: 'reconcile', attempt: { reason: 'deadline', budgetMs: 500 } });
  expect(f.restartHost).toHaveBeenCalledOnce();
});


it('retains the real durable Ready row but refuses serving success when close races delivery of the recovery Ready CAS', async () => {
  const deliver = deferred(); let committed = false, recoveryArmed = false;
  let recoveryRevision: number | undefined;
  const f = await fixture('dead', undefined, false, undefined, undefined, async state => {
    if (!recoveryArmed || state.applicationExecution?.state !== 'ready') return;
    recoveryRevision = state.revision; committed = true; await deliver.promise;
  });
  let closing: Promise<unknown> | undefined;
  try {
    f.checkReady.mockRejectedValueOnce(Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'));
    const initial = await f.controller.startApplication();
    expect(initial).toMatchObject({ applicationState: 'ready' });
    recoveryArmed = true; f.reconciliation.resolve();
    await vi.waitFor(() => expect(committed).toBe(true), { timeout: 4000 });
    expect(recoveryRevision).toBeGreaterThan(initial.revision);
    const persisted = await f.readRetainedState();
    expect(persisted).toMatchObject({ revision: recoveryRevision, applicationExecution: { state: 'ready' }, pending: { epoch: expect.any(Number) } });
    expect(persisted?.execution).toBeUndefined();
    expect(persisted?.applicationExecution?.completedStop).toBeUndefined();
    const blocked = await f.controller.status();
    expect(blocked).toMatchObject({ phase: 'blocked', code: 'LOCAL_APPLICATION_NOT_READY', applicationReadiness: 'unavailable',
      recoveryObservation: { phase: 'ready-commit' } });
    expect(blocked).not.toHaveProperty('endpoints');
    let joined = false;
    closing = f.controller.close().then(() => { joined = true; return undefined; }, cause => { joined = true; return cause; });
    expect(f.controller.recoveryObservation()).toMatchObject({ phase: 'ready-commit', attempt: { state: 'cancelled', reason: 'close' } });
    expect(joined).toBe(false);
    deliver.resolve();
    const cause = await closing; f.expectCloseFailure(cause);
    expect(cause).toMatchObject({ message: 'LOCAL_NATIVE_RECOVERY_ATTEMPT_CANCELLED_ON_CLOSE' });
    expect(f.controller.recoveryObservation()).toMatchObject({ state: 'failed', phase: 'ready-commit', attempt: { reason: 'close' } });
    expect(await f.readRetainedState()).toEqual(persisted);
    await expect(f.controller.status()).rejects.toThrow('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
    const dispatches = vi.mocked(executor.runApiLocalApplicationFreshCapability).mock.calls.length;
    const successor = await f.openSameRootController();
    try {
      await expect(successor.status()).rejects.toThrow('LOCAL_NATIVE_OPERATION_FRONTIER_UNRESOLVED');
      await expect(successor.startApplication()).rejects.toThrow('LOCAL_NATIVE_OPERATION_FRONTIER_UNRESOLVED');
      expect(await successor.failed).toMatchObject({ message: 'LOCAL_NATIVE_OPERATION_FRONTIER_UNRESOLVED' });
      expect(vi.mocked(executor.runApiLocalApplicationFreshCapability)).toHaveBeenCalledTimes(dispatches);
      expect(await f.readRetainedState()).toEqual(persisted);
    } finally { await successor.close(); }
    expect(await f.readRetainedState()).toEqual(persisted);
    expect(f.restartHost).toHaveBeenCalledOnce();
  } finally { deliver.resolve(); if (closing) f.expectCloseFailure(await closing); }
});


it('observes explicit update preparation, apply and Ready commit without changing the serving row', async () => {
  let preparation = false, issues = 0;
  const compiler = deferred(), commit = deferred();
  const f = await fixture('dead', undefined, false, undefined, undefined, async state => {
    if (state.revision > 3) await commit.promise;
  }, async () => {
    issues++;
    if (preparation) await observeCompilationPhase('preflight', () => compiler.promise);
  });
  expect(f.controller.updateObservation()).toBeUndefined();
  await f.controller.startApplication(); preparation = true;
  const update = f.controller.updateApplication();
  try {
    await vi.waitFor(() => expect(f.controller.updateObservation()).toMatchObject({ state: 'active', phase: 'preparation',
      compilation: { state: 'active', phases: expect.arrayContaining([expect.objectContaining({ phase: 'issuer', active: 1 }), expect.objectContaining({ phase: 'preflight', active: 1 })]) } }));
    expect(f.controller.updateObservation()?.refreshSelection).toEqual({ kind: 'full', reason: 'query-dev-disabled' });
    expect(Object.isFrozen(f.controller.updateObservation()?.refreshSelection)).toBe(true);
    // Selection has not returned: this is still the old serving root, not a
    // misleading persisted updating/Ready progress record.
    expect(await f.controller.status()).toMatchObject({ applicationState: 'ready', revision: 3, updateObservation: { state: 'active', phase: 'preparation' } });
    const count = issues;
    for (let index = 0; index < 3; index++) {
      const snapshot = f.controller.updateObservation();
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(JSON.stringify(snapshot)).not.toContain(f.root);
      expect(JSON.stringify(snapshot)).not.toContain('unused-neutral');
    }
    expect(issues).toBe(count); expect(f.controller.admissionObservation()).toBeUndefined();
    compiler.resolve();
    await vi.waitFor(() => expect(f.controller.updateObservation()).toMatchObject({ state: 'active', phase: 'apply',
      compilation: { phases: expect.arrayContaining([expect.objectContaining({ phase: 'issuer', active: 0 }), expect.objectContaining({ phase: 'preflight', active: 0 }), expect.objectContaining({ phase: 'apply-readiness', active: 1 })]) } }));
    expect(await f.controller.status()).toMatchObject({ applicationState: 'updating', revision: 4 });
    f.update.resolve();
    await vi.waitFor(() => expect(f.controller.updateObservation()).toMatchObject({ state: 'active', phase: 'ready-commit', compilation: { phases: expect.arrayContaining([expect.objectContaining({ phase: 'ready-commit', active: 1 })]) } }));
    commit.resolve();
    expect(await update).toMatchObject({ applicationState: 'ready', revision: 5 });
    const terminal = f.controller.updateObservation(); expect(terminal).toMatchObject({ state: 'complete', phase: 'ready-commit' });
    await f.controller.close();
    expect(f.controller.updateObservation()).toMatchObject({ state: 'complete', phase: 'ready-commit', elapsedMs: terminal?.elapsedMs,
      phaseElapsedMs: terminal?.phaseElapsedMs, refreshSelection: { kind: 'full', reason: 'query-dev-disabled' } });
  } finally { compiler.resolve(); f.update.resolve(); commit.resolve(); await update; }
});

it('retains explicit update preparation failure without failing or applying the serving lifetime', async () => {
  let preparation = false;
  const failure = new Error('NEUTRAL_UPDATE_PREPARATION');
  const f = await fixture('dead', undefined, false, undefined, undefined, undefined, async () => {
    if (preparation) await observeCompilationPhase('preflight', async () => { throw failure; });
  });
  await f.controller.startApplication(); preparation = true;
  const apply = vi.spyOn(f.runtime, 'update');
  await expect(f.controller.updateApplication()).rejects.toBe(failure);
  expect(apply).not.toHaveBeenCalled();
  expect(f.controller.updateObservation()).toMatchObject({ state: 'failed', phase: 'preparation', compilation: { state: 'failed',
    phases: expect.arrayContaining([expect.objectContaining({ phase: 'issuer', active: 0, failures: 1 }), expect.objectContaining({ phase: 'preflight', active: 0, failures: 1 })]) } });
  expect(await f.controller.status()).toMatchObject({ applicationState: 'ready', revision: 3 });
  await f.controller.close(); expect(f.controller.updateObservation()?.state).toBe('failed');
});

it('keeps the serving Ready revision on runtime preflight refusal and accepts a later update', async () => {
  const f = await fixture();
  const serving = await f.controller.startApplication();
  const failure = new Error('LOCAL_RUNTIME_MIGRATION_UPDATE_REQUIRES_FRESH_ADMISSION');
  const preflightEntered = deferred(), finishPreflight = deferred();
  vi.spyOn(f.runtime, 'update').mockImplementationOnce(async () => {
    preflightEntered.resolve();
    await finishPreflight.promise;
    throw failure;
  });
  const updating = f.controller.updateApplication();
  const rejected = expect(updating).rejects.toBe(failure);
  await preflightEntered.promise;
  try {
    expect(await f.controller.status()).toMatchObject({
      revision: serving.revision, applicationState: 'ready', endpoints: serving.endpoints,
    });
  } finally { finishPreflight.resolve(); }
  await rejected;
  expect(await f.controller.status()).toMatchObject({ revision: serving.revision, applicationState: 'ready' });
  f.update.resolve();
  await expect(f.controller.updateApplication()).resolves.toMatchObject({
    revision: serving.revision + 2, applicationState: 'ready',
  });
});

it.each(['pending-diagnostics', 'throwing-diagnostics'])('does not join explicit update diagnostics (%s)', async mode => {
  const never = new Promise<void>(() => {}); let closes = 0, reads = 0;
  const sinkStatus: observationSinks.LocalNativeAdmissionObservationSinkStatus = Object.freeze({ state: 'active', reason: 'none',
    snapshotsAccepted: 0, snapshotsRejected: 0, latestSequence: 0, historyRecords: 0, historyBytes: 0, historyDropped: 0,
    historyCapped: false, flushed: false });
  const begin = vi.spyOn(observationSinks, 'beginLocalNativeAdmissionObservationSink').mockImplementation(() => {
    if (mode === 'throwing-diagnostics') throw new Error('NEUTRAL_UPDATE_DIAGNOSTIC');
    return { get ready() { reads++; return never; }, sink: { capture() { throw new Error('NEUTRAL_CAPTURE'); },
      status: () => sinkStatus, close() { closes++; return new Promise<observationSinks.LocalNativeAdmissionObservationSinkStatus>(() => {}); } } };
  });
  const f = await fixture(); await f.controller.startApplication(); f.update.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('NEUTRAL_UPDATE_JOINED_DIAGNOSTIC')), 1000); });
    await expect(Promise.race([f.controller.updateApplication(), deadline])).resolves.toMatchObject({ applicationState: 'ready', revision: 5 });
    expect(reads).toBe(0); expect(closes).toBe(mode === 'pending-diagnostics' ? 1 : 0);
    expect(begin).toHaveBeenCalledWith(expect.any(String), true, 'update');
    expect(f.controller.updateObservation()).toMatchObject({ state: 'complete', phase: 'ready-commit' });
  } finally { if (timer) clearTimeout(timer); begin.mockRestore(); }
});


it('keeps the explicit update apply frontier and original failure after owning close', async () => {
  const f = await fixture(), failure = new Error('NEUTRAL_UPDATE_APPLY');
  await f.controller.startApplication();
  vi.spyOn(f.runtime, 'update').mockImplementationOnce(async (_candidate, beginApply) => { await beginApply(); throw failure; });
  f.expectCloseFailure(failure);
  await expect(f.controller.updateApplication()).rejects.toBe(failure);
  expect(f.controller.updateObservation()).toMatchObject({ state: 'failed', phase: 'apply' });
  await expect(f.controller.close()).rejects.toBe(failure);
  expect(f.controller.updateObservation()).toMatchObject({ state: 'failed', phase: 'apply' });
});

it('restores the original Ready revision under the same claim after a prepared rollout fails', async () => {
  const f = await fixture();
  const { entrypoint, source } = await prepareSource(f.root);
  await mkdir(join(source, 'node_modules'));
  const serving = await f.controller.startApplication();
  const original = await f.readRetainedState();
  if (!original?.applicationExecution) throw new Error('Missing serving fixture revision');
  const failure = new Error('LOCAL_APPLICATION_UPDATE_ROLLED_BACK');
  // The real provider exercises private listener readiness and retirement in
  // its own fixture. Here it reports the incumbent receipts to the actual CAS.
  vi.mocked(applicationLocalRolledBackProcesses).mockImplementationOnce(cause => {
    expect(cause).toBe(failure);
    return f.processes;
  });
  vi.spyOn(f.runtime, 'update').mockImplementationOnce(async (_candidate, beginApply) => {
    await beginApply();
    await expect(f.controller.status()).resolves.toMatchObject({ applicationState: 'updating', revision: serving.revision + 1 });
    throw failure;
  });
  await expect(f.controller.updateApplication({ preparedEntrypoint: entrypoint })).rejects.toBe(failure);
  await expect(f.controller.status()).resolves.toMatchObject({ applicationState: 'ready', revision: serving.revision + 2 });
  const restored = await f.readRetainedState();
  expect(restored?.selectionDigest).toBe(original.selectionDigest);
  expect(restored?.applicationExecution).toEqual(original.applicationExecution);
  expect(f.adoptSourceRevision).not.toHaveBeenCalled();
  f.update.resolve();
  await expect(f.controller.updateApplication({ preparedEntrypoint: entrypoint }))
    .resolves.toMatchObject({ applicationState: 'ready', revision: serving.revision + 4 });
  expect(f.adoptSourceRevision).toHaveBeenCalledExactlyOnceWith(f.preparedSelections[1]);
});


it('keeps the running explicit update observation until a queued update actually starts', async () => {
  let preparing = false, refreshes = 0;
  const first = deferred(), second = deferred();
  const f = await fixture('dead', undefined, false, undefined, undefined, undefined, async () => {
    if (preparing) { refreshes++; await (refreshes === 1 ? first : second).promise; }
  });
  await f.controller.startApplication(); preparing = true; f.update.resolve();
  const one = f.controller.updateApplication();
  await vi.waitFor(() => expect(refreshes).toBe(1));
  const two = f.controller.updateApplication();
  try {
    await new Promise(resolve => setImmediate(resolve));
    expect(refreshes).toBe(1);
    expect(f.controller.updateObservation()).toMatchObject({ state: 'active', phase: 'preparation' });
    first.resolve(); expect(await one).toMatchObject({ revision: 5, applicationState: 'ready' });
    await vi.waitFor(() => expect(refreshes).toBe(2));
    expect(f.controller.updateObservation()).toMatchObject({ state: 'active', phase: 'preparation',
      compilation: { phases: [{ phase: 'issuer', calls: 1, active: 1 }, { phase: 'refresh', calls: 1, active: 1 }] } });
    second.resolve(); expect(await two).toMatchObject({ revision: 7, applicationState: 'ready' });
    expect(f.controller.updateObservation()?.state).toBe('complete');
  } finally { first.resolve(); second.resolve(); await Promise.allSettled([one, two]); }
});
it('keeps joining close while an explicit update preparation is held', async () => {
  let preparing = false; const held = deferred();
  const f = await fixture('dead', undefined, false, undefined, undefined, undefined, async () => { if (preparing) await held.promise; });
  await f.controller.startApplication(); preparing = true;
  const updating = f.controller.updateApplication().catch(cause => cause);
  await vi.waitFor(() => expect(f.controller.updateObservation()?.phase).toBe('preparation'));
  let settled = false;
  const closing = f.controller.close().then(() => { settled = true; return undefined; }, cause => { settled = true; return cause; });
  try {
    await new Promise(resolve => setImmediate(resolve)); expect(settled).toBe(false);
    expect(f.controller.closeObservation()).toMatchObject({ state: 'closing', stage: 'pending-operations' });
    expect(f.controller.updateObservation()).toMatchObject({ state: 'active', phase: 'preparation' });
  } finally { held.resolve(); f.update.resolve(); }
  expect(await updating).toMatchObject({ message: 'LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED' });
  const closeFailure = await closing; if (closeFailure !== undefined) f.expectCloseFailure(closeFailure);
  expect(settled).toBe(true);
  expect(f.controller.updateObservation()?.state).toBe('failed');
});

it('retires a source-registered generation only after real Ready commits, never while update apply is pending or failed', async () => {
  let readState: () => Promise<LocalNativeOperationState | undefined> = async () => undefined;
  const retire = vi.fn(async () => { expect((await readState())?.applicationExecution?.state).toBe('ready'); });
  const f = await fixture('dead', undefined, false, undefined, undefined, undefined, undefined, retire);
  readState = f.readRetainedState;
  expect(await f.controller.startApplication()).toMatchObject({ applicationState: 'ready' });
  expect(retire).toHaveBeenCalledTimes(1);
  expect((await f.readRetainedState())?.applicationExecution?.state).toBe('ready');
  const updating = f.controller.updateApplication();
  await vi.waitFor(async () => expect((await f.readRetainedState())?.applicationExecution?.state).toBe('updating'));
  expect(retire).toHaveBeenCalledTimes(1); f.update.resolve();
  expect(await updating).toMatchObject({ applicationState: 'ready' }); expect(retire).toHaveBeenCalledTimes(2);
  const cause = new Error('neutral-apply-failed');
  vi.spyOn(f.runtime, 'update').mockImplementationOnce(async (_candidate, beginApply) => { await beginApply(); throw cause; });
  f.expectCloseFailure(cause); await expect(f.controller.updateApplication()).rejects.toBe(cause);
  expect(retire).toHaveBeenCalledTimes(2);
});

it.each(['cas-conflict', 'claim-lost'] as const)('keeps root retirement uncalled when real Ready commit fails at %s', async mode => {
  const retire = vi.fn(async () => {});
  const f = await fixture('dead', undefined, false, undefined, undefined, undefined, undefined, retire, mode);
  const failure: unknown = await f.controller.startApplication().then(() => undefined, cause => cause);
  expect(failure).toBeInstanceOf(Error); expect(String(failure)).toContain(mode === 'cas-conflict' ? 'CAS_CONFLICT' : 'CLAIM_LOST');
  f.expectCloseFailure(failure); expect(retire).not.toHaveBeenCalled();
});

it('retains initial process counts without replacing a startup failure', async () => {
  const f = await fixture();
  const released = deferred();
  const cause = new Error('neutral-initial-apply-failure');
  let initialProcesses: NonNullable<ApiLocalNativeStartupObservation['initialProcesses']> = Object.freeze({ selected: 3, pending: 1, spawned: 2, ready: 1, joined: 0, noSpawn: 0 });
  vi.mocked(executor.runApiLocalApplicationFreshCapability).mockImplementationOnce(async (_capability, options) => {
    options.observeInitialProcesses?.(() => initialProcesses);
    await released.promise;
    options.observeInitialProcesses?.(undefined);
    throw cause;
  });
  const startup = f.controller.startApplication().catch(error => error);
  try {
    await vi.waitFor(() => expect(f.controller.startupObservation()).toMatchObject({
      state: 'running', phase: 'application-start', initialProcesses,
    }));
  } finally { released.resolve(); }
  expect(await startup).toBe(cause);
  expect(await f.controller.failed).toBe(cause);
  const failed = f.controller.startupObservation();
  initialProcesses = Object.freeze({ ...initialProcesses, spawned: 0, ready: 0, joined: 2 });
  expect(f.controller.startupObservation()).toEqual(failed);
  expect(failed?.initialProcesses).toMatchObject({ spawned: 2, ready: 1, joined: 0 });
  await f.controller.close();
  expect(f.controller.startupObservation()).toEqual(failed);
});

it('projects closed root and clean-fallback diagnostics through the real public update observation getter', async () => {
  const roots = { state: 'open' as const, boundRoots: 2, pendingPreparations: 0, servingRoots: 1, retiredRoots: 3,
    pinCapFallbacks: 1, candidateCapFallbacks: 0, lastCleanFallback: 'pin-capacity' as const }; // typecast: Closed neutral diagnostic classes, no execution grant.
  const f = await fixture('dead', undefined, false, undefined, undefined, undefined,
    async () => recordLocalRuntimeRootReferenceObservation(roots));
  await f.controller.startApplication(); const updating = f.controller.updateApplication();
  await vi.waitFor(() => expect(f.controller.updateObservation()).toMatchObject({ state: 'active', phase: 'apply',
    compilation: { generationRoots: roots } }));
  f.update.resolve(); await updating;
  expect(f.controller.updateObservation()).toMatchObject({ state: 'complete', compilation: { generationRoots: roots } });
});

it('preserves durable Ready and reports a serving failure if the retirement callback throws after CAS', async () => {
  const cause = new Error('neutral-post-cas-reproof-refusal');
  const retire = vi.fn(async () => { throw cause; });
  const f = await fixture('dead', undefined, false, undefined, undefined, undefined, undefined, retire);
  f.expectCloseFailure(cause); await expect(f.controller.startApplication()).rejects.toBe(cause);
  expect(retire).toHaveBeenCalledOnce();
  expect((await f.readRetainedState())?.applicationExecution?.state).toBe('ready');
});

// Source-only controller tracer: actual controller/authority/SQLite and update
// queue; compiler candidate and provider runtime are explicit inert seams.
it('routes a private primed query body update through the same controller apply and Ready queue without cold issuance',async()=>{
 const events:string[]=[];queryTracerFixture={events};const f=await fixture();
 await expect(primeLocalNativeQueryDevController(f.controller,'query.neutral')).rejects.toThrow('CHECKPOINT_REQUIRED');
 await f.controller.startApplication();const cold=f.issuanceCount();
 await expect(primeLocalNativeQueryDevController(f.controller,'query.neutral')).resolves.toEqual({processId:12345});
 expect(events).toEqual(['prime:query.neutral']);
 const update=updateLocalNativeQueryDevController(f.controller,'query.neutral','NEUTRAL_EDIT');
 await vi.waitFor(()=>expect(f.controller.updateObservation()?.phase).toBe('apply'));
 expect(f.issuanceCount()).toBe(cold);expect(events).toEqual(['prime:query.neutral','prime:query.neutral','request:NEUTRAL_EDIT','prepare','select']);
 expect(f.controller.updateObservation()?.refreshSelection).toEqual({ kind: 'query-body', selection: 'explicit' });
 expect((await f.readRetainedState())?.applicationExecution?.state).toBe('updating');
 f.update.resolve();await expect(update).resolves.toMatchObject({applicationState:'ready',revision:5});
 expect(f.controller.updateObservation()?.state).toBe('complete');
});
it('refuses copied controllers, oversized bodies and ordinary issuers before selecting warm compiler work',async()=>{
 const f=await fixture();await f.controller.startApplication();
 await expect(primeLocalNativeQueryDevController({...f.controller},'query.neutral')).rejects.toThrow('CHECKPOINT_REQUIRED');
 await expect(updateLocalNativeQueryDevController(f.controller,'query.neutral','x'.repeat(4*1024*1024+1))).rejects.toThrow('CHECKPOINT_REQUIRED');
 await expect(primeLocalNativeQueryDevController(f.controller,'query.neutral')).rejects.toThrow('check=origin');
 expect((await f.controller.status())?.applicationState).toBe('ready');
});
it('serializes a second private query update behind the first apply and uses the same live controller',async()=>{
 const events:string[]=[];queryTracerFixture={events};const f=await fixture();await f.controller.startApplication();const cold=f.issuanceCount();
 const one=updateLocalNativeQueryDevController(f.controller,'query.neutral','ONE');
 await vi.waitFor(()=>expect(f.controller.updateObservation()?.phase).toBe('apply'));
 const two=updateLocalNativeQueryDevController(f.controller,'query.neutral','TWO');
 await new Promise<void>(r=>setImmediate(r));expect(events.filter(s=>s.startsWith('request:'))).toEqual(['request:ONE']);
 f.update.resolve();await one;await expect(two).resolves.toMatchObject({applicationState:'ready',revision:7});
 expect(events.filter(s=>s.startsWith('request:'))).toEqual(['request:ONE','request:TWO']);expect(f.issuanceCount()).toBe(cold);
});
it('joins close during a held private query preparation and starts no later apply effects',async()=>{
 const request=deferred(),entered=deferred(),events:string[]=[];queryTracerFixture={events,duringRequest:async()=>{entered.resolve();await request.promise;}};
 const f=await fixture();await f.controller.startApplication();const apply=vi.spyOn(f.runtime,'update');
 const update=updateLocalNativeQueryDevController(f.controller,'query.neutral','HELD').catch(cause=>cause);await entered.promise;
 let done=false;const closing=f.controller.close().then(()=>{done=true;return undefined;},cause=>{done=true;return cause;});
 try{await new Promise<void>(r=>setImmediate(r));expect(done).toBe(false);expect(apply).not.toHaveBeenCalled();
  request.resolve();const failure=await update;expect(failure).toBeInstanceOf(Error);if(!(failure instanceof Error))throw Error('NEUTRAL_FAILURE');expect(failure.message).toBe('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
  const closed=await closing;expect(closed).toBe(failure);f.expectCloseFailure(failure);expect(apply).not.toHaveBeenCalled();
 }finally{request.resolve();const closed=await closing;if(closed)f.expectCloseFailure(closed);}
});

it('the M2 observer accepts the genuine active Ready frontier with its owned activation record',async()=>{
 const f=await fixture();await f.controller.startApplication();
 const state=await f.readRetainedState();if(!state)throw Error('NEUTRAL_STATE');
 expect(state.pending?.epoch).toBe(state.epoch);
 // OS birth is explicitly inert here; this test qualifies the authority-row
 // shape only, never a real incarnation or signal capability.
 const nodes=state.applicationExecution?.processes.map(p=>p.nodeId)??[];
 if(nodes.length!==1 || !nodes[0])throw Error('NEUTRAL_ONE_PROCESS');
 // Reuse the actual same-lifetime row for a two-member observation-port vector;
 // do not invent a public callback or alter its epoch/pending/frontier fields.
 const pair={...state,applicationExecution:{...state.applicationExecution,state:'ready' as const,epoch:state.epoch??0,workloadDigest:state.applicationExecution?.workloadDigest??'',processes:[
  {...state.applicationExecution?.processes[0],nodeId:'query.alpha',pid:12001,healthUrl:'http://127.0.0.1:1/ready',configurationDigest:state.applicationExecution?.processes[0]?.configurationDigest??''},
  {...state.applicationExecution?.processes[0],nodeId:'query.beta',pid:12002,healthUrl:'http://127.0.0.1:2/ready',configurationDigest:state.applicationExecution?.processes[0]?.configurationDigest??''},
 ]}};
 const observer=createM2ReadyIncarnationObserver({readState:async()=>pair,assertCurrent:async()=>{expect((await f.controller.status())?.applicationState).toBe('ready');},observeBirth:async pid=>({pid,seconds:100,microseconds:0})});
 if(!state.pending)throw Error('NEUTRAL_ACTIVATION_REQUIRED');
 const captured=await observer.capture(['query.alpha','query.beta']).catch(()=>undefined);
 expect(captured?.activationId).toBe(state.pending.id);
});

it('refuses missing or invalid fixed-compiler PID observation without any process probe',async()=>{
 queryTracerFixture={events:[],processId:0};const f=await fixture();await f.controller.startApplication();
 await expect(primeLocalNativeQueryDevController(f.controller,'query.neutral')).rejects.toThrow('CHECKPOINT_REQUIRED');
 expect((await f.controller.status())?.applicationState).toBe('ready');
});

it.each([
  { kind: 'artifact-only', count: 1 },
  { kind: 'structural', reason: 'input-closure' },
  { kind: 'structural', reason: 'private-inputs' },
] as const)('observes the selected compiler route before entering apply (%j)', async selection => {
  const entered = deferred(), finish = deferred();
  artifactRefreshFixture = async refresh => {
    await refresh.assertCurrent();
    refresh.observe?.(selection);
    entered.resolve();
    await finish.promise;
    await refresh.assertCurrent();
  };
  const f = await fixture();
  await f.controller.startApplication();
  const originalIssuances = f.issuanceCount();
  const updating = f.controller.updateApplication();
  try {
    await entered.promise;
    expect(f.controller.updateObservation()).toMatchObject({ refreshSelection: selection, phase: 'preparation' });
    expect(await f.controller.status()).toMatchObject({ applicationState: 'ready', revision: 3 });
  } finally {
    finish.resolve();
    f.update.resolve();
  }
  await expect(updating).resolves.toMatchObject({ applicationState: 'ready', revision: 5 });
  expect(f.issuanceCount()).toBe(originalIssuances);
});

it('preserves an artifact preparation failure and the serving revision', async () => {
  const failure = new Error('NEUTRAL_ARTIFACT_PROOF_REFUSED');
  artifactRefreshFixture = async refresh => {
    refresh.observe?.({ kind: 'artifact-only', count: 1 });
    throw failure;
  };
  const f = await fixture();
  await f.controller.startApplication();
  const originalIssuances = f.issuanceCount();
  await expect(f.controller.updateApplication()).rejects.toBe(failure);
  expect(f.issuanceCount()).toBe(originalIssuances);
  expect(await f.controller.status()).toMatchObject({ applicationState: 'ready', revision: 3 });
  expect(f.controller.updateObservation()).toMatchObject({ state: 'failed', phase: 'preparation',
    refreshSelection: { kind: 'artifact-only', count: 1 } });
});

it('close joins a pending source refresh before any apply', async () => {
  const request = deferred(), entered = deferred();
  artifactRefreshFixture = async refresh => {
    await refresh.assertCurrent();
    entered.resolve();
    await request.promise;
  };
  const f = await fixture();
  await f.controller.startApplication();
  const apply = vi.spyOn(f.runtime, 'update');
  const updating = f.controller.updateApplication().catch(cause => cause);
  await entered.promise;
  let joined = false;
  const closing = f.controller.close().then(() => { joined = true; return undefined; }, cause => { joined = true; return cause; });
  await Promise.resolve();
  expect(joined).toBe(false);
  request.resolve();
  f.update.resolve();
  expect(await updating).toMatchObject({ message: 'LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED' });
  const failure = await closing;
  if (failure !== undefined) f.expectCloseFailure(failure);
  expect(joined).toBe(true);
  expect(apply).not.toHaveBeenCalled();
});

// Inert diagnostic transport for this API/authority fixture. The separate
// admission-observation-sink suite executes the real writer/codec on owned files.
// Avoid unrelated emitted detached Workers and asynchronous teardown here.
vi.mock('../src/local-native-admission-observation-sink.js',async original=>({
 ...await original<typeof import('../src/local-native-admission-observation-sink.js')>(),
 beginLocalNativeAdmissionObservationSink:()=>{
  let closed=false,captures=0;
  const view=():import('../src/local-native-admission-observation-sink.js').LocalNativeAdmissionObservationSinkStatus=>Object.freeze({state:closed?'closed':'active',reason:'none',snapshotsAccepted:captures,snapshotsRejected:0,latestSequence:captures,historyRecords:0,historyBytes:0,historyDropped:0,historyCapped:false,flushed:closed});
  return{ready:Promise.resolve(),sink:{capture(){if(!closed)captures++;},status:view,async close(){closed=true;return view();}}};
 },
}));

it('controlled process host restart returns new Ready after the inert owned replacement joins', async () => {
  const f = await fixture();
  const before = await f.controller.startApplication();
  const first = f.runtime.processes[0]; if (!first) throw Error('Missing neutral process');
  const entered = deferred(), joined = deferred();
  const restart = vi.spyOn(f.runtime, 'restartHost').mockImplementation(async nodeId => {
    expect(nodeId).toBe(first.nodeId); entered.resolve(); await joined.promise;
    return f.runtime.processes.map(value => value.nodeId === nodeId ? { ...value, pid: value.pid + 100 } : value);
  });
  const action = f.controller.restartApplicationHost({ nodeId: first.nodeId, expectedReadyRevision: before.revision });
  await entered.promise;
  expect(await f.controller.status()).toMatchObject({ applicationState: 'updating', revision: before.revision + 1 });
  let returned = false; void action.then(() => { returned = true; }); await Promise.resolve(); expect(returned).toBe(false);
  joined.resolve(); const after = await action;
  expect(after).toMatchObject({ operationId: before.operationId, applicationState: 'ready', revision: before.revision + 2, endpoints: before.endpoints });
  const stored = await f.readRetainedState();
  expect(stored?.applicationExecution?.processes.find(value => value.nodeId === first.nodeId)?.pid).toBe(first.pid + 100);
  await expect(f.controller.restartApplicationHost({ nodeId: first.nodeId, expectedReadyRevision: before.revision })).rejects.toThrow('READY_CHANGED');
  expect(restart).toHaveBeenCalledOnce();
});

it('controlled process host restart validates Ready after queued source updates, before replacement', async () => {
  const f = await fixture(); const before = await f.controller.startApplication();
  const first = f.runtime.processes[0]; if (!first) throw Error('Missing neutral process');
  const restart = vi.spyOn(f.runtime, 'restartHost');
  const update = f.controller.updateApplication();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ applicationState: 'updating' }));
  const action = f.controller.restartApplicationHost({ nodeId: first.nodeId, expectedReadyRevision: before.revision }).catch(cause => cause);
  f.update.resolve(); expect(await update).toMatchObject({ applicationState: 'ready', revision: before.revision + 2 });
  expect(await action).toMatchObject({ message: 'LOCAL_APPLICATION_HOST_RESTART_READY_CHANGED' });
  expect(restart).not.toHaveBeenCalled();
});

it('controlled process host restart close cancels intent but still joins the accepted replacement', async () => {
  const f = await fixture(); const before = await f.controller.startApplication();
  const first = f.runtime.processes[0]; if (!first) throw Error('Missing neutral process');
  const entered = deferred(), joined = deferred();
  vi.spyOn(f.runtime, 'restartHost').mockImplementation(async () => { entered.resolve(); await joined.promise; return f.runtime.processes; });
  const action = f.controller.restartApplicationHost({ nodeId: first.nodeId, expectedReadyRevision: before.revision }).catch(cause => cause);
  await entered.promise;
  let closed = false;
  const closing = f.controller.close().then(() => { closed = true; return undefined; }, cause => { closed = true; return cause; });
  await Promise.resolve(); expect(closed).toBe(false);
  joined.resolve(); const failed = await action;
  expect(failed).toBeInstanceOf(Error);
  const failure = await closing; if (failure !== undefined) f.expectCloseFailure(failure);
  expect(closed).toBe(true);
});


it('fences private keep readback to the live Ready owner and joins it without creating an issued snapshot', async () => {
  const f = await fixture();
  await expect(f.controller.artifactKeepSet()).rejects.toThrow('KEEP_SET_UNAVAILABLE');
  expect(f.artifactKeepSet).not.toHaveBeenCalled();
  await f.controller.startApplication();
  await expect(f.controller.artifactKeepSet()).rejects.toThrow('NEUTRAL_KEEP_METADATA_UNAVAILABLE');
  expect(await f.controller.status()).toMatchObject({ applicationState: 'ready' });
  const update = f.controller.updateApplication();
  await vi.waitFor(async () => expect(await f.controller.status()).toMatchObject({ applicationState: 'updating' }));
  await expect(f.controller.artifactKeepSet()).rejects.toThrow('KEEP_SET_UNAVAILABLE');
  expect(f.artifactKeepSet).toHaveBeenCalledTimes(1);
  f.update.resolve(); await update;
  const entered = deferred(), read = deferred();
  f.artifactKeepSet.mockImplementationOnce(async () => { entered.resolve(); await read.promise; throw Error('NEUTRAL_KEEP_METADATA_UNAVAILABLE'); });
  const pending = f.controller.artifactKeepSet();
  const rejected = expect(pending).rejects.toThrow('NEUTRAL_KEEP_METADATA_UNAVAILABLE');
  await entered.promise;
  const closing = f.controller.close();
  try {
    // Keep readback holds the update queue, which the owning lifetime joins first.
    await vi.waitFor(() => expect(f.controller.closeObservation()).toMatchObject({ stage: 'pending-operations', pendingOwnerObservations: 1 }));
    expect(await f.controller.closeWithin(5)).toMatchObject({ outcome: 'close-incomplete' });
    read.resolve(); await rejected; await closing;
  } finally { read.resolve(); }
  await expect(f.controller.artifactKeepSet()).rejects.toThrow('CONTROLLER_RETIRED');
});


it('joins keep readback in the original update queue so a same-claim update cannot cross publication', async () => {
  const f = await fixture(); await f.controller.startApplication();
  const entered = deferred(), release = deferred();
  f.artifactKeepSet.mockImplementationOnce(async () => {
    entered.resolve(); await release.promise; throw Error('NEUTRAL_KEEP_METADATA_UNAVAILABLE');
  });
  const read = f.controller.artifactKeepSet();
  const refused = expect(read).rejects.toThrow('NEUTRAL_KEEP_METADATA_UNAVAILABLE');
  await entered.promise;
  const priorIssuance = f.issuanceCount();
  const update = f.controller.updateApplication();
  try {
    // With the prior unqueued ownerRead this update enters source issuance and
    // commits updating while metadata publication still uses the same claim.
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.issuanceCount()).toBe(priorIssuance);
    expect(await f.controller.status()).toMatchObject({ applicationState: 'ready' });
    release.resolve(); await refused;
    await vi.waitFor(() => expect(f.issuanceCount()).toBeGreaterThan(priorIssuance));
    f.update.resolve(); await update;
  } finally { release.resolve(); f.update.resolve(); await Promise.allSettled([read, update]); }
});


it.each(['updating', 'new-ready'] as const)('prevents a successful keep return crossing the final-currentness window into %s', async outcome => {
  const f = await fixture(); const initial = await f.controller.startApplication();
  const entered = deferred(), release = deferred();
  f.artifactKeepSet.mockImplementationOnce(async () => {
    f.onNextLifecycleCurrent(async () => { entered.resolve(); await release.promise; });
    return f.artifactSnapshot;
  });
  const read = f.controller.artifactKeepSet(); await entered.promise;
  const priorIssuance = f.issuanceCount();
  if (outcome === 'new-ready') f.update.resolve();
  const update = f.controller.updateApplication();
  try {
    // Removal control: old unqueued code allows issuance/update to run during
    // this FINAL authority await, including all the way through new Ready.
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(f.issuanceCount()).toBe(priorIssuance);
    expect(await f.controller.status()).toMatchObject({ applicationState: 'ready', revision: initial.revision });
    release.resolve(); expect(await read).toBe(f.artifactSnapshot);
    f.update.resolve(); const next = await update; expect(next.revision).toBeGreaterThan(initial.revision);
  } finally { release.resolve(); f.update.resolve(); await Promise.allSettled([read, update]); }
});
it('returns an unchanged Ready issued keep snapshot and preserves final authority failure', async () => {
  const f = await fixture(); const initial = await f.controller.startApplication();
  f.artifactKeepSet.mockResolvedValueOnce(f.artifactSnapshot);
  expect(await f.controller.artifactKeepSet()).toBe(f.artifactSnapshot);
  expect(await f.controller.status()).toMatchObject({ applicationState: 'ready', revision: initial.revision });
  f.artifactKeepSet.mockImplementationOnce(async () => {
    f.onNextLifecycleCurrent(async () => { throw Error('NEUTRAL_FINAL_OWNER_LOST'); });
    return f.artifactSnapshot;
  });
  await expect(f.controller.artifactKeepSet()).rejects.toThrow('NEUTRAL_FINAL_OWNER_LOST');
});
