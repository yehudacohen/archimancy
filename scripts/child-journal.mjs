// Unselected, private inherited-FD event channel. It is not an authentication
// decision, group-join proof, OS signal, claim release or application API.
import fs from 'node:fs';
import {types} from 'node:util';
const MAX_BYTES=4*1024*1024,MAX_LINE=512,RESERVE=5*(MAX_LINE+1);
const LOSSES=new Set(['guard','deadline','output','stdout','stderr','child-error','child','spawn','retirement','channel']);
const fail=check=>new Error(`MIXED_CHILD_JOURNAL_UNAVAILABLE check=${check}`);
const issued=new WeakSet();
export const isChildJournal=value=>!!value&&typeof value==='object'&&issued.has(value);
export function createChildJournal(fd){
 if(!Number.isSafeInteger(fd)||fd<3)throw fail('fd');const original=fs.fstatSync(fd);
 if(!original.isFIFO())throw fail('fd');
 let sequence=0,attempts=0,bytes=0,active=null,lost=false,sealed=false;const pids=new Set();
 const bad=check=>{lost=true;throw fail(check);};
 function emit(op,payload){
  if(lost||sealed)throw fail('closed');
  let current;try{current=fs.fstatSync(fd);}catch{bad('fd');}if(!current.isFIFO()||current.dev!==original.dev||current.ino!==original.ino||current.uid!==original.uid||current.mode!==original.mode)bad('fd');
  const data=Buffer.from(JSON.stringify({v:1,seq:sequence+1,op,...payload})+'\n');
  if(data.length>MAX_LINE+1||bytes+data.length>MAX_BYTES){lost=true;throw fail('capacity');}
  let offset=0;try{while(offset<data.length){const n=fs.writeSync(fd,data,offset,data.length-offset);if(!Number.isSafeInteger(n)||n<=0)throw fail('write');offset+=n;}}catch{lost=true;throw fail('write');}
  bytes+=data.length;sequence++;
 }
 const journal=Object.freeze({
  attempt(){
   if(lost||sealed||active!==null)bad('state');
   // Reserve attempt, created, stop, close and final seal before any spawn.
   if(bytes+RESERVE>MAX_BYTES){lost=true;throw fail('capacity');}
   const id=attempts+1;emit('attempt',{id});attempts=id;active={id,pid:null,stop:false,kind:'courier'};return id;
  },
  nativeAttempt(){
   if(lost||sealed||active!==null)bad('state');
   if(bytes+RESERVE>MAX_BYTES){lost=true;throw fail('capacity');}
   const id=attempts+1;emit('native-attempt',{id});attempts=id;active={id,pid:null,stop:false,kind:'native'};return id;
  },
  created(id,pid){
   if(!active||active.id!==id||active.pid!==null||!Number.isSafeInteger(pid)||pid<=1||pids.has(pid))bad('identity');
   emit('created',{id,pid});active.pid=pid;pids.add(pid);
  },
  stop(id,reason){if(!active||active.id!==id||active.stop||typeof reason!=='string'||!LOSSES.has(reason))bad('state');emit('stop',{id,reason});active.stop=true;},
  closed(id,record){
   if(!active||active.kind!=='courier'||active.id!==id||active.pid===null||!record||typeof record!=='object'||types.isProxy(record)||![Object.prototype,null].includes(Object.getPrototypeOf(record))||Reflect.ownKeys(record).length!==7)bad('state');
   const values=Object.create(null);for(const key of ['code','signal','stdoutEof','stderrEof','stdoutBytes','stderrBytes','loss']){const d=Object.getOwnPropertyDescriptor(record,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))bad('record');values[key]=d.value;}
   const {code,signal,stdoutEof,stderrEof,stdoutBytes,stderrBytes,loss}=values;
   if(!((Number.isSafeInteger(code)&&signal===null)||(code===null&&typeof signal==='string'&&/^SIG[A-Z0-9]{1,29}$/u.test(signal)))||
      typeof stdoutEof!=='boolean'||typeof stderrEof!=='boolean'||!Number.isSafeInteger(stdoutBytes)||stdoutBytes<0||stdoutBytes>64*1024*1024+1||
      !Number.isSafeInteger(stderrBytes)||stderrBytes<0||stderrBytes>1024*1024+65536||!(loss===null||(typeof loss==='string'&&LOSSES.has(loss))))bad('record');
   emit('close',{id,pid:active.pid,code,signal,stdoutEof,stderrEof,stdoutBytes,stderrBytes,loss});active=null;
  },
  nativeClosed(id,record){
   if(!active||active.kind!=='native'||active.id!==id||active.pid===null||!record||typeof record!=='object'||types.isProxy(record)||![Object.prototype,null].includes(Object.getPrototypeOf(record))||Reflect.ownKeys(record).length!==3)bad('state');
   const values=Object.create(null);for(const key of ['code','signal','retirementRequested']){const d=Object.getOwnPropertyDescriptor(record,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))bad('record');values[key]=d.value;}
   const {code,signal,retirementRequested}=values;
   if(!((Number.isSafeInteger(code)&&signal===null)||(code===null&&typeof signal==='string'&&/^SIG[A-Z0-9]{1,29}$/u.test(signal)))||typeof retirementRequested!=='boolean')bad('record');
   emit('native-close',{id,pid:active.pid,code,signal,retirementRequested});active=null;
  },
  nativeUnidentifiedClosed(id,record){
   if(!active||active.kind!=='native'||active.id!==id||active.pid!==null||!record||typeof record!=='object'||types.isProxy(record)||![Object.prototype,null].includes(Object.getPrototypeOf(record))||Reflect.ownKeys(record).length!==3)bad('state');
   const values=Object.create(null);
   for(const key of ['code','signal','errorObserved']){const d=Object.getOwnPropertyDescriptor(record,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))bad('record');values[key]=d.value;}
   const {code,signal,errorObserved}=values;
   if(!Number.isSafeInteger(code)||code===0||signal!==null||errorObserved!==true)bad('record');
   // Deliberately does not assert never-born, native PID, success or physical closure.
   emit('native-unidentified-close',{id,code,signal,errorObserved});active=null;
  },
  seal(){if(lost||sealed||active!==null)bad('state');emit('seal',{attempts});sealed=true;return Object.freeze({attempts,bytes,physicalCustodyQualified:false,claimReleaseAuthorized:false});},
 });issued.add(journal);return journal;
}
