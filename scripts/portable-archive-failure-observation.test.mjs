import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import childProcess from 'node:child_process';
import {createChildJournal} from './child-journal.mjs';
import {runFixedTar,fixedTarFailureObservation} from './fixed-tar-courier.mjs';
import {projectPortableArchiveFailure} from './portable-archive-failure-observation.mjs';
// In-memory component ports only: no real FD/channel, child, archive or SDK.
function inertPorts(){
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'performance');let clock=0,spawns=0;
 Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>clock}});
 const stat=fs.fstatSync,write=fs.writeSync,virtualFd=99991;
 const stats=Object.freeze({isFIFO:()=>true,dev:1,ino:1,uid:501,mode:4480});
 const statMock=mock.method(fs,'fstatSync',fd=>fd===virtualFd?stats:stat(fd));
 const writeMock=mock.method(fs,'writeSync',(fd,buffer,offset,length)=>fd===virtualFd?length:write(fd,buffer,offset,length));
 const spawnMock=mock.method(childProcess,'spawn',()=>{spawns++;throw Error('INERT_SPAWN_FORBIDDEN');});
 const channel=createChildJournal(virtualFd),journal=[];
 return {channel,journal,setClock:value=>{clock=value;},spawns:()=>spawns,close(){spawnMock.mock.restore();writeMock.mock.restore();statMock.mock.restore();Object.defineProperty(globalThis,'performance',descriptor);}};
}
async function refusedTar(ports,guard,deadline){
 let cause;
 try{await runFixedTar({archiveFd:99992,mode:'metadata',members:['package/package.json'],stdoutLimit:1024,stderrLimit:1024,owner:{channel:ports.channel,journal:ports.journal,guard,requestRetirement:async()=>{}},deadline});}catch(value){cause=value;}
 assert.ok(cause);return cause;
}
test('expired deadline is nominal before row or attempt, with no real FD or child',async()=>{
 const p=inertPorts();let guards=0;
 try{
  const e=await refusedTar(p,async()=>{guards++;throw Error('INERT_GUARD');},-1);
  assert.match(e.message,/check=deadline$/u);
  assert.deepEqual(fixedTarFailureObservation(e),{schema:'fixed-tar-courier-failure/v1',check:'deadline',phase:'before-journal',diagnosticOnly:true,classificationAuthoritative:false});
  assert.equal(p.journal.length,0);assert.equal(guards,0);assert.equal(p.spawns(),0);
 }finally{p.close();}
});
test('post-guard deadline keeps row but precedes attempt and spawn',async()=>{
 const p=inertPorts();
 try{
  const e=await refusedTar(p,async()=>{p.setClock(100);},50);
  assert.deepEqual(fixedTarFailureObservation(e),{schema:'fixed-tar-courier-failure/v1',check:'deadline',phase:'after-guard-before-attempt',diagnosticOnly:true,classificationAuthoritative:false});
  assert.equal(p.journal.length,1);assert.equal(p.journal[0].spawn,'not-attempted');assert.equal(p.journal[0].firstLoss,'deadline');assert.equal(p.spawns(),0);
 }finally{p.close();}
});
test('matching error text and proxies cannot manufacture nominal tar DATA',()=>{
 let traps=0;
 assert.equal(fixedTarFailureObservation(new Error('MIXED_TAR_COURIER_UNAVAILABLE check=deadline')),undefined);
 assert.equal(fixedTarFailureObservation(new Proxy({}, {get(){traps++;},getOwnPropertyDescriptor(){traps++;}})),undefined);
 for(const v of [null,undefined,0,'deadline',true])assert.equal(fixedTarFailureObservation(v),undefined);
 assert.equal(traps,0);
});
test('projection keeps finite nominal tar DATA separate from sampled expiry',async()=>{
 const p=inertPorts();
 try{
  const e=await refusedTar(p,async()=>{throw Error('INERT_GUARD');},-1),tar=fixedTarFailureObservation(e);
  const row=projectPortableArchiveFailure({phase:'command-names',deadlineExpired:true,portableCheck:null,tarFailure:tar});
  assert.equal(row.origin,'tar');assert.equal(row.tarFailure.phase,'before-journal');assert.equal(row.deadlineExpired,true);assert.equal(row.classificationAuthoritative,false);
  assert.ok(Object.isFrozen(row));assert.ok(Object.isFrozen(row.tarFailure));
 }finally{p.close();}
});
test('portable timeout and expiry alone remain different DATA',()=>{
 const row=projectPortableArchiveFailure({phase:'before-metadata',deadlineExpired:true,portableCheck:'timeout',tarFailure:null});
 assert.equal(row.origin,'portable');assert.equal(row.portableCheck,'timeout');
 const unknown=projectPortableArchiveFailure({phase:'listings',deadlineExpired:true,portableCheck:null,tarFailure:null});
 assert.equal(unknown.origin,'unavailable');assert.equal(unknown.deadlineExpired,true);assert.equal(unknown.portableCheck,null);assert.equal(unknown.tarFailure,null);
});
test('invalid, contradictory, accessor and proxy projections refuse without getters',()=>{
 const base={phase:'command-names',deadlineExpired:false,portableCheck:null,tarFailure:null};let traps=0;
 const bad=[null,{}, {...base,phase:'/private/value'}, {...base,deadlineExpired:1}, {...base,portableCheck:'unbounded'}, {...base,tarFailure:{}},
 {...base,portableCheck:'timeout',tarFailure:{schema:'fixed-tar-courier-failure/v1',check:'deadline',phase:'before-journal',diagnosticOnly:true,classificationAuthoritative:false}},
 Object.defineProperty({...base},'phase',{enumerable:true,get(){traps++;return 'command-names';}}),
 new Proxy(base,{ownKeys(){traps++;return[];},getOwnPropertyDescriptor(){traps++;}})];
 for(const v of bad)assert.equal(projectPortableArchiveFailure(v).phase,'unavailable');
 assert.equal(traps,0);
});
