import {snapshotCompilerModuleRootRefusal,type CompilerModuleRootRefusal} from '../bundling/compiler-module-root-refusal.js';
import {localDevRuntimeWarmFailureChecks,localDevQueryProcessFailurePhases,type LocalDevRuntimeWarmFailureCheck} from './local-dev-query-failure-phases.js';
import {assertCompilerExecutionUnitCurrent,compilerExecutionUnitReference,type CompilerExecutionUnitOwner} from '../bundling/compiler-execution-unit.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { defaultCompilerProofDeadlineMs } from '../bundling/compiler-proof-deadline.js';
import type { CompilerModuleLoadWitnessView } from '../bundling/compiler-module-load-witness-scope.js';
import type { LocalDevRuntimeFootprintOwner } from './local-dev-runtime-footprint.js';
import type { LocalDevCompilerUnitOpenCheck } from './local-dev-runtime-footprint-diagnostics.js';
import type { LocalDevRuntimeFootprint } from './local-dev-runtime-footprint-data.js';

export type LocalDevRuntimeProofLabel='unit'|'resolver'|'external-open'|'verify-warm'|'other';
type BudgetMessage = Readonly<{kind:'proof-started'|'proof-finished';index:number}>;
interface Scope {
  readonly compilerUnit?:CompilerExecutionUnitOwner;readonly compilerUnitOpenCheck?:LocalDevCompilerUnitOpenCheck;readonly compilerUnitRequired:boolean;readonly requireRootQueryBaseline:boolean;readonly mode:'cold'|'warm'; readonly view: CompilerModuleLoadWitnessView; readonly roots: readonly string[];
  readonly retire:()=>void; budget?: (message:BudgetMessage)=>Promise<void>; warmOwner?: LocalDevRuntimeFootprintOwner;
  readonly proofDeadlineMs: number;
  proofObservation?:(label:LocalDevRuntimeProofLabel,index:number)=>Promise<void>;
  rootRefusalObserver?:(value:CompilerModuleRootRefusal)=>void;rootRefusalReported?:true;
  footprint?: LocalDevRuntimeFootprint; index:number; warmBundle?:string; warmFailureCheck?:LocalDevRuntimeWarmFailureCheck;
  discovery?:Readonly<{bundle:string;sourceBundleDigest:string;imports:readonly import('./local-dev-external-footprint.js').LocalDevExternalImport[]}>;
}
const active=new AsyncLocalStorage<Scope>();
export function withLocalDevRuntimeFootprintScope<T>(view: CompilerModuleLoadWitnessView,roots: readonly string[],retire:()=>void,use:()=>Promise<T>,mode:'cold'|'warm',compilerUnit?:CompilerExecutionUnitOwner,compilerUnitRequired=false,compilerUnitOpenCheck?:LocalDevCompilerUnitOpenCheck,requireRootQueryBaseline=false,proofDeadlineMs=defaultCompilerProofDeadlineMs) {
  return active.run({view,roots,retire,index:0,mode,compilerUnitRequired,requireRootQueryBaseline,proofDeadlineMs,...(compilerUnit?{compilerUnit}:{}),...(compilerUnitOpenCheck?{compilerUnitOpenCheck}:{})},use);
}
export function localDevRuntimeFootprintScope(){return active.getStore();}
/** Fixed cold producer only. A first rejection is progress DATA, never an
 * issued cold result/unit/Ready or a reason to relax the original close. */
export function setLocalDevRuntimeRootRefusalObservation(observe:(value:CompilerModuleRootRefusal)=>void){
 const scope=active.getStore();if(scope?.mode==='cold'&&!scope.rootRefusalObserver)scope.rootRefusalObserver=observe;
}
export function reportLocalDevRuntimeRootRefusal():CompilerModuleRootRefusal|undefined{
 const scope=active.getStore();if(scope?.mode!=='cold')return;
 let closed:CompilerModuleRootRefusal;
 try{const value=scope.view.snapshot().diagnostics?.rootRefusal;if(!value)return;closed=snapshotCompilerModuleRootRefusal(value);}
 catch{return;}
 if(scope.rootRefusalObserver&&!scope.rootRefusalReported){
  scope.rootRefusalReported=true;try{scope.rootRefusalObserver(closed);}catch{/* Passive sink failure cannot suppress the required-mode refusal. */}
 }
 return closed;
}

/** First closed comparison refusal only; never inspect an exception or payload.
 * The latch names failure and cannot satisfy Ready or extend any budget. */
export function recordLocalDevRuntimeWarmFailure(value:unknown):void {
 const scope=active.getStore(),check=localDevRuntimeWarmFailureChecks.find(check=>check===value);
 if(scope?.mode==='warm'&&scope.warmFailureCheck===undefined&&check)scope.warmFailureCheck=check;
}
export function localDevRuntimeWarmFailurePhase(){
 const check=active.getStore()?.warmFailureCheck;
 return check===undefined?undefined:localDevQueryProcessFailurePhases.find(phase=>phase===`warm-verify-${check}`);
}

/** Only fixed entries pass their exact already-armed own-process watchdog. */
export function setLocalDevRuntimeFootprintBudget(send:(message:BudgetMessage)=>Promise<void>) {
  const scope=active.getStore();if(scope)scope.budget=send;
}
/** The independent existing watchdog enforces the host limit even if the compiler event
 * loop/filesystem stalls. No completion can extend a different proof budget. */
export function setLocalDevRuntimeProofObservation(observe:((label:LocalDevRuntimeProofLabel,index:number)=>Promise<void>)|undefined){const scope=active.getStore();if(scope){if(observe)scope.proofObservation=observe;else delete scope.proofObservation;}}
// Keep the original failure when a mandatory final check or watchdog join
// also refuses. Both have joined before the caller can observe the error.
async function finishProof<T>(use: () => Promise<T>, finish: () => Promise<void>): Promise<T> {
  let outcome: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly cause: unknown };
  try { outcome = { ok: true, value: await use() }; }
  catch (cause) { outcome = { ok: false, cause }; }
  try { await finish(); }
  catch (cause) {
    if (outcome.ok || Object.is(outcome.cause, cause)) throw cause;
    throw new AggregateError([outcome.cause, cause], 'Compiler proof and its final check failed.', { cause: outcome.cause });
  }
  if (!outcome.ok) throw outcome.cause;
  return outcome.value;
}

export async function withLocalDevRuntimeFootprintBudget<T>(use:()=>Promise<T>,label:LocalDevRuntimeProofLabel='other'):Promise<T> {
  const scope=active.getStore();if(!scope?.budget)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
  const index=++scope.index;if(index>8192)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
  const send = scope.budget;
  if(scope.proofObservation)await scope.proofObservation(label,index);
  await send({kind:'proof-started',index});
  return finishProof(use, () => send({kind:'proof-finished',index}));
}


// Standalone closures retain their full before/after pair. A fixed producer
// request may own ONE pair around both closure checks and the intervening
// emission/staged-byte handshake. Its result cannot escape before the final
// full proof joins. No unit proof survives a completed request.
type UnitBoundary={readonly scope:Scope;readonly unit:CompilerExecutionUnitOwner;readonly kind:'closure'|'request';active:boolean;closureActive:boolean;closureCount:number};
const unitBoundaries=new AsyncLocalStorage<UnitBoundary>();
const unavailable=()=>new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
function assertBoundary(boundary:UnitBoundary,scope:Scope|undefined,unit:CompilerExecutionUnitOwner|undefined):void{
 if(!boundary.active||boundary.scope!==scope||boundary.unit!==unit||!unit||scope?.mode!=='warm')throw unavailable();
 compilerExecutionUnitReference(unit);
}
async function runUnitBoundary<T>(scope:Scope,unit:CompilerExecutionUnitOwner,kind:UnitBoundary['kind'],use:()=>Promise<T>):Promise<T>{
 await withLocalDevRuntimeFootprintBudget(()=>assertCompilerExecutionUnitCurrent(unit),'unit');
 const boundary:UnitBoundary={scope,unit,kind,active:true,closureActive:false,closureCount:0};
 return finishProof(() => unitBoundaries.run(boundary,use), () => {
  boundary.active=false;
  return withLocalDevRuntimeFootprintBudget(()=>assertCompilerExecutionUnitCurrent(unit),'unit');
 });
}
export function localDevCompilerUnitRequestPhase():'before'|'after'|undefined{
 const boundary=unitBoundaries.getStore();
 if(!boundary||!boundary.active||boundary.kind!=='request'||!boundary.closureActive)return undefined;
 return boundary.closureCount===1?'before':'after';
}
export async function withLocalDevCompilerUnitProofBoundary<T>(use:()=>Promise<T>):Promise<T>{
 const scope=active.getStore(),unit=scope?.compilerUnit,boundary=unitBoundaries.getStore();
 if(boundary){
  assertBoundary(boundary,scope,unit);
  if(boundary.kind!=='request'||boundary.closureActive)throw unavailable();
  boundary.closureActive=true;boundary.closureCount++;
  try{return await use();}finally{boundary.closureActive=false;}
 }
 if(scope?.mode!=='warm'||!unit)return use();
 return runUnitBoundary(scope,unit,'closure',use);
}
/** Fixed producer only: bracket the ENTIRE accepted request, including both
 * closure checks and staged-byte publication. The child channel awaits this
 * promise before sending validated-stage; staged bytes alone grant no native
 * candidate/Ready authority. Inner app-file/resolver proofs still run.
 * Nested requests, other/expired scopes and replaced units cannot borrow it. */
export async function withLocalDevCompilerUnitRequestBoundary<T>(use:()=>Promise<T>):Promise<T>{
 if(unitBoundaries.getStore())throw unavailable();
 const scope=active.getStore(),unit=scope?.compilerUnit;
 if(scope?.mode!=='warm'||!unit)return use();
 return runUnitBoundary(scope,unit,'request',use);
}
/** Only the exact active closure/request may borrow its outstanding unit pair.
 * A copied/other/expired async scope never substitutes a completed proof. */
export async function assertLocalDevCompilerUnitCurrent():Promise<void>{
 const scope=active.getStore(),unit=scope?.compilerUnit;
 const boundary=unitBoundaries.getStore();
 if(boundary){
  assertBoundary(boundary,scope,unit);return;
 }
 if(!unit)return;
 await withLocalDevRuntimeFootprintBudget(()=>assertCompilerExecutionUnitCurrent(unit),'unit');
}
