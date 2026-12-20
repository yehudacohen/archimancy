// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Pure timer policy/fake Worker transport. No Worker, process, hook or signal.
import { EventEmitter } from 'node:events';
import type { Worker } from 'node:worker_threads';
import { afterEach,expect,it,vi } from 'vitest';
import { createLocalDevRuntimeProofDeadlines } from '../src/pipeline/local-dev-runtime-proof-deadlines.js';
import { localDevRuntimeProofBudget } from '../src/pipeline/local-dev-runtime-proof-budget.js';
import { setLocalDevRuntimeFootprintBudget,setLocalDevRuntimeProofObservation,withLocalDevRuntimeFootprintBudget,withLocalDevRuntimeFootprintScope } from '../src/pipeline/local-dev-runtime-footprint-scope.js';
import { createCompilerModuleLoadWitness } from '../src/bundling/compiler-module-load-witness.js';
import { readLocalRuntimeCompilerWatchdogMessage } from '../src/pipeline/local-runtime-compiler-watchdog.js';
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});
it('uses an independent fixed 30s timer and never permits a later proof to extend it',()=>{
 vi.useFakeTimers();const replies:unknown[]=[],retire=vi.fn(),policy=createLocalDevRuntimeProofDeadlines(row=>replies.push(row),retire);
 policy.accept({kind:'proof-started',index:1});expect(replies).toEqual([{kind:'proof-armed',index:1}]);vi.advanceTimersByTime(29_000);
 policy.accept({kind:'proof-started',index:2});vi.advanceTimersByTime(1000);expect(retire).toHaveBeenCalledTimes(1);policy.accept({kind:'proof-finished',index:2});expect(replies).toHaveLength(2);
});
it('clears only a joined proof and confirms JOIN after clearing its timer',()=>{
 vi.useFakeTimers();const replies:unknown[]=[],retire=vi.fn(),policy=createLocalDevRuntimeProofDeadlines(row=>replies.push(row),retire);
 policy.accept({kind:'proof-started',index:1});policy.accept({kind:'proof-finished',index:1});vi.advanceTimersByTime(30_001);
 expect(retire).not.toHaveBeenCalled();expect(replies).toEqual([{kind:'proof-armed',index:1},{kind:'proof-joined',index:1}]);
});
it('arms the host-selected proof deadline without changing the proof messages', () => {
  vi.useFakeTimers();
  const send = vi.fn(), retire = vi.fn(), warn = vi.fn();
  const policy = createLocalDevRuntimeProofDeadlines(send, retire, warn, 60_000);
  policy.accept({ kind: 'proof-started', index: 1 });
  expect(send).toHaveBeenCalledWith({ kind: 'proof-armed', index: 1 });
  vi.advanceTimersByTime(30_000);
  expect(retire).not.toHaveBeenCalled();
  vi.advanceTimersByTime(29_900);
  expect(warn).toHaveBeenCalledWith(1);
  vi.advanceTimersByTime(100);
  expect(retire).toHaveBeenCalledWith(1);
});
it.each(['duplicate-start','unknown-finish','replay','capacity'] as const)('retires on %s without resetting a timer',mode=>{
 vi.useFakeTimers();const retire=vi.fn(),policy=createLocalDevRuntimeProofDeadlines(()=>{},retire);
 policy.accept({kind:'proof-started',index:1});
 if(mode==='duplicate-start')policy.accept({kind:'proof-started',index:1});
 if(mode==='unknown-finish')policy.accept({kind:'proof-finished',index:2});
 if(mode==='replay'){policy.accept({kind:'proof-finished',index:1});policy.accept({kind:'proof-started',index:1});}
 if(mode==='capacity')for(let index=2;index<=33;index++)policy.accept({kind:'proof-started',index});
 expect(retire).toHaveBeenCalledTimes(1);
});
it('requires ARM before work and JOIN before completion; no handler timer can substitute for the watchdog',async()=>{
 const transport=new EventEmitter(),sent:{kind:string;index:number}[]=[];Object.assign(transport,{postMessage:(message:{kind:string;index:number})=>sent.push(message)});
 // typecast: inert EventEmitter exposes only exact Worker transport methods;
 // no Worker constructor, PID, signal or executable capability exists here.
 const send=localDevRuntimeProofBudget(transport as Worker);let worked=false,done=false;
 await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitness(),['/neutral'],()=>{},async()=>{
  setLocalDevRuntimeFootprintBudget(send);const operation=withLocalDevRuntimeFootprintBudget(async()=>{worked=true;return 3;}).then(value=>{done=true;return value;});
  expect(sent).toEqual([{kind:'proof-started',index:1}]);expect(worked).toBe(false);transport.emit('message',{kind:'proof-armed',index:1});
  for(let i=0;i<4;i++)await Promise.resolve();expect(worked).toBe(true);expect(done).toBe(false);expect(sent[1]).toEqual({kind:'proof-finished',index:1});
  transport.emit('message',{kind:'proof-joined',index:1});expect(await operation).toBe(3);
 },'warm');
});
it('keeps the original proof error if the watchdog join also fails', async () => {
 const original = new Error('NEUTRAL_PROOF_FAILED'), join = new Error('NEUTRAL_WATCHDOG_JOIN_FAILED');
 const send = vi.fn(async (message: { kind: string }) => { if (message.kind === 'proof-finished') throw join; });
 await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitness(), ['/neutral'], () => {}, async () => {
  setLocalDevRuntimeFootprintBudget(send);
  const failure = await withLocalDevRuntimeFootprintBudget(async () => { throw original; }).then(() => undefined, (cause: unknown) => cause);
  expect(failure).toBeInstanceOf(AggregateError);
  expect(failure).toMatchObject({ cause: original, errors: [original, join] });
  expect(send.mock.calls.map(([message]) => message.kind)).toEqual(['proof-started', 'proof-finished']);
 }, 'warm');
});
it('rejects the pending budget when its exact watchdog exits',async()=>{
 const transport=new EventEmitter();Object.assign(transport,{postMessage:()=>{}});
 // typecast: inert exact Worker message transport, no process effects.
 const send=localDevRuntimeProofBudget(transport as Worker),waiting=send({kind:'proof-started',index:1});transport.emit('exit');await expect(waiting).rejects.toThrow('BUDGET_UNAVAILABLE');
});
it.each([0,8193,1.5,NaN])('rejects invalid proof index %s in the IPC decoder',index=>{
 expect(readLocalRuntimeCompilerWatchdogMessage({kind:'proof-started',index})).toBeUndefined();
});
it('does not accept a duration/PID in proof IPC',()=>{
 expect(readLocalRuntimeCompilerWatchdogMessage({kind:'proof-started',index:1,timeoutMs:40_000})).toBeUndefined();
 expect(readLocalRuntimeCompilerWatchdogMessage({kind:'proof-started',index:1,processId:42})).toBeUndefined();
});

it('reports the expiring proof index100ms early without changing the30s retirement boundary',()=>{
 vi.useFakeTimers();const events:string[]=[],retire=vi.fn((index?:number)=>events.push(`retire:${index}`)),warn=vi.fn((index:number)=>events.push(`imminent:${index}`));
 const policy=createLocalDevRuntimeProofDeadlines(()=>{},retire,warn);policy.accept({kind:'proof-started',index:7});
 vi.advanceTimersByTime(29899);expect(events).toEqual([]);vi.advanceTimersByTime(1);expect(events).toEqual(['imminent:7']);expect(retire).not.toHaveBeenCalled();
 vi.advanceTimersByTime(99);expect(retire).not.toHaveBeenCalled();vi.advanceTimersByTime(1);expect(events).toEqual(['imminent:7','retire:7']);expect(vi.getTimerCount()).toBe(0);
});
it('a joined proof cancels its advance notice; even a throwing notice cannot postpone retirement',()=>{
 vi.useFakeTimers();const retire=vi.fn(),warn=vi.fn(()=>{throw Error('PRIVATE_DIAGNOSTIC_FAILURE');});const policy=createLocalDevRuntimeProofDeadlines(()=>{},retire,warn);
 policy.accept({kind:'proof-started',index:1});policy.accept({kind:'proof-finished',index:1});vi.advanceTimersByTime(30000);expect(warn).not.toHaveBeenCalled();expect(retire).not.toHaveBeenCalled();
 policy.accept({kind:'proof-started',index:2});vi.advanceTimersByTime(30000);expect(warn).toHaveBeenCalledOnce();expect(retire).toHaveBeenCalledWith(2);expect(vi.getTimerCount()).toBe(0);
});

it('labels a warm proof before ARM without replacing ARM/JOIN and detaches observation before serving',async()=>{
 const events:string[]=[];
 await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitness(),['/neutral'],()=>{},async()=>{
  setLocalDevRuntimeFootprintBudget(async message=>{events.push(message.kind);});
  setLocalDevRuntimeProofObservation(async(label,index)=>{events.push(`${label}:${index}`);});
  await withLocalDevRuntimeFootprintBudget(async()=>{events.push('work');},'resolver');
  expect(events).toEqual(['resolver:1','proof-started','work','proof-finished']);
  setLocalDevRuntimeProofObservation(undefined);events.length=0;
  await withLocalDevRuntimeFootprintBudget(async()=>{events.push('work');},'unit');
  expect(events).toEqual(['proof-started','work','proof-finished']);
 },'warm');
});
