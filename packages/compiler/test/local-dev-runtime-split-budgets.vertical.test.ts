// Fake-clock, inert proof composition only. No Worker, signal, Node hook,
// esbuild helper, application evaluation or real compiler process executes.
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { createCompilerModuleLoadWitness } from '../src/bundling/compiler-module-load-witness.js';
import { createLocalDevRuntimeProofDeadlines } from '../src/pipeline/local-dev-runtime-proof-deadlines.js';
import { setLocalDevRuntimeFootprintBudget, withLocalDevRuntimeFootprintScope } from '../src/pipeline/local-dev-runtime-footprint-scope.js';
import { assertColdLocalDevRuntimeFootprintCurrent, closeColdLocalDevRuntimeFootprint, finalizeColdLocalDevRuntimeFootprint, openColdLocalDevRuntimeFootprint, recordColdLocalDevRuntimeFootprint } from '../src/pipeline/local-dev-runtime-footprint.js';

const state=vi.hoisted(()=>({unitMs:22000,unitCalls:0,resolverMs:3000,retired:false}));
const hash=`sha256:${'1'.repeat(64)}`;
vi.mock('../src/bundling/compiler-execution-unit.js',async original=>({
  ...await original<typeof import('../src/bundling/compiler-execution-unit.js')>(),
  assertCompilerExecutionUnitCurrent:async()=>{state.unitCalls++;await vi.advanceTimersByTimeAsync(state.unitMs);if(state.retired)throw Error('NEUTRAL_EXPIRED');},
  compilerExecutionUnitReference:()=>({digest:hash,manifestDigest:hash,layoutDigest:hash,tupleDigest:hash,files:1}),
}));
vi.mock('../src/pipeline/local-dev-runtime-resolver.js',()=>({checkLocalDevRuntimeResolutions:async()=>{await vi.advanceTimersByTimeAsync(state.resolverMs);if(state.retired)throw Error('NEUTRAL_EXPIRED');}}));
const roots:string[]=[];
afterEach(async()=>{vi.useRealTimers();state.unitMs=22000;state.unitCalls=0;state.resolverMs=3000;state.retired=false;for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
const digest=(value:string)=>`sha256:${createHash('sha256').update(value).digest('hex')}`;
const unit=Object.freeze({kind:'compiler-execution-unit-owner' as const});

async function fixture(){
  const root=await realpath(await mkdtemp(join(tmpdir(), 'neutral-split-proof-')));roots.push(root);
  const bundle=join(root,'bundle.mjs'),bytes='export const value=1;';await writeFile(bundle,bytes);
  const allowed=[root,await realpath(fileURLToPath(new URL('../src',import.meta.url)))].sort();
  const view=createCompilerModuleLoadWitness();
  view.hooks.load(pathToFileURL(bundle).href,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({format:'module',source:bytes}));
  return {root,bundle,bytes,allowed,view};
}
function deadlines(){
  const events:Readonly<{kind:'proof-started'|'proof-finished';index:number}>[]=[];
  let active=0,maximumActive=0;
  const policy=createLocalDevRuntimeProofDeadlines(()=>{},()=>{state.retired=true;});
  const send=async(message:Readonly<{kind:'proof-started'|'proof-finished';index:number}>)=>{
    events.push(message);active+=message.kind==='proof-started'?1:-1;maximumActive=Math.max(maximumActive,active);
    policy.accept(message);if(state.retired)throw Error('NEUTRAL_EXPIRED');
  };
  return {events,send,maximumActive:()=>maximumActive,active:()=>active};
}

it('cold finalize gives two22s unit proofs separate fixed30s windows and joins every accepted window',async()=>{
  const f=await fixture();vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});const d=deadlines();
  const result=await withLocalDevRuntimeFootprintScope(f.view,f.allowed,()=>{throw Error('NO_SIGNAL');},async()=>{
    setLocalDevRuntimeFootprintBudget(d.send);await recordColdLocalDevRuntimeFootprint(f.bundle,digest(f.bytes),[]);return finalizeColdLocalDevRuntimeFootprint();
  },'cold',unit,true);
  expect(result.state).toBe('complete');expect(state.unitCalls).toBe(2);expect(state.retired).toBe(false);
  expect(d.maximumActive()).toBe(1);expect(d.active()).toBe(0);expect(d.events.filter(row=>row.kind==='proof-started').length).toBeGreaterThan(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('warm currentness preserves two unit proofs around descriptor/resolver checks without a shared cumulative timer',async()=>{
  const f=await fixture();vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});const cold=deadlines();state.unitMs=0;
  const data=await withLocalDevRuntimeFootprintScope(f.view,f.allowed,()=>{},async()=>{setLocalDevRuntimeFootprintBudget(cold.send);await recordColdLocalDevRuntimeFootprint(f.bundle,digest(f.bytes),[]);return finalizeColdLocalDevRuntimeFootprint();},'cold',unit,true);
  expect(data.state).toBe('complete');state.unitMs=22000;const d=deadlines(),before=state.unitCalls;
  await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitness(),f.allowed,()=>{},async()=>{
    setLocalDevRuntimeFootprintBudget(d.send);const owner=await openColdLocalDevRuntimeFootprint(data,digest(f.bytes));
    try{await assertColdLocalDevRuntimeFootprintCurrent(owner,digest(f.bytes),[]);}finally{await closeColdLocalDevRuntimeFootprint(owner);}
  },'warm',unit,true);
  expect(state.unitCalls-before).toBe(4);expect(state.retired).toBe(false);expect(d.maximumActive()).toBe(1);expect(d.active()).toBe(0);expect(vi.getTimerCount()).toBe(0);
});

it('still expires a single unit proof after30s and never emits a complete footprint',async()=>{
  const f=await fixture();vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});const d=deadlines();state.unitMs=30001;
  const result=await withLocalDevRuntimeFootprintScope(f.view,f.allowed,()=>{},async()=>{setLocalDevRuntimeFootprintBudget(d.send);await recordColdLocalDevRuntimeFootprint(f.bundle,digest(f.bytes),[]);return finalizeColdLocalDevRuntimeFootprint();},'cold',unit,true);
  expect(state.retired).toBe(true);expect(state.unitCalls).toBe(1);expect(result).toMatchObject({state:'unavailable',check:'currentness'});expect(vi.getTimerCount()).toBe(0);
});
