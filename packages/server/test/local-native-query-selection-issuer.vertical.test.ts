// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import{openLocalNativeRootQueryCompiler}from'../src/local-native-generation-retirement.js';
import * as localApplicationBuild from '@archimancy/deployment-alchemy/local-application-build';
import { applicationAlchemyOperationalIdentity } from '@archimancy/deployment-alchemy/operational-identity';
import { type ApplicationAlchemyOperationalLease, acquireApplicationAlchemyOperationalLease } from '../../deployment-alchemy/src/operational-lease.js';
import type { LocalDevQueryBuildRunner } from '@archimancy/compiler/local-query-qualification';
import { createCompilationObservation } from '@archimancy/compiler';
// REAL issuer, selected-plan/materialization and nominal lowering; discovery,
// child emission and parser are explicit inert seams. No authored source,
// application, compiler process or provider is executed.
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationGraph } from '@archimancy/core';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { expect, it, vi } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { createApiLocalNativeCompilerIssuer, withLocalNativeGenerationQualification } from '../src/local-native-compiler-issuer.js';
import { selectLocalNativeQueryQualificationCandidate as selectQuery, openLocalNativeQueryQualificationCompiler as openQuery, prepareLocalNativeQueryQualificationCandidate as prepareQuery, reproveLocalNativeQueryQualificationCandidate as reproveQuery, commitLocalNativeGenerationRetirement, compileLocalNativeWorkflowQualificationCandidate as compileCandidate, reproveLocalNativeWorkflowQualificationCandidate as reproveCandidate, assertLocalNativeGenerationSelection } from '../src/local-native-generation-retirement.js';

const seam = vi.hoisted(() => ({ fixture: undefined as undefined | ReturnType<typeof localRuntimeWorkloadFixture>,
  duringRuntime: undefined as undefined | (() => Promise<void>), duringDiscovery: undefined as undefined | (() => Promise<void>), duringCompilation: undefined as undefined | ((input: { readonly configurationEnvironment?: Readonly<Record<string, string | undefined>>; readonly compilerSignal?: AbortSignal; readonly requireRootQueryBaseline?: true }) => Promise<void>),
  duringCandidate: undefined as undefined | ((signal: AbortSignal) => Promise<void>), candidateCalls: [] as { root: unknown; workerId: string; signal: AbortSignal; policy: unknown }[], candidate: Object.freeze({ kind: 'inert-native-candidate' }),
  duringReproof: undefined as undefined | ((signal: AbortSignal) => Promise<void>), reproofCalls: [] as { root: unknown; candidate: unknown; signal: AbortSignal }[],
  duringQuery: undefined as undefined | ((signal: AbortSignal) => Promise<void>), duringQueryReproof: undefined as undefined | (() => Promise<void>), duringQueryClose: undefined as undefined | (() => Promise<void>),
  queryCalls: [] as { root: unknown; candidate: unknown; signal: AbortSignal }[], queryReproofs: [] as unknown[], queryCloses: [] as unknown[], queryCommits: [] as unknown[], duringQueryCommit: undefined as undefined|(()=>Promise<void>),
  queryOwned: new Map<object,{ root:unknown; signal:AbortSignal; selection:() => Promise<unknown> }>(),
  bootStarts: [] as {root:unknown; queryId:string|undefined; signal:AbortSignal; baseline?:unknown}[], bootEvents: [] as string[],
  duringBootCreate:undefined as undefined|(()=>Promise<void>),duringBootInitialize:undefined as undefined|(()=>Promise<void>),duringBootRequest:undefined as undefined|(()=>Promise<void>),duringBootRetire:undefined as undefined|(()=>Promise<void>),duringBootClose:undefined as undefined|(()=>Promise<void>),
  owners: new Map<string, Awaited<ReturnType<typeof import('@archimancy/compiler').createLocalRuntimeOutputReuseLifetime>>>(),
  validations: [] as {root:unknown; mode:unknown}[], runtime: `sha256:${'a'.repeat(64)}`, discoveries: 0, compilations: 0, observations: 0 }));
vi.mock('@archimancy/compiler', async original => {
  const actual = await original<typeof import('@archimancy/compiler')>();
  return { ...actual,
    createLocalRuntimeOutputReuseLifetime: async (...args: Parameters<typeof actual.createLocalRuntimeOutputReuseLifetime>) => {
      const owner = await actual.createLocalRuntimeOutputReuseLifetime(...args); seam.owners.set(args[0], owner); return owner;
    },
    discoverApplicationGraphWithExports: async () => {
      const f = seam.fixture; if (!f) throw Error('NEUTRAL_DISCOVERY_REQUIRED'); seam.discoveries++; await seam.duringDiscovery?.();
      return { ok: true, value: { graph: structuredClone(f.graph), selectedSourceGraph: f.graph,
        selectedImplementationPlan: f.plan, sourceBundleDigest: `sha256:${'b'.repeat(64)}` } };
    },
    localApplicationRuntimeSourceIdentity: async (_graph: ApplicationGraph) => { seam.observations++; await seam.duringRuntime?.(); return seam.runtime; },
    compileApiLocalApplicationRuntime: async (input: Parameters<typeof actual.compileApiLocalApplicationRuntime>[0]) => {
      const f = seam.fixture; if (!f) throw Error('NEUTRAL_EMISSION_REQUIRED'); seam.compilations++; await seam.duringCompilation?.(input);
      const worker = input.graph.nodes.find(node => node.kind === 'workflowWorker');
      const artifacts: ApplicationRuntimeArtifact[] = [...f.artifacts];
      if (worker?.kind === 'workflowWorker') artifacts.push({ nodeId: worker.id, name: worker.name, role: 'workflow',
        source: '/private/inert/workflow.mjs', digest: `sha256:${'c'.repeat(64)}`, databaseConsumerNodeIds: [],
        executionNodeIds: [worker.id, ...worker.handlers.map(handler => handler.nodeId)], readiness: { path: '/readyz', port: 8081 } });
      return compileLocalRuntimeWorkloadContributions({ graph: input.graph, plan: input.plan, requirements: input.requirements,
        requirementsDigest: input.requirementsDigest, artifacts, executable: process.execPath,
        cwd: input.privateArtifactRoot, ports: artifacts.map((artifact, index) => ({ artifactId: applicationRuntimeArtifactId(artifact), port: 25340 + index })) });
    },
    assertApiLocalApplicationRuntimeConfiguration: async (root:unknown,options?:{mode?:unknown}) => { seam.validations.push({root,mode:options?.mode}); },
  };
});
vi.mock('@archimancy/compiler/local-workflow-qualification', () => ({
    compileApiLocalWorkflowQualificationCandidate: async (root: unknown, workerId: string, signal: AbortSignal, policy: unknown) => {
      seam.candidateCalls.push({ root,workerId,signal,policy }); await seam.duringCandidate?.(signal); return seam.candidate;
    },
    reproveApiLocalWorkflowQualificationCandidate: async (root: unknown, candidate: unknown, signal: AbortSignal) => {
      seam.reproofCalls.push({ root,candidate,signal }); await seam.duringReproof?.(signal); return seam.candidate;
    },
}));
vi.mock('@archimancy/compiler/local-query-qualification', async () => ({
  // The real Local warm request scope; the issuer's selection guard uses it.
  // static-import-exception: loads the real warm request module into this mock.
  ...(await import('../../compiler/src/pipeline/local-dev-warm-request.js')),
  commitApiLocalQueryQualificationCandidate: async (_root:unknown,token:object,current:()=>Promise<void>) => { await current(); await seam.duringQueryCommit?.(); await current(); seam.queryCommits.push(token); },
  createApiLocalQueryCompilerLifetime: async (root:unknown,queryId:string|undefined,selection:()=>Promise<unknown>,signal:AbortSignal,_policy?:unknown,_preflight?:unknown,baseline?:unknown) => {
    seam.bootStarts.push({root,queryId,signal,baseline});await seam.duringBootCreate?.();
    return Object.freeze({
      initialize:async()=>{seam.bootEvents.push('initialize');await seam.duringBootInitialize?.();await selection();},
      request:async(source:string)=>{seam.bootEvents.push('request');await seam.duringBootRequest?.();await selection();return Object.freeze({kind:'inert-query-body',source});},
      requestNext: (build: LocalDevQueryBuildRunner) => build({ compilerBinding: 'neutral-compiler',
        targets: [{ id: 'neutral-gateway', inputs: [{ id: 'query.neutral', digest: 'neutral-source' }] }] }, async () => {
        seam.bootEvents.push('root-request');
        await seam.duringBootRequest?.();
        await selection();
        return Object.freeze({ kind: 'root-query-native-candidate', candidate: Object.freeze({ kind: 'inert-root-query-body' }),
          queryNodeId: 'query.neutral', artifactNodeIds: Object.freeze(['neutral-gateway']) });
      }, () => [{ nodeId: 'neutral-gateway', reference: '00000000-0000-0000-0000-000000000001', digest: 'sha256:' + 'b'.repeat(64) }]),
      adoptSourceAfterReady:async(_candidate:unknown,current:()=>Promise<void>)=>{await current();seam.bootEvents.push('root-adopt');await current();},
      observation:()=>({kind:'inert-query-compiler-observation'}),
      retireCompiler:async()=>{seam.bootEvents.push('retire');await seam.duringBootRetire?.();},
      close:async()=>{seam.bootEvents.push('close');await seam.duringBootClose?.();},
    });
  },
  prepareApiLocalQueryQualificationCandidate: async (root: unknown,candidate: unknown,selection: () => Promise<unknown>,signal: AbortSignal) => {
    seam.queryCalls.push({ root,candidate,signal }); await seam.duringQuery?.(signal);
    const token = Object.freeze({ kind:'inert-query-preparation' }); seam.queryOwned.set(token,{ root,signal,selection }); return token;
  },
  reproveApiLocalQueryQualificationCandidate: async (_root: unknown,token: object) => {
    seam.queryReproofs.push(token); await seam.duringQueryReproof?.();
    const record = seam.queryOwned.get(token); if (!record) throw Error('NEUTRAL_QUERY_UNISSUED'); await record.selection(); return record.root;
  },
  closeApiLocalQueryQualificationCandidate: async (_root: unknown,token: object) => {
    seam.queryCloses.push(token); await seam.duringQueryClose?.(); seam.queryOwned.delete(token);
  },
}));
const policy = { maximumGenerations: 2, maximumStoredBytes: 65536, maximumPins: 2,
  inventory: { maximumEntries: 64, maximumBytes: 65536, maximumDepth: 8 } };
async function fixture(selected: boolean | 'http' = true, nativeWorkflow = false, qualification = true,rootDev=false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-selection-issuer-')));
  seam.validations=[];seam.fixture = localRuntimeWorkloadFixture(undefined, undefined, { managedEvents: true, nativeWorkflow, workflowHttpCaller: false }); seam.runtime = `sha256:${'a'.repeat(64)}`; seam.discoveries = 0; seam.compilations = 0; seam.observations = 0; seam.duringDiscovery = undefined; seam.duringCompilation = undefined; seam.duringRuntime = undefined; seam.duringCandidate = undefined; seam.candidateCalls.length = 0; seam.duringReproof = undefined; seam.reproofCalls.length = 0; seam.owners.clear(); seam.duringQuery=undefined; seam.duringQueryReproof=undefined; seam.duringQueryClose=undefined; seam.queryCalls.length=0; seam.queryReproofs.length=0; seam.queryCloses.length=0; seam.queryCommits.length=0; seam.duringQueryCommit=undefined; seam.queryOwned.clear(); seam.bootStarts=[]; seam.bootEvents=[]; seam.duringBootInitialize=undefined; seam.duringBootRequest=undefined; seam.duringBootRetire=undefined; seam.duringBootClose=undefined;
  const input = { operationId: 'neutral-development', application: seam.fixture.graph.metadata.name,
    entrypoint: resolve('packages/compiler/test/fixtures/local-native-query-gateway.ts'), compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
    releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: { NEUTRAL_LABEL: 'before' },
    environment: 'retained' as const, genericSupervisorRecordPaths: [join(root, 'supervisor.json')],
    ...(rootDev?{localDevQueryRefresh:'root-query-body' as const}:{}),...(selected ? { localRuntimeOutputReuse: selected === 'http' ? 'eligible-http' as const : 'eligible-http-and-query' as const } : {}) }; // typecast: closed host-only source fixture discriminators.
  const issuer = selected && qualification ? withLocalNativeGenerationQualification(policy, () => createApiLocalNativeCompilerIssuer(input))
    : createApiLocalNativeCompilerIssuer(input);
  let buildLease: ApplicationAlchemyOperationalLease | undefined;
  return { input, issuer, root,
    async openRootQuery(compiler: unknown, workloads: unknown) {
      buildLease ??= await acquireApplicationAlchemyOperationalLease(root, applicationAlchemyOperationalIdentity({ application: input.application, name: input.operationId }), { owner: 'neutral-query-issuer' });
      return openLocalNativeRootQueryCompiler(compiler, workloads, buildLease);
    },
    readBuildOutput() {
      return buildLease?.readRecord(JSON.stringify(['alchemy-state/v1', buildLease.identity.key, localApplicationBuild.localApplicationBuildStage, 'output', '']));
    },
    close: async () => { await issuer.close(); await buildLease?.release(); await rm(root, { recursive: true, force: true }); },
    // Only this source test has NO compiler/application process. Explicitly
    // dispose its genuine byte owner after an injected inert retirement failure.
    cleanupAfterInertCompilerFailure: async () => { await seam.owners.get(join(root, 'output-placement'))?.close(); await rm(root, { recursive: true, force: true }); } };
}

it('the actual private qualification issuer registers the guard before returning its frozen execution', async () => {
  const f = await fixture();
  try {
    const issued = await f.issuer.issue(f.input.operationId); expect(issued?.compilerExecution).toBeDefined();
    expect(seam.discoveries).toBe(1); expect(seam.compilations).toBe(1);
    await expect(assertLocalNativeGenerationSelection(issued?.compilerExecution, issued?.compilerExecution?.workloads)).resolves.toBe(issued?.compilerExecution?.workloads);
    const baseline = seam.observations;
    f.input.configurationEnvironment.NEUTRAL_LABEL = 'changed';
    await expect(assertLocalNativeGenerationSelection(issued?.compilerExecution, issued?.compilerExecution?.workloads)).rejects.toThrow('check=configuration');
    expect(seam.observations).toBe(baseline); // Cheap refusal before runtime-source observation.
  } finally { await f.close(); }
});
it('the actual issuer closure revokes the same registered guard', async () => {
  const f = await fixture();
  try {
    const issued = await f.issuer.issue(f.input.operationId); await assertLocalNativeGenerationSelection(issued?.compilerExecution, issued?.compilerExecution?.workloads);
    await f.issuer.close();
    await expect(assertLocalNativeGenerationSelection(issued?.compilerExecution, issued?.compilerExecution?.workloads)).rejects.toThrow('check=issuer-closed');
  } finally { await f.close(); }
});
it('ordinary issuance owns the compiler memo without activating DEV selection or launch placement', async () => {
  const f = await fixture(false);
  try {
    const issued = await f.issuer.issue(f.input.operationId); expect(issued?.compilerExecution).toBeDefined();
    const owner = seam.owners.get(join(f.root, 'output-placement'));
    expect(owner?.placementEnabled).toBe(false);
    expect(owner?.generations).toBeUndefined();
    await expect(assertLocalNativeGenerationSelection(issued?.compilerExecution, issued?.compilerExecution?.workloads)).rejects.toThrow('check=origin');
  } finally { await f.close(); }
});

it('reuses the exact compiler generation on Local reissue and recompiles after runtime sources change', async () => {
  const f = await fixture(false);
  try {
    const first = await f.issuer.issue(f.input.operationId);
    const root = first?.compilerExecution?.workloads;
    if (!root) throw Error('NEUTRAL_NATIVE_ROOT_REQUIRED');
    const reopened = await f.issuer.issue(f.input.operationId);
    expect(reopened?.compilerExecution?.workloads).toBe(root);
    expect(seam.discoveries).toBe(2);
    expect(seam.compilations).toBe(1);
    expect(seam.validations).toEqual([{ root, mode: 'integrity-only' }, { root, mode: 'retained' }]);
    seam.runtime = `sha256:${'d'.repeat(64)}`;
    const changed = await f.issuer.issue(f.input.operationId);
    expect(seam.compilations).toBe(2);
    expect(seam.validations.at(-1)).toEqual({ root: changed?.compilerExecution?.workloads, mode: 'integrity-only' });
  } finally { await f.close(); }
});

it('HTTP-only retention does not implicitly select a query development guard', async () => {
  const f = await fixture('http');
  try {
    const issued = await f.issuer.issue(f.input.operationId); expect(issued?.compilerExecution).toBeDefined();
    await expect(assertLocalNativeGenerationSelection(issued?.compilerExecution, issued?.compilerExecution?.workloads)).rejects.toThrow('check=origin');
  } finally { await f.close(); }
});

it('refuses an accessor configuration before discovery or source emission', async () => {
  const f = await fixture(); let reads = 0;
  try {
    Object.defineProperty(f.input.configurationEnvironment, 'NEUTRAL_LABEL', { enumerable: true, get() { reads++; throw Error('NEUTRAL_GETTER_MUST_NOT_RUN'); } });
    await expect(f.issuer.issue(f.input.operationId)).rejects.toThrow('check=configuration');
    expect(reads).toBe(0); expect(seam.discoveries).toBe(0); expect(seam.compilations).toBe(0);
  } finally { await f.close(); }
});
it('refuses a host edit during discovery before starting source emission', async () => {
  const f = await fixture();
  try {
    seam.duringDiscovery = async () => { f.input.configurationEnvironment.NEUTRAL_LABEL = 'changed-during-discovery'; };
    await expect(f.issuer.issue(f.input.operationId)).rejects.toThrow('check=configuration');
    expect(seam.discoveries).toBe(1); expect(seam.compilations).toBe(0); expect(seam.observations).toBe(0);
  } finally { await f.close(); }
});
it('does not stamp a new current guard onto a root emitted before a host edit', async () => {
  const f = await fixture();
  try {
    seam.duringCompilation = async () => { f.input.configurationEnvironment.NEUTRAL_LABEL = 'changed-during-emission'; };
    await expect(f.issuer.issue(f.input.operationId)).rejects.toThrow('check=configuration');
    expect(seam.compilations).toBe(1);
  } finally { await f.close(); }
});

it('refuses an edit during runtime-source inventory before emitting source', async () => {
  const f = await fixture();
  try {
    seam.duringRuntime = async () => { f.input.configurationEnvironment.NEUTRAL_LABEL = 'changed-during-source-inventory'; };
    await expect(f.issuer.issue(f.input.operationId)).rejects.toThrow('check=configuration');
    expect(seam.observations).toBe(1); expect(seam.compilations).toBe(0);
  } finally { await f.close(); }
});

it('emission consumes the captured configuration even when a temporary host edit is reverted', async () => {
  const f = await fixture();
  let observed: Readonly<Record<string, string | undefined>> | undefined;
  try {
    seam.fixture = localRuntimeWorkloadFixture(undefined, undefined, { managedEvents: true, externalIdentity: true });
    const configuration = Object.assign(f.input.configurationEnvironment, { INERT_ISSUER_SOURCE: 'neutral-before' });
    seam.duringCompilation = async input => {
      configuration.INERT_ISSUER_SOURCE = 'temporary-host-edit';
      observed = input.configurationEnvironment;
      configuration.INERT_ISSUER_SOURCE = 'neutral-before';
    };
    const issued = await f.issuer.issue(f.input.operationId);
    expect(observed).toMatchObject({ INERT_ISSUER_SOURCE: 'neutral-before' });
    expect(Object.isFrozen(observed)).toBe(true);
    await expect(assertLocalNativeGenerationSelection(issued?.compilerExecution, issued?.compilerExecution?.workloads)).resolves.toBe(issued?.compilerExecution?.workloads);
  } finally { await f.close(); }
});

it('the actual registered issuer guard covers a workflow-bearing native root without selecting DEV', async () => {
  const f = await fixture(true, true);
  try {
    const issued = await f.issuer.issue(f.input.operationId), compiler = issued?.compilerExecution;
    if (!compiler?.workloads) throw Error('NEUTRAL_NATIVE_ROOT_REQUIRED');
    expect(compiler.workloads.processes.filter(row => row.artifact.role === 'workflow')).toHaveLength(1);
    await expect(assertLocalNativeGenerationSelection(compiler, compiler.workloads)).resolves.toBe(compiler.workloads);
    f.input.configurationEnvironment.NEUTRAL_LABEL = 'after'; const observed = seam.observations;
    await expect(assertLocalNativeGenerationSelection(compiler, compiler.workloads)).rejects.toThrow('check=configuration');
    expect(seam.observations).toBe(observed);
  } finally { await f.close(); }
});
it('refuses a foreign actual issuer root before runtime-source observations', async () => {
  const f = await fixture(true, true);
  try {
    const first = await f.issuer.issue(f.input.operationId), other = await fixture(true, true);
    try {
      const second = await other.issuer.issue(other.input.operationId), observed = seam.observations;
      expect(first?.compilerExecution?.workloads).toBeDefined(); expect(second?.compilerExecution?.workloads).toBeDefined();
      await expect(assertLocalNativeGenerationSelection(first?.compilerExecution, second?.compilerExecution?.workloads)).rejects.toThrow('check=origin');
      expect(seam.observations).toBe(observed);
    } finally { await other.close(); }
  } finally { await f.close(); }
});
it('latches real issuer closure during the final runtime-source observation', async () => {
  const f = await fixture(true, true);
  try {
    const issued = await f.issuer.issue(f.input.operationId), compiler = issued?.compilerExecution;
    seam.duringRuntime = async () => { await f.issuer.close(); };
    const error = await assertLocalNativeGenerationSelection(compiler, compiler?.workloads).catch(cause => cause);
    expect(error).toBeInstanceOf(Error); expect(error.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=issuer-closed');
    expect(error.cause).toBeUndefined(); seam.duringRuntime = undefined;
    await expect(assertLocalNativeGenerationSelection(compiler, compiler?.workloads)).rejects.toBe(error);
  } finally { await f.close(); }
});
it('fences workflow-root configuration drift during the awaited source observation', async () => {
  const f = await fixture(true, true);
  try {
    const issued = await f.issuer.issue(f.input.operationId), compiler = issued?.compilerExecution;
    seam.duringRuntime = async () => { f.input.configurationEnvironment.NEUTRAL_LABEL = 'during-source'; };
    const error = await assertLocalNativeGenerationSelection(compiler, compiler?.workloads).catch(cause => cause);
    expect(error).toBeInstanceOf(Error); expect(error.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=configuration');
    expect(error.cause).toBeUndefined(); seam.duringRuntime = undefined; f.input.configurationEnvironment.NEUTRAL_LABEL = 'before';
    await expect(assertLocalNativeGenerationSelection(compiler, compiler?.workloads)).rejects.toBe(error);
  } finally { await f.close(); }
});
it('does not revive a workflow-root runtime-source mismatch after source reversion', async () => {
  const f = await fixture(true, true);
  try {
    const issued = await f.issuer.issue(f.input.operationId), compiler = issued?.compilerExecution;
    seam.runtime = `sha256:${'d'.repeat(64)}`;
    const error = await assertLocalNativeGenerationSelection(compiler, compiler?.workloads).catch(cause => cause);
    expect(error).toBeInstanceOf(Error); expect(error.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=runtime-source');
    seam.runtime = `sha256:${'a'.repeat(64)}`; const observations = seam.observations;
    await expect(assertLocalNativeGenerationSelection(compiler, compiler?.workloads)).rejects.toBe(error);
    expect(seam.observations).toBe(observations);
  } finally { await f.close(); }
});
it('a concurrent observer cannot revive the real issuer after another observer records closure', async () => {
  const f = await fixture(true, true);
  let release: () => void = () => {}, entered: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
  let pending: Promise<unknown> | undefined;
  try {
    const issued = await f.issuer.issue(f.input.operationId), compiler = issued?.compilerExecution;
    seam.duringRuntime = async () => { entered(); await held; };
    pending = assertLocalNativeGenerationSelection(compiler, compiler?.workloads); void pending.catch(() => {}); await reached;
    await f.issuer.close();
    const error = await assertLocalNativeGenerationSelection(compiler, compiler?.workloads).catch(cause => cause);
    expect(error).toBeInstanceOf(Error); expect(error.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=issuer-closed');
    release(); await expect(pending).rejects.toBe(error);
  } finally { release(); await pending?.catch(() => {}); await f.close(); }
});

it('owning issuer close aborts its compiler and still joins before returning',async () => {
  const f=await fixture(); let entered:() => void=() => {},release:() => void=() => {};
  const reached=new Promise<void>(resolve => { entered=resolve; }),joined=new Promise<void>(resolve => { release=resolve; });
  let captured:AbortSignal | undefined,issue:Promise<unknown> | undefined,closing:Promise<void> | undefined,closeSettled=false;
  try {
    seam.duringCompilation=async input => {
      captured=input.compilerSignal; if (!captured) throw Error('NEUTRAL_ISSUER_SIGNAL_REQUIRED'); entered();
      await new Promise<void>(resolve => { if (captured?.aborted) resolve(); else captured?.addEventListener('abort',() => resolve(),{ once:true }); });
      await joined; throw Error('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); // Explicit inert child/group-join seam.
    };
    issue=f.issuer.issue(f.input.operationId); void issue.catch(() => {}); await reached;
    closing=f.issuer.close().then(() => { closeSettled=true; }); expect(captured?.aborted).toBe(true);
    await Promise.resolve(); expect(closeSettled).toBe(false); expect(seam.compilations).toBe(1);
    release(); await expect(issue).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); await closing;
    await expect(f.issuer.issue(f.input.operationId)).rejects.toThrow('ISSUER_CLOSED'); expect(seam.compilations).toBe(1);
  } finally { release(); await issue?.catch(() => {}); await closing; await f.close(); }
});

it.each(['before-close','during-close'] as const)('withholds successful close and byte-owner retirement after compiler uncertainty %s',async phase => {
  const f=await fixture(); let entered:() => void=() => {},release:() => void=() => {};
  const reached=new Promise<void>(resolve => { entered=resolve; }),joined=new Promise<void>(resolve => { release=resolve; });
  const sourceError=Object.assign(Error('NEUTRAL_PRIVATE_RETIREMENT_TEXT'),{ code:'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED' });
  let issue:Promise<unknown> | undefined,closing:Promise<void> | undefined;
  try {
    seam.duringCompilation=async input => {
      entered();
      if (phase==='during-close') {
        const signal=input.compilerSignal; if (!signal) throw Error('NEUTRAL_SIGNAL');
        await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort',() => resolve(),{ once:true }); });
        await joined;
      }
      throw sourceError; // Inert failure, NOT actual process/group uncertainty.
    };
    issue=f.issuer.issue(f.input.operationId); void issue.catch(() => {}); await reached;
    const owner=seam.owners.get(join(f.root,'output-placement')); expect(owner?.rootReferenceObservation()?.state).toBe('open');
    if (phase==='before-close') {
      await expect(issue).rejects.toBe(sourceError); sourceError.code='changed-after-caller-observed'; // Remembered loss cannot revive.
    }
    closing=f.issuer.close(); void closing.catch(() => {}); release();
    if (phase==='during-close') await expect(issue).rejects.toBe(sourceError);
    const error=await closing.catch(cause => cause); expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=compiler-retirement');
    expect(error.cause).toBeUndefined(); expect(String(error)).not.toContain('NEUTRAL_PRIVATE_RETIREMENT_TEXT');
    expect(owner?.rootReferenceObservation()?.state).toBe('open'); await expect(f.issuer.close()).rejects.toBe(error);
  } finally { release(); await issue?.catch(() => {}); await closing?.catch(() => {}); await f.cleanupAfterInertCompilerFailure(); }
});
it.each(['accessor','proxy','unrelated'] as const)('does not evaluate error hooks or infer retirement uncertainty from %s',async shape => {
  const f=await fixture(); let reads=0;
  const ordinary=Object.assign(Error('NEUTRAL_PRIVATE_UNRELATED_ERROR'),{ code:'NOT_A_COMPILER_RETIREMENT_CODE' });
  const failure=shape==='accessor' ? Object.defineProperty(Error('NEUTRAL_PRIVATE_ACCESSOR'), 'code',{
    get() { reads++; return 'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED'; },
  }) : shape==='proxy' ? new Proxy(ordinary,{ getOwnPropertyDescriptor() { reads++; throw Error('NEUTRAL_ERROR_TRAP'); } }) : ordinary;
  try {
    seam.duringCompilation=async () => { throw failure; };
    await expect(f.issuer.issue(f.input.operationId)).rejects.toBe(failure);
    await f.issuer.close(); expect(reads).toBe(0); expect(seam.owners.get(join(f.root,'output-placement'))?.rootReferenceObservation()?.state).toBe('closed');
  } finally { await f.close(); }
});


function workerIdOfFixture() {
  const worker=seam.fixture?.graph.nodes.find(node => node.kind==='workflowWorker');
  if (!worker) throw Error('NEUTRAL_WORKER_REQUIRED'); return worker.id;
}
async function readyCandidate(f: Awaited<ReturnType<typeof fixture>>, assertCurrent: () => Promise<void> = async () => {}) {
  const issued=await f.issuer.issue(f.input.operationId),compiler=issued?.compilerExecution;
  if (!issued||!compiler?.workloads) throw Error('NEUTRAL_COMPILER_REQUIRED');
  // Inert clean-root/Ready seam: this fixture's compiler is nominal lowering,
  // NOT completed native bytes. The bridge itself is separately tested on a
  // genuine complete root. No application, actual Ready CAS or child starts.
  const owner=seam.owners.get(join(f.root,'output-placement')); if (!owner) throw Error('NEUTRAL_OWNER_REQUIRED');
  owner.bindCleanRoot(compiler.workloads);
  const processes=compiler.workloads.processes.map(row => ({ nodeId:row.nodeId,pid:1,
    configurationDigest:row.props.configurationDigest,healthUrl:row.props.healthUrl }));
  await commitLocalNativeGenerationRetirement(compiler,processes,assertCurrent);
  return { compiler,root:compiler.workloads,processes,selection:issued.selection };
}
it('the actual private issuer joins a candidate under its exact Ready root, claim and original compiler owner',async () => {
  const f=await fixture(true,true); let claims=0;
  try {
    const { compiler,root }=await readyCandidate(f,async () => { claims++; }); const before=claims;
    const result=await compileCandidate(compiler,root,workerIdOfFixture());
    expect(result).toBe(seam.candidate); expect(claims-before).toBe(4); expect(seam.candidateCalls).toHaveLength(1);
    expect(seam.candidateCalls[0]).toMatchObject({ root,workerId:workerIdOfFixture(),policy:{ heapMiB:4096,timeoutMs:3600000,maximumGroupRssMiB:8192 } });
    expect(seam.candidateCalls[0]?.root).toBe(root); expect(seam.candidateCalls[0]?.signal.aborted).toBe(false);
  } finally { await f.close(); }
});
it('the actual issuer refuses candidate work before its full Ready retirement commit',async () => {
  const f=await fixture(true,true);
  try {
    const compiler=(await f.issuer.issue(f.input.operationId))?.compilerExecution;
    const before=seam.observations;
    await expect(compileCandidate(compiler,compiler?.workloads,workerIdOfFixture())).rejects.toThrow('check=ready');
    expect(seam.observations).toBe(before); expect(seam.candidateCalls).toHaveLength(0);
  } finally { await f.close(); }
});
it.each([false,'http'] as const)('does not install workflow continuation for non-qualifying %s policy',async policy => {
  const f=await fixture(policy,true);
  try {
    const compiler=(await f.issuer.issue(f.input.operationId))?.compilerExecution;
    await expect(compileCandidate(compiler,compiler?.workloads,workerIdOfFixture())).rejects.toThrow('check=origin');
    expect(seam.candidateCalls).toHaveLength(0);
  } finally { await f.close(); }
});
it('candidate origin refusal happens before proxy/worker hooks or selected-input observations',async () => {
  const f=await fixture(true,true); let traps=0;
  try {
    const { compiler,root }=await readyCandidate(f),before=seam.observations;
    const trapped=new Proxy({},{ get() { traps++; throw Error('PRIVATE_HOOK'); } });
    for (const [origin,expected] of [[{ ...compiler },root],[new Proxy(compiler,{ get() { traps++; throw Error('PRIVATE_COMPILER'); } }),root],[compiler,{ ...root }],[compiler,trapped]] as const) {
      await expect(Reflect.apply(compileCandidate,undefined,[origin,expected,trapped])).rejects.toThrow('check=origin');
    }
    expect(traps).toBe(0); expect(seam.observations).toBe(before); expect(seam.candidateCalls).toHaveLength(0);
  } finally { await f.close(); }
});
it('candidate claim loss is value-free and sticky even after the source callback later succeeds',async () => {
  const f=await fixture(true,true); let lost=false,claims=0;
  try {
    const { compiler,root,processes }=await readyCandidate(f,async () => { claims++; if (lost) throw Error('postgres://PRIVATE'); }); lost=true;
    const failure=await compileCandidate(compiler,root,workerIdOfFixture()).catch(cause => cause);
    expect(failure).toBeInstanceOf(Error); if (!(failure instanceof Error)) throw Error('NEUTRAL_CLOSED_ERROR_REQUIRED');
    expect(failure.message).toBe('LOCAL_NATIVE_WORKFLOW_QUALIFICATION_CHECKPOINT_REQUIRED check=claim'); expect(failure.cause).toBeUndefined();
    lost=false; const before=claims;
    await expect(compileCandidate(compiler,root,workerIdOfFixture())).rejects.toBe(failure);
    expect(claims).toBe(before); expect(seam.candidateCalls).toHaveLength(0);
    await commitLocalNativeGenerationRetirement(compiler,processes,async () => {});
    await expect(compileCandidate(compiler,root,workerIdOfFixture())).rejects.toBe(failure);
    expect(seam.candidateCalls).toHaveLength(0); // Re-Ready cannot replace the first failed claim fence.
  } finally { await f.close(); }
});
it('candidate selection loss refuses before emission under the same actual issuer',async () => {
  const f=await fixture(true,true);
  try {
    const { compiler,root }=await readyCandidate(f); f.input.configurationEnvironment.NEUTRAL_LABEL='changed';
    await expect(compileCandidate(compiler,root,workerIdOfFixture())).rejects.toThrow('check=configuration');
    expect(seam.candidateCalls).toHaveLength(0);
  } finally { await f.close(); }
});
it.each(['claim','selection'] as const)('candidate refuses %s loss after joined emission without returning stale success',async loss => {
  const f=await fixture(true,true); let lost=false;
  try {
    const { compiler,root }=await readyCandidate(f,async () => { if (lost) throw Error('PRIVATE_CLAIM'); });
    seam.duringCandidate=async () => { if (loss==='claim') lost=true; else f.input.configurationEnvironment.NEUTRAL_LABEL='changed-after-emission'; };
    await expect(compileCandidate(compiler,root,workerIdOfFixture())).rejects.toThrow(loss==='claim' ? 'check=claim' : 'check=configuration');
    expect(seam.candidateCalls).toHaveLength(1);
  } finally { await f.close(); }
});
it('issuer close aborts and joins the active candidate before its actual byte owner can close',async () => {
  const f=await fixture(true,true); let entered=() => {},release=() => {};
  const reached=new Promise<void>(resolve => { entered=resolve; }),joined=new Promise<void>(resolve => { release=resolve; });
  let work:Promise<unknown> | undefined,closing:Promise<void> | undefined,done=false;
  try {
    const { compiler,root }=await readyCandidate(f);
    seam.duringCandidate=async signal => { entered(); await joined; if (signal.aborted) throw Error('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); };
    work=compileCandidate(compiler,root,workerIdOfFixture()); void work.catch(() => {}); await reached;
    const owner=seam.owners.get(join(f.root,'output-placement')); if (!owner) throw Error('NEUTRAL_OWNER_REQUIRED');
    closing=f.issuer.close().then(() => { done=true; });
    expect(seam.candidateCalls[0]?.signal.aborted).toBe(true); await new Promise<void>(resolve => setImmediate(resolve)); expect(done).toBe(false);
    expect(owner.retentionObservation()?.state).toBe('open'); release();
    await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); await closing;
    expect(owner.retentionObservation()?.state).toBe('closed');
    await expect(compileCandidate(compiler,root,workerIdOfFixture())).rejects.toThrow('CACHE_CLOSED');
    expect(seam.candidateCalls).toHaveLength(1);
  } finally { release(); await work?.catch(() => {}); await closing; await f.close(); }
});
it.each(['before-close','during-close'] as const)('candidate retirement uncertainty %s prevents issuer custody release',async phase => {
  const f=await fixture(true,true); let entered=() => {},release=() => {};
  const reached=new Promise<void>(resolve => { entered=resolve; }),joined=new Promise<void>(resolve => { release=resolve; });
  const cause=Object.assign(Error('PRIVATE_RETIREMENT'),{ code:'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED' });
  let work:Promise<unknown> | undefined,closing:Promise<void> | undefined;
  try {
    const { compiler,root }=await readyCandidate(f);
    seam.duringCandidate=async () => { entered(); if (phase==='during-close') await joined; throw cause; };
    work=compileCandidate(compiler,root,workerIdOfFixture()); void work.catch(() => {}); await reached;
    if (phase==='before-close') { await expect(work).rejects.toBe(cause); cause.code='mutated-after-catch'; }
    closing=f.issuer.close(); void closing.catch(() => {}); release(); await expect(work).rejects.toBe(cause);
    const failure=await closing.catch(error => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toBe('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=compiler-retirement'); expect(failure.cause).toBeUndefined();
    expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
    await expect(f.issuer.close()).rejects.toBe(failure);
  } finally { release(); await work?.catch(() => {}); await closing?.catch(() => {}); await f.cleanupAfterInertCompilerFailure(); }
});

it('ordinary public output-reuse policy cannot acquire the private workflow continuation',async () => {
  const f=await fixture(true,true,false);
  try {
    const compiler=(await f.issuer.issue(f.input.operationId))?.compilerExecution;
    await expect(compileCandidate(compiler,compiler?.workloads,workerIdOfFixture())).rejects.toThrow('check=origin');
    expect(seam.candidateCalls).toHaveLength(0);
  } finally { await f.close(); }
});
it('an overlapping successful claim observation cannot revive a candidate after another observer records loss',async () => {
  const f=await fixture(true,true); let mode:'ready'|'held'|'fail'='ready',entered=() => {},release=() => {};
  const reached=new Promise<void>(resolve => { entered=resolve; }),held=new Promise<void>(resolve => { release=resolve; });
  let first:Promise<unknown> | undefined;
  try {
    const { compiler,root }=await readyCandidate(f,async () => {
      if (mode==='held') { mode='fail'; entered(); await held; } else if (mode==='fail') throw Error('PRIVATE_CLAIM');
    }); mode='held';
    first=compileCandidate(compiler,root,workerIdOfFixture()); void first.catch(() => {}); await reached;
    const failure=await compileCandidate(compiler,root,workerIdOfFixture()).catch(cause => cause);
    expect(failure).toBeInstanceOf(Error); if (!(failure instanceof Error)) throw Error('NEUTRAL_CLOSED_ERROR_REQUIRED');
    expect(failure.message).toBe('LOCAL_NATIVE_WORKFLOW_QUALIFICATION_CHECKPOINT_REQUIRED check=claim');
    release(); await expect(first).rejects.toBe(failure); expect(seam.candidateCalls).toHaveLength(0);
  } finally { release(); await first?.catch(() => {}); await f.close(); }
});
it('issuer close joins a candidate blocked in the initial claim observer before any emission',async () => {
  const f=await fixture(true,true); let blocked=false,entered=() => {},release=() => {};
  const reached=new Promise<void>(resolve => { entered=resolve; }),held=new Promise<void>(resolve => { release=resolve; });
  let work:Promise<unknown> | undefined,closing:Promise<void> | undefined,closed=false;
  try {
    const { compiler,root }=await readyCandidate(f,async () => { if (blocked) { entered(); await held; } }); blocked=true;
    work=compileCandidate(compiler,root,workerIdOfFixture()); void work.catch(() => {}); await reached;
    const owner=seam.owners.get(join(f.root,'output-placement')); if (!owner) throw Error('NEUTRAL_OWNER_REQUIRED');
    closing=f.issuer.close().then(() => { closed=true; }); await new Promise<void>(resolve => setImmediate(resolve)); expect(closed).toBe(false);
    expect(owner.retentionObservation()?.state).toBe('open'); release();
    await expect(work).rejects.toThrow('check=issuer-closed'); await closing;
    expect(owner.retentionObservation()?.state).toBe('closed'); expect(seam.candidateCalls).toHaveLength(0);
  } finally { release(); await work?.catch(() => {}); await closing; await f.close(); }
});
it('a failed full-member Ready retirement does not install a claim callback for candidate compilation',async () => {
  const f=await fixture(true,true);
  try {
    const compiler=(await f.issuer.issue(f.input.operationId))?.compilerExecution; if (!compiler?.workloads) throw Error('NEUTRAL_COMPILER_REQUIRED');
    await expect(commitLocalNativeGenerationRetirement(compiler,[],async () => {})).rejects.toThrow('LOCAL_APPLICATION_READINESS_RECEIPT_INVALID');
    await expect(compileCandidate(compiler,compiler.workloads,workerIdOfFixture())).rejects.toThrow('check=ready');
    expect(seam.candidateCalls).toHaveLength(0);
  } finally { await f.close(); }
});

it('overlapping Ready commits cannot replace the first recorded claim failure',async () => {
  const f=await fixture(true,true); let lost=false,entered=() => {},release=() => {};
  const reached=new Promise<void>(resolve => { entered=resolve; }),held=new Promise<void>(resolve => { release=resolve; });
  let later:Promise<void> | undefined;
  try {
    const compiler=(await f.issuer.issue(f.input.operationId))?.compilerExecution; if (!compiler?.workloads) throw Error('NEUTRAL_COMPILER_REQUIRED');
    const root=compiler.workloads,owner=seam.owners.get(join(f.root,'output-placement')); if (!owner) throw Error('NEUTRAL_OWNER_REQUIRED');
    owner.bindCleanRoot(root); // Explicit inert clean-root/Ready seam, not complete native bytes.
    const processes=root.processes.map(row => ({ nodeId:row.nodeId,pid:1,configurationDigest:row.props.configurationDigest,healthUrl:row.props.healthUrl }));
    later=commitLocalNativeGenerationRetirement(compiler,processes,async () => { entered(); await held; }); await reached;
    await commitLocalNativeGenerationRetirement(compiler,processes,async () => { if (lost) throw Error('PRIVATE_FIRST_CLAIM'); }); lost=true;
    const failure=await compileCandidate(compiler,root,workerIdOfFixture()).catch(cause => cause);
    expect(failure).toBeInstanceOf(Error); if (!(failure instanceof Error)) throw Error('NEUTRAL_CLOSED_ERROR_REQUIRED');
    expect(failure.message).toBe('LOCAL_NATIVE_WORKFLOW_QUALIFICATION_CHECKPOINT_REQUIRED check=claim');
    release(); await later;
    const outcome=await compileCandidate(compiler,root,workerIdOfFixture()).then(value => ({ ok:true,value }),error => ({ ok:false,error }));
    expect(outcome.ok).toBe(false); expect(Reflect.get(outcome,'error')).toBe(failure);
    expect(seam.candidateCalls).toHaveLength(0);
  } finally { release(); await later; await f.close(); }
});


it('the actual Ready issuer re-enters candidate reproof with its own root, signal and joined owner',async () => {
  const f=await fixture(true,true);
  try {
    const { compiler,root }=await readyCandidate(f),candidate=await compileCandidate(compiler,root,workerIdOfFixture());
    await expect(reproveCandidate(compiler,root,candidate)).resolves.toBe(seam.candidate);
    expect(seam.reproofCalls).toEqual([{ root,candidate,signal:seam.candidateCalls[0]?.signal }]);
    expect(seam.reproofCalls[0]?.signal.aborted).toBe(false); expect(seam.candidateCalls).toHaveLength(1);
  } finally { await f.close(); }
});
it('reproof refuses foreign compiler/root, missing Ready and ordinary selectors before opaque candidate hooks',async () => {
  const f=await fixture(true,true); let traps=0;
  const candidate=new Proxy({},{ get() { traps++; throw Error('PRIVATE_CANDIDATE'); } });
  try {
    const compiler=(await f.issuer.issue(f.input.operationId))?.compilerExecution; if (!compiler?.workloads) throw Error('NEUTRAL_COMPILER_REQUIRED');
    await expect(reproveCandidate(compiler,compiler.workloads,candidate)).rejects.toThrow('check=ready');
    for (const value of [{ ...compiler },new Proxy(compiler,{ get() { traps++; throw Error('PRIVATE_COMPILER'); } })]) {
      await expect(reproveCandidate(value,compiler.workloads,candidate)).rejects.toThrow('check=origin');
    }
    await expect(reproveCandidate(compiler,{ ...compiler.workloads },candidate)).rejects.toThrow('check=origin');
    expect(traps).toBe(0); expect(seam.reproofCalls).toHaveLength(0);
  } finally { await f.close(); }
  const ordinary=await fixture(true,true,false);
  try {
    const compiler=(await ordinary.issuer.issue(ordinary.input.operationId))?.compilerExecution;
    await expect(reproveCandidate(compiler,compiler?.workloads,candidate)).rejects.toThrow('check=origin');
    expect(traps).toBe(0); expect(seam.reproofCalls).toHaveLength(0);
  } finally { await ordinary.close(); }
});
it('claim failure before candidate reproof remains sticky and withholds all compiler inspection',async () => {
  const f=await fixture(true,true); let lost=false;
  try {
    const { compiler,root }=await readyCandidate(f,async () => { if (lost) throw Error('PRIVATE_CLAIM'); }); lost=true;
    const work=reproveCandidate(compiler,root,seam.candidate);
    await expect(work).rejects.toThrow(/^LOCAL_NATIVE_WORKFLOW_QUALIFICATION_CHECKPOINT_REQUIRED check=claim$/u);
    await expect(work).rejects.not.toHaveProperty('cause'); lost=false;
    await expect(reproveCandidate(compiler,root,seam.candidate)).rejects.toThrow('check=claim'); expect(seam.reproofCalls).toHaveLength(0);
  } finally { await f.close(); }
});
it.each(['configuration','runtime','claim'] as const)('withholds reproof after %s changes during byte inspection',async mode => {
  const f=await fixture(true,true); let lost=false;
  try {
    const { compiler,root }=await readyCandidate(f,async () => { if (lost) throw Error('PRIVATE_CLAIM'); });
    seam.duringReproof=async () => {
      if (mode==='configuration') f.input.configurationEnvironment.NEUTRAL_LABEL='changed';
      else if (mode==='runtime') seam.runtime=`sha256:${'d'.repeat(64)}`; else lost=true;
    };
    await expect(reproveCandidate(compiler,root,seam.candidate)).rejects.toThrow('check='+ (mode==='runtime' ? 'runtime-source' : mode));
    expect(seam.reproofCalls).toHaveLength(1); expect(seam.candidateCalls).toHaveLength(0);
  } finally { await f.close(); }
});
it('issuer close joins active candidate byte reproof before closing the exact storage owner',async () => {
  const f=await fixture(true,true); let entered=() => {},release=() => {},done=false;
  const reached=new Promise<void>(resolve => { entered=resolve; }),held=new Promise<void>(resolve => { release=resolve; });
  let work:Promise<unknown> | undefined,closing:Promise<void> | undefined;
  try {
    const { compiler,root }=await readyCandidate(f);
    seam.duringReproof=async signal => { entered(); await held; if (signal.aborted) throw Error('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); };
    work=reproveCandidate(compiler,root,seam.candidate); void work.catch(() => {}); await reached;
    const owner=seam.owners.get(join(f.root,'output-placement')); if (!owner) throw Error('NEUTRAL_OWNER_REQUIRED');
    closing=f.issuer.close().then(() => { done=true; }); await new Promise<void>(resolve => setImmediate(resolve));
    expect(done).toBe(false); expect(seam.reproofCalls[0]?.signal.aborted).toBe(true); expect(owner.retentionObservation()?.state).toBe('open'); release();
    await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); await closing; expect(owner.retentionObservation()?.state).toBe('closed');
    await expect(reproveCandidate(compiler,root,seam.candidate)).rejects.toThrow('CACHE_CLOSED');
  } finally { release(); await work?.catch(() => {}); await closing; await f.close(); }
});
it('issuer close joins reproof accepted before its claim observer yields, then refuses before candidate inspection',async () => {
  const f=await fixture(true,true); let blocked=false,entered=() => {},release=() => {},done=false;
  const reached=new Promise<void>(resolve => { entered=resolve; }),held=new Promise<void>(resolve => { release=resolve; });
  let work:Promise<unknown> | undefined,closing:Promise<void> | undefined;
  try {
    const { compiler,root }=await readyCandidate(f,async () => { if (blocked) { entered(); await held; } }); blocked=true;
    work=reproveCandidate(compiler,root,seam.candidate); void work.catch(() => {}); await reached;
    closing=f.issuer.close().then(() => { done=true; }); await new Promise<void>(resolve => setImmediate(resolve)); expect(done).toBe(false); release();
    await expect(work).rejects.toThrow('check=issuer-closed'); await closing; expect(seam.reproofCalls).toHaveLength(0);
  } finally { release(); await work?.catch(() => {}); await closing; await f.close(); }
});


async function ownedWarmCandidate(compiler: Parameters<typeof openQuery>[0],root: Parameters<typeof openQuery>[1]) { return (await openQuery(compiler,root,'query.neutral')).request('NEUTRAL_BODY_ONLY'); }

it('prepares and re-enters only the exact private Ready issuer query token, then joins it before storage', async () => {
  const f = await fixture();
  try {
    const { compiler,root } = await readyCandidate(f), candidate = await ownedWarmCandidate(compiler,root);
    const prepared = await prepareQuery(compiler,root,candidate);
    expect(seam.queryCalls).toHaveLength(1); expect(seam.queryCalls[0]?.root).toBe(root); expect(seam.queryCalls[0]?.candidate).toBe(candidate);
    await expect(reproveQuery(compiler,root,prepared)).resolves.toBe(root);
    const storage = seam.owners.get(join(f.root,'output-placement')); if (!storage) throw Error('NEUTRAL_OWNER');
    seam.duringQueryClose = async () => { expect(storage.retentionObservation()?.state).toBe('open'); };
    await f.issuer.close(); expect(seam.queryCloses).toEqual([prepared]); expect(storage.retentionObservation()?.state).toBe('closed');
  } finally { await f.close(); }
});
it('withholds private query preparation before actual Ready and refuses copied roots without reading candidate fields', async () => {
  const f = await fixture(); let reads = 0;
  try {
    const compiler = (await f.issuer.issue(f.input.operationId))?.compilerExecution;
    const candidate = new Proxy({}, { get() { reads++; throw Error('PRIVATE'); } });
    await expect(prepareQuery(compiler,compiler?.workloads,candidate)).rejects.toThrow('check=ready');
    await expect(prepareQuery({ ...compiler },compiler?.workloads,candidate)).rejects.toThrow('check=origin');
    await expect(prepareQuery(compiler,{ ...compiler?.workloads },candidate)).rejects.toThrow('check=origin');
    expect(reads).toBe(0); expect(seam.queryCalls).toHaveLength(0);
  } finally { await f.close(); }
});
it('keeps ordinary/default-off issuers unable to prepare query runtime roots', async () => {
  const f = await fixture(true,false,false);
  try {
    const compiler = (await f.issuer.issue(f.input.operationId))?.compilerExecution;
    await expect(prepareQuery(compiler,compiler?.workloads,{})).rejects.toThrow('check=origin'); expect(seam.queryCalls).toHaveLength(0);
  } finally { await f.close(); }
});
it('retains a query preparation refused by its final claim check until issuer close', async () => {
  const f = await fixture(); let lost = false;
  try {
    const { compiler,root } = await readyCandidate(f,async () => { if (lost) throw Error('PRIVATE_CLAIM'); });
    seam.duringQuery = async () => { lost = true; };
    await expect(prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root))).rejects.toThrow('check=claim');
    expect(seam.queryOwned.size).toBe(1); expect(seam.queryCloses).toHaveLength(0);
    await f.issuer.close(); expect(seam.queryOwned.size).toBe(0); expect(seam.queryCloses).toHaveLength(1);
  } finally { await f.close(); }
});
it.each(['configuration','runtime','claim'] as const)('refuses query reproof after %s changes during the accepted read',async mode => {
  const f = await fixture(); let lost = false;
  try {
    const { compiler,root } = await readyCandidate(f,async () => { if (lost) throw Error('PRIVATE_CLAIM'); });
    const token = await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));
    seam.duringQueryReproof = async () => { if (mode==='configuration') f.input.configurationEnvironment.NEUTRAL_LABEL='changed'; else if (mode==='runtime') seam.runtime=`sha256:${'e'.repeat(64)}`; else lost=true; };
    await expect(reproveQuery(compiler,root,token)).rejects.toThrow(`check=${mode==='runtime' ? 'runtime-source' : mode}`);
    expect(seam.queryReproofs).toHaveLength(1);
  } finally { await f.close(); }
});
it('refuses an untracked query token before compiler reproof', async () => {
  const f = await fixture();
  try {
    const { compiler,root } = await readyCandidate(f); await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));
    await expect(reproveQuery(compiler,root,{})).rejects.toThrow('check=origin'); expect(seam.queryReproofs).toHaveLength(0);
  } finally { await f.close(); }
});
it('close joins preparation accepted before a blocked claim observer, without starting adoption',async () => {
  const f = await fixture(); let blocked = false,entered = () => {},release = () => {},done = false;
  const reached = new Promise<void>(resolve => { entered=resolve; }),held = new Promise<void>(resolve => { release=resolve; });
  let work: Promise<unknown> | undefined,closing: Promise<void> | undefined;
  try {
    const { compiler,root } = await readyCandidate(f,async () => { if (blocked) { entered(); await held; } }); const candidate=await ownedWarmCandidate(compiler,root); blocked=true;
    work=prepareQuery(compiler,root,candidate); void work.catch(() => {}); await reached;
    closing=f.issuer.close().then(() => { done=true; }); await new Promise<void>(resolve => setImmediate(resolve)); expect(done).toBe(false);
    release(); await expect(work).rejects.toThrow('check=issuer-closed'); await closing; expect(seam.queryCalls).toHaveLength(0);
  } finally { release(); await work?.catch(() => {}); await closing; await f.close(); }
});
it('joins retained query cleanup before releasing storage and never labels an uncertain cleanup success',async () => {
  const f = await fixture();
  try {
    const { compiler,root } = await readyCandidate(f); await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));
    seam.duringQueryClose = async () => { throw Error('PRIVATE_CUSTODY'); };
    await expect(f.issuer.close()).rejects.toEqual(new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=query-preparation'));
    expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
    await expect(f.issuer.close()).rejects.toThrow('check=query-preparation');
  } finally { seam.duringQueryClose=undefined; await f.cleanupAfterInertCompilerFailure(); }
});
it('latches fixed query cleanup uncertainty from a failed preparation before storage close',async () => {
  const f = await fixture();
  try {
    const { compiler,root } = await readyCandidate(f);
    seam.duringQuery = async () => { const refusal = new Error('PRIVATE'); Object.defineProperty(refusal,'code',{ value:'LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED' }); throw refusal; };
    await expect(prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root))).rejects.toThrow('PRIVATE');
    await expect(f.issuer.close()).rejects.toThrow('check=query-preparation');
    expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
  } finally { await f.cleanupAfterInertCompilerFailure(); }
});


it('opens the fixed query compiler only through the exact Ready issuer and reuses the same accepted start',async()=>{
  const f=await fixture();
  try {
    const compiler=(await f.issuer.issue(f.input.operationId))?.compilerExecution;
    await expect(openQuery(compiler,compiler?.workloads,'query.neutral')).rejects.toThrow('check=ready');
    expect(seam.bootStarts).toHaveLength(0);
    const ready=await readyCandidate(f),first=await openQuery(ready.compiler,ready.root,'query.neutral');
    expect(await openQuery(ready.compiler,ready.root,'query.neutral')).toBe(first);
    expect(seam.bootStarts).toHaveLength(1);expect(seam.bootStarts[0]?.root).toBe(ready.root);
    await expect(first.request('NEUTRAL_BODY_ONLY')).resolves.toEqual({kind:'inert-query-body',source:'NEUTRAL_BODY_ONLY'});
    await f.issuer.close();expect(seam.bootStarts[0]?.signal.aborted).toBe(true);
    expect(seam.bootEvents).toEqual(['initialize','request','retire','close']);
    await expect(first.request('later')).rejects.toThrow('LOCAL_RUNTIME_GENERATION_CACHE_CLOSED');
  }finally{await f.close();}
});
it('does not construct a query compiler for copies, foreign roots, default-off or malformed selections',async()=>{
  const f=await fixture();let reads=0;
  try {
    const {compiler,root}=await readyCandidate(f),proxy=new Proxy({}, {get(){reads++;throw Error('PRIVATE');}});
    await expect(openQuery({...compiler},root,'query.neutral')).rejects.toThrow('check=origin');
    await expect(openQuery(compiler,{...root},'query.neutral')).rejects.toThrow('check=origin');
    await expect(Reflect.apply(openQuery,undefined,[compiler,root,proxy])).rejects.toThrow('check=origin');
    expect(reads).toBe(0);expect(seam.bootStarts).toHaveLength(0);
  }finally{await f.close();}
  const normal=await fixture(true,false,false);
  try{const c=(await normal.issuer.issue(normal.input.operationId))?.compilerExecution;await expect(openQuery(c,c?.workloads,'query.neutral')).rejects.toThrow('check=origin');expect(seam.bootStarts).toHaveLength(0);}finally{await normal.close();}
});
it('joins initialization refused by its final claim before fixed compiler and storage close',async()=>{
  const f=await fixture();let release=()=>{},entered=()=>{},lost=false;
  const held=new Promise<void>(resolve=>{release=resolve;}),reached=new Promise<void>(resolve=>{entered=resolve;});let starting:Promise<unknown>|undefined,closing:Promise<void>|undefined;
  try {
    const {compiler,root}=await readyCandidate(f,async()=>{if(lost)throw Error('PRIVATE_CLAIM');});
    seam.duringBootInitialize=async()=>{entered();await held;lost=true;};
    starting=openQuery(compiler,root,'query.neutral');void starting.catch(()=>{});await reached;
    let closed=false;closing=f.issuer.close().then(()=>{closed=true;});await new Promise<void>(resolve=>setImmediate(resolve));
    expect(closed).toBe(false);expect(seam.bootStarts[0]?.signal.aborted).toBe(true);expect(seam.bootEvents).toEqual(['initialize','retire']);
    expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
    release();await expect(starting).rejects.toThrow('check=claim');await closing;
    expect(seam.bootEvents).toEqual(['initialize','retire','close']);
    expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('closed');
  }finally{release();await starting?.catch(()=>{});await closing;await f.close();}
});
it('retires the fixed writer then joins API byte preparations before final query publisher/storage close',async()=>{
  const f=await fixture();
  try {
    const {compiler,root}=await readyCandidate(f);await openQuery(compiler,root,'query.neutral');await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));
    seam.duringBootRetire=async()=>{expect(seam.queryOwned.size).toBe(1);expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');};
    seam.duringQueryClose=async()=>{expect(seam.bootEvents).toEqual(['initialize','request','retire']);};
    seam.duringBootClose=async()=>{expect(seam.queryOwned.size).toBe(0);expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');};
    await f.issuer.close();expect(seam.bootEvents).toEqual(['initialize','request','retire','close']);
    expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('closed');
  }finally{await f.close();}
});
it('withholds API pins and final storage if fixed writer retirement cannot be confirmed',async()=>{
  const f=await fixture();
  try {
    const {compiler,root}=await readyCandidate(f);await openQuery(compiler,root,'query.neutral');await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));
    seam.duringBootRetire=async()=>{throw Error('PRIVATE_RETIREMENT');};
    await expect(f.issuer.close()).rejects.toEqual(new Error('LOCAL_NATIVE_COMPILER_ISSUER_CLOSE_INCOMPLETE check=query-compiler'));
    expect(seam.queryOwned.size).toBe(1);expect(seam.bootEvents).toEqual(['initialize','request','retire']);
    expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
  }finally{await f.cleanupAfterInertCompilerFailure();}
});
it('rechecks captured configuration and runtime selection on compiler requests and repeated opens',async()=>{
  const f=await fixture();
  try {
    const {compiler,root}=await readyCandidate(f),query=await openQuery(compiler,root,'query.neutral');
    seam.duringBootRequest=async()=>{f.input.configurationEnvironment.NEUTRAL_LABEL='changed';};
    await expect(query.request('edited')).rejects.toThrow('check=configuration');
    await expect(openQuery(compiler,root,'query.neutral')).rejects.toThrow('check=configuration');
    expect(seam.bootStarts).toHaveLength(1);
  }finally{await f.close();}
});

// Real selected-plan projection/Ready registry; the byte preparation is the
// explicit inert seam above. These tests do NOT qualify serving or process reuse.
it('projects only the issuer-owned query token through maintained selected Alchemy lowering',async()=>{
 const f=await fixture();
 try {
  const {compiler,root,selection}=await readyCandidate(f),token=await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));
  const before=seam.validations.length,next=await selectQuery(compiler,root,token);
  expect(seam.validations.slice(before)).toEqual([{root,mode:'full'}]);
  expect(next.operationId).toBe(f.input.operationId);expect(next.compilerExecution?.workloads).toBe(root);
  expect(next.compilerExecution?.selectionAuthority).toBe(compiler.selectionAuthority);
  expect(next.compilerExecution?.requirements).toBe(compiler.requirements);
  expect(next.compilerExecution?.runtimeConnections).toBe(compiler.runtimeConnections);
  expect(next.selection.workloads?.processResourceIds).toEqual(root.processes.map(p=>p.nodeId).sort());
  expect(next.executionMaterialization?.runtimeConnections).toBe(compiler.runtimeConnections);
  // Selection and materialization must bind the actual nominal workload using
  // the portable deployment digest, including the baseline cohort linkage.
  const expectedWorkloadDigest=digestApplicationDeploymentValue(root);
  expect(next.selection.workloads?.digest).toBe(expectedWorkloadDigest);
  expect(next.executionMaterialization?.workloadDigest).toBe(expectedWorkloadDigest);
  expect(next.selection.executionMaterializationDigest).toBe(digestApplicationDeploymentValue(next.executionMaterialization));
  expect(next.selection.cohortDigest).toBe(digestApplicationDeploymentValue({kind:'native-query-body-update',baseline:selection.cohortDigest,workloads:expectedWorkloadDigest}));
  expect(seam.queryCommits).toEqual([]);
  const processes=root.processes.map(row=>({nodeId:row.nodeId,pid:1,healthUrl:row.props.healthUrl,configurationDigest:row.props.configurationDigest}));
  if(!next.compilerExecution)throw Error('NEUTRAL_COMPILER');
  await expect(openQuery(next.compilerExecution,root,'query.neutral')).rejects.toThrow('check=ready');
  await commitLocalNativeGenerationRetirement(next.compilerExecution,processes,async()=>{});
  expect(seam.queryCommits).toEqual([token]);
  // Same-query invariant: only same-query continuation reuses the cold core;
  // another query cannot reintroduce original siblings and undo prior work.
  const continued=await openQuery(next.compilerExecution,root,'query.neutral');
  await expect(continued.request('SECOND_BODY')).resolves.toEqual({kind:'inert-query-body',source:'SECOND_BODY'});
  await expect(openQuery(next.compilerExecution,root,'query.other')).rejects.toThrow('check=selection');
  await expect(openQuery(compiler,root,'query.neutral')).rejects.toThrow('check=origin');
  const reads=seam.queryCalls.length;
  await expect(prepareQuery(next.compilerExecution,root,{})).rejects.toThrow('check=origin');
  await expect(selectQuery(next.compilerExecution,root,token)).rejects.toThrow('check=origin');
  expect(seam.queryCalls).toHaveLength(reads);expect(seam.bootStarts).toHaveLength(1);
 }finally{await f.close();}
});
it('refuses a foreign or copied query preparation before byte inspection or selected-plan projection',async()=>{
 const f=await fixture();let reads=0;
 try{const {compiler,root}=await readyCandidate(f),token=await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));
  const proxy=new Proxy({}, {get(){reads++;throw Error('PRIVATE');}});
  if(!token || typeof token!=='object')throw Error('NEUTRAL_TOKEN');
  for(const value of [proxy,{...token}])await expect(selectQuery(compiler,root,value)).rejects.toThrow('check=origin');
  await expect(selectQuery({...compiler},root,token)).rejects.toThrow('check=origin');
  expect(reads).toBe(0);expect(seam.queryReproofs).toEqual([]);expect(seam.queryCommits).toEqual([]);
 }finally{await f.close();}
});
it('rechecks selection after query preparation inspection and refuses without Ready retirement',async()=>{
 const f=await fixture();
 try{const {compiler,root}=await readyCandidate(f),token=await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));
  seam.duringQueryReproof=async()=>{f.input.configurationEnvironment.NEUTRAL_LABEL='changed';};
  await expect(selectQuery(compiler,root,token)).rejects.toThrow('check=configuration');expect(seam.queryCommits).toEqual([]);
 }finally{await f.close();}
});
it('joins an accepted warm Ready byte-commit before issuer closes publication owners',async()=>{
 const f=await fixture();let release=()=>{},entered=()=>{};const held=new Promise<void>(r=>{release=r;}),reached=new Promise<void>(r=>{entered=r;});
 let committing:Promise<void>|undefined,closing:Promise<void>|undefined;
 try{const {compiler,root}=await readyCandidate(f),token=await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root)),next=await selectQuery(compiler,root,token);
  if(!next.compilerExecution)throw Error('NEUTRAL_COMPILER');
  seam.duringQueryCommit=async()=>{entered();await held;};
  committing=commitLocalNativeGenerationRetirement(next.compilerExecution,root.processes.map(p=>({nodeId:p.nodeId,pid:1,healthUrl:p.props.healthUrl,configurationDigest:p.props.configurationDigest})),async()=>{});void committing.catch(()=>{});await reached;
  let done=false;closing=f.issuer.close().then(()=>{done=true;});await new Promise<void>(r=>setImmediate(r));
  expect(done).toBe(false);expect(seam.queryCloses).toEqual([]);expect(seam.queryOwned.size).toBe(1);
  release();await expect(committing).rejects.toThrow('LOCAL_RUNTIME_GENERATION_CACHE_CLOSED');await closing;
  expect(seam.queryOwned.size).toBe(0);
 }finally{release();await committing?.catch(()=>{});await closing;await f.close();}
});

// Real issuer hooks and sticky guard; compiler/parser bodies remain inert.
it('times the actual private query request and preparation proof boundaries without observing callback values', async () => {
  const f = await fixture();
  try {
    const { compiler,root } = await readyCandidate(f), observation = createCompilationObservation();
    const beforeRuntime = seam.observations;
    await observation.run(async () => {
      const query = await openQuery(compiler,root,'query.neutral');
      const candidate = await query.request('PRIVATE_BODY_NOT_OBSERVED');
      const token = await prepareQuery(compiler,root,candidate);
      expect(await reproveQuery(compiler,root,token)).toBe(root);
      await selectQuery(compiler,root,token);
    });
    const snapshot = observation.snapshot();
    const entry = (name: string) => snapshot.phases.find(row => row.phase === name);
    expect(snapshot.state).toBe('complete');
    for (const name of ['query-compiler-request','query-preparation','query-full-preflight'])
      expect(entry(name)).toMatchObject({ calls:1, active:0, failures:0 });
    expect(entry('query-reproof')).toMatchObject({ calls:seam.queryReproofs.length, active:0, failures:0 });
    const proofs = seam.observations - beforeRuntime;
    expect(proofs).toBeGreaterThan(0);
    expect(entry('query-selection-proof')).toMatchObject({ calls:proofs, active:0, failures:0 });
    expect(entry('query-runtime-source-proof')).toMatchObject({ calls:proofs, active:0, failures:0 });
    expect(entry('query-private-source-proof')).toMatchObject({ calls:2*proofs, active:0, failures:0 });
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_BODY_NOT_OBSERVED');
    expect(JSON.stringify(snapshot)).not.toContain(f.root);
  } finally { await f.close(); }
});

it('continues two same-query Ready generations using one historical compiler and rejects superseded handles',async()=>{
 const f=await fixture();
 try {
  const {compiler,root}=await readyCandidate(f),oldFacade=await openQuery(compiler,root,'query.neutral');
  const candidateA=await oldFacade.request('BODY_A'),tokenA=await prepareQuery(compiler,root,candidateA),nextA=await selectQuery(compiler,root,tokenA);
  if(!nextA.compilerExecution)throw Error('NEUTRAL_COMPILER');
  const processes=root.processes.map(p=>({nodeId:p.nodeId,pid:1,healthUrl:p.props.healthUrl,configurationDigest:p.props.configurationDigest}));
  await commitLocalNativeGenerationRetirement(nextA.compilerExecution,processes,async()=>{});
  await expect(oldFacade.request('OLD_ROOT_BODY')).rejects.toThrow('check=origin');
  const queryCalls=seam.queryCalls.length;
  await expect(prepareQuery(nextA.compilerExecution,root,candidateA)).rejects.toThrow('check=origin');expect(seam.queryCalls).toHaveLength(queryCalls);
  const facadeA=await openQuery(nextA.compilerExecution,root,'query.neutral');
  const candidateB=await facadeA.request('BODY_B'),tokenB=await prepareQuery(nextA.compilerExecution,root,candidateB),nextB=await selectQuery(nextA.compilerExecution,root,tokenB);
  if(!nextB.compilerExecution)throw Error('NEUTRAL_COMPILER');
  await expect(openQuery(nextB.compilerExecution,root,'query.neutral')).rejects.toThrow('check=ready');
  await commitLocalNativeGenerationRetirement(nextB.compilerExecution,processes,async()=>{});
  await expect(facadeA.request('OLD_SECOND_ROOT')).rejects.toThrow('check=origin');
  await expect(openQuery(nextB.compilerExecution,root,'query.other')).rejects.toThrow('check=selection');
  await expect(selectQuery(nextB.compilerExecution,root,tokenB)).rejects.toThrow('check=origin');
  expect(seam.bootStarts).toHaveLength(1);expect(seam.bootEvents).toEqual(['initialize','request','request']);expect(seam.queryCommits).toEqual([tokenA,tokenB]);
 }finally{await f.close();}
});
it('a failed post-Ready byte commit refuses stale nominal serving eligibility',async()=>{
 const f=await fixture();
 try {
  const {compiler,root}=await readyCandidate(f),candidateA=await ownedWarmCandidate(compiler,root),tokenA=await prepareQuery(compiler,root,candidateA),nextA=await selectQuery(compiler,root,tokenA);
  if(!nextA.compilerExecution)throw Error('NEUTRAL_COMPILER');
  const processes=root.processes.map(p=>({nodeId:p.nodeId,pid:1,healthUrl:p.props.healthUrl,configurationDigest:p.props.configurationDigest}));await commitLocalNativeGenerationRetirement(nextA.compilerExecution,processes,async()=>{});
  const facade=await openQuery(nextA.compilerExecution,root,'query.neutral'),candidateB=await facade.request('BODY_B'),tokenB=await prepareQuery(nextA.compilerExecution,root,candidateB),nextB=await selectQuery(nextA.compilerExecution,root,tokenB);
  if(!nextB.compilerExecution)throw Error('NEUTRAL_COMPILER');seam.duringQueryCommit=async()=>{throw Error('INERT_READY_NOT_JOINED');};
  await expect(commitLocalNativeGenerationRetirement(nextB.compilerExecution,processes,async()=>{})).rejects.toThrow('INERT_READY_NOT_JOINED');
  await expect(openQuery(nextA.compilerExecution,root,'query.neutral')).rejects.toThrow('check=origin');await expect(openQuery(nextB.compilerExecution,root,'query.neutral')).rejects.toThrow('check=ready');expect(seam.queryCommits).toEqual([tokenA]);
 }finally{seam.duringQueryCommit=undefined;await f.close();}
});

it('releases preceding prepared bytes only after the successor Ready callback joins',async()=>{
 const f=await fixture();
 try {
  const {compiler,root}=await readyCandidate(f),a=await ownedWarmCandidate(compiler,root),ta=await prepareQuery(compiler,root,a),sa=await selectQuery(compiler,root,ta);
  if(!sa.compilerExecution)throw Error('NEUTRAL_COMPILER');const ps=root.processes.map(p=>({nodeId:p.nodeId,pid:1,healthUrl:p.props.healthUrl,configurationDigest:p.props.configurationDigest}));
  expect(seam.queryCloses).toEqual([]);await commitLocalNativeGenerationRetirement(sa.compilerExecution,ps,async()=>{});
  const b=await ownedWarmCandidate(sa.compilerExecution,root),tb=await prepareQuery(sa.compilerExecution,root,b),sb=await selectQuery(sa.compilerExecution,root,tb);
  if(!sb.compilerExecution)throw Error('NEUTRAL_COMPILER');expect(seam.queryCloses).toEqual([]);
  await commitLocalNativeGenerationRetirement(sb.compilerExecution,ps,async()=>{});
  expect(seam.queryCloses).toEqual([ta]);expect(seam.queryOwned.size).toBe(1);if(!tb||typeof tb!=='object')throw Error('NEUTRAL_QUERY_TOKEN_REQUIRED');expect(seam.queryOwned.has(tb)).toBe(true);expect(seam.bootEvents).toEqual(['initialize','request','request']);
  await f.issuer.close();expect(seam.queryCloses).toEqual([ta,tb]);
 }finally{await f.close();}
});
it('an ordinary cold Ready joins the old query writer before closing bytes and final publication',async()=>{
 const f=await fixture();
 try {
  const {compiler,root}=await readyCandidate(f),a=await ownedWarmCandidate(compiler,root),ta=await prepareQuery(compiler,root,a),sa=await selectQuery(compiler,root,ta);
  if(!sa.compilerExecution)throw Error('NEUTRAL_COMPILER');const ps=root.processes.map(p=>({nodeId:p.nodeId,pid:1,healthUrl:p.props.healthUrl,configurationDigest:p.props.configurationDigest}));await commitLocalNativeGenerationRetirement(sa.compilerExecution,ps,async()=>{});
  const cold=(await f.issuer.issue(f.input.operationId))?.compilerExecution;if(!cold)throw Error('NEUTRAL_COMPILER');
  seam.duringBootRetire=async()=>{expect(seam.queryCloses).toEqual([]);expect(seam.queryOwned.size).toBe(1);};
  seam.duringQueryClose=async()=>{expect(seam.bootEvents).toEqual(['initialize','request','retire']);};
  seam.duringBootClose=async()=>{expect(seam.queryOwned.size).toBe(0);};
  await commitLocalNativeGenerationRetirement(cold,ps,async()=>{});
  expect(seam.bootEvents).toEqual(['initialize','request','retire','close']);expect(seam.queryCloses).toEqual([ta]);
  seam.duringBootRetire=undefined;seam.duringQueryClose=undefined;seam.duringBootClose=undefined;
  await openQuery(cold,cold.workloads,'query.neutral');expect(seam.bootStarts).toHaveLength(2);
 }finally{await f.close();}
});
it('uncertain old writer retirement at cold Ready withholds bytes and latches close incomplete',async()=>{
 const f=await fixture();
 try {
  const {compiler,root}=await readyCandidate(f),a=await ownedWarmCandidate(compiler,root),ta=await prepareQuery(compiler,root,a),sa=await selectQuery(compiler,root,ta);
  if(!sa.compilerExecution)throw Error('NEUTRAL_COMPILER');const ps=root.processes.map(p=>({nodeId:p.nodeId,pid:1,healthUrl:p.props.healthUrl,configurationDigest:p.props.configurationDigest}));await commitLocalNativeGenerationRetirement(sa.compilerExecution,ps,async()=>{});
  const cold=(await f.issuer.issue(f.input.operationId))?.compilerExecution;if(!cold)throw Error('NEUTRAL_COMPILER');seam.duringBootRetire=async()=>{throw Error('INERT_WRITER_UNCONFIRMED');};
  await expect(commitLocalNativeGenerationRetirement(cold,ps,async()=>{})).rejects.toThrow('check=query-compiler');
  expect(seam.queryCloses).toEqual([]);expect(seam.queryOwned.size).toBe(1);await expect(openQuery(sa.compilerExecution,root,'query.neutral')).rejects.toThrow('check=origin');
  await expect(f.issuer.close()).rejects.toThrow('check=query-compiler');expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
 }finally{seam.duringBootRetire=undefined;await f.cleanupAfterInertCompilerFailure();}
});

it('cold Ready joins an initializer already accepted before its writer inventory snapshot',async()=>{
 const f=await fixture();let enter=()=>{},release=()=>{};const reached=new Promise<void>(resolve=>{enter=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});let opening:Promise<unknown>|undefined,committing:Promise<void>|undefined;
 try {
  const {compiler,root}=await readyCandidate(f);seam.duringBootInitialize=async()=>{enter();await held;};opening=openQuery(compiler,root,'query.neutral');void opening.catch(()=>{});await reached;
  const cold=(await f.issuer.issue(f.input.operationId))?.compilerExecution;if(!cold)throw Error('NEUTRAL_COMPILER');const ps=root.processes.map(p=>({nodeId:p.nodeId,pid:1,healthUrl:p.props.healthUrl,configurationDigest:p.props.configurationDigest}));let done=false;
  committing=commitLocalNativeGenerationRetirement(cold,ps,async()=>{}).then(()=>{done=true;});await new Promise<void>(resolve=>setImmediate(resolve));expect(done).toBe(false);expect(seam.bootEvents).toEqual(['initialize']);
  release();await expect(opening).rejects.toThrow('check=origin');await committing;expect(seam.bootEvents).toEqual(['initialize','retire','close']);expect(done).toBe(true);
 }finally{release();await opening?.catch(()=>{});await committing?.catch(()=>{});seam.duringBootInitialize=undefined;await f.close();}
});
it('cold Ready joins a late accepted preparation before retiring its exact byte reference',async()=>{
 const f=await fixture();let enter=()=>{},release=()=>{};const reached=new Promise<void>(resolve=>{enter=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});let preparing:Promise<unknown>|undefined,committing:Promise<void>|undefined;
 try {
  const {compiler,root}=await readyCandidate(f),candidate=await ownedWarmCandidate(compiler,root);seam.duringQuery=async()=>{enter();await held;};preparing=prepareQuery(compiler,root,candidate);void preparing.catch(()=>{});await reached;
  const cold=(await f.issuer.issue(f.input.operationId))?.compilerExecution;if(!cold)throw Error('NEUTRAL_COMPILER');const ps=root.processes.map(p=>({nodeId:p.nodeId,pid:1,healthUrl:p.props.healthUrl,configurationDigest:p.props.configurationDigest}));let done=false;
  committing=commitLocalNativeGenerationRetirement(cold,ps,async()=>{}).then(()=>{done=true;});await new Promise<void>(resolve=>setImmediate(resolve));expect(done).toBe(false);expect(seam.queryCloses).toEqual([]);
  release();await expect(preparing).rejects.toThrow('check=origin');await committing;expect(seam.queryCloses).toHaveLength(1);expect(seam.queryOwned.size).toBe(0);expect(seam.bootEvents).toEqual(['initialize','request','retire','close']);expect(done).toBe(true);
 }finally{release();await preparing?.catch(()=>{});await committing?.catch(()=>{});seam.duringQuery=undefined;await f.close();}
});

it('root DEV reconciles the same persisted Build across eligible requests in one compiler lifetime', async () => {
  const f = await fixture(true, false, true, true);
  const reconcile = vi.spyOn(localApplicationBuild, 'reconcileLocalApplicationBuild');
  try {
    const { compiler, root } = await readyCandidate(f);
    const warm = await f.openRootQuery(compiler, root), again = await f.openRootQuery(compiler, root);
    expect(seam.bootStarts).toHaveLength(1);
    expect(seam.bootStarts[0]?.queryId).toBeUndefined();
    expect(seam.bootStarts[0]?.root).toBe(root);
    expect(await f.readBuildOutput()).toBeUndefined();
    expect(await warm.requestNext()).toMatchObject({ kind: 'candidate' });
    const first = await f.readBuildOutput();
    expect(first).toMatchObject({ revision: 1, value: { value: {
      artifactReference: '00000000-0000-0000-0000-000000000001',
      artifacts: [{ nodeId: 'neutral-gateway', reference: '00000000-0000-0000-0000-000000000001',
        digest: 'sha256:' + 'b'.repeat(64) }],
    } } });
    expect(await again.requestNext()).toMatchObject({ kind: 'candidate' });
    expect(await f.readBuildOutput()).toMatchObject({ revision: 2 });
    expect(seam.bootEvents).toEqual(['initialize', 'root-request', 'root-request']);
    expect(reconcile).toHaveBeenCalledTimes(2);
  } finally { reconcile.mockRestore(); await f.close(); }
});
it('opens the explicit root query qualifier only for the serving revision', async () => {
  const f = await fixture(true, false, true, true);
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    seam.duringBootInitialize = () => held;
    const issued = await f.issuer.issue(f.input.operationId), compiler = issued?.compilerExecution, root = compiler?.workloads;
    if (!compiler || !root) throw Error('NEUTRAL_COMPILER_REQUIRED');
    expect(seam.bootStarts).toEqual([]);
    await expect(f.openRootQuery(compiler, root)).rejects.toThrow('check=ready');
    expect((await f.issuer.issue(f.input.operationId))?.compilerExecution?.workloads).toBe(root);
    expect(seam.bootStarts).toEqual([]);
    seam.owners.get(join(f.root, 'output-placement'))?.bindCleanRoot(root);
    const processes = root.processes.map(row => ({ nodeId: row.nodeId, pid: 1,
      configurationDigest: row.props.configurationDigest, healthUrl: row.props.healthUrl }));
    await commitLocalNativeGenerationRetirement(compiler, processes, async () => {});
    expect(seam.bootEvents).toEqual([]);
    const opening = f.openRootQuery(compiler, root);
    await vi.waitFor(() => expect(seam.bootEvents).toEqual(['initialize']));
    const sameRoot = f.openRootQuery(compiler, root);
    release();
    const [warm] = await Promise.all([opening, sameRoot]);
    expect(seam.bootStarts).toMatchObject([{ root, baseline: 'serving' }]);
    expect(await warm.requestNext()).toMatchObject({ kind: 'candidate' });
    expect(seam.bootStarts).toHaveLength(1);
    expect(seam.bootEvents).toEqual(['initialize', 'root-request']);
  } finally { release(); seam.duringBootInitialize = undefined; await f.close(); }
});
it('Ready of a changed revision retires an explicitly opened query qualifier', async () => {
  const f = await fixture(true, false, true, true);
  try {
    const first = await readyCandidate(f);
    await f.openRootQuery(first.compiler, first.root);
    seam.runtime = `sha256:${'d'.repeat(64)}`;
    const { compiler, root } = await readyCandidate(f);
    expect(root).not.toBe(first.root);
    expect(seam.bootStarts.map(start => start.root)).toEqual([first.root]);
    expect(seam.bootEvents.filter(event => event === 'retire')).toHaveLength(1);
    await f.openRootQuery(compiler, root);
    expect(seam.bootStarts.map(start => start.root)).toEqual([first.root, root]);
  } finally { await f.close(); }
});
it('ordinary query byte reuse still cannot open the automatic root compiler',async()=>{const f=await fixture();try{const{compiler,root}=await readyCandidate(f);await expect(f.openRootQuery(compiler,root)).rejects.toThrow('check=selection');expect(seam.bootStarts).toHaveLength(0);}finally{await f.close();}});
it('root source adoption runs after the real issuer Ready commit and before old prepared byte retirement',async()=>{const f=await fixture(true,false,true,true);try{const{compiler,root}=await readyCandidate(f),warm=await f.openRootQuery(compiler,root),result=await warm.requestNext();if(result.kind!=='candidate')throw Error('NEUTRAL_ROOT_CANDIDATE');const token=await prepareQuery(compiler,root,result.candidate),selected=await selectQuery(compiler,root,token);expect(seam.bootEvents).toEqual(['initialize','root-request']);if(!selected.compilerExecution?.workloads)throw Error('NEUTRAL_ROOT');const processes=selected.compilerExecution.workloads.processes.map(process=>({nodeId:process.nodeId,configurationDigest:process.props.configurationDigest,healthUrl:process.props.healthUrl,pid:12345}));await commitLocalNativeGenerationRetirement(selected.compilerExecution,processes,async()=>{});expect(seam.queryCommits).toEqual([token]);expect(seam.bootEvents).toEqual(['initialize','root-request','root-adopt']);await expect(warm.requestNext()).rejects.toThrow('check=origin');await f.openRootQuery(selected.compilerExecution,selected.compilerExecution.workloads);expect(seam.bootStarts).toHaveLength(1);}finally{await f.close();}});

it('writer-only issuer retirement joins the fixed writer while retaining candidate and native/output pins',async()=>{
 const f=await fixture();
 try{
  const{compiler,root}=await readyCandidate(f);await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));
  const retired=f.issuer.retireCompilerWriters();expect(f.issuer.retireCompilerWriters()).toBe(retired);await retired;
  expect(seam.bootStarts[0]?.signal.aborted).toBe(true);expect(seam.bootEvents).toEqual(['initialize','request','retire']);
  expect(seam.queryOwned.size).toBe(1);expect(seam.queryCloses).toHaveLength(0);expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
  await expect(f.issuer.issue(f.input.operationId)).rejects.toThrow('ISSUER_CLOSED');
  await f.issuer.close();expect(seam.bootEvents).toEqual(['initialize','request','retire','close']);expect(seam.queryOwned.size).toBe(0);
 }finally{await f.close();}
});
it('writer-only retirement waits for a late accepted initializer then joins its writer without closing its bytes',async()=>{
 const f=await fixture();let enter=()=>{},release=()=>{};const reached=new Promise<void>(r=>{enter=r;}),held=new Promise<void>(r=>{release=r;});let opening:Promise<unknown>|undefined;
 try{
  const{compiler,root}=await readyCandidate(f);seam.duringBootInitialize=async()=>{enter();await held;};opening=openQuery(compiler,root,'query.neutral');void opening.catch(()=>{});await reached;
  let done=false;const retiring=f.issuer.retireCompilerWriters().then(()=>{done=true;});await new Promise<void>(r=>setImmediate(r));expect(done).toBe(false);expect(seam.bootStarts[0]?.signal.aborted).toBe(true);
  release();await expect(opening).rejects.toThrow();await retiring;expect(seam.bootEvents).toEqual(['initialize','retire']);expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
  await f.issuer.close();expect(seam.bootEvents).toEqual(['initialize','retire','close']);
 }finally{release();await opening?.catch(()=>{});await f.close();}
});
it('uncertain writer-only retirement is sticky and never releases retained query preparations or output storage',async()=>{
 const f=await fixture();
 try{
  const{compiler,root}=await readyCandidate(f);await prepareQuery(compiler,root,await ownedWarmCandidate(compiler,root));seam.duringBootRetire=async()=>{throw Error('INERT_JOIN_UNCONFIRMED');};
  const retiring=f.issuer.retireCompilerWriters();await expect(retiring).rejects.toThrow('check=query-compiler');expect(f.issuer.retireCompilerWriters()).toBe(retiring);await expect(f.issuer.close()).rejects.toThrow('check=query-compiler');
  expect(seam.bootEvents).toEqual(['initialize','request','retire']);expect(seam.queryOwned.size).toBe(1);expect(seam.queryCloses).toHaveLength(0);expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
 }finally{await f.cleanupAfterInertCompilerFailure();}
});

it.each(['writer','close'])('reserves %s retirement before synchronous abort-listener reentry',async mode=>{
 const f=await fixture();let reentered:Promise<void>|undefined,reenteredClose:Promise<void>|undefined;
 try{
  const{compiler,root}=await readyCandidate(f);await openQuery(compiler,root,'query.neutral');const signal=seam.bootStarts[0]?.signal;if(!signal)throw Error('NEUTRAL_SIGNAL');
  signal.addEventListener('abort',()=>{reentered=f.issuer.retireCompilerWriters();reenteredClose=f.issuer.close();},{once:true});
  const retiring=mode==='writer'?f.issuer.retireCompilerWriters():f.issuer.close();
  expect(reentered).toBe(f.issuer.retireCompilerWriters());expect(reenteredClose).toBe(f.issuer.close());expect(mode==='writer'?reentered:reenteredClose).toBe(retiring);
  await retiring;await reenteredClose;expect(seam.bootEvents).toEqual(['initialize','retire','close']);
 }finally{await f.close();}
});

it('joins an owner registered after retirement begins without starting its initializer or releasing storage',async()=>{
 const f=await fixture();let enter=()=>{},release=()=>{};const reached=new Promise<void>(r=>{enter=r;}),held=new Promise<void>(r=>{release=r;});let opening:Promise<unknown>|undefined,retiring:Promise<void>|undefined;
 try{
  const{compiler,root}=await readyCandidate(f);seam.duringBootCreate=async()=>{enter();await held;};opening=openQuery(compiler,root,'query.neutral');void opening.catch(()=>{});await reached;
  let done=false;retiring=f.issuer.retireCompilerWriters().then(()=>{done=true;});await new Promise<void>(r=>setImmediate(r));expect(done).toBe(false);expect(seam.bootEvents).toEqual([]);expect(seam.bootStarts[0]?.signal.aborted).toBe(true);
  release();await expect(opening).rejects.toThrow();await retiring;expect(seam.bootEvents).toEqual(['retire']);expect(seam.queryCloses).toHaveLength(0);expect(seam.owners.get(join(f.root,'output-placement'))?.retentionObservation()?.state).toBe('open');
  await f.issuer.close();expect(seam.bootEvents).toEqual(['retire','close']);
 }finally{release();await opening?.catch(()=>{});await retiring?.catch(()=>{});await f.close();}
});


it.each([true, false])('the existing issuer propagates required root baseline only for selected root DEV: %s', async required => {
  const f = await fixture(true, false, true, required), observed: (true | undefined)[] = [];
  try {
    seam.duringCompilation = async input => { observed.push(input.requireRootQueryBaseline); };
    const issued = await f.issuer.issue(f.input.operationId);
    expect(issued?.compilerExecution).toBeDefined();
    expect(observed).toEqual([required ? true : undefined]); expect(seam.bootStarts).toHaveLength(0);
  } finally { await f.close(); }
});
