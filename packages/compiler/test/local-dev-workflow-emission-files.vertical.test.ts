// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Inert joined-writer seam ONLY. Actual allocated-directory and complete-file
// inventory registries/readers execute over owned neutral files. No child runs.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { packRetainedDebugCapsule } from '../src/artifacts/retained-debug-capsule.js';
import { canonicalJsonV1String } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { afterEach, expect, it, vi } from 'vitest';
import { workflowWorkerExecutionUnit } from '../src/application-workflows/execution-unit.js';
import type { LocalDevWorkflowEmissionData } from '../src/application-workflows/local-dev-emission-data.js';
import { inspectCurrentJoinedLocalDevWorkflowEmissionFiles as inspect } from '../src/pipeline/local-dev-workflow-joined-emission.js';
import { allocateLocalRuntimeGeneration, completeAllocatedLocalRuntimeGeneration, assertCompletedLocalRuntimeGenerationWriter } from '../src/pipeline/local-runtime-generation-directory.js';
import { captureCompletedLocalRuntimeGenerationInventory, completedLocalRuntimeGenerationInventoryWriter } from '../src/pipeline/local-runtime-generation-inventory.js';
import { snapshotLocalRuntimeCompilerEmissionResult, type LocalRuntimeCompilerEmissionDescriptor, type LocalRuntimeCompilerGenerationCompletion } from '../src/pipeline/local-runtime-compiler-process.js';
import { localDevWorkflowContract } from './fixtures/local-dev-workflow-contract.js';
const seam=vi.hoisted(() => ({ results:new WeakMap<object,{ input:LocalRuntimeCompilerEmissionDescriptor; writer:LocalRuntimeCompilerGenerationCompletion }>(),
  writers:new WeakMap<object,string>(),afterOpen:undefined as ((path:string) => void) | undefined,afterRead:undefined as (() => void) | undefined }));
vi.mock('../src/pipeline/local-runtime-compiler-process.js',async original => {
  const actual=await original<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  const record=(value:unknown) => { const found=value && typeof value==='object' ? seam.results.get(value) : undefined;
    if (!found) throw new Error('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED'); return found; };
  return { ...actual,isIssuedLocalRuntimeCompilerEmissionResult:(value:unknown) => !!value && typeof value==='object' && seam.results.has(value),
    localRuntimeCompilerEmissionInput:(value:unknown) => record(value).input,
    localRuntimeCompilerGenerationCompletion:(value:unknown) => record(value).writer,
    assertLocalRuntimeCompilerGenerationCompletion:(value:object,directory:string) => {
      if (seam.writers.get(value)!==directory) throw new Error('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
    } };
});
vi.mock('node:fs/promises',async original => {
  const actual=await original<typeof import('node:fs/promises')>();
  return { ...actual,open:async (...args:Parameters<typeof actual.open>) => {
    const handle=await actual.open(...args),read=handle.read,opened=seam.afterOpen;
    seam.afterOpen=undefined; opened?.(String(args[0]));
    Reflect.set(handle,'read',async (...args:unknown[]) => {
      const result=await Reflect.apply(read,handle,args),after=seam.afterRead; seam.afterRead=undefined; after?.(); return result;
    }); return handle;
  } };
});
afterEach(() => { seam.afterRead=undefined; seam.afterOpen=undefined; });
const hash=(text:string | Uint8Array) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
async function fixture(change:Partial<LocalDevWorkflowEmissionData>={},omitGenerated=false,omitEntrypoint=false,pack?: (root:string) => Promise<void>) {
  const root=await realpath(await mkdtemp(join(tmpdir(), 'neutral-qualified-emission-files-')));
  const allocation=await allocateLocalRuntimeGeneration(root,'a'.repeat(64));
  const folder=join(allocation.directory,'typekro','workflows','worker'); await mkdir(folder,{ recursive:true,mode:0o700 });
  const output='export const neutral=1;',generated='export const generated=1;',sourcePath=join(folder,'workflow-worker.mjs');
  if (!omitEntrypoint) await writeFile(sourcePath,output,{ mode:0o600 });
  if (!omitGenerated) await writeFile(join(folder,'workflow-worker.generated.ts'),generated,{ mode:0o600 });
  await writeFile(join(folder,'private.asset'),'NEUTRAL_PRIVATE',{ mode:0o600 });
  if (pack) await pack(join(allocation.directory,'typekro'));
  const base=localDevWorkflowContract(1,false),tasks=[...base.tasks],contract={ ...base,tasks };
  const writer=Object.freeze({ directory:allocation.directory }); seam.writers.set(writer,allocation.directory);
  const completed=await completeAllocatedLocalRuntimeGeneration(allocation,writer);
  const inventory=await captureCompletedLocalRuntimeGenerationInventory(completed,{ maximumEntries:16,maximumBytes:65536,maximumDepth:4 });
  const input:LocalRuntimeCompilerEmissionDescriptor=Object.freeze({ entrypoint:'/neutral/app.ts',compositionName:'composition',profile:'local',outDir:allocation.directory,
    sourceBundleDigest:hash('source'),graphDigest:digestApplicationDeploymentValue(contract.graph),sourcePlanDigest:hash('plan'),requirementsDigest:hash('requirements'),
    expectedRuntimeSourceIdentity:hash('runtime'),retainedOutputBudgetBytes:65536,configurationEnvironment:{},privateConfiguration:[],privateCredentialMetadata:[],workflowQualificationWorkerId:contract.worker.id });
  const result=snapshotLocalRuntimeCompilerEmissionResult({ manifestJsonPath:join(allocation.directory,'typekro/typekro-composition.json'),manifestDigest:hash('manifest'),consumedWeb:false,
    privateConfigurationFiles:[],privateCredentialRegistrations:[],capturedHostMembers:[],workflowQualification:{ kind:'qualification-emission-candidate',workerId:contract.worker.id,
      sourcePath,digest:hash(output),sizeBytes:Buffer.byteLength(output),generatedSourceDigest:hash(generated),membershipDigest:hash(canonicalJsonV1String(workflowWorkerExecutionUnit(contract))),...change } });
  seam.results.set(result,{ input,writer });
  return { root,allocation,folder,sourcePath,contract,tasks,input,result,writer,completed,inventory,close:() => rm(root,{ recursive:true,force:true }) };
}
it('uses the existing exact writer and all original bytes without creating another authority token',async () => {
  const f=await fixture(); try {
    expect(completedLocalRuntimeGenerationInventoryWriter(f.inventory,f.writer)).toBe(f.allocation.directory);
    const value=await inspect(f.result,f.contract,f.inventory);
    expect(value).toEqual({ input:f.input,candidate:f.result.workflowQualification }); expect(Object.keys(value).sort()).toEqual(['candidate','input']);
  } finally { await f.close(); }
});
it('refuses a second genuine writer for the same path instead of borrowing the earlier inventory',async () => {
  const f=await fixture(); try {
    const other=Object.freeze({ directory:f.allocation.directory }); seam.writers.set(other,f.allocation.directory);
    expect(() => assertCompletedLocalRuntimeGenerationWriter(f.completed,other)).toThrow('DIRECTORY_INVALID');
    expect(() => completedLocalRuntimeGenerationInventoryWriter(f.inventory,other)).toThrow('DIRECTORY_INVALID');
    const result=Object.freeze({ ...f.result }); seam.results.set(result,{ input:f.input,writer:other });
    let reads=0; seam.afterRead=() => { reads++; };
    await expect(inspect(result,f.contract,f.inventory)).rejects.toThrow('DIRECTORY_INVALID'); expect(reads).toBe(0);
  } finally { await f.close(); }
});
it('refuses copied/proxied inventories and copied completed receipts before reading any file or fields',async () => {
  const f=await fixture(); let reads=0; try {
    for (const inventory of [{ ...f.inventory },new Proxy(f.inventory,{ get() { reads++; throw new Error('PRIVATE'); } })])
      await expect(inspect(f.result,f.contract,inventory)).rejects.toThrow('INVENTORY_UNISSUED');
    expect(() => assertCompletedLocalRuntimeGenerationWriter({ ...f.completed },f.writer)).toThrow('DIRECTORY_INVALID'); expect(reads).toBe(0);
  } finally { await f.close(); }
});
it.each([{ digest:hash('wrong') },{ sizeBytes:1 }])('rejects entrypoint description mismatch %#',async change => {
  const f=await fixture(change); try { await expect(inspect(f.result,f.contract,f.inventory)).rejects.toThrow('check=entrypoint'); } finally { await f.close(); }
});
it.each([false,true])('requires generated source correspondence, absent=%s',async absent => {
  const f=await fixture(absent ? {} : { generatedSourceDigest:hash('wrong') },absent);
  try { await expect(inspect(f.result,f.contract,f.inventory)).rejects.toThrow('check=generated-source'); } finally { await f.close(); }
});
it('re-hashes the complete set including non-entrypoint/private assets',async () => {
  const f=await fixture(); try {
    await writeFile(join(f.folder,'private.asset'),'NEUTRAL_CHANGED');
    let cause:unknown; try { await inspect(f.result,f.contract,f.inventory); } catch (value) { cause=value; }
    expect(String(cause)).toContain('INVENTORY_CHANGED'); expect(String(cause)).not.toContain(f.root); expect(String(cause)).not.toContain('NEUTRAL_CHANGED');
  } finally { await f.close(); }
});
it('rechecks graph/roster after asynchronous inventory I/O',async () => {
  const f=await fixture(); try {
    seam.afterRead=() => { const first=f.tasks[0]; if (!first) throw new Error('NEUTRAL_TASK'); f.tasks[0]={ ...first,task:{ ...first.task,name:'changed' } }; };
    await expect(inspect(f.result,f.contract,f.inventory)).rejects.toThrow('check=membership');
  } finally { await f.close(); }
});

it('requires the entrypoint to be a member of the exact completed inventory',async () => {
  const f=await fixture({},false,true); try { await expect(inspect(f.result,f.contract,f.inventory)).rejects.toThrow('check=entrypoint'); } finally { await f.close(); }
});
it('refuses a different described generation before inventory I/O and without path disclosure',async () => {
  const f=await fixture(); try {
    seam.results.set(f.result,{ input:{ ...f.input,outDir:'/private/NEUTRAL_FOREIGN' },writer:f.writer });
    let reads=0; seam.afterRead=() => { reads++; };
    await expect(inspect(f.result,f.contract,f.inventory)).rejects.toThrow('LOCAL_DEV_WORKFLOW_EMISSION_UNCONFIRMED check=generation'); expect(reads).toBe(0);
  } finally { await f.close(); }
});


async function packed(root:string,mutate?: (member:Record<string,unknown>,index: { members: Record<string,unknown>[] }) => Promise<void> | void) {
  const capsule=await packRetainedDebugCapsule(root),path=join(root,'retained-debug-capsule.json');
  if (mutate) {
    const index=JSON.parse(JSON.stringify(capsule)),member=index.members[0];
    if (!member) throw new Error('NEUTRAL_MEMBER');
    await mutate(member,index); await writeFile(path,JSON.stringify(index),{ mode:0o600 });
  }
}
it('verifies retained gzip source through the same complete inventory and exact writer without hydration',async () => {
  const f=await fixture({},false,false,root => packed(root)); try {
    expect(f.inventory.files.some(file => file.path.endsWith('workflow-worker.generated.ts.gz'))).toBe(true);
    expect(f.inventory.files.some(file => file.path.endsWith('workflow-worker.generated.ts'))).toBe(false);
    expect(await inspect(f.result,f.contract,f.inventory)).toEqual({ input:f.input,candidate:f.result.workflowQualification });
  } finally { await f.close(); }
});
it('checks decoded bytes rather than trusting coherent index/packed digests',async () => {
  const f=await fixture({},false,false,root => packed(root,async member => {
    const raw='export const generated=2;',bytes=gzipSync(raw,{ level:9 });
    await writeFile(join(root,String(member.packedPath)),bytes,{ mode:0o600 });
    member.packedBytes=bytes.length; member.packedDigest=hash(bytes);
  })); try { await expect(inspect(f.result,f.contract,f.inventory)).rejects.toThrow('check=generated-source'); } finally { await f.close(); }
});
it.each(['digest','packedDigest','packedBytes','decoded-budget','duplicate','path-escape','encoding'] as const)('refuses malformed retained source %s',async check => {
  const f=await fixture({},false,false,root => packed(root,(member,index) => {
    if (check==='digest' || check==='packedDigest') member[check]=hash('wrong');
    else if (check==='packedBytes') member.packedBytes=1;
    else if (check==='decoded-budget') member.bytes=8*1024*1024+1;
    else if (check==='duplicate') index.members.push({ ...member });
    else if (check==='path-escape') member.packedPath='../private.asset';
    else Reflect.set(index,'encoding','other');
  })); try { await expect(inspect(f.result,f.contract,f.inventory)).rejects.toThrow('check=generated-source'); } finally { await f.close(); }
});
it('rechecks the graph after retained-index/packed-member inventory I/O',async () => {
  const f=await fixture({},false,false,root => packed(root)); try {
    let indexOpens=0;
    const after=(path:string) => {
      if (path!==join(f.allocation.directory,'typekro/retained-debug-capsule.json') || ++indexOpens<2) { seam.afterOpen=after; return; }
      const first=f.tasks[0]; if (!first) throw new Error('NEUTRAL_TASK');
      f.tasks[0]={ ...first,task:{ ...first.task,name:'changed-after-index' } };
    };
    seam.afterOpen=after;
    await expect(inspect(f.result,f.contract,f.inventory)).rejects.toThrow('check=membership');
    expect(indexOpens).toBe(2);
  } finally { await f.close(); }
});

it.each([0,1])('enforces the decoded source ceiling on an otherwise coherent gzip, over=%s',async extra => {
  const raw=Buffer.alloc(8*1024*1024+extra,65),digest=hash(raw);
  const f=await fixture({ generatedSourceDigest:digest },false,false,root => packed(root,async member => {
    const bytes=gzipSync(raw,{ level:9 });
    await writeFile(join(root,String(member.packedPath)),bytes,{ mode:0o600 });
    member.bytes=raw.byteLength; member.digest=digest; member.packedBytes=bytes.length; member.packedDigest=hash(bytes);
  })); try {
    if (extra) await expect(inspect(f.result,f.contract,f.inventory)).rejects.toThrow('check=generated-source');
    else expect(await inspect(f.result,f.contract,f.inventory)).toEqual({ input:f.input,candidate:f.result.workflowQualification });
  } finally { await f.close(); }
});
