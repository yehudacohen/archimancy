// typecast-file-boundary: closed inert fixtures deliberately exercise nominal and malformed DATA boundaries; no process, provider, lease or execution authority is created.
import { describe, expect, it } from 'vitest';
// The fixture's openRoot never reads the lease; pass an inert placeholder.
const inertLease={} as never;
import {
  createLocalNativeQueryServingLineage, closeLocalNativeQueryServingLineage,
  registerLocalNativeGenerationRetirement, commitLocalNativeGenerationRetirement,
  openLocalNativeRootQueryCompiler,openLocalNativeQueryQualificationCompiler, prepareLocalNativeQueryQualificationCandidate,
  selectLocalNativeQueryQualificationCandidate,
} from '../src/local-native-generation-retirement.js';

// Inert nominal bookkeeping only: callbacks never perform IO, launch, apply,
// observe a host, grant an actual lease or claim process/byte custody.
const current = async () => {};
function fixture(lineage = createLocalNativeQueryServingLineage(), retire = current) {
  const workloads = Object.freeze({ processes: [Object.freeze({nodeId:'server.alpha',props:Object.freeze({ configurationDigest:'sha256:fixture',healthUrl:'http://127.0.0.1:1/readyz'})})] });
  const compiler = Object.freeze({ workloads }) as never;
  const processes = [{nodeId:'server.alpha',configurationDigest:'sha256:fixture',healthUrl:'http://127.0.0.1:1/readyz'}] as never;
  const calls: string[] = [];
  const hooks = {
    async open() { calls.push('open'); return Object.freeze({request:async () => 'candidate',observation:() => ({})}); },
    async openRoot(){calls.push('root-open');return Object.freeze({requestNext:async()=>Object.freeze({kind:'unchanged' as const}),observation:()=>({})});},
    async prepare() { calls.push('prepare'); return 'prepared'; },
    async reprove() { calls.push('reprove'); return 'reproved'; },
    async select() { calls.push('select'); return {} as never; },
  };
  registerLocalNativeGenerationRetirement(compiler,retire,current,undefined,undefined,hooks,lineage);
  return {lineage,compiler,workloads,processes,calls,ready:()=>commitLocalNativeGenerationRetirement(compiler,processes,current)};
}
describe('same-query serving lineage, inert controls', () => {
  it('refuses before Ready without calling any query hook',async () => {
    const f=fixture();await expect(openLocalNativeQueryQualificationCompiler(f.compiler,f.workloads,'alpha')).rejects.toThrow('check=ready');expect(f.calls).toEqual([]);
  });
  it('allows the exact committed root',async () => {
    const f=fixture();await f.ready();await openLocalNativeQueryQualificationCompiler(f.compiler,f.workloads,'alpha');expect(f.calls).toEqual(['open']);
  });
  it('withholds both roots while post-Ready retirement joins',async () => {
    const first=fixture();await first.ready();let release!:()=>void;const pause=new Promise<void>(resolve=>{release=resolve;});const next=fixture(first.lineage,()=>pause);const joining=next.ready();
    await new Promise<void>(resolve=>setImmediate(resolve));await expect(openLocalNativeQueryQualificationCompiler(first.compiler,first.workloads,'alpha')).rejects.toThrow('check=origin');await expect(openLocalNativeQueryQualificationCompiler(next.compiler,next.workloads,'alpha')).rejects.toThrow('check=ready');
    release();await joining;await expect(openLocalNativeQueryQualificationCompiler(first.compiler,first.workloads,'alpha')).rejects.toThrow('check=origin');await openLocalNativeQueryQualificationCompiler(next.compiler,next.workloads,'alpha');
  });
  it('a rejected post-Ready retirement cannot restore stale serving eligibility',async () => {
    const first=fixture();await first.ready();const next=fixture(first.lineage,async()=>{throw new Error('retire-not-joined');});await expect(next.ready()).rejects.toThrow('retire-not-joined');await expect(openLocalNativeQueryQualificationCompiler(first.compiler,first.workloads,'alpha')).rejects.toThrow('check=origin');expect(next.calls).toEqual([]);
  });
  it('superseded roots cannot prepare/select or regain Ready',async () => {
    const first=fixture();await first.ready();const next=fixture(first.lineage);await next.ready();const candidate=Object.create(null);
    await expect(prepareLocalNativeQueryQualificationCandidate(first.compiler,first.workloads,candidate)).rejects.toThrow('check=origin');await expect(selectLocalNativeQueryQualificationCandidate(first.compiler,first.workloads,candidate)).rejects.toThrow('check=origin');await expect(first.ready()).rejects.toThrow('check=origin');expect(first.calls).toEqual([]);
  });
  it('same-root recovery is idempotent',async () => {
    const f=fixture();await f.ready();await f.ready();await openLocalNativeQueryQualificationCompiler(f.compiler,f.workloads,'alpha');expect(f.calls).toEqual(['open']);
  });
  it('closing the lineage denies every committed root',async () => {
    const f=fixture();await f.ready();closeLocalNativeQueryServingLineage(f.lineage);await expect(openLocalNativeQueryQualificationCompiler(f.compiler,f.workloads,'alpha')).rejects.toThrow('check=origin');await expect(f.ready()).rejects.toThrow('check=origin');expect(f.calls).toEqual([]);
  });
  it('close during retirement cannot resurrect a root',async () => {
    let release!:()=>void;const pause=new Promise<void>(resolve=>{release=resolve;});const f=fixture(undefined,()=>pause);const joining=f.ready();await Promise.resolve();closeLocalNativeQueryServingLineage(f.lineage);release();await expect(joining).rejects.toThrow('check=claim');await expect(openLocalNativeQueryQualificationCompiler(f.compiler,f.workloads,'alpha')).rejects.toThrow();
  });
  it('cloned lineage refuses registration',()=> {
    const token=createLocalNativeQueryServingLineage();expect(()=>fixture({...token})).toThrow('LOCAL_APPLICATION_COMPILER_AUTHORITY_INVALID');
  });
  it('equal workloads and compiler clones cannot borrow provenance',async()=> {
    const f=fixture();await f.ready();await expect(openLocalNativeQueryQualificationCompiler({...f.compiler as object},f.workloads,'alpha')).rejects.toThrow('check=origin');await expect(openLocalNativeQueryQualificationCompiler(f.compiler,{...f.workloads},'alpha')).rejects.toThrow('check=origin');expect(f.calls).toEqual([]);
  });
  it('malformed query refuses without invoking hooks',async()=> {
    const f=fixture();await f.ready();await expect(openLocalNativeQueryQualificationCompiler(f.compiler,f.workloads,'bad\nquery')).rejects.toThrow('check=origin');expect(f.calls).toEqual([]);
  });
  it('failed actual currentness callback cannot commit Ready',async()=> {
    const f=fixture();await expect(commitLocalNativeGenerationRetirement(f.compiler,f.processes,async()=>{throw new Error('lease-lost');})).rejects.toThrow('lease-lost');await expect(openLocalNativeQueryQualificationCompiler(f.compiler,f.workloads,'alpha')).rejects.toThrow('check=ready');expect(f.calls).toEqual([]);
  });
});

it('root compiler opening uses the same exact Ready/claim/lineage checks, without a caller query or source',async()=>{const first=fixture();await expect(openLocalNativeRootQueryCompiler(first.compiler,first.workloads,inertLease)).rejects.toThrow('check=ready');expect(first.calls).toEqual([]);await first.ready();const core=await openLocalNativeRootQueryCompiler(first.compiler,first.workloads,inertLease);expect(await core.requestNext()).toEqual({kind:'unchanged'});expect(first.calls).toEqual(['root-open']);const next=fixture(first.lineage);await next.ready();await expect(openLocalNativeRootQueryCompiler(first.compiler,first.workloads,inertLease)).rejects.toThrow('check=origin');await openLocalNativeRootQueryCompiler(next.compiler,next.workloads,inertLease);expect(next.calls).toEqual(['root-open']);});
