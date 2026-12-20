import {localDevRuntimeFootprintRootFamilies} from '../src/pipeline/local-dev-runtime-footprint-roots.js';
import {retainRequiredColdGenerationOnFailure} from '../src/pipeline/local-runtime-private-generation-failure.js';
import {requiredColdUnitRefusalRecorder} from '../src/pipeline/local-dev-private-unit-refusal.js';
import {readCompilerBootstrapFailurePhase,retainCompilerBootstrapFailurePhase} from '../src/bundling/compiler-bootstrap-failure-phase.js';
// Actual maintained bodies over inert clocks/Worker/IPC/process seams only.
// No child, Worker, SDK, hook, application, signal or authority executes.

import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { types } from 'node:util';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { localDevQueryProcessFailurePhases } from '../src/pipeline/local-dev-query-failure-phases.js';
import { isLocalDevRuntimeStartupImminent, readLocalRuntimeCompilerStartupDiagnostic, reportLocalDevRuntimeStartupImminent } from '../src/pipeline/local-dev-runtime-footprint-refusal.js';
import { localDevRuntimeWatchdogPacket, readLocalDevRuntimeWatchdogNotice, readLocalDevRuntimeWatchdogPacket } from '../src/pipeline/local-dev-runtime-watchdog-notice.js';
import { compilerFailureRootCause } from '../src/pipeline/compiler-failure-cause.js';
import { snapshotLocalRuntimeQueryCompilerHostFailure } from '../src/pipeline/local-query-compiler-initialization-failure.js';
import { ownCompilerParentWatchdogExpired } from '../src/pipeline/local-runtime-parent-watchdog.js';
import { preflightBatchWatchdogPollMs } from '../src/pipeline/local-runtime-preflight-batch-limits.js';

const correlation={nonce:'a'.repeat(64),binding:`sha256:${'b'.repeat(64)}`};
const notice={kind:'termination-notice',stage:'imminent',reason:'wall',index:0};
function functions(file:string,names:readonly string[]){
 const path=new URL('../src/pipeline/'+file,import.meta.url),text=readFileSync(path,'utf8'),source=ts.createSourceFile(path.pathname,text,ts.ScriptTarget.Latest,true);
 const rows=source.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name&&names.includes(n.name.text));
 if(rows.length!==names.length)throw Error('FIXED_FUNCTION_MISSING');
 return rows.map(n=>n.getText(source).replace(/^export /u,'')).join('\n');
}
it('round-trips only a correlated bootstrap-imminent startup advisory',async()=>{
 const sent:unknown[]=[];await reportLocalDevRuntimeStartupImminent(correlation,notice,async packet=>{sent.push(packet);});
 expect(sent).toHaveLength(1);expect(readLocalRuntimeCompilerStartupDiagnostic(sent[0],correlation)).toEqual({...correlation,apiVersion:'archimancy.localDevQueryProcess/v1alpha1',kind:'startup',phase:'footprint-boot-wall-imminent'});
 expect(readLocalRuntimeCompilerStartupDiagnostic(sent[0],{...correlation,nonce:'0'.repeat(64)})).toBeUndefined();
});
it('rejects retiring, foreign reasons, unknown fields and hooks without calling them',async()=>{
 let hooks=0;const deny=()=>{hooks++;throw Error('PRIVATE');};const sent:unknown[]=[];
 for(const bad of [null,[],{...notice,stage:'retiring'},{...notice,reason:'memory'},{...notice,index:1},{...notice,secret:'PRIVATE'},Object.create(notice),Object.defineProperty({...notice},'stage',{get:deny,enumerable:true}),new Proxy({},{getPrototypeOf:deny,ownKeys:deny,getOwnPropertyDescriptor:deny})]){
  expect(isLocalDevRuntimeStartupImminent(bad)).toBe(false);await reportLocalDevRuntimeStartupImminent(correlation,bad,async packet=>{sent.push(packet);});
 }expect(hooks).toBe(0);expect(sent).toEqual([]);
 await reportLocalDevRuntimeStartupImminent({nonce:'/private',binding:correlation.binding},notice,async packet=>{sent.push(packet);});expect(sent).toEqual([]);
});
it('a stalled courtesy send remains bounded and is not an acknowledgement',async()=>{
 vi.useFakeTimers();try{let finished=false;const pending=reportLocalDevRuntimeStartupImminent(correlation,notice,()=>new Promise<void>(()=>{})).then(()=>{finished=true;});
 await vi.advanceTimersByTimeAsync(99);expect(finished).toBe(false);await vi.advanceTimersByTimeAsync(1);await pending;expect(finished).toBe(true);
 }finally{vi.useRealTimers();}
});
function monitor(failSink=false){
 let mono=0,wall=0,tick:()=>void=()=>{throw Error('NO_FIXED_INTERVAL');};const packets:unknown[]=[],signals:unknown[]=[];
 const body=functions('local-dev-runtime-footprint-boot-watchdog.ts',['localDevRuntimeStartupWatchdogBudget','monitorLocalDevRuntimeStartup']);
 const run=runInNewContext(ts.transpileModule(body+';monitorLocalDevRuntimeStartup;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,{
  types,Object,process:{pid:4242,kill:(group:number,signal:string)=>{signals.push([group,signal]);}},performance:{now:()=>mono},Date:{now:()=>wall},
  ownCompilerParentWatchdogExpired,preflightBatchWatchdogPollMs,parentPort:{postMessage:(value:unknown)=>{if(failSink)throw Error('INERT_SINK_FAILURE');packets.push(value);}},
  setInterval:(use:()=>void,period:number)=>{expect(period).toBe(preflightBatchWatchdogPollMs);tick=use;return 0;},
 });run({processId:4242});return{packets,signals,advance(m:number,w=m){mono=m;wall=w;tick();}};
}
it('actual fixed monitor warns before, and kills only at, its unchanged30s deadline',()=>{
 const f=monitor();f.advance(29899);expect(f.packets).toEqual([]);expect(f.signals).toEqual([]);
 f.advance(29900);expect(f.packets).toEqual([notice]);expect(f.signals).toEqual([]);f.advance(29999);expect(f.packets).toHaveLength(1);
 f.advance(30000);expect(f.packets).toEqual([notice,{...notice,stage:'retiring'}]);expect(f.signals).toEqual([[-4242,'SIGKILL']]);f.advance(30001);expect(f.signals).toHaveLength(2);
});
it('wall clock expiry and a failed notice sink preserve the same kill boundary',()=>{
 const f=monitor();f.advance(0,29900);expect(f.packets).toEqual([notice]);expect(f.signals).toEqual([]);f.advance(0,30000);expect(f.signals).toEqual([[-4242,'SIGKILL']]);
 const failed=monitor(true);failed.advance(29900);expect(failed.signals).toEqual([]);failed.advance(30000);expect(failed.signals).toEqual([[-4242,'SIGKILL']]);
 const late=monitor();late.advance(31000);expect(late.packets).toEqual([{...notice,stage:'retiring'}]);expect(late.signals).toEqual([[-4242,'SIGKILL']]);
});
async function entry(mode:'cold'|'warm',removeWire=false,removeRetirementFence=false,knownCheckpointFailure=false){
 const url=new URL('../src/pipeline/local-dev-runtime-footprint-entry.ts',import.meta.url);let body=functions('local-dev-runtime-footprint-entry.ts',['runLocalDevRuntimeFootprintEntry']).replaceAll('import.meta.url',JSON.stringify(url.href));
 if(removeWire)body=body.replace('observeBoot(boot);','').replace('observeBoot(next);','');
 if(removeRetirementFence)body=body.replaceAll('bootObservers.delete(boot);','');
 const workers:InertWorker[]=[],packets:unknown[]=[],signals:number[]=[],refusedPhases:unknown[]=[];let opened=()=>{},rejectUnit=(_cause:Error)=>{},witnessEntered=false;
 const held=new Promise<never>((_resolve,reject)=>{rejectUnit=reject;}),entered=new Promise<void>(resolve=>{opened=resolve;});
 class InertWorker extends EventEmitter{constructor(_url:URL,_options:unknown){super();workers.push(this);queueMicrotask(()=>this.emit('message',{kind:'ready'}));}async terminate(){return 0;}}
 const ipc=Object.assign(new EventEmitter(),{pid:4242,connected:true,argv:['node','entry','/neutral/app.ts'],send:(packet:unknown,done?:()=>void)=>{packets.push(packet);done?.();},kill:(group:number)=>{signals.push(group);}});
 const run=runInNewContext(ts.transpileModule(body+';runLocalDevRuntimeFootprintEntry;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,{
  Error,localDevRuntimeFootprintRootFamilies,requiredColdUnitRefusalRecorder,readCompilerBootstrapFailurePhase,retainCompilerBootstrapFailurePhase,compilerFailureRootCause,process:ipc,Worker:InertWorker,URL,performance:{now:()=>0},Date:{now:()=>0},
  localDevRuntimeFootprintRoots:async()=>['/neutral'],reportLocalDevRuntimeFootprintDiagnostic:async(_value:unknown,phase:unknown,kind:unknown)=>{if(kind==='refused')refusedPhases.push(phase);},reportLocalDevRuntimeStartupImminent,localDevQueryProcessFailurePhases,
  withCompilerModuleLoadWitness:async()=>{witnessEntered=true;throw Error('INERT_WITNESS_STOP');},
  localDevRuntimeStartupHandoffRemaining:()=>180000,readLocalDevQueryProcessBoot:()=>({initializationBudgetMs:180000,proofDeadlineMs:60000,input:{entrypoint:'/neutral/app.ts',runtimeFootprintBaseline:{state:'complete',compilerUnit:{neutral:true}}}}),
  readLocalRuntimeCompilerProcessRequest:()=>({timeBudgetMs:180000,proofDeadlineMs:60000,input:{entrypoint:'/neutral/app.ts',...(knownCheckpointFailure?{requireRootQueryBaseline:true}:{})}}),usesInstalledCompilerOwnedToolchain:async()=>false,
  snapshotCompilerExecutionUnitReference:()=>undefined,readLocalDevCompilerUnitOpenCheck:()=>undefined,openCompilerExecutionUnit:async()=>{opened();return held;},
 });const done=run(mode);ipc.emit('message',correlation);await entered;const last=workers.at(-1);if(!last)throw Error('MISSING_FIXED_WORKER');
 expect(workers).toHaveLength(2);workers[0]?.emit('message',notice);await new Promise<void>(resolve=>setImmediate(resolve));if(!removeRetirementFence)expect(packets).toEqual([]);
 last.emit('message',notice);await new Promise<void>(resolve=>setImmediate(resolve));rejectUnit(knownCheckpointFailure?retainCompilerBootstrapFailurePhase(Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=currentness'),Error('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=timeout')):Error('INERT_COMPLETE'));await done;
 expect(signals).toEqual([-4242]);expect(witnessEntered).toBe(mode==='cold'&&!knownCheckpointFailure);expect(refusedPhases).toEqual([knownCheckpointFailure?'checkpoint-timeout':mode==='cold'?'witness-install':'compiler-unit-currentness']);return packets;
}
const modes:readonly('cold'|'warm')[]=['cold','warm'];
it.each(modes)('actual%s footprint entry forwards the fixed Worker notice with inert unit held',async mode=>{
 const packets=await entry(mode);expect(packets).toHaveLength(1);expect(readLocalRuntimeCompilerStartupDiagnostic(packets[0],correlation)?.phase).toBe('footprint-boot-wall-imminent');
});
it('removing the actual entry wiring loses that same advisory',async()=>{expect(await entry('cold',true)).toEqual([]);});
it('removing the retirement fence forwards a stale former Worker notice too',async()=>{expect(await entry('warm',false,true)).toHaveLength(2);});
it('the actual cold Worker listener relays only decoded correlated watchdog data', () => {
 const path = new URL('../src/pipeline/local-runtime-compiler-entry.ts', import.meta.url);
 const source = ts.createSourceFile(path.pathname, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
 const listeners: ts.CallExpression[] = [];
 const visit = (node: ts.Node): void => {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
   && node.expression.expression.getText(source) === 'watchdog' && node.expression.name.text === 'on'
   && node.arguments[0]?.getText(source) === "'message'") listeners.push(node);
  ts.forEachChild(node, visit);
 };
 visit(source);
 if (listeners.length !== 1 || !listeners[0]) throw Error('NEUTRAL_COLD_WATCHDOG_LISTENER');
 const watchdog = new EventEmitter(), send = vi.fn();
 runInNewContext(ts.transpileModule(listeners[0].getText(source), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
 }).outputText, {
  watchdog, process: { send }, request: correlation, localDevRuntimeWatchdogPacket, readLocalDevRuntimeWatchdogNotice,
  watchdogFrames: 0, resolve: () => {}, finalResolve: () => {}, peaks: new Map(),
 });
 const value = { kind: 'termination-notice', stage: 'imminent', reason: 'proof-deadline', index: 2 };
 watchdog.emit('message', value);
 expect(send).toHaveBeenCalledTimes(1);
 expect(readLocalDevRuntimeWatchdogPacket(send.mock.calls[0]?.[0], correlation)?.notice).toEqual(value);
 watchdog.emit('message', { ...value, index: 0 });
 expect(send).toHaveBeenCalledTimes(1);
 send.mockImplementationOnce(() => { throw Error('NEUTRAL_UNAVAILABLE_DIAGNOSTIC_CHANNEL'); });
 expect(() => watchdog.emit('message', value)).not.toThrow();
 for (let index = 0; index < 130; index++) watchdog.emit('message', value);
 expect(send).toHaveBeenCalledTimes(128);
});

async function coldParent(removeLatch=false){
 let body=functions('local-runtime-compiler-process.ts',['runIsolatedLocalRuntimeCompiler','compilerExitFailure']);body=body.replace("import.meta.resolve('@archimancy/compiler')",JSON.stringify('file:///neutral/compiler/dist/index.js'));
 if(removeLatch)body=body.replace("if(startup.kind==='startup'&&startup.phase==='footprint-boot-wall-imminent')compilerBootstrapWallImminent=true;\n          else compilerStartupPhase=startup.phase;","compilerStartupPhase=startup.phase;");
 let enter=()=>{},release=()=>{},released=0,settled=false;const entered=new Promise<void>(resolve=>{enter=resolve;}),held=new Promise<void>(resolve=>{release=resolve;}),ownedFailures=new WeakSet<Error>();
 const failure=(code:string,metadata:object={})=>{const value=Object.assign(Error(code),{code},metadata);ownedFailures.add(value);return value;};
 class InertChild extends EventEmitter{pid=4242;send(request:{nonce:string;binding:string},done:(error?:Error)=>void){done();queueMicrotask(()=>{
  for(const phase of ['cold-entry-import','footprint-boot-wall-imminent'])this.emit('message',{apiVersion:'archimancy.localDevQueryProcess/v1alpha1',kind:'startup',nonce:request.nonce,binding:request.binding,phase});this.emit('close',null,'SIGKILL');
 });}}
 const run=runInNewContext(ts.transpileModule(body+';runIsolatedLocalRuntimeCompiler;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,{
  Error,URL,Buffer,Object,dirname,fileURLToPath,performance:{now:()=>0},process:{release:{name:'node'},versions:{node:'22.22.1'},platform:'darwin',execPath:'/neutral/node'},
  retainRequiredColdGenerationOnFailure,DEFAULT_LOCAL_RUNTIME_COMPILER_PROCESS_POLICY:{},assertLocalRuntimeCompilerOwnerCurrent:()=>{},resolveLocalRuntimeCompilerProcessPolicy:()=>({timeoutMs:1000,heapMiB:64,maximumGroupRssMiB:128,proofDeadlineMs:30000}),
  snapshotLocalRuntimeCompilerEmissionDescriptor:(value:unknown)=>value,reserveWarmCompiler:async()=>()=>{released++;},retirementUnconfirmed:false,
  randomBytes:()=>({toString:()=>correlation.nonce}),localRuntimeCompilerBinding:()=>correlation.binding,requestBinding:()=>correlation.binding,LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION:'neutral',maximumProtocolBytes:1024*1024,
  snapshotLocalRuntimeCompilerJson:(value:unknown)=>value,canonical:JSON.stringify,compilerProcessEnvironment:()=>({}),ownedFailures,failure,coldExitObservations:new WeakMap(),snapshotLocalRuntimeQueryCompilerHostFailure,readLocalDevRuntimeWatchdogPacket,
  spawn:()=>{const child=new InertChild();queueMicrotask(()=>child.emit('spawn'));return child;},readLocalRuntimeCompilerStartupDiagnostic,readLocalRuntimeCompilerProcessReply:()=>undefined,
  beforeDeadline:(value:Promise<unknown>)=>value,retire:async(_child:unknown,closed:()=>boolean)=>{expect(closed()).toBe(true);enter();await held;},readLocalRuntimeCompilerMemoryDiagnostic:async()=>undefined,
 });let observed:unknown;const pending=run({captureRuntimeFootprint:true,entrypoint:'/neutral/app.ts',outDir:'/neutral/output'}).then(()=>{settled=true;},(cause:unknown)=>{observed=cause;settled=true;});
 await entered;expect(settled).toBe(false);expect(released).toBe(0);release();await pending;expect(released).toBe(1);return observed;
}
it('actual cold parent preserves last phase and separate advisory only after its own inert retirement joins',async()=>{
 expect(await coldParent()).toMatchObject({code:'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED',signal:'SIGKILL',compilerStartupPhase:'cold-entry-import',compilerBootstrapWallImminent:true});
});
it('removing the actual cold-parent latch loses the advisory and overwrites the last phase',async()=>{
 const result=await coldParent(true);expect(result).toMatchObject({code:'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED',compilerStartupPhase:'footprint-boot-wall-imminent'});expect(result).not.toHaveProperty('compilerBootstrapWallImminent');
});

it.each(modes)('actual %s footprint catch retains the inner checkpoint label before the SAME inert retirement',async mode=>{await entry(mode,false,false,true);});
