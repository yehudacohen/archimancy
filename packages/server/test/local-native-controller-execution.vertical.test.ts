import { spawn } from 'node:child_process';
import {snapshotCompilerModuleRootRefusal} from '../../compiler/src/bundling/compiler-module-root-refusal.js';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApplicationLocalFixedCapacityHostPreflightObservation } from '@archimancy/deployment-alchemy/local-postgres';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { afterEach, expect, it, vi } from 'vitest';
import { recordCompilerProcessObservation,recordCompilerRuntimeFootprintObservation } from '../../compiler/src/pipeline/compilation-observation.js';
import * as observationSinks from '../src/local-native-admission-observation-sink.js';
import { createLocalNativeAdmissionObservationWriter } from '../src/local-native-admission-observation-writer.js';
import * as atomicOperations from '../src/local-native-atomic-operation-store.js';
import { createApiLocalNativeOperationAuthority } from '../src/local-native-compiler-issuer.js';
import { executeApiLocalNativeFreshCapability, runApiLocalApplicationFreshCapability } from '../src/local-native-execution-dispatch.js';
import { localApplicationStartFailure, openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';
import { createLocalNativeOperationAuthority, type LocalNativeFreshExecutionMaterialization, type LocalNativeFreshObserver,
  type LocalNativeSelectionIdentity, proposeLocalNativeV071Mapping } from '../src/local-native-operation-authority.js';

// Inert composition seams only. The real atomic store/authority execute their
// claim and revision protocol in disposable SQLite storage; no compiler worker,
// Docker, provider SQL or credential reads.
vi.mock('../src/local-native-compiler-issuer.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/local-native-compiler-issuer.js')>(),
  createApiLocalNativeOperationAuthority: vi.fn(),
}));
vi.mock('../src/local-native-execution-dispatch.js', () => ({ executeApiLocalNativeFreshCapability: vi.fn(),
  runApiLocalApplicationFreshCapability: vi.fn() }));

const roots: string[] = [];
const controllers: Array<Awaited<ReturnType<typeof openApiLocalNativeOperationController>>> = [];
afterEach(async () => {
  for (const controller of controllers.splice(0)) await controller.close();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

async function fixture(environment: 'fresh' | 'retained' = 'fresh', issueWait?: Promise<void>, outputReuse: boolean | 'root-query-body' = false, duringIssue?: () => void) {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-controller-fresh-'));
  roots.push(root);
  const digest = `sha256:${'a'.repeat(64)}`;
  const resources = {
    implementationId: 'native-pg', context: 'explicit-test-context',
    containerName: 'native-pg', volumeName: 'native-pg-data', image: `registry.example/postgres@${digest}`, port: 25431,
    credentialFile: join(root, 'artifacts', 'native-pg', 'administrator-password'),
    runtimeBootstrap: { credentialFile: join(root, 'artifacts', 'native-pg', 'runtime-password'),
      scriptFile: join(root, 'artifacts', 'native-pg', 'runtime-bootstrap.sh') },
  };
  const materialization: LocalNativeFreshExecutionMaterialization = {
    apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1', selectedPlanDigest: digest,
    requirementsDigest: digest, runtimeConnections: [], localPostgres: [{ implementationId: resources.implementationId,
      configurationDigest: digest, resources, administratorCredential: { source: 'generated' }, runtimeCredential: { source: 'generated' } }],
  };
  let changed = false, issueCalls = 0;
  let hostProbe: ApplicationLocalFixedCapacityHostPreflightObservation | undefined;
  const selection: LocalNativeSelectionIdentity = {
    application: 'controller-test', profile: 'local', selectedPlanDigest: digest, applicationPlanDigest: digest,
    physicalResourceIds: ['native-pg.container', 'native-pg.data'], requirementsDigest: digest, cohortDigest: digest,
    executionMaterializationDigest: digestApplicationDeploymentValue(materialization),
    freshObservation: { genericSupervisorRecordPaths: [join(root, 'generic-supervisor-state.json')] },
    members: [{ graphNodeId: 'provider.database', bindingId: 'binding:database', implementationId: 'native-pg',
      configurationDigest: digest, physicalDeclarationDigest: digest,
      physical: { image: resources.image, dockerContext: resources.context, containerName: resources.containerName,
        volumeName: resources.volumeName, loopbackPort: resources.port, artifactRoot: join(root, 'artifacts', 'native-pg') },
      administratorCredentialSource: { source: 'generated' }, runtimeCredentialSource: { source: 'generated' } }],
  };
  const observe = vi.fn<LocalNativeFreshObserver['observe']>(async () => ({
    apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1',
    observedAt: new Date().toISOString(),
    checks: ['artifact-roots', 'containers', 'generic-supervisor-records', 'host-ports', 'retained-volumes'],
    implementations: ['native-pg'], genericSupervisorRecordPaths: selection.freshObservation.genericSupervisorRecordPaths,
    daemonContexts: [{ context: resources.context, daemonId: 'inert-daemon' }], collisions: [],
  }));
  const closeCompiler = vi.fn(async () => {}),retireCompilerWriters=vi.fn(async()=>{});
  vi.mocked(createApiLocalNativeOperationAuthority).mockImplementation(store => {
    const authority = createLocalNativeOperationAuthority(store, {
      async issue(operationId) {
        issueCalls++; duringIssue?.(); if (issueWait) await issueWait;
        return { operationId, selection: changed ? { ...selection, profile: 'changed' } : selection,
          migration: proposeLocalNativeV071Mapping({ environment }), executionMaterialization: materialization };
      },
    }, environment === 'fresh' ? { observe } : undefined);
    return { ...authority,
      bindProtectedCredentialSources() { throw new Error('NEUTRAL_CREDENTIAL_BINDING_UNUSED'); },
      protectedCredentialStatus: () => [],
      fixedCapacityHostProbeObservation: () => hostProbe, retireCompilerWriters, closeCompiler, adoptSourceRevision: vi.fn(), async admittedDiscovery() { throw new Error('NEUTRAL_DISCOVERY_UNUSED'); }, async runtimeConnections() { return []; }, async retainedRuntimeCapabilities() { return []; } };
  });
  vi.mocked(executeApiLocalNativeFreshCapability).mockImplementation(async (capability, input) => {
    expect(input.stateRoot).toBe(join(root, 'authority'));
    expect(capability.authority).toMatchObject({ operationId: 'development', revision: 2,
      migration: { state: 'fresh-activated' }, pending: { epoch: capability.lease.epoch } });
    expect('release' in capability.lease).toBe(false);
    await capability.lease.assertCurrent();
    const pending = await capability.lease.readRecord('local-native-operation/v1alpha1');
    expect(pending?.revision).toBe(2);
    return { receipt: { apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
      retainedIdentityDigest: `sha256:${'b'.repeat(64)}`, implementations: ['native-pg'] }, runtimeEnvironment: [] };
  });
  const reuseOptions: Pick<Parameters<typeof openApiLocalNativeOperationController>[0], 'localRuntimeOutputReuse' | 'localDevQueryRefresh'> =
    outputReuse === 'root-query-body' ? { localRuntimeOutputReuse: 'eligible-http-and-query', localDevQueryRefresh: 'root-query-body' }
      : outputReuse ? { localRuntimeOutputReuse: 'eligible-http' } : {};
  const options = { operationId: 'development', application: 'controller-test', entrypoint: 'unused-inert-source.ts',
    compositionName: 'application', profile: 'local', stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'),
    releasedSnapshotRoot: join(root, 'released-v071'), configurationEnvironment: {}, environment,
    genericSupervisorRecordPaths: selection.freshObservation.genericSupervisorRecordPaths, apiOwner: 'inert-api-owner',
    ...reuseOptions };
  const controller = await openApiLocalNativeOperationController(options);
  controllers.push(controller);
  return { controller, options, root, observe, retireCompilerWriters, closeCompiler, issueCalls: () => issueCalls, setHostProbe(value: ApplicationLocalFixedCapacityHostPreflightObservation) { hostProbe = value; }, changeSelection() { changed = true; } };
}

it('keeps admission/status effect-free then dispatches privately under one atomic claim', async () => {
  const { controller, observe } = await fixture();
  const blocked = await controller.admit();
  expect(blocked).toMatchObject({ revision: 1, phase: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
  const { admissionObservation, admissionObservationPersistence, ...stateProjection } = blocked;
  expect(['active', 'closed', 'unavailable']).toContain(admissionObservationPersistence?.state);
  // A diagnostic status snapshot is not an awaited flush receipt.
  expect(admissionObservation?.state).toBe('complete');
  expect(await controller.status()).toEqual(stateProjection);
  expect(executeApiLocalNativeFreshCapability).not.toHaveBeenCalled();
  expect(observe).not.toHaveBeenCalled();
  const ready = await controller.executeFresh();
  expect(ready).toEqual({ apiVersion: 'archimancy.developmentLocalOperationAdmission/v1alpha1',
    operationId: 'development', revision: 3, phase: 'ready' });
  expect(await controller.status()).toEqual(ready);
  expect(await controller.executeFresh()).toEqual(ready);
  expect(executeApiLocalNativeFreshCapability).toHaveBeenCalledOnce();
  expect(observe).toHaveBeenCalledOnce();
  expect(JSON.stringify(ready)).not.toMatch(/credential|lease|epoch|localPostgres|receipt/);
});

it('cannot activate a retained controller even if caller-owned options change', async () => {
  const { controller, options } = await fixture('retained');
  Object.assign(options, { environment: 'fresh' });
  await expect(controller.executeFresh()).rejects.toThrow('FRESH_ACTIVATION_INELIGIBLE');
  expect(executeApiLocalNativeFreshCapability).not.toHaveBeenCalled();
});

it('rechecks selected source before dispatch rather than accepting prior admission', async () => {
  const { controller, changeSelection } = await fixture();
  await controller.admit(); changeSelection();
  await expect(controller.executeFresh()).rejects.toThrow('SELECTION_CHANGED');
  expect(executeApiLocalNativeFreshCapability).not.toHaveBeenCalled();
});

it('keeps interrupted dispatch unknown and never replays the provider callback', async () => {
  const { controller } = await fixture();
  vi.mocked(executeApiLocalNativeFreshCapability).mockRejectedValueOnce(new Error('inert-dispatch-interruption'));
  await expect(controller.executeFresh()).rejects.toThrow('inert-dispatch-interruption');
  await expect(controller.status()).rejects.toThrow('FRONTIER_UNRESOLVED');
  await expect(controller.executeFresh()).rejects.toThrow('FRONTIER_UNRESOLVED');
  expect(executeApiLocalNativeFreshCapability).toHaveBeenCalledOnce();
});

it('does not publish ready after an invalid provider receipt', async () => {
  const { controller } = await fixture();
  vi.mocked(executeApiLocalNativeFreshCapability).mockResolvedValueOnce({
    receipt: { apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1', retainedIdentityDigest: 'invalid', implementations: ['foreign'] },
    runtimeEnvironment: [],
  });
  await expect(controller.executeFresh()).rejects.toThrow();
  await expect(controller.status()).rejects.toThrow('FRONTIER_UNRESOLVED');
});

it('captures configured source/state coordinates before opening the store', async () => {
  const { options, root } = await fixture();
  const opening = openApiLocalNativeOperationController(options);
  Object.assign(options, { stateRoot: join(root, 'foreign-state'), operationId: 'foreign-operation',
    environment: 'retained', profile: 'foreign-profile' });
  const controller = await opening;
  controllers.push(controller);
  expect(vi.mocked(createApiLocalNativeOperationAuthority).mock.calls.at(-1)?.[1])
    .toMatchObject({ operationId: 'development', profile: 'local', environment: 'fresh', stateRoot: join(root, 'authority') });
  expect(await controller.executeFresh()).toMatchObject({ operationId: 'development', phase: 'ready', revision: 3 });
});

it('reopens ready state without another provider dispatch', async () => {
  const { controller, options } = await fixture();
  const ready = await controller.executeFresh();
  await controller.close();
  const reopened = await openApiLocalNativeOperationController({ ...options, environment: 'retained', apiOwner: 'inert-api-restart' });
  controllers.push(reopened);
  const admitted = await reopened.admit();
  expect(admitted).toMatchObject(ready);
  expect(admitted.admissionObservation).toMatchObject({ state: 'complete', phases: [{ phase: 'issuer', calls: 1, active: 0, failures: 0 }] });
  expect(reopened.admissionObservation()?.state).toBe('complete');
  expect(await reopened.status()).toEqual(ready);
  expect(executeApiLocalNativeFreshCapability).toHaveBeenCalledOnce();
  await expect(reopened.executeFresh()).rejects.toThrow('FRESH_ACTIVATION_INELIGIBLE');
});

it('reopens an interrupted frontier as unknown without provider replay', async () => {
  const { controller, options } = await fixture();
  vi.mocked(executeApiLocalNativeFreshCapability).mockRejectedValueOnce(new Error('inert-dispatch-interruption'));
  await expect(controller.executeFresh()).rejects.toThrow('inert-dispatch-interruption');
  await controller.close();
  const reopened = await openApiLocalNativeOperationController({ ...options, apiOwner: 'inert-api-restart' });
  controllers.push(reopened);
  await expect(reopened.admit()).rejects.toThrow('FRONTIER_UNRESOLVED');
  await expect(reopened.executeFresh()).rejects.toThrow('FRONTIER_UNRESOLVED');
  expect(executeApiLocalNativeFreshCapability).toHaveBeenCalledOnce();
});

it('closes newly opened operation storage when source-owned authority setup fails', async () => {
  const { options } = await fixture();
  const open = atomicOperations.openLocalNativeAtomicOperationStore;
  const close = vi.fn();
  vi.spyOn(atomicOperations, 'openLocalNativeAtomicOperationStore').mockImplementation(async (...args) => {
    const store = await open(...args);
    return { ...store, close() { close(); store.close(); } };
  });
  vi.mocked(createApiLocalNativeOperationAuthority).mockImplementationOnce(() => { throw new Error('inert-invalid-source'); });
  await expect(openApiLocalNativeOperationController(options)).rejects.toThrow('inert-invalid-source');
  expect(close).toHaveBeenCalledOnce();
  expect(executeApiLocalNativeFreshCapability).not.toHaveBeenCalled();
});

function deferred() {
  let resolve: () => void = () => { throw new Error('Deferred fixture was not initialized'); };
  const promise = new Promise<void>(ready => { resolve = ready; });
  return { promise, resolve };
}

it('joins active dispatch and claim retirement before closing storage and rejects late work', async () => {
  const { controller, options } = await fixture();
  const original = vi.mocked(executeApiLocalNativeFreshCapability).getMockImplementation();
  if (!original) throw new Error('Expected source-owned fixture executor');
  const entered = deferred(), finish = deferred();
  vi.mocked(executeApiLocalNativeFreshCapability).mockImplementationOnce(async (capability, input) => {
    entered.resolve();
    await finish.promise;
    // The controller is retiring, but the accepted claim must remain current
    // until its provider callback and authority completion have been joined.
    await capability.lease.assertCurrent();
    return original(capability, input);
  });
  const dispatch = controller.executeFresh();
  await entered.promise;
  const close = controller.close();
  expect(controller.close()).toBe(close);
  await expect(controller.admit()).rejects.toThrow('CONTROLLER_RETIRED');
  await expect(controller.executeFresh()).rejects.toThrow('CONTROLLER_RETIRED');
  await expect(controller.runtimeConnections()).rejects.toThrow('CONTROLLER_RETIRED');
  let closed = false;
  const closingResult = close.then(() => { closed = true; }, error => { closed = true; return error; });
  await Promise.resolve();
  expect(closed).toBe(false);
  finish.resolve();
  const failure = await dispatch.catch(error => error);
  expect(failure).toMatchObject({ message: 'LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED' });
  expect(await closingResult).toBe(failure);
  const retired = controllers.indexOf(controller);
  if (retired >= 0) controllers.splice(retired, 1);
  expect(executeApiLocalNativeFreshCapability).toHaveBeenCalledOnce();
  const reopened = await openApiLocalNativeOperationController({ ...options, environment: 'retained', apiOwner: 'joined-reopen' });
  controllers.push(reopened);
  expect(await reopened.status()).toMatchObject({ phase: 'ready', revision: 3 });
});

it('preserves a provider failure together with storage-close failure', async () => {
  const open = atomicOperations.openLocalNativeAtomicOperationStore;
  const closeFailure = new Error('inert-store-close-failure');
  vi.spyOn(atomicOperations, 'openLocalNativeAtomicOperationStore').mockImplementation(async (...args) => {
    const store = await open(...args);
    return { ...store, close() { store.close(); throw closeFailure; } };
  });
  const { controller } = await fixture();
  const entered = deferred(), finish = deferred();
  const failure = new Error('inert-provider-failure');
  vi.mocked(executeApiLocalNativeFreshCapability).mockImplementationOnce(async () => {
    entered.resolve(); await finish.promise; throw failure;
  });
  const dispatch = controller.executeFresh();
  await entered.promise;
  const close = controller.close();
  const assertion = expect(close).rejects.toMatchObject({ name: 'AggregateError', cause: failure,
    errors: [failure, closeFailure], operationFailures: [{ class: 'Error' }], retirementFailures: [{ class: 'Error' }] });
  finish.resolve();
  await expect(dispatch).rejects.toBe(failure);
  await assertion;
  // afterEach must not reinterpret the same already-observed failure as a
  // separate cleanup failure; repeated close deliberately returns this promise.
  const index = controllers.indexOf(controller);
  if (index >= 0) controllers.splice(index, 1);
  expect(controller.close()).toBe(close);
});

it('samples an in-flight admission without issuing again or exposing source coordinates', async () => {
  let release = () => {}; const wait = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture('fresh', wait);
  const pending = f.controller.admit();
  try {
    await new Promise(resolve => setImmediate(resolve));
    const calls = f.issueCalls(); expect(calls).toBe(1);
    for (let index = 0; index < 3; index++) {
      const observed = f.controller.admissionObservation();
      expect(observed).toMatchObject({ state: 'active', phases: [{ phase: 'issuer', active: 1 }] });
      expect(JSON.stringify(observed)).not.toContain(f.root);
      expect(JSON.stringify(observed)).not.toContain('unused-inert-source');
      expect(f.issueCalls()).toBe(calls);
    }
  } finally { release(); await pending; }
  expect(f.controller.admissionObservation()?.state).toBe('complete');
});

// The issuer supplies diagnostic-only DATA through the real observation scope.
// No cold compiler, module hook, unit, provider or application is executed here.
it.each([false, true])('retains the closed cold-footprint admission observation without activation (issuer refuses=%s)', async refuses => {
  const footprint = { state: 'unavailable', check: 'unobserved', diagnostics: {
    metadataBytes: 10, witnessCount: 1, observedReadBytes: 20, subphase: 'observer',
    files: 1, resolutions: 13, unobserved: 13, missingDirect: 0, unsupportedMembers: 0,
    checks: [{ code: 'root', count: 1 }, { code: 'root-lexical', count: 1 }, { code: 'resolve-without-load', count: 13 }],
    misses: [{ code: 'configuration-unclosed', count: 1 }, { code: 'resolution-unclosed', count: 1 }], targets: [],
  } };
  const failure = new Error('NEUTRAL_ISSUER_AFTER_FOOTPRINT');
  const f = await fixture('fresh', undefined, 'root-query-body', () => {
    recordCompilerRuntimeFootprintObservation(footprint);
    if (refuses) throw failure;
  });
  expect(vi.mocked(createApiLocalNativeOperationAuthority).mock.calls.at(-1)?.[1])
    .toMatchObject({ localRuntimeOutputReuse: 'eligible-http-and-query', localDevQueryRefresh: 'root-query-body' });
  expect(f.controller.admissionObservation()).toBeUndefined();
  if (refuses) await expect(f.controller.admit()).rejects.toBe(failure);
  else {
    const admission = await f.controller.admit();
    expect(admission).toMatchObject({ phase: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
    expect(admission.admissionObservation?.compilerProcess?.runtimeFootprint).toEqual(footprint);
  }
  const observed = f.controller.admissionObservation();
  expect(observed?.state).toBe(refuses ? 'failed' : 'complete');
  expect(observed?.compilerProcess?.runtimeFootprint).toEqual(footprint);
  expect(executeApiLocalNativeFreshCapability).not.toHaveBeenCalled();
  expect(runApiLocalApplicationFreshCapability).not.toHaveBeenCalled();
  expect(f.observe).not.toHaveBeenCalled();
  expect(f.issueCalls()).toBe(1);
  await f.controller.close();
  expect(f.retireCompilerWriters).toHaveBeenCalledOnce();
  expect(f.closeCompiler).toHaveBeenCalledOnce();
  expect(f.controller.admissionObservation()?.compilerProcess?.runtimeFootprint).toEqual(footprint);
  expect(f.issueCalls()).toBe(1);
});


it('persists numeric in-flight admission before its authority work completes', async () => {
  let release = () => {}; const wait = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture('fresh', wait);
  // This one integration case needs real durable bytes. Use the maintained
  // direct writer and join its terminal flush before fixture deletion; the
  // detached Worker transport is a separate implementation boundary.
  const writer=await createLocalNativeAdmissionObservationWriter(join(f.root,'artifacts'), 'admission', 5_000);
  vi.spyOn(observationSinks,'beginLocalNativeAdmissionObservationSink').mockImplementationOnce(()=>({ready:Promise.resolve(),sink:writer}));
  const work = f.controller.admit();let latest: string | undefined;
  try {
    try {
      const directory = join(f.root, 'artifacts', 'owner-diagnostics', 'admission-observations');
      await vi.waitFor(async () => {
        const names = (await readdir(directory)).filter(name => name !== '.retention-slots'); expect(names).toHaveLength(1);
        latest = join(directory, names[0] ?? '', 'latest.json');
        const data = JSON.parse(await readFile(latest, 'utf8'));
        expect(data.observation).toMatchObject({ state: 'active', phases: [{ phase: 'issuer', active: 1 }] });
      }, { timeout: 6_000 });
      expect(f.issueCalls()).toBe(1);
      if (!latest) throw new Error('Missing numeric latest snapshot');
      expect((await stat(latest)).mode & 0o777).toBe(0o600);
      const text = await readFile(latest, 'utf8');
      expect(text).not.toContain(f.root); expect(text).not.toContain('unused-inert-source');
    } finally { release(); }
    const result = await work;
    expect(result.admissionObservationPersistence).toBeDefined();
    const terminalFile = latest;
    if (!terminalFile) throw new Error('Missing terminal numeric snapshot');
    await vi.waitFor(async () => expect(JSON.parse(await readFile(terminalFile, 'utf8')).observation.state).toBe('complete'), { timeout: 6_000 });
    // Terminal persistence does not occupy admission's owning claim queue.
    const projected = await f.controller.status();
    expect(projected).not.toHaveProperty('admissionObservation');
    expect(projected).not.toHaveProperty('admissionObservationPersistence');
    expect(await writer.close()).toMatchObject({state:'closed',flushed:true});
  } finally { release();await work.catch(()=>{});await writer.close(); }
}, 20_000);

it.each(['pending-start', 'pending-close'])('does not await detached diagnostics on admission (%s)', async mode => {
  const never = new Promise<void>(() => {});
  let closes = 0, captures = 0, readyReads = 0;
  const snapshot: observationSinks.LocalNativeAdmissionObservationSinkStatus = Object.freeze({ state: 'active', reason: 'none', snapshotsAccepted: 0, snapshotsRejected: 0,
    latestSequence: 0, historyRecords: 0, historyBytes: 0, historyDropped: 0, historyCapped: false, flushed: false });
  const start = vi.spyOn(observationSinks, 'beginLocalNativeAdmissionObservationSink').mockImplementation(() => ({
    get ready() { readyReads++; return mode === 'pending-start' ? never : Promise.resolve(); },
    sink: { capture() { captures++; }, status: () => snapshot, close() { closes++; return new Promise<observationSinks.LocalNativeAdmissionObservationSinkStatus>(() => {}); } },
  }));
  const f = await fixture();
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('NEUTRAL_DIAGNOSTIC_ADMISSION_JOINED')), 500); });
    let result: Awaited<ReturnType<typeof f.controller.admit>>;
    try { result = await Promise.race([f.controller.admit(), deadline]); } finally { if (timer) clearTimeout(timer); }
    expect(result).toMatchObject({ phase: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF', admissionObservation: { state: 'complete' },
      admissionObservationPersistence: { state: 'active', flushed: false } });
    expect(readyReads).toBe(0); expect(closes).toBe(1); expect(captures).toBeGreaterThan(0);
    expect(start).toHaveBeenCalledWith(f.options.privateArtifactRoot, true);
    // The owning queue can run immediately even though diagnostic promises
    // remain pending; no diagnostic closure grants operation authority.
    expect(await f.controller.status()).not.toHaveProperty('admissionObservationPersistence');
  } finally { start.mockRestore(); }
});

it('joins pending detached observation sink close during controller.close() without blocking admit()', async () => {
  const snapshot: observationSinks.LocalNativeAdmissionObservationSinkStatus = Object.freeze({ state: 'active', reason: 'none', snapshotsAccepted: 0, snapshotsRejected: 0,
    latestSequence: 0, historyRecords: 0, historyBytes: 0, historyDropped: 0, historyCapped: false, flushed: false });
  let releaseClose!: (status: observationSinks.LocalNativeAdmissionObservationSinkStatus) => void;
  const sinkClosed = new Promise<observationSinks.LocalNativeAdmissionObservationSinkStatus>(resolve => { releaseClose = resolve; });
  let closeCalled = 0;
  const start = vi.spyOn(observationSinks, 'beginLocalNativeAdmissionObservationSink').mockImplementation(() => ({
    ready: Promise.resolve(),
    sink: { capture() {}, status: () => snapshot, close() { closeCalled++; return sinkClosed; } },
  }));
  const f = await fixture();
  try {
    expect(await f.controller.admit()).toMatchObject({ phase: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
    expect(closeCalled).toBe(1);
    let controllerCloseSettled = false;
    const closing = f.controller.close().then(() => { controllerCloseSettled = true; });
    await new Promise<void>(resolve => { setTimeout(resolve, 50); });
    expect(controllerCloseSettled).toBe(false);
    releaseClose(Object.freeze({ ...snapshot, state: 'closed', flushed: true }));
    await closing;
    expect(controllerCloseSettled).toBe(true);
  } finally {
    releaseClose(Object.freeze({ ...snapshot, state: 'closed', flushed: true }));
    start.mockRestore();
  }
});

it('keeps a plain child Node process alive during top-level await controller.close() when only unrefd detached sink handles remain', async () => {
  const f = await fixture();
  const entry = fileURLToPath(new URL('../dist/local-native-operation-api.js', import.meta.url));
  const script = `
    import { registerHooks } from 'node:module';
    import { pathToFileURL } from 'node:url';
    registerHooks({
      load(url, context, nextLoad) {
        if (url.endsWith('/dist/local-native-admission-observation-sink.js')) {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              const snapshot = Object.freeze({ state: 'active', reason: 'none', snapshotsAccepted: 0, snapshotsRejected: 0,
                latestSequence: 0, historyRecords: 0, historyBytes: 0, historyDropped: 0, historyCapped: false, flushed: false });
              export function beginLocalNativeAdmissionObservationSink() {
                return {
                  ready: Promise.resolve(),
                  sink: {
                    capture() {},
                    status: () => snapshot,
                    close() {
                      return new Promise(resolve => {
                        const timer = setTimeout(() => resolve(Object.freeze({ ...snapshot, state: 'closed', flushed: true })), 100);
                        timer.unref();
                      });
                    },
                  },
                };
              }
            \`,
          };
        }
        if (url.endsWith('/dist/local-native-atomic-operation-store.js')) {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              export async function openLocalNativeAtomicOperationStore() {
                return {
                  async read() { return undefined; },
                  async compareAndSet() { return true; },
                  close() { process.stdout.write('STORE_CLOSED\\\\n'); },
                };
              }
            \`,
          };
        }
        if (url.endsWith('/dist/local-native-compiler-issuer.js')) {
          return {
            format: 'module',
            shortCircuit: true,
            source: \`
              export * from '\${url}?real=1';
              export function createApiLocalNativeOperationAuthority() {
                return {
                  async admit(operationId) {
                    return {
                      apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1',
                      revision: 1,
                      operationId,
                      selectionDigest: 'sha256:' + '0'.repeat(64),
                      selection: {},
                      migration: { state: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF', observationDigest: 'sha256:' + '0'.repeat(64), observedAt: '2026-01-01T00:00:00.000Z' },
                    };
                  },
                  protectedCredentialStatus() { return { state: 'absent', sources: [] }; },
                  bindProtectedCredentialSources() {},
                  async retireCompilerWriters() {},
                  async closeCompiler() {},
                };
              }
            \`,
          };
        }
        return nextLoad(url, context);
      },
    });
    const { openApiLocalNativeOperationController } = await import(pathToFileURL(${JSON.stringify(entry)}).href);
    const controller = await openApiLocalNativeOperationController(${JSON.stringify({
      application: f.options.application,
      operationId: f.options.operationId,
      entrypoint: f.options.entrypoint,
      compositionName: f.options.compositionName,
      profile: f.options.profile,
      stateRoot: f.options.stateRoot,
      privateArtifactRoot: f.options.privateArtifactRoot,
      releasedSnapshotRoot: f.options.releasedSnapshotRoot,
      configurationEnvironment: f.options.configurationEnvironment,
      genericSupervisorRecordPaths: f.options.genericSupervisorRecordPaths,
      environment: 'fresh',
      apiOwner: 'neutral-top-level-close-test',
    })});
    await controller.admit();
    await controller.close();
    process.stdout.write('AFTER_CLOSE\\n');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += String(chunk); });
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    expect({ exitCode, stdout, stderr }).toEqual({
      exitCode: 0,
      stdout: 'STORE_CLOSED\nAFTER_CLOSE\n',
      stderr: '',
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}, 45_000);

it('preserves admission when optional diagnostic construction throws', async () => {
  const start = vi.spyOn(observationSinks, 'beginLocalNativeAdmissionObservationSink').mockImplementation(() => { throw new Error('NEUTRAL_DIAGNOSTIC_CONSTRUCTION'); });
  const f = await fixture();
  try {
    const result = await f.controller.admit();
    expect(result).toMatchObject({ phase: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF', admissionObservation: { state: 'complete' } });
    expect(result).not.toHaveProperty('admissionObservationPersistence');
  } finally { start.mockRestore(); }
});

it('retains compiler pins after a failed application lifetime even when its rejected promise has left the pending set', async () => {
  // This inert authority intentionally cannot produce a complete application
  // receipt. The real controller/store take the failed lifetime path; no child
  // or physical provider is created, and compiler retirement must stay withheld.
  const f = await fixture('fresh', undefined, true);
  expect(f.options.localRuntimeOutputReuse).toBe('eligible-http');
  await expect(f.controller.startApplication()).rejects.toThrow();
  await f.controller.failed;
  await f.controller.close();
  expect(f.closeCompiler).not.toHaveBeenCalled();
});


it.each([0, -1, 0.5, NaN, Infinity, 2_147_483_648])('refuses an invalid close wait budget without beginning retirement (%s)', async timeoutMs => {
  const f = await fixture();
  expect(f.controller.closeObservation()).toBeUndefined();
  await expect(f.controller.closeWithin(timeoutMs)).rejects.toThrow('LOCAL_NATIVE_CLOSE_WAIT_BUDGET_INVALID');
  expect(f.controller.closeObservation()).toBeUndefined();
  expect(await f.controller.admit()).toMatchObject({ phase: 'blocked' });
});

it('returns close-incomplete while the exact active dispatch and claim remain joined', async () => {
  const f = await fixture();
  const original = vi.mocked(executeApiLocalNativeFreshCapability).getMockImplementation();
  if (!original) throw new Error('Missing neutral executor');
  const entered = deferred(), finish = deferred();
  let currentAfterDeadline = false;
  vi.mocked(executeApiLocalNativeFreshCapability).mockImplementationOnce(async (capability, input) => {
    entered.resolve(); await finish.promise;
    await capability.lease.assertCurrent(); currentAfterDeadline = true;
    return original(capability, input);
  });
  const dispatch = f.controller.executeFresh().catch(error => error);
  try {
    await entered.promise;
    const result = await f.controller.closeWithin(5);
    expect(result.outcome).toBe('close-incomplete');
    expect(result.observation).toMatchObject({ state: 'closing', stage: 'pending-operations', pendingOperations: 1 });
    expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.observation)).toBe(true);
    const joined = f.controller.close(); expect(f.controller.close()).toBe(joined);
    const joinedFailure = joined.catch(error => error);
    const issued = f.issueCalls();
    for (let index = 0; index < 5; index++) {
      const snapshot = f.controller.closeObservation();
      expect(Object.keys(snapshot ?? {}).sort()).toEqual(['elapsedMs', 'pendingOperations', 'pendingOwnerObservations', 'stage', 'stageElapsedMs', 'state']);
      expect(snapshot).toMatchObject({ state: 'closing', stage: 'pending-operations' });
    }
    expect(f.issueCalls()).toBe(issued); expect(f.closeCompiler).not.toHaveBeenCalled();
    await expect(f.controller.admit()).rejects.toThrow('CONTROLLER_RETIRED');
    finish.resolve();
    const failure = await dispatch; expect(failure).toMatchObject({ message: 'LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED' });
    expect(await joinedFailure).toBe(failure); expect(currentAfterDeadline).toBe(true);
    const terminal = f.controller.closeObservation();
    expect(terminal).toMatchObject({ state: 'failed', stage: 'complete', pendingOperations: 0 });
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(f.controller.closeObservation()).toEqual(terminal);
    await expect(f.controller.closeWithin(5)).rejects.toBe(failure);
  } finally {
    finish.resolve(); await dispatch; await f.controller.close().catch(() => {});
    const index = controllers.indexOf(f.controller); if (index >= 0) controllers.splice(index, 1);
  }
});

it('names a held compiler-retirement join and observes the real store-close stage once', async () => {
  const open = atomicOperations.openLocalNativeAtomicOperationStore;
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  const storeStages: unknown[] = [];
  vi.spyOn(atomicOperations, 'openLocalNativeAtomicOperationStore').mockImplementation(async (...args) => {
    const store = await open(...args);
    return { ...store, close() { storeStages.push(controller?.closeObservation()?.stage); store.close(); } };
  });
  const f = await fixture('fresh', undefined, true); controller = f.controller;
  const entered = deferred(), finish = deferred();
  f.closeCompiler.mockImplementationOnce(async () => { entered.resolve(); await finish.promise; });
  try {
    const resultPromise = controller.closeWithin(5); await entered.promise;
    expect((await resultPromise).observation).toMatchObject({ state: 'closing', stage: 'compiler-retirement', pendingOperations: 0 });
    expect(storeStages).toEqual([]);
    finish.resolve(); await controller.close();
    expect(storeStages).toEqual(['store-close']); expect(f.closeCompiler).toHaveBeenCalledOnce();
    expect(await controller.closeWithin(5)).toMatchObject({ outcome: 'closed', observation: { state: 'closed', stage: 'complete' } });
    expect(storeStages).toHaveLength(1);
  } finally { finish.resolve(); await controller.close(); }
});


it('projects the fixed-backing host probe through the real pending/result admission observation without rediscovery', async () => {
  let release: () => void = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture('fresh', wait);
  const pending = f.controller.admit();
  try {
    await vi.waitFor(() => expect(f.issueCalls()).toBe(1));
    f.setHostProbe(Object.freeze({ state: 'running', elapsedMs: 3 }));
    expect(f.controller.admissionObservation()?.fixedCapacityHostProbe).toEqual({ state: 'running', elapsedMs: 3 });
    const ready: ApplicationLocalFixedCapacityHostPreflightObservation = { state: 'ready', elapsedMs: 17 };
    f.setHostProbe(Object.assign({}, ready, { unrelatedDetail: 'must-not-project' })); release();
    const result = await pending;
    expect(result.admissionObservation?.fixedCapacityHostProbe).toEqual({ state: 'ready', elapsedMs: 17 });
    expect(result.phase).toBe('blocked'); // Host health never supplies migration or execution authority.
    const calls = f.issueCalls();
    f.setHostProbe(Object.freeze({ state: 'failed', elapsedMs: 23 }));
    expect(f.controller.admissionObservation()?.fixedCapacityHostProbe).toEqual({ state: 'failed', elapsedMs: 23 });
    expect(f.issueCalls()).toBe(calls);
    await f.controller.close();
    expect(f.controller.admissionObservation()?.fixedCapacityHostProbe).toEqual({ state: 'failed', elapsedMs: 23 });
  } finally { release(); await pending.catch(() => {}); }
});


// Real controller/store flow; compiler/provider callbacks remain inert.
it('cancels an accepted admission writer before joining it and keeps pins until the writer joins', async () => {
  const cancelled = Error('INERT_COMPILER_CANCELLED'), writerJoin = deferred();
  let rejectIssue: (cause: unknown) => void = () => { throw Error('Missing issue rejection'); };
  const issueWait = new Promise<void>((_resolve, reject) => { rejectIssue = reject; });
  const f = await fixture('fresh', issueWait, true);
  f.retireCompilerWriters.mockImplementationOnce(async () => { rejectIssue(cancelled); await writerJoin.promise; });
  const admission = f.controller.admit(); void admission.catch(() => {});
  let closing: Promise<void> | undefined;
  try {
    await vi.waitFor(() => expect(f.issueCalls()).toBe(1));
    closing = f.controller.close(); void closing.catch(() => {});
    // This fails against join-before-cancel without requiring a hung child.
    await vi.waitFor(() => expect(f.retireCompilerWriters).toHaveBeenCalledOnce());
    await expect(admission).rejects.toBe(cancelled);
    await vi.waitFor(() => expect(f.controller.closeObservation()).toMatchObject({
      state: 'closing', stage: 'compiler-retirement', pendingOperations: 0,
    }));
    expect(f.closeCompiler).not.toHaveBeenCalled();
    expect((await f.controller.closeWithin(5)).outcome).toBe('close-incomplete');
    writerJoin.resolve();
    await expect(closing).rejects.toBe(cancelled);
    expect(f.controller.close()).toBe(closing);
    expect(f.closeCompiler).not.toHaveBeenCalled();
  } finally {
    rejectIssue(cancelled); writerJoin.resolve();
    await admission.catch(() => {}); await (closing ?? f.controller.close()).catch(() => {});
    const index = controllers.indexOf(f.controller); if (index >= 0) controllers.splice(index, 1);
  }
});

it('retains early writer failure and the same reentrant close while uncooperative admission still owns storage', async () => {
  const pendingIssue = deferred(), retirement = Error('INERT_EARLY_WRITER_RETIREMENT_FAILURE');
  const open = atomicOperations.openLocalNativeAtomicOperationStore;
  let storeCloses = 0;
  vi.spyOn(atomicOperations, 'openLocalNativeAtomicOperationStore').mockImplementation(async (...args) => {
    const store = await open(...args);
    return { ...store, close() { storeCloses++; store.close(); } };
  });
  const f = await fixture('fresh', pendingIssue.promise, true);
  const admission = f.controller.admit(); void admission.catch(() => {});
  let closing: Promise<void> | undefined;
  f.retireCompilerWriters.mockImplementationOnce(async () => {
    expect(f.controller.close()).toBe(closing);
    throw retirement;
  });
  try {
    await vi.waitFor(() => expect(f.issueCalls()).toBe(1));
    closing = f.controller.close(); void closing.catch(() => {});
    await vi.waitFor(() => expect(f.retireCompilerWriters).toHaveBeenCalledOnce());
    expect((await f.controller.closeWithin(5)).observation).toMatchObject({
      state: 'closing', stage: 'pending-operations', pendingOperations: 1,
    });
    expect(storeCloses).toBe(0); expect(f.closeCompiler).not.toHaveBeenCalled();
    pendingIssue.resolve();
    await expect(admission).rejects.toThrow('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
    await expect(closing).rejects.toMatchObject({ name: 'AggregateError', errors: [
      expect.objectContaining({ message: 'LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED' }), retirement,
    ] });
    expect(storeCloses).toBe(1); expect(f.closeCompiler).not.toHaveBeenCalled();
    expect(f.controller.close()).toBe(closing); expect(f.retireCompilerWriters).toHaveBeenCalledOnce();
  } finally {
    pendingIssue.resolve(); await admission.catch(() => {});
    await (closing ?? f.controller.close()).catch(() => {});
    const index = controllers.indexOf(f.controller); if (index >= 0) controllers.splice(index, 1);
  }
});

it('joins writer-only retirement after a provider failure and retains broader compiler storage',async()=>{
 const f=await fixture('fresh',undefined,true),failure=Error('INERT_PROVIDER_FAILURE'),entered=deferred(),finish=deferred(),writerEntered=deferred(),writerJoined=deferred();
 vi.mocked(executeApiLocalNativeFreshCapability).mockImplementationOnce(async()=>{entered.resolve();await finish.promise;throw failure;});
 f.retireCompilerWriters.mockImplementationOnce(async()=>{writerEntered.resolve();await writerJoined.promise;});
 const dispatch=f.controller.executeFresh();void dispatch.catch(()=>{});let closing:Promise<void>|undefined;
 try{
  await entered.promise;closing=f.controller.close();void closing.catch(()=>{});finish.resolve();await expect(dispatch).rejects.toBe(failure);await writerEntered.promise;
  expect(f.controller.closeObservation()).toMatchObject({state:'closing',stage:'compiler-retirement'});expect(f.closeCompiler).not.toHaveBeenCalled();
  writerJoined.resolve();await expect(closing).rejects.toBe(failure);expect(f.retireCompilerWriters).toHaveBeenCalledOnce();expect(f.closeCompiler).not.toHaveBeenCalled();
  expect(f.controller.close()).toBe(closing);await expect(f.controller.closeWithin(5)).rejects.toBe(failure);
 }finally{
  finish.resolve();writerJoined.resolve();await dispatch.catch(()=>{});await(closing??f.controller.close()).catch(()=>{});
  const index=controllers.indexOf(f.controller);if(index>=0)controllers.splice(index,1);
 }
});
it('preserves provider failure and sticky writer-retirement failure without invoking pin release',async()=>{
 const f=await fixture('fresh',undefined,true),failure=Error('INERT_PROVIDER_FAILURE'),retirement=Error('INERT_WRITER_RETIREMENT'),entered=deferred(),finish=deferred();
 vi.mocked(executeApiLocalNativeFreshCapability).mockImplementationOnce(async()=>{entered.resolve();await finish.promise;throw failure;});f.retireCompilerWriters.mockRejectedValueOnce(retirement);
 const dispatch=f.controller.executeFresh();void dispatch.catch(()=>{});let closing:Promise<void>|undefined;
 try{
  await entered.promise;closing=f.controller.close();void closing.catch(()=>{});finish.resolve();
  await expect(dispatch).rejects.toBe(failure);await expect(closing).rejects.toMatchObject({name:'AggregateError',cause:failure,errors:[failure,retirement]});
  expect(f.closeCompiler).not.toHaveBeenCalled();expect(f.controller.close()).toBe(closing);expect(f.retireCompilerWriters).toHaveBeenCalledOnce();
 }finally{
  finish.resolve();await dispatch.catch(()=>{});await(closing??f.controller.close()).catch(()=>{});
  const index=controllers.indexOf(f.controller);if(index>=0)controllers.splice(index,1);
 }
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


it('retains early required-root rejection through the real public admission failure and joined close without activation',async()=>{
 const refusal=snapshotCompilerModuleRootRefusal({predicate:'lexical',target:'javascript',format:'module',targetStore:'other',suffix:'none',unitRelation:'other',parent:'selected-root',specifier:'file',roots:[{role:'discovery',up:1}]}),failure=new Error('NEUTRAL_REQUIRED_ROOT_REFUSAL');
 const f=await fixture('fresh',undefined,'root-query-body',()=>{recordCompilerProcessObservation({kind:'root-refusal',refusal});throw failure;});
 await expect(f.controller.admit()).rejects.toBe(failure);
 expect(f.controller.admissionObservation()).toMatchObject({state:'failed',compilerProcess:{rootRefusal:refusal}});
 expect(f.controller.admissionObservation()?.compilerProcess?.runtimeFootprint).toBeUndefined();
 expect(executeApiLocalNativeFreshCapability).not.toHaveBeenCalled();expect(runApiLocalApplicationFreshCapability).not.toHaveBeenCalled();expect(f.observe).not.toHaveBeenCalled();expect(f.issueCalls()).toBe(1);
 await f.controller.close();expect(f.retireCompilerWriters).toHaveBeenCalledOnce();expect(f.controller.admissionObservation()?.compilerProcess?.rootRefusal).toEqual(refusal);
});


it('retains the first source-owned initial-start frontier and exact failure through original close without new effects', async () => {
  const failure = new Error('NEUTRAL_START_ISSUE');
  const f = await fixture('fresh', undefined, true, () => { throw failure; });
  expect(f.controller.startupObservation()).toBeUndefined();
  const actual = await f.controller.startApplication().catch(cause => cause);
  expect(actual).toBe(failure);
  expect(await f.controller.failed).toBe(actual);
  const failed = f.controller.startupObservation();
  expect(failed).toEqual({ state: 'failed', phase: 'authority-admission',
    freshAuthority: { step: 'persisted-admission', elapsedMs: expect.any(Number) },
    elapsedMs: expect.any(Number), phaseElapsedMs: expect.any(Number) });
  expect(Object.isFrozen(failed)).toBe(true);
  const calls = f.issueCalls();
  expect(f.controller.startupObservation()).toEqual(failed);
  await f.controller.close();
  expect(f.controller.startupObservation()).toEqual(failed);
  expect(f.issueCalls()).toBe(calls);
  expect(runApiLocalApplicationFreshCapability).not.toHaveBeenCalled();
  expect(executeApiLocalNativeFreshCapability).not.toHaveBeenCalled();
  expect(f.closeCompiler).not.toHaveBeenCalled();
});

it('retains a post-observation selection failure with the original error and stack', async () => {
  const failure = new Error('NEUTRAL_RESELECT', { cause: new Error('NEUTRAL_ORIGINAL_CAUSE') });
  const stack = failure.stack;
  let issueCount = 0;
  const f = await fixture('fresh', undefined, false, () => {
    issueCount += 1;
    if (issueCount === 3) throw failure;
  });
  await f.controller.admit();
  const observe = f.observe.getMockImplementation();
  if (!observe) throw new Error('MISSING_INERT_OBSERVER');
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  f.observe.mockImplementationOnce(async input => {
    await gate;
    return observe(input);
  });
  const startup = f.controller.startApplication().catch(cause => cause);
  try {
    await vi.waitFor(() => expect(f.controller.startupObservation()).toMatchObject({
      state: 'running', phase: 'authority-admission', freshAuthority: { step: 'fresh-host-observation' },
    }));
    expect(issueCount).toBe(2);
  } finally { release(); }
  expect(await startup).toBe(failure);
  expect(await f.controller.failed).toBe(failure);
  expect(failure.stack).toBe(stack);
  expect(f.controller.startupObservation()).toMatchObject({
    state: 'failed', phase: 'authority-admission', freshAuthority: { step: 'selection-after-observation' },
  });
  expect(issueCount).toBe(3);
  expect(runApiLocalApplicationFreshCapability).not.toHaveBeenCalled();
});

it('keeps a getter-only start failure message as its own message and cause', () => {
  // Effect platform errors keep their description behind a prototype getter.
  const prototype = Object.create(Error.prototype, {
    name: { value: 'GetterOnlyFailure' },
    message: { get: () => 'Docker.start: Command exited with code 1: address already in use' },
  });
  const cause: Error = Object.setPrototypeOf(new Error(), prototype);
  const failure = localApplicationStartFailure(cause);
  expect(failure).toBeInstanceOf(Error);
  expect(Object.getOwnPropertyDescriptor(failure, 'message')?.value)
    .toBe('LOCAL_APPLICATION_START_FAILED: GetterOnlyFailure: Docker.start: Command exited with code 1: address already in use');
  expect(failure instanceof Error && failure.cause).toBe(cause);
  const ordinary = new Error('LOCAL_NATIVE_OPERATION_CONTROLLER_RETIRED');
  expect(localApplicationStartFailure(ordinary)).toBe(ordinary);
});
