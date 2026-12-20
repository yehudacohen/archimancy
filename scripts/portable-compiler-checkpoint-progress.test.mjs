// Execute the actual publication catch/callback slice with inert dependencies.
// No archive, SDK, native helper, checkpoint, unit publisher or app is executed.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('./portable-compiler-unit-publication.mjs',import.meta.url),'utf8');
const start=source.indexOf('// BUNDLE-ORIGIN-CLOSED-DATA-BEGIN');
const end=source.indexOf('// BUNDLE-ORIGIN-CLOSED-DATA-END',start);
assert.ok(start>=0&&end>start);
const body=source.slice(start,end);
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const names=['withCanonicalCompilerOwnedApi','guard','publishCompilerCheckpointBootstrap','prepareCompilerExecutionUnitCheckpoint','compilerCheckpointBootstrapBundleFailureObservation','compilerExecutionUnitCheckpointBundleFailureObservation','mixedOwner','bundleFailureObservations','checkpointFailureObservations','proofDeadlineMs'];
const execute=(code,deps)=>new AsyncFunction(...names,code+';return completed;')(...names.map(name=>deps[name]));
const row=(phase,elapsedMs)=>Object.freeze({phase,elapsedMs,modules:12,files:13,parsed:4,sourceClass:'vendor'});
function fixture({bootstrapError,checkpointError,wrap=false,code=body}={}){
 const calls=[],bundleFailureObservations=new WeakMap(),checkpointFailureObservations=new WeakMap();
 const deps={
  guard:async()=>{},
  mixedOwner:{channel:Object.freeze({})},
  withCanonicalCompilerOwnedApi:async(_guard,callback)=>{calls.push('api');try{return await callback();}catch(error){if(wrap)throw new AggregateError([error],'NEUTRAL_RETIREMENT');throw error;}},
  publishCompilerCheckpointBootstrap:async()=>{calls.push('bootstrap');if(bootstrapError)throw bootstrapError;return Object.freeze({neutral:true});},
  prepareCompilerExecutionUnitCheckpoint:async observe=>{calls.push('checkpoint');if(observe){observe(row('layout',1));observe(row('module-assets',29999));}if(checkpointError)throw checkpointError;return Object.freeze({neutral:true});},
  compilerCheckpointBootstrapBundleFailureObservation:()=>undefined,
  compilerExecutionUnitCheckpointBundleFailureObservation:()=>undefined,
  bundleFailureObservations,checkpointFailureObservations,proofDeadlineMs:undefined,
 };
 return {calls,bundleFailureObservations,checkpointFailureObservations,run:()=>execute(code,deps)};
}
test('retains the last actual closed observation on the SAME timeout object',async()=>{
 const original=Error('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=timeout');
 const f=fixture({checkpointError:original});
 await assert.rejects(f.run(),error=>error===original);
 assert.deepEqual(f.checkpointFailureObservations.get(original),row('module-assets',29999));
 assert.equal(Object.isFrozen(f.checkpointFailureObservations.get(original)),true);
 assert.deepEqual(f.calls,['api','bootstrap','checkpoint']);
 assert.deepEqual(Object.keys(original),[]);
});
test('retains the checkpoint observation on the actual retirement aggregate without replacing it',async()=>{
 const original=Error('NEUTRAL_CHECKPOINT_REFUSAL'),f=fixture({checkpointError:original,wrap:true});
 let caught;try{await f.run();}catch(error){caught=error;}
 assert.ok(caught instanceof AggregateError);assert.equal(caught.errors[0],original);
 assert.deepEqual(f.checkpointFailureObservations.get(caught),row('module-assets',29999));
 assert.equal(f.checkpointFailureObservations.get(original),undefined);
});
test('bootstrap failure issues no checkpoint observation or checkpoint call',async()=>{
 const original=Error('NEUTRAL_BOOTSTRAP_REFUSAL'),f=fixture({bootstrapError:original});
 await assert.rejects(f.run(),error=>error===original);
 assert.equal(f.checkpointFailureObservations.get(original),undefined);
 assert.deepEqual(f.calls,['api','bootstrap']);
});
test('success does not issue a failure record or change returned results',async()=>{
 const f=fixture(),result=await f.run();
 assert.deepEqual(result,{bootstrap:{neutral:true},checkpoint:{neutral:true}});
 assert.deepEqual(f.calls,['api','bootstrap','checkpoint']);
});
test('primitive rejection stays identical without a fabricated nominal record',async()=>{
 const f=fixture({checkpointError:'NEUTRAL_PRIMITIVE'});
 await assert.rejects(f.run(),error=>error==='NEUTRAL_PRIMITIVE');
 assert.deepEqual(f.calls,['api','bootstrap','checkpoint']);
});
test('unrelated error cannot retrieve an issued observation',async()=>{
 const original=Error('NEUTRAL_CHECKPOINT_REFUSAL'),f=fixture({checkpointError:original});
 await assert.rejects(f.run());
 assert.equal(f.checkpointFailureObservations.get(Error(original.message)),undefined);
});
test('callback-removal control loses the observation while preserving original refusal',async()=>{
 const needle='prepareCompilerExecutionUnitCheckpoint(row=>{lastCheckpointObservation=row;},{proofDeadlineMs})';
 assert.equal(body.split(needle).length,2);
 const original=Error('NEUTRAL_CHECKPOINT_REFUSAL'),f=fixture({checkpointError:original,code:body.replace(needle,'prepareCompilerExecutionUnitCheckpoint(undefined,{proofDeadlineMs})')});
 await assert.rejects(f.run(),error=>error===original);
 assert.equal(f.checkpointFailureObservations.get(original),undefined);
});
