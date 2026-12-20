// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Inert native integration: real cold parent pipeline, nominal workload lowering,
// completed storage, serving baseline and file correspondence. ONLY child writer,
// parser and Ready are seams. No real child, authored module, SDK or provider runs.
import { createHash } from 'node:crypto';
import { format,inspect as inspectError } from 'node:util';
import { writeFileSync } from 'node:fs';
import { mkdir,mkdtemp,readFile,realpath,rm,writeFile } from 'node:fs/promises';
import { basename,join } from 'node:path';
import { tmpdir } from 'node:os';
import { canonicalJsonV1String } from '@archimancy/core';
import { isIssuedLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { localDevRuntimeReplacementCheck } from '../src/pipeline/local-dev-runtime-replacement.js';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { captureDiscoveredApplicationProfileAuthority,inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { afterEach,expect,it,vi } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { workflowWorkerExecutionUnit } from '../src/application-workflows/execution-unit.js';
import { compileApplicationOperationCatalog,compileApplicationWorkloadAuthority,applicationStaticAuthorityManifest } from '../src/application-operations/index.js';
import { assertApiLocalApplicationRuntimeConfiguration,reproveApiLocalWorkflowQualificationCandidate as reproveApiCandidate,compileApiLocalWorkflowQualificationCandidate as compileApiCandidate,compileApiLocalApplicationRuntime,captureLocalRuntimeNativeBaseline,releaseLocalRuntimeNativeBaseline,localApplicationRuntimeSourceIdentity,
  compileLocalDevWorkflowNativeCandidate as compileCandidate,prepareLocalDevWorkflowNativeCompilation as prepare,inspectLocalDevWorkflowNativeCompilation as inspect } from '../src/pipeline/local-application-runtime.js';
import { createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';
import { snapshotLocalRuntimeCompilerEmissionDescriptor } from '../src/pipeline/local-runtime-compiler-process.js';
import type { LocalRuntimeCompilerEmissionDescriptor,LocalRuntimeCompilerEmissionResult,LocalRuntimeCompilerProcessPolicy } from '../src/pipeline/local-runtime-compiler-process.js';
const seam=vi.hoisted(() => ({ produce:undefined as ((input:LocalRuntimeCompilerEmissionDescriptor) => Promise<LocalRuntimeCompilerEmissionResult>) | undefined,
  origins:new WeakMap<object,{ input:LocalRuntimeCompilerEmissionDescriptor; writer:Readonly<{directory:string}> }>(),writers:new WeakMap<object,string>(),
  afterRead:undefined as ((path:string) => void) | undefined,afterOpen:undefined as ((path:string) => void) | undefined,reads:0,signals:[] as (AbortSignal | undefined)[],policies:[] as (LocalRuntimeCompilerProcessPolicy | undefined)[],manifestOpens:0,
  onResult:undefined as (() => void) | undefined,onFinalValidation:undefined as (() => void) | undefined }));
const partialPublication=vi.hoisted((): { failure?:Error | undefined } => ({}));
vi.mock('../src/pipeline/local-runtime-compiler-process.js',async original => {
  const actual=await original<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  const produce:typeof actual.runIsolatedLocalRuntimeCompiler=async (input,_policy,_observe,signal) => {
    seam.signals.push(signal); seam.policies.push(_policy);
    if (!seam.produce) throw new Error('NEUTRAL_INERT_PRODUCER_REQUIRED');
    const snapshot=actual.snapshotLocalRuntimeCompilerEmissionDescriptor(input),result=await seam.produce(snapshot),writer=Object.freeze({ directory:snapshot.outDir });
    seam.writers.set(writer,snapshot.outDir); seam.origins.set(result,{ input:snapshot,writer }); seam.onResult?.(); return result;
  };
  return { ...actual,runIsolatedLocalRuntimeCompiler:produce,
    isIssuedLocalRuntimeCompilerEmissionResult:(value:object) => seam.origins.has(value),
    localRuntimeCompilerEmissionInput:(value:object) => { const row=seam.origins.get(value); if (!row) throw new Error('COMPLETION_UNISSUED'); return row.input; },
    localRuntimeCompilerGenerationCompletion:(value:object) => { const row=seam.origins.get(value); if (!row) throw new Error('COMPLETION_UNISSUED'); return row.writer; },
    assertLocalRuntimeCompilerGenerationCompletion:(value:object,path:string) => { if (seam.writers.get(value)!==path) throw new Error('COMPLETION_UNISSUED'); } };
});
vi.mock('../src/pipeline/local-runtime-entrypoint-validation.js',async original => {
  const actual=await original<typeof import('../src/pipeline/local-runtime-entrypoint-validation.js')>();
  return { ...actual,withIsolatedNativeRuntimePreflight:async <T>(run:() => Promise<T>) => run(),
    assertLocalRuntimeEntrypoint:async () => {},assertLocalRuntimeEntrypoints:async (entries:readonly unknown[]) => { if (!entries.length) seam.onFinalValidation?.(); } };
});
vi.mock('node:child_process',async original => ({ ...await original<typeof import('node:child_process')>(),spawn:() => { throw new Error('NEUTRAL_REAL_CHILD_FORBIDDEN'); } }));
vi.mock('node:fs/promises',async original => {
  const actual=await original<typeof import('node:fs/promises')>();
  return { ...actual,unlink:async (path:Parameters<typeof actual.unlink>[0]) => {
    if (partialPublication.failure && typeof path==='string' && path.includes('/runtime-custody/.') && path.endsWith('.tmp')) throw partialPublication.failure;
    return actual.unlink(path);
  },open:async (...args:Parameters<typeof actual.open>) => {
    const handle=await actual.open(...args),read=handle.read,path=String(args[0]);
    if (path.endsWith('/typekro/typekro-composition.json')) { seam.manifestOpens++; const after=seam.afterOpen; seam.afterOpen=undefined; after?.(path); }
    Reflect.set(handle,'read',async (...args:unknown[]) => {
      seam.reads++; const value=await Reflect.apply(read,handle,args),after=seam.afterRead; seam.afterRead=undefined; after?.(path); return value;
    }); return handle;
  } };
});
afterEach(() => { seam.produce=undefined; seam.afterRead=undefined; seam.afterOpen=undefined; seam.reads=0; seam.signals.length=0; seam.policies.length=0; seam.manifestOpens=0; seam.onResult=undefined; seam.onFinalValidation=undefined; partialPublication.failure=undefined; });
const hash=(text:string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
// A cold compile holds two generations: its output and the discovery scratch
// that shares the original issuer's retention count until it closes.
async function fixture(serving=true,maximumGenerations=8,includeWorker=true,compilerSignal?:AbortSignal) {
  const root=await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-workflow-compile-')));
  const selected=localRuntimeWorkloadFixture(undefined,undefined,{ nativeWorkflow:true,workflowHttpCaller:false });
  captureDiscoveredApplicationProfileAuthority(selected.authoredGraph);
  const selection=applicationImplementationGraphSelection(selected.authoredGraph,selected.plan,{ materializeRuntimeConnections:true });
  const bindings=selection.bindings.map(binding => { const implementation=selected.plan.implementations.find(value => value.id===binding.implementationId);
    if (!implementation) throw new Error('NEUTRAL_IMPLEMENTATION');
    return { ...binding,profileDigest:selected.plan.profile.digest,configurationDigest:implementation.identity.configurationDigest }; });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(selected.authoredGraph,selected.graph,'local',['local'],bindings,selected.plan)).toBe(true);
  const owner=await createLocalRuntimeOutputReuseLifetime(join(root,'placements'),'eligible-http-and-query',
    { maximumGenerations,maximumStoredBytes:1048576,maximumPins:16,inventory:{ maximumEntries:128,maximumBytes:131072,maximumDepth:12 } });
  const storage=owner.generations; if (!storage) throw new Error('NEUTRAL_STORAGE');
  const graph=selected.graph,worker=graph.nodes.find(node => node.kind==='workflowWorker');
  if (worker?.kind!=='workflowWorker') throw new Error('NEUTRAL_WORKER');
  const catalog=compileApplicationOperationCatalog(graph),contract=workflowContract(graph,worker,catalog,compileApplicationWorkloadAuthority(graph,catalog),[],applicationStaticAuthorityManifest(graph),'local');
  const entrypoint=join(root,'app.ts'); await writeFile(entrypoint,'// Never imported.');
  let coldInput:LocalRuntimeCompilerEmissionDescriptor | undefined;
  const produce=async (input:LocalRuntimeCompilerEmissionDescriptor) => {
    if (!input.workflowQualificationWorkerId) coldInput=input;
    const folder=join(input.outDir,'typekro/workflows',worker.name),source=join(folder,'workflow-worker.mjs');
    await mkdir(folder,{ recursive:true,mode:0o700 });
    const text=input.workflowQualificationWorkerId ? 'export const qualification=true;' : 'export const neutral=true;',generated='export const generated=1;';
    await writeFile(source,text,{ mode:0o600 }); await writeFile(join(folder,'workflow-worker.generated.ts'),generated,{ mode:0o600 });
    const workflowContainer=await emitGeneratedApplicationContainer({ graphName:graph.metadata.name,workloadName:worker.name,role:'workflow-worker',
      artifactDir:folder,sourcePath:source,sourceDigest:hash(text),entrypoint:'/app/workflow-worker.mjs',baseImage:`node:22-alpine@sha256:${'b'.repeat(64)}` });
    const queryFolder=join(input.outDir,'query'),querySource=join(queryFolder,'runtime.mjs'),queryText='export const result=1;';
    await mkdir(queryFolder,{ mode:0o700 }); await writeFile(querySource,queryText,{ mode:0o600 });
    const queryContainer=await emitGeneratedApplicationContainer({ graphName:graph.metadata.name,workloadName:selected.artifact.name,role:'queryGateway',
      artifactDir:queryFolder,sourcePath:querySource,sourceDigest:hash(queryText),entrypoint:'/app/runtime.mjs',baseImage:`node:22-alpine@sha256:${'b'.repeat(64)}` });
    const manifest=JSON.stringify({ apiVersion:'archimancy.com/v1alpha1',kind:'TypeKroCompositionBundle',spec:{
      runtimeSchemaValidationProtocol:jsonSchemaCallableValidationProtocol,migrations:[],
      reactive:[{ ...selected.artifact,source:querySource,digest:hash(queryText),container:queryContainer }],
      workflows:includeWorker ? [{ nodeId:worker.id,name:worker.name,source,digest:hash(text),executionNodeIds:[worker.id,...worker.handlers.map(row => row.nodeId)],
        databaseConsumerNodeIds:[],readiness:{ path:'/readyz',port:8081 },container:workflowContainer }] : [] } });
    const manifestJsonPath=join(input.outDir,'typekro/typekro-composition.json'); await writeFile(manifestJsonPath,manifest,{ mode:0o600 });
    return Object.freeze({ manifestJsonPath,manifestDigest:hash(manifest),consumedWeb:false,privateConfigurationFiles:[],privateCredentialRegistrations:[],capturedHostMembers:[],
      ...(input.workflowQualificationWorkerId ? { workflowQualification:Object.freeze({ kind:'qualification-emission-candidate' as const,workerId:worker.id,sourcePath:source,
        digest:hash(text),sizeBytes:Buffer.byteLength(text),generatedSourceDigest:hash(generated),membershipDigest:hash(canonicalJsonV1String(workflowWorkerExecutionUnit(contract))) }) } : {}) });
  };
  seam.produce=produce;
  let native:Awaited<ReturnType<typeof compileApiLocalApplicationRuntime>>;
  try { native=await compileApiLocalApplicationRuntime({ ...selected,entrypoint,compositionName:'composition',profile:'local',privateArtifactRoot:root,outputReuseLifetime:owner,
    ...(compilerSignal ? { compilerSignal } : {}),
    configurationEnvironment:{ NEUTRAL_LABEL:'before' },sourceBundleDigest:hash('source'),sourceGraphDigest:digestApplicationDeploymentValue(graph),sourcePlanDigest:digestApplicationDeploymentValue(selected.plan),
    expectedRuntimeSourceIdentity:await localApplicationRuntimeSourceIdentity(graph,entrypoint) });
  } catch (cause) { await owner.close(); await rm(root,{ recursive:true,force:true }); throw cause; }
  if (serving) await owner.commitServingRoot(native,async () => {}); // Explicit inert Ready seam.
  let baseline:Awaited<ReturnType<typeof captureLocalRuntimeNativeBaseline>> | undefined;
  if (serving) baseline=await captureLocalRuntimeNativeBaseline(native,graph);
  return { root,owner,storage,graph,worker,native,baseline,contract,coldInput:() => coldInput,
    issue:async (supplied:LocalRuntimeCompilerEmissionDescriptor) => {
      const input=snapshotLocalRuntimeCompilerEmissionDescriptor(supplied),result=await produce(input),writer=Object.freeze({ directory:input.outDir }); seam.writers.set(writer,input.outDir); seam.origins.set(result,{ input,writer }); return result;
    },close:async () => { if (baseline) releaseLocalRuntimeNativeBaseline(baseline); await owner.close(); await rm(root,{ recursive:true,force:true }); } };
}
it('prepares and joins qualification through the actual native baseline and the same storage owner',async () => {
  const f=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),original=f.coldInput(); if (!original) throw new Error('NEUTRAL_INPUT');
    expect(prepared.input.outDir).not.toBe(original.outDir); expect(prepared.input.workflowQualificationWorkerId).toBe(f.worker.id);
    const { outDir:_out,workflowQualificationWorkerId:_worker,...inherited }=prepared.input;
    const { outDir:_old,...expected }=original; expect(inherited).toEqual(expected);
    const result=await f.issue(prepared.input),description=await inspect(f.baseline,f.graph,prepared.allocation,result);
    expect(description.workloads).toBe(f.native); expect(description.process.artifact.role).toBe('workflow');
    expect(description.candidate).toBe(result.workflowQualification); expect(description.generation.directory).toBe(prepared.input.outDir);
    expect(f.owner.retentionObservation()?.completedGenerations).toBe(2);
  } finally { await f.close(); }
});

it('refuses unknown/copy/proxy baseline handles before graph reads or byte I/O',async () => {
  const f=await fixture(); let traps=0; try {
    if (!f.baseline) throw new Error('NEUTRAL_BASELINE');
    const graph=new Proxy(f.graph,{ get() { traps++; throw new Error('PRIVATE'); } });
    const baseline=new Proxy(f.baseline,{ get() { traps++; throw new Error('PRIVATE'); } });
    seam.reads=0;
    for (const value of [undefined,{}, { ...f.baseline },baseline]) await expect(prepare(value,graph,f.worker.id)).rejects.toThrow('check=origin');
    expect(traps).toBe(0); expect(seam.reads).toBe(0);
  } finally { await f.close(); }
});
it('requires the real serving/complete baseline rather than an uncommitted nominal native root',async () => {
  const f=await fixture(false); try {
    await expect(captureLocalRuntimeNativeBaseline(f.native,f.graph)).rejects.toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_UNISSUED');
    await expect(prepare(f.native,f.graph,f.worker.id)).rejects.toThrow('check=origin');
    expect(f.owner.retentionObservation()?.allocatedGenerations).toBe(2);
  } finally { await f.close(); }
});
it('rejects another graph object or a missing worker before byte I/O',async () => {
  const f=await fixture(); try {
    seam.reads=0;
    await expect(prepare(f.baseline,{ ...f.graph },f.worker.id)).rejects.toThrow('check=graph');
    await expect(prepare(f.baseline,f.graph,'workflow-worker.absent')).rejects.toThrow('check=worker');
    expect(seam.reads).toBe(0); expect(f.owner.retentionObservation()?.allocatedGenerations).toBe(2);
  } finally { await f.close(); }
});
it('refuses a genuine native root which has no emitted workflow process',async () => {
  const f=await fixture(true,8,false); try {
    expect(f.native.processes.every(process => process.artifact.role!=='workflow')).toBe(true);
    seam.reads=0; await expect(prepare(f.baseline,f.graph,f.worker.id)).rejects.toThrow('check=process'); expect(seam.reads).toBe(0);
  } finally { await f.close(); }
});
it('refuses copied results before baseline, graph or allocation fields',async () => {
  const f=await fixture(); let traps=0; try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input);
    const graph=new Proxy(f.graph,{ get() { traps++; throw new Error('PRIVATE'); } });
    seam.reads=0;
    await expect(inspect(f.baseline,graph,prepared.allocation,{ ...result })).rejects.toThrow('COMPLETION_UNISSUED');
    expect(traps).toBe(0); expect(seam.reads).toBe(0);
  } finally { await f.close(); }
});
it.each([
  ['coordinates',{ entrypoint:'/neutral/OTHER.ts' }],['source',{ sourceBundleDigest:hash('other source') }],
  ['source',{ sourcePlanDigest:hash('other plan') }],['source',{ graphDigest:hash('other graph') }],
  ['requirements',{ requirementsDigest:hash('other requirements') }],['runtime-source',{ expectedRuntimeSourceIdentity:hash('other runtime') }],
  ['budget',{ retainedOutputBudgetBytes:1 }],['configuration',{ configurationEnvironment:{ NEUTRAL_LABEL:'OTHER' } }],
  ['private-configuration',{ privateConfiguration:['NEUTRAL_PRIVATE_CONFIGURATION'] }],
  ['private-credentials',{ privateCredentialMetadata:['NEUTRAL_PRIVATE_CREDENTIAL'] }],
  ['authority-module',{ localResourceAuthorityModule:'/private/NEUTRAL_AUTHORITY.mjs' }],
] as const)('refuses inherited compiler input drift by a closed %s check before byte I/O',async (check,change) => {
  const f=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input),row=seam.origins.get(result);
    if (!row) throw new Error('NEUTRAL_ORIGIN');
    // Explicit joined-writer substitution seam, never actual protocol acceptance.
    row.input=snapshotLocalRuntimeCompilerEmissionDescriptor({ ...row.input,...change });
    seam.reads=0; const error=await inspect(f.baseline,f.graph,prepared.allocation,result).catch(cause => cause);
    expect(error.message).toBe(`LOCAL_DEV_NATIVE_WORKFLOW_EMISSION_CHECKPOINT_REQUIRED check=${check}`);
    expect(error.cause).toBeUndefined(); expect(seam.reads).toBe(0);
    expect(f.owner.retentionObservation()?.completedGenerations).toBe(1);
  } finally { await f.close(); }
});
it('rejects copied allocations and genuine allocations with a wrong original purpose key before byte I/O',async () => {
  const f=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input);
    seam.reads=0; await expect(inspect(f.baseline,f.graph,{ ...prepared.allocation },result)).rejects.toThrow('DIRECTORY_INVALID'); expect(seam.reads).toBe(0);
    const allocation=await f.storage.allocate('f'.repeat(64));
    const wrong=await f.issue({ ...prepared.input,outDir:allocation.directory });
    seam.reads=0; await expect(inspect(f.baseline,f.graph,allocation,wrong)).rejects.toThrow('DIRECTORY_INVALID'); expect(seam.reads).toBe(0);
  } finally { await f.close(); }
});
it('does not mistake the same purpose/path-prefix data for allocation ownership',async () => {
  const f=await fixture(),other=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),key=basename(prepared.input.outDir).slice(0,64);
    const allocation=await other.storage.allocate(key),result=await f.issue({ ...prepared.input,outDir:allocation.directory });
    await expect(inspect(f.baseline,f.graph,allocation,result)).rejects.toThrow('check=storage');
    expect(f.owner.retentionObservation()?.completedGenerations).toBe(1);
  } finally { await f.close(); await other.close(); }
});
it('does not borrow a second genuine native baseline with equal graph data',async () => {
  const f=await fixture(),other=await fixture(); try {
    expect(digestApplicationDeploymentValue(f.graph)).toBe(digestApplicationDeploymentValue(other.graph));
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input);
    seam.reads=0;
    await expect(inspect(other.baseline,other.graph,prepared.allocation,result)).rejects.toThrow('check=coordinates'); expect(seam.reads).toBe(0);
  } finally { await f.close(); await other.close(); }
});
it('uses a distinct prospective allocation for each request and refuses crossed result/allocation pairs',async () => {
  const f=await fixture(); try {
    const a=await prepare(f.baseline,f.graph,f.worker.id),b=await prepare(f.baseline,f.graph,f.worker.id);
    expect(a.input.outDir).not.toBe(b.input.outDir);
    const result=await f.issue(a.input); seam.reads=0;
    await expect(inspect(f.baseline,f.graph,b.allocation,result)).rejects.toThrow('DIRECTORY_INVALID'); expect(seam.reads).toBe(0);
  } finally { await f.close(); }
});
it('keeps capacity refusal closed and does not reclaim the original allocation',async () => {
  const f=await fixture(true,2); try {
    await expect(prepare(f.baseline,f.graph,f.worker.id)).rejects.toThrow('check=storage-budget');
    expect(f.owner.retentionObservation()).toMatchObject({ allocatedGenerations:2,completedGenerations:1,generationCountRefusals:1 });
  } finally { await f.close(); }
});
it.each(['release','close'] as const)('refuses preparation after baseline %s',async mode => {
  const f=await fixture(); try {
    if (mode==='release') releaseLocalRuntimeNativeBaseline(f.baseline); else await f.owner.close();
    await expect(prepare(f.baseline,f.graph,f.worker.id)).rejects.toThrow();
    expect(f.owner.retentionObservation()?.allocatedGenerations).toBe(2);
  } finally { await f.close(); }
});
// Preparation reuses verified retained files, so its first asynchronous step is
// opening the retained manifest rather than re-reading bytes.
it('rechecks the baseline hold after its initial asynchronous manifest open',async () => {
  const f=await fixture(); try {
    seam.afterOpen=() => { releaseLocalRuntimeNativeBaseline(f.baseline); };
    await expect(prepare(f.baseline,f.graph,f.worker.id)).rejects.toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_UNISSUED');
    expect(f.owner.retentionObservation()?.allocatedGenerations).toBe(2);
  } finally { await f.close(); }
});
it('rechecks the baseline after new generation completion/byte I/O',async () => {
  const f=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input);
    const after=(path:string) => {
      if (!path.startsWith(`${prepared.input.outDir}/`)) { seam.afterRead=after; return; }
      releaseLocalRuntimeNativeBaseline(f.baseline);
    };
    seam.afterRead=after;
    await expect(inspect(f.baseline,f.graph,prepared.allocation,result)).rejects.toThrow('check=released');
    expect(f.owner.retentionObservation()?.completedGenerations).toBe(2);
  } finally { await f.close(); }
});
it('joins owner close during completion without returning a candidate or releasing uncertain capacity early',async () => {
  const f=await fixture(); let closing:Promise<void> | undefined; try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input);
    const after=(path:string) => {
      if (!path.startsWith(`${prepared.input.outDir}/`)) { seam.afterRead=after; return; }
      closing=f.owner.close();
    };
    seam.afterRead=after;
    await expect(inspect(f.baseline,f.graph,prepared.allocation,result)).rejects.toThrow('check=storage');
    expect(closing).toBeDefined(); await closing;
    expect(f.owner.retentionObservation()?.state).toBe('closed');
  } finally { await closing; await f.close(); }
});

it('never prepares qualification into the original cold output directory',async () => {
  const f=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input),row=seam.origins.get(result),original=f.coldInput();
    if (!row || !original) throw new Error('NEUTRAL_ORIGIN');
    row.input=snapshotLocalRuntimeCompilerEmissionDescriptor({ ...row.input,outDir:original.outDir });
    seam.reads=0; await expect(inspect(f.baseline,f.graph,prepared.allocation,result)).rejects.toThrow('check=input-shape'); expect(seam.reads).toBe(0);
  } finally { await f.close(); }
});
it.each(['membership','worker','absent'] as const)('rejects bad candidate %s before completing storage',async change => {
  const f=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input),origin=seam.origins.get(result),candidate=result.workflowQualification;
    if (!origin || !candidate) throw new Error('NEUTRAL_ORIGIN');
    const bad=Object.freeze({ ...result,workflowQualification:change==='absent' ? undefined : { ...candidate,
      ...(change==='membership' ? { membershipDigest:hash('other roster') } : { workerId:'workflow-worker.other' }) } });
    seam.origins.set(bad,origin); seam.reads=0;
    await expect(inspect(f.baseline,f.graph,prepared.allocation,bad)).rejects.toThrow(change==='membership' ? 'check=membership' : 'check=selection');
    expect(seam.reads).toBe(0); expect(f.owner.retentionObservation()?.completedGenerations).toBe(1);
  } finally { await f.close(); }
});
it('refuses changed completed output bytes without pinning or adopting them',async () => {
  const f=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input),candidate=result.workflowQualification;
    if (!candidate) throw new Error('NEUTRAL_CANDIDATE');
    await writeFile(candidate.sourcePath,'export const tampered=true;');
    await expect(inspect(f.baseline,f.graph,prepared.allocation,result)).rejects.toThrow('check=entrypoint');
    expect(f.owner.retentionObservation()?.activePins).toBe(1); // Only original serving generation.
  } finally { await f.close(); }
});
it('reproves original baseline bytes before completing a new generation',async () => {
  const f=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input),process=f.native.processes.find(row => row.artifact.role==='workflow');
    if (!process) throw new Error('NEUTRAL_PROCESS');
    await writeFile(process.artifact.source,'export const stale=true;');
    await expect(inspect(f.baseline,f.graph,prepared.allocation,result)).rejects.toThrow('INVENTORY_CHANGED');
    expect(f.owner.retentionObservation()?.completedGenerations).toBe(1);
  } finally { await f.close(); }
});

it('reproves baseline bytes again after new generation I/O',async () => {
  const f=await fixture(); try {
    const prepared=await prepare(f.baseline,f.graph,f.worker.id),result=await f.issue(prepared.input),process=f.native.processes.find(row => row.artifact.role==='workflow');
    if (!process) throw new Error('NEUTRAL_PROCESS');
    let changed=false;
    const after=(path:string) => {
      if (!path.startsWith(`${prepared.input.outDir}/`)) { seam.afterRead=after; return; }
      writeFileSync(process.artifact.source,'export const changedDuringOutput=true;'); changed=true;
    };
    seam.afterRead=after;
    await expect(inspect(f.baseline,f.graph,prepared.allocation,result)).rejects.toThrow('INVENTORY_CHANGED');
    expect(changed).toBe(true); expect(f.owner.retentionObservation()?.completedGenerations).toBe(2);
  } finally { await f.close(); }
});

it('refuses an aborted parent before source fields, allocation or compiler entry',async () => {
  const controller=new AbortController(); controller.abort(); let reads=0;
  const trapped=new Proxy({ compilerSignal:controller.signal },{ get(target,key) {
    if (key==='compilerSignal') return target.compilerSignal; reads++; throw Error('NEUTRAL_PARENT_FIELDS_MUST_NOT_RUN');
  } });
  await expect(Reflect.apply(compileApiLocalApplicationRuntime,undefined,[trapped])).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  expect(reads).toBe(0); expect(seam.signals).toHaveLength(0); expect(seam.manifestOpens).toBe(0);
});
it('forwards only the owner signal as a host argument, never compiler JSON',async () => {
  const controller=new AbortController(),f=await fixture(true,8,true,controller.signal);
  try {
    expect(seam.signals).toEqual([controller.signal]); expect(f.coldInput()).not.toHaveProperty('compilerSignal');
    expect(f.coldInput()).not.toHaveProperty('signal'); expect(controller.signal.aborted).toBe(false);
  } finally { await f.close(); }
});
it('refuses owner loss after an inert joined child before opening its manifest',async () => {
  const controller=new AbortController(); seam.onResult=() => controller.abort();
  let unexpected:Awaited<ReturnType<typeof fixture>> | undefined;
  try {
    const work=fixture(true,8,true,controller.signal).then(value => { unexpected=value; return value; });
    await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    expect(controller.signal.aborted).toBe(true); expect(seam.signals).toEqual([controller.signal]); expect(seam.manifestOpens).toBe(0);
  } finally { await unexpected?.close(); }
});
it('refuses final parent validation loss before native baseline issuance',async () => {
  const controller=new AbortController(); let called=false;
  seam.onFinalValidation=() => { called=true; controller.abort(); };
  let unexpected:Awaited<ReturnType<typeof fixture>> | undefined;
  try {
    const work=fixture(true,8,true,controller.signal).then(value => { unexpected=value; return value; });
    await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); expect(called).toBe(true);
  } finally { await unexpected?.close(); }
});


it('continues one actual Ready baseline through the fixed cold compiler and complete candidate inspection',async () => {
  const f=await fixture(),controller=new AbortController(),policy={ heapMiB:256,timeoutMs:5000,maximumGroupRssMiB:512 };
  try {
    const previousHolds=f.owner.baselineReferenceObservation();
    const description=await compileCandidate(f.baseline,f.graph,f.worker.id,controller.signal,policy);
    expect(description.workloads).toBe(f.native); expect(description.process).toBe(f.native.processes.find(row => row.artifact.role==='workflow'));
    expect(description.candidate.workerId).toBe(f.worker.id); expect(description.generation.directory).not.toBe(f.coldInput()?.outDir);
    expect(f.owner.retentionObservation()?.completedGenerations).toBe(2);
    expect(f.owner.baselineReferenceObservation()).toEqual(previousHolds); // Holder owns the SAME existing reference.
    expect(seam.signals).toEqual([undefined,controller.signal]); expect(seam.policies).toEqual([undefined,policy]);
    controller.abort();
    // Historical complete facts remain descriptive, not a live launch/currentness grant.
    expect(description.workloads).toBe(f.native);
  } finally { await f.close(); }
});
it('refuses a pre-aborted continuation before baseline/graph/worker fields or byte work',async () => {
  const controller=new AbortController(); controller.abort('PRIVATE_ABORT_REASON'); let traps=0;
  const trapped=new Proxy({},{ get() { traps++; throw Error('PRIVATE_FIELDS'); } });
  const refusal=Reflect.apply(compileCandidate,undefined,[trapped,trapped,trapped,controller.signal,trapped]);
  await expect(refusal).rejects.toMatchObject({ code:'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
  await expect(refusal).rejects.not.toHaveProperty('cause');
  await expect(refusal).rejects.toThrow(/^LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED$/u);
  expect(traps).toBe(0); expect(seam.signals).toHaveLength(0); expect(seam.reads).toBe(0);
});
it('refuses foreign/copy/proxy continuation baselines before graph and byte work',async () => {
  const f=await fixture(),controller=new AbortController(); let traps=0;
  try {
    const graph=new Proxy(f.graph,{ get() { traps++; throw Error('PRIVATE_GRAPH'); } });
    for (const value of [undefined,{}, { ...f.baseline },new Proxy(f.baseline ?? {},{ get() { traps++; throw Error('PRIVATE_BASELINE'); } })]) {
      seam.reads=0;
      await expect(compileCandidate(value,graph,f.worker.id,controller.signal)).rejects.toThrow('check=origin');
      expect(seam.reads).toBe(0);
    }
    expect(traps).toBe(0); expect(seam.signals).toEqual([undefined]);
  } finally { await f.close(); }
});
it.each(['released','worker','graph','capacity'] as const)('refuses a continuation with %s loss before child entry',async mode => {
  const f=await fixture(true,mode==='capacity' ? 2 : 8),controller=new AbortController();
  try {
    if (mode==='released') releaseLocalRuntimeNativeBaseline(f.baseline);
    await expect(compileCandidate(f.baseline,mode==='graph' ? { ...f.graph } : f.graph,
      mode==='worker' ? 'workflow-worker.absent' : f.worker.id,controller.signal)).rejects.toThrow(
        mode==='released' ? 'check=origin' : mode==='capacity' ? 'check=storage-budget' : `check=${mode}`);
    expect(seam.signals).toEqual([undefined]);
    expect(f.owner.retentionObservation()?.allocatedGenerations).toBe(2);
  } finally { await f.close(); }
});
it('refuses owner loss during preparation before submitting the child descriptor',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    seam.afterOpen=() => controller.abort();
    await expect(compileCandidate(f.baseline,f.graph,f.worker.id,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    expect(controller.signal.aborted).toBe(true); expect(seam.signals).toEqual([undefined]);
    expect(f.owner.retentionObservation()).toMatchObject({ allocatedGenerations:2,completedGenerations:1 });
  } finally { await f.close(); }
});
it('refuses loss after the joined compiler reply before completing candidate storage',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    seam.onResult=() => controller.abort();
    await expect(compileCandidate(f.baseline,f.graph,f.worker.id,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    expect(seam.signals).toEqual([undefined,controller.signal]); expect(f.owner.retentionObservation()?.completedGenerations).toBe(1);
  } finally { await f.close(); }
});
it('refuses owner loss during complete-byte inspection without returning late success',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    const original=f.coldInput()?.outDir; if (!original) throw Error('NEUTRAL_INPUT');
    const after=(path:string) => { if (path.startsWith(`${original}/`)) { seam.afterRead=after; return; } controller.abort(); };
    seam.afterRead=after;
    await expect(compileCandidate(f.baseline,f.graph,f.worker.id,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    expect(controller.signal.aborted).toBe(true); expect(f.owner.retentionObservation()?.completedGenerations).toBe(2);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { await f.close(); }
});
it('refuses a baseline released while the compiler joins before candidate completion',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    seam.onResult=() => releaseLocalRuntimeNativeBaseline(f.baseline);
    await expect(compileCandidate(f.baseline,f.graph,f.worker.id,controller.signal)).rejects.toThrow('check=origin');
    expect(f.owner.retentionObservation()?.completedGenerations).toBe(1);
  } finally { await f.close(); }
});
it.each([null, false, 'retirement'] as const)('preserves the compiler %s failure and leaves historical hold/custody with its owner',async mode => {
  const f=await fixture(),controller=new AbortController();
  const cause=mode==='retirement' ? Object.assign(Error('PRIVATE_DIAGNOSTIC'),{ code:'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED' }) : mode;
  try {
    const previousHolds=f.owner.baselineReferenceObservation();
    seam.produce=async () => { throw cause; };
    await expect(compileCandidate(f.baseline,f.graph,f.worker.id,controller.signal)).rejects.toBe(cause);
    expect(f.owner.baselineReferenceObservation()).toEqual(previousHolds);
    expect(f.owner.retentionObservation()).toMatchObject({ state:'open',completedGenerations:1,activePins:1 });
  } finally { await f.close(); } // Inert compiler failure: NO child exists; this is not a production uncertainty cleanup route.
});


it('the first-party bridge derives all compiler data from the genuine native root and releases only its own joined hold',async () => {
  const f=await fixture(),controller=new AbortController(),policy={ heapMiB:256,timeoutMs:5000,maximumGroupRssMiB:512 };
  try {
    const original=f.coldInput(); if (!original) throw Error('NEUTRAL_INPUT');
    let during=0;
    seam.onResult=() => { during=f.owner.baselineReferenceObservation().activeReferences; };
    const result=await compileApiCandidate(f.native,f.worker.id,controller.signal,policy);
    expect(during).toBe(2); expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    expect(result.workloads).toBe(f.native); expect(result.candidate.workerId).toBe(f.worker.id);
    expect(seam.signals).toEqual([undefined,controller.signal]); expect(seam.policies).toEqual([undefined,policy]);
    expect(f.owner.retentionObservation()).toMatchObject({ state:'open',completedGenerations:2,activePins:1 });
  } finally { await f.close(); }
});
it('the first-party bridge refuses copied/foreign native roots before reading worker or policy inputs',async () => {
  const f=await fixture(),controller=new AbortController(); let traps=0;
  try {
    const trapped=new Proxy({},{ get() { traps++; throw Error('PRIVATE_DATA'); } }); seam.reads=0;
    for (const root of [undefined,{}, { ...f.native },new Proxy(f.native,{ get() { traps++; throw Error('PRIVATE_ROOT'); } })]) {
      await expect(Reflect.apply(compileApiCandidate,undefined,[root,trapped,controller.signal,trapped])).rejects.toThrow('check=origin');
    }
    expect(traps).toBe(0); expect(seam.reads).toBe(0); expect(seam.signals).toEqual([undefined]);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { await f.close(); }
});
it('the first-party bridge refuses missing worker membership before historical-byte I/O',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    seam.reads=0; await expect(compileApiCandidate(f.native,'workflow-worker.absent',controller.signal)).rejects.toThrow('check=worker');
    expect(seam.reads).toBe(0); expect(seam.signals).toEqual([undefined]);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { await f.close(); }
});
it('the first-party bridge refuses before committed Ready and after owner close without another compiler call',async () => {
  const f=await fixture(false),controller=new AbortController();
  try {
    await expect(compileApiCandidate(f.native,f.worker.id,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_UNISSUED');
    await f.owner.close();
    await expect(compileApiCandidate(f.native,f.worker.id,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_UNISSUED');
    expect(seam.signals).toEqual([undefined]); expect(f.owner.baselineReferenceObservation().activeReferences).toBe(0);
  } finally { await f.close(); }
});
it('the first-party bridge checks already-lost owners before all other inputs',async () => {
  const controller=new AbortController(); controller.abort('PRIVATE_ABORT_REASON'); let traps=0;
  const trapped=new Proxy({},{ get() { traps++; throw Error('PRIVATE_FIELDS'); } });
  await expect(Reflect.apply(compileApiCandidate,undefined,[trapped,trapped,controller.signal,trapped])).rejects.toThrow(/^LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED$/u);
  expect(traps).toBe(0); expect(seam.signals).toHaveLength(0); expect(seam.reads).toBe(0);
});
it('the first-party bridge releases its temporary hold after cancellation during capture without allocating or emitting',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    seam.afterRead=() => controller.abort();
    await expect(compileApiCandidate(f.native,f.worker.id,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
    expect(f.owner.retentionObservation()?.allocatedGenerations).toBe(2); expect(seam.signals).toEqual([undefined]);
  } finally { await f.close(); }
});
it.each([null,false,'ordinary'] as const)('the first-party bridge releases its own hold after joined %s refusal',async mode => {
  const f=await fixture(),controller=new AbortController(),cause=mode==='ordinary' ? Error('NEUTRAL_JOINED_REFUSAL') : mode;
  try {
    seam.produce=async () => { throw cause; };
    await expect(compileApiCandidate(f.native,f.worker.id,controller.signal)).rejects.toBe(cause);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { await f.close(); }
});
it('the first-party bridge preserves its historical hold on uncertain compiler retirement and caught-error mutation cannot release it',async () => {
  const f=await fixture(),controller=new AbortController();
  const cause=Object.assign(Error('PRIVATE_RETIREMENT_TEXT'),{ code:'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED' });
  try {
    seam.produce=async () => { throw cause; };
    await expect(compileApiCandidate(f.native,f.worker.id,controller.signal)).rejects.toBe(cause);
    cause.code='changed-after-catch'; expect(f.owner.baselineReferenceObservation().activeReferences).toBe(2);
    expect(f.owner.retentionObservation()).toMatchObject({ state:'open',activePins:1 });
  } finally { await f.close(); } // Explicit inert failure: NO process exists; not a supported uncertainty cleanup route.
});
it.each(['getter','proxy'] as const)('the first-party bridge does not invoke error %s hooks when deciding its historical hold',async shape => {
  const f=await fixture(),controller=new AbortController(); let traps=0;
  const cause=shape==='getter' ? Object.defineProperty({},'code',{ get() { traps++; throw Error('PRIVATE_CODE'); } })
    : new Proxy({},{ getOwnPropertyDescriptor() { traps++; throw Error('PRIVATE_PROXY'); },get() { traps++; throw Error('PRIVATE_PROXY'); } });
  try {
    seam.produce=async () => { throw cause; };
    const outcome=await compileApiCandidate(f.native,f.worker.id,controller.signal).then(() => ({ failed:false }),error => ({ failed:true,error }));
    expect(outcome.failed).toBe(true); expect(Reflect.get(outcome,'error')===cause).toBe(true); expect(traps).toBe(0);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { await f.close(); }
});


it('re-enters exact native candidate provenance and completed bytes without another compiler or allocation',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    const candidate=await compileApiCandidate(f.native,f.worker.id,controller.signal);
    const before=f.owner.retentionObservation(),holds=f.owner.baselineReferenceObservation(); seam.reads=0;
    const result=await reproveApiCandidate(f.native,candidate,controller.signal);
    expect(result).not.toBe(candidate); expect(result.workloads).toBe(f.native); expect(result.process).toBe(candidate.process);
    expect(result.candidate).toEqual(candidate.candidate); expect(result.generation).toBe(candidate.generation);
    expect(seam.reads).toBeGreaterThan(0); expect(seam.signals).toHaveLength(2);
    expect(f.owner.retentionObservation()).toEqual(before); expect(f.owner.baselineReferenceObservation()).toEqual(holds);
    await expect(reproveApiCandidate(f.native,result,controller.signal)).resolves.toMatchObject({ workloads:f.native });
  } finally { await f.close(); }
});
it('refuses copied, proxy, direct DTO and another native roots candidate before any byte access',async () => {
  const f=await fixture(),other=await fixture(),controller=new AbortController(); let traps=0;
  try {
    const candidate=await compileApiCandidate(f.native,f.worker.id,controller.signal);
    for (const value of [undefined,{},candidate.candidate,{ ...candidate },new Proxy(candidate,{ get() { traps++; throw Error('PRIVATE_CANDIDATE'); } })]) {
      seam.reads=0; await expect(reproveApiCandidate(f.native,value,controller.signal)).rejects.toThrow('check=origin'); expect(seam.reads).toBe(0);
    }
    seam.reads=0; await expect(reproveApiCandidate(other.native,candidate,controller.signal)).rejects.toThrow('check=origin');
    expect(seam.reads).toBe(0); expect(traps).toBe(0);
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1); expect(other.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { await other.close(); await f.close(); }
});
it('refuses a foreign native root and pre-aborted reproof without candidate hooks',async () => {
  const f=await fixture(),controller=new AbortController(); let traps=0;
  const value=new Proxy({},{ get() { traps++; throw Error('PRIVATE_DATA'); } });
  try {
    seam.reads=0; await expect(reproveApiCandidate({ ...f.native },value,controller.signal)).rejects.toThrow('check=origin');
    controller.abort('PRIVATE_REASON'); await expect(reproveApiCandidate(value,value,controller.signal)).rejects.toThrow(/^LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED$/u);
    expect(traps).toBe(0); expect(seam.reads).toBe(0);
  } finally { await f.close(); }
});
it.each(['entry','inventory','baseline'] as const)('refuses %s tampering after returning genuine candidate data',async kind => {
  const f=await fixture(),controller=new AbortController();
  try {
    const candidate=await compileApiCandidate(f.native,f.worker.id,controller.signal);
    const cold=f.coldInput(); if (!cold) throw Error('NEUTRAL_INPUT');
    const path=kind==='entry' ? candidate.candidate.sourcePath : kind==='inventory'
      ? join(candidate.generation.directory,'unexpected.mjs') : join(cold.outDir,'typekro/typekro-composition.json');
    await writeFile(path,'// Changed after the candidate returned.',{ mode:0o600 });
    await expect(reproveApiCandidate(f.native,candidate,controller.signal)).rejects.toThrow();
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1); expect(seam.signals).toHaveLength(2);
  } finally { await f.close(); }
});
it('reproof releases only its own historical hold after cancellation during byte capture',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    const candidate=await compileApiCandidate(f.native,f.worker.id,controller.signal);
    seam.afterRead=() => controller.abort();
    await expect(reproveApiCandidate(f.native,candidate,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1); expect(seam.signals).toHaveLength(2);
  } finally { await f.close(); }
});
it('withholds late reproof success after owner loss during the candidate byte read',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    const candidate=await compileApiCandidate(f.native,f.worker.id,controller.signal);
    const after=(path:string) => { if (!path.startsWith(`${candidate.generation.directory}/`)) { seam.afterRead=after; return; } controller.abort(); };
    seam.afterRead=after;
    await expect(reproveApiCandidate(f.native,candidate,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1); expect(seam.signals).toHaveLength(2);
  } finally { await f.close(); }
});
it('a genuine candidate cannot re-enter byte storage after its native owner closes',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    const candidate=await compileApiCandidate(f.native,f.worker.id,controller.signal); await f.owner.close(); seam.reads=0;
    await expect(reproveApiCandidate(f.native,candidate,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_OUTPUT_REUSE_UNISSUED');
    expect(seam.reads).toBe(0); expect(seam.signals).toHaveLength(2);
  } finally { await f.close(); }
});


it('prepares one genuine prospective workflow declaration from the actual new manifest while every sibling stays byte-equal',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    const result=await compileApiCandidate(f.native,f.worker.id,controller.signal),next=result.prospective;
    expect(isIssuedLocalRuntimeWorkloadContributions(next.workloads)).toBe(true); expect(next.workloads).not.toBe(f.native);
    expect(result.workloads).toBe(f.native); expect(next.process.nodeId).toBe(result.process.nodeId);
    expect(next.process.props.args).toEqual([result.candidate.sourcePath]);
    expect(next.process.props.sourceArtifact).toEqual({ path:result.candidate.sourcePath,digest:result.candidate.digest });
    expect(next.process.props.cwd).toBe(result.generation.directory); expect(next.process.props.healthUrl).toBe(result.process.props.healthUrl);
    expect(next.process.props.configurationDigest).not.toBe(result.process.props.configurationDigest);
    expect(next.process.artifact.container?.contextPath.startsWith(`${result.generation.directory}/`)).toBe(true);
    expect(next.process.artifact.container?.sourceDigest).not.toBe(result.process.artifact.container?.sourceDigest);
    expect(next.process.artifact.container?.baseImage).toBe(result.process.artifact.container?.baseImage);
    expect(next.process.artifact.container?.imageName).toBe(result.process.artifact.container?.imageName);
    const siblings=f.native.processes.filter(row => row.nodeId!==result.process.nodeId); expect(siblings.length).toBeGreaterThan(0);
    for (const sibling of siblings) expect(next.workloads.processes.find(row => row.nodeId===sibling.nodeId)).toEqual(sibling);
    const id=applicationRuntimeArtifactId(next.process.artifact),artifacts=next.workloads.processes.map(row => row.artifact);
    expect(localDevRuntimeReplacementCheck(f.native,next.workloads,artifacts,[id])).toBeUndefined();
    const reproof=await reproveApiCandidate(f.native,result,controller.signal); expect(reproof.prospective).toEqual(next);
    expect(f.owner.retentionObservation()?.completedGenerations).toBe(2); expect(seam.signals).toHaveLength(2);
  } finally { await f.close(); }
});
it('a prospective lowered workflow root has no native Ready, byte-owner, API validation or private-adoption grant',async () => {
  const f=await fixture(),controller=new AbortController();
  try {
    const result=await compileApiCandidate(f.native,f.worker.id,controller.signal),workloads=result.prospective.workloads;
    await expect(captureLocalRuntimeNativeBaseline(workloads,f.graph)).rejects.toThrow('check=origin');
    await expect(compileApiCandidate(workloads,f.worker.id,controller.signal)).rejects.toThrow('check=origin');
    await expect(assertApiLocalApplicationRuntimeConfiguration(workloads,{ mode:'integrity-only' })).rejects.toThrow('NATIVE_PRIVATE_CONFIGURATION_GENERATION_UNISSUED');
    expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1); expect(seam.signals).toHaveLength(2);
  } finally { await f.close(); }
});
it.each(['readiness','execution-membership','database-membership','image-base','image-command','image-name'] as const)(
  'refuses genuine joined manifest %s drift before issuing a prospective declaration, without raw parser cause',async kind => {
  const f=await fixture(),controller=new AbortController(),produce=seam.produce; if (!produce) throw Error('NEUTRAL_PRODUCER');
  try {
    seam.produce=async input => {
      const original=await produce(input),manifest=JSON.parse(await readFile(original.manifestJsonPath,'utf8')),entry=manifest.spec.workflows[0];
      if (kind==='readiness') entry.readiness.port=9099;
      else if (kind==='execution-membership') entry.executionNodeIds.push('foreign-handler');
      else if (kind==='database-membership') entry.databaseConsumerNodeIds.push('foreign-database');
      else if (kind==='image-base') entry.container.baseImage=`node:24-alpine@sha256:${'e'.repeat(64)}`;
      else if (kind==='image-command') entry.container.command=['node','/app/foreign.mjs']; else entry.container.imageName='foreign/name';
      const text=JSON.stringify(manifest); await writeFile(original.manifestJsonPath,text);
      return Object.freeze({ ...original,manifestDigest:hash(text) });
    };
    const work=compileApiCandidate(f.native,f.worker.id,controller.signal);
    await expect(work).rejects.toThrow(`LOCAL_DEV_NATIVE_WORKFLOW_EMISSION_CHECKPOINT_REQUIRED check=${kind.startsWith('image-') ? 'runtime-container' : 'membership'}`);
    await expect(work).rejects.not.toHaveProperty('cause'); expect(f.owner.baselineReferenceObservation().activeReferences).toBe(1);
  } finally { await f.close(); }
});
it.each(['provider','lifecycle','scope','configuration','health','args','source','sibling','graph'] as const)(
  'shared replacement comparison refuses %s drift, including the changed process own provider metadata',async kind => {
  const f=await fixture(),controller=new AbortController();
  try {
    const result=await compileApiCandidate(f.native,f.worker.id,controller.signal),next=structuredClone(result.prospective.workloads);
    const process=next.processes.find(row => row.nodeId===result.prospective.process.nodeId); if (!process) throw Error('NEUTRAL_PROCESS');
    const node=next.contribution.nodes.find(row => row.id===process.nodeId); if (!node || !node.provider || !node.lifecycle || !node.scope) throw Error('NEUTRAL_NODE');
    if (kind==='provider') Object.assign(node.provider,{ implementation:'foreign-provider' });
    else if (kind==='lifecycle') Object.assign(node.lifecycle,{ deletion:'retain' });
    else if (kind==='scope') Object.assign(node.scope,{ connectionDigest:hash('foreign') });
    else if (kind==='configuration') Object.assign(process.props,{ environmentNames:[...process.props.environmentNames,'FOREIGN_ENV'] });
    else if (kind==='health') Object.assign(process.props,{ healthUrl:'http://127.0.0.1:65500/foreign' });
    else if (kind==='args') Object.assign(process.props,{ args:['/private/foreign.mjs'] });
    else if (kind==='source') Object.assign(process.props,{ sourceArtifact:{ path:process.artifact.source,digest:hash('foreign') } });
    else if (kind==='graph') Object.assign(next,{ graphDigest:hash('foreign') });
    else { const sibling=next.processes.find(row => row.nodeId!==process.nodeId); if (!sibling) throw Error('NEUTRAL_SIBLING'); Object.assign(sibling.props,{ healthUrl:'http://127.0.0.1:65500/foreign' }); }
    const id=applicationRuntimeArtifactId(process.artifact),artifacts=next.processes.map(row => row.artifact);
    expect(localDevRuntimeReplacementCheck(f.native,next,artifacts,[id])).toBe(kind==='sibling' ? 'unchanged-process' : kind==='args'||kind==='source' ? 'membership' : 'topology');
  } finally { await f.close(); }
});


it('withholds raw manifest/parser path and cause behind a closed runtime-artifact refusal',async () => {
  const f=await fixture(),controller=new AbortController(),produce=seam.produce; if (!produce) throw Error('NEUTRAL_PRODUCER');
  try {
    seam.produce=async input => {
      const original=await produce(input),manifest=JSON.parse(await readFile(original.manifestJsonPath,'utf8'));
      manifest.spec.workflows[0].source='/private/NEUTRAL_PATH_MUST_BE_WITHHELD.mjs';
      const text=JSON.stringify(manifest); await writeFile(original.manifestJsonPath,text);
      return Object.freeze({ ...original,manifestDigest:hash(text) });
    };
    const work=compileApiCandidate(f.native,f.worker.id,controller.signal);
    await expect(work).rejects.toThrow(/^LOCAL_DEV_NATIVE_WORKFLOW_EMISSION_CHECKPOINT_REQUIRED check=runtime-artifact$/u);
    await expect(work).rejects.not.toHaveProperty('cause');
    const failure=await work.catch(cause => cause); expect(String(failure)).not.toContain('NEUTRAL_PATH_MUST_BE_WITHHELD');
  } finally { await f.close(); }
});


it('keeps consequential private storage publication reachable through the actual unselected first-party native continuation, with closed ordinary rendering', async () => {
  const f=await fixture(),controller=new AbortController();
  const original=Object.assign(new Error('neutral-private-native-publication-fault'),{ code:'EACCES' });
  const before=f.owner.baselineReferenceObservation();
  try {
    // The existing joined child is inert. Only prospective candidate publication
    // faults; the historical baseline was already completed by the same owner.
    seam.onResult=() => { partialPublication.failure=original; };
    const failure:unknown=await compileApiCandidate(f.native,f.worker.id,controller.signal).catch(cause => cause);
    if (!(failure instanceof Error)) throw Error('NEUTRAL_EXPECTED_NATIVE_STORAGE_FAILURE');
    expect(failure.message).toBe('LOCAL_DEV_NATIVE_WORKFLOW_EMISSION_CHECKPOINT_REQUIRED check=storage');
    const publication=failure.cause;
    if (!(publication instanceof Error)) throw Error('NEUTRAL_EXPECTED_ORIGINAL_PUBLICATION_FAILURE');
    expect(publication.message).toBe('LOCAL_RUNTIME_GENERATION_CUSTODY_RECORD_PUBLICATION_UNRESOLVED');
    expect(publication.cause).toBe(original); expect(publication.cause).toHaveProperty('stack',original.stack);
    const context=Object.getOwnPropertyDescriptor(publication,'privatePublication')?.value;
    expect(context).toMatchObject({ phase:'temporary-name-retirement',finalLinkCreated:true,currentPathsProved:false });
    expect(context?.recordPath).toContain(f.root); // Private owning error retains issued data, not a new unit/allocation token.
    expect(inspectError(failure)).not.toContain(f.root); expect(inspectError(failure,{ showHidden:true })).not.toContain('neutral-private');
    expect(format('%O',failure)).toBe('Error: LOCAL_DEV_NATIVE_WORKFLOW_EMISSION_CHECKPOINT_REQUIRED check=storage');
    expect(JSON.stringify(failure)).not.toContain('neutral-private');
    expect(f.owner.retentionObservation()?.completedGenerations).toBe(1); // Historical baseline only.
    expect(f.owner.baselineReferenceObservation()).toEqual(before);
    expect(seam.signals).toEqual([undefined,controller.signal]); // Inert test issuer only; never a real compiler process.
  } finally { partialPublication.failure=undefined; await f.close(); }
});
