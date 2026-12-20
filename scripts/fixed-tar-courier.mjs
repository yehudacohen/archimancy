// Private process courier for bounded portable archive extraction. The enclosing
// owner binds archive FD/source/tool/guard, supervises the process group with a
// hard watchdog, persists receipts, and verifies group retirement. No public token.
import childProcess from 'node:child_process';
import {types} from 'node:util';
import {isChildJournal} from './child-journal.mjs';

const failureObservations=new WeakMap();
const fail=(check,phase='operation')=>{
 const error=new Error(`MIXED_TAR_COURIER_UNAVAILABLE check=${check}`);
 failureObservations.set(error,Object.freeze({schema:'fixed-tar-courier-failure/v1',check,phase,diagnosticOnly:true,classificationAuthoritative:false}));return error;
};
/** Source-issued finite diagnostic DATA only; never child or retirement proof. */
export function fixedTarFailureObservation(cause){return cause!==null&&typeof cause==='object'?failureObservations.get(cause):undefined;}
function inputMember(value){
 if(typeof value!=='string'||!value.startsWith('package/')||Buffer.byteLength(value)>32768||/[\\\0\r\n*?\[\]]/u.test(value)||value.split('/').some(p=>!p||p==='.'||p==='..'||p==='node_modules'||/^\.env(?:\.|$)/iu.test(p)))throw fail('member');
 return value;
}
function decodeOwner(owner){
 if(!owner||typeof owner!=='object'||types.isProxy(owner)||![Object.prototype,null].includes(Object.getPrototypeOf(owner))||Reflect.ownKeys(owner).length!==4)throw fail('input');
 const result=Object.create(null);for(const key of ['journal','guard','requestRetirement','channel']){const d=Object.getOwnPropertyDescriptor(owner,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))throw fail('input');result[key]=d.value;}
 if(!Array.isArray(result.journal)||types.isProxy(result.journal)||Object.getPrototypeOf(result.journal)!==Array.prototype||
  typeof result.guard!=='function'||types.isProxy(result.guard)||typeof result.requestRetirement!=='function'||types.isProxy(result.requestRetirement)||!isChildJournal(result.channel))throw fail('input');
 return result;
}

/** Returns provisional bytes only. The child shares the owning wrapper's
 * group; this module neither signals a group nor asserts group retirement. */
export async function runFixedTar({archiveFd,mode,members,stdoutLimit,stderrLimit,owner,deadline}){
 if(!Number.isSafeInteger(archiveFd)||archiveFd<3||!['names','verbose','content','metadata','whole-verbose'].includes(mode)||!Array.isArray(members)||types.isProxy(members)||Object.getPrototypeOf(members)!==Array.prototype||(mode==='whole-verbose'?members.length!==0:members.length<1)||members.length>64||Reflect.ownKeys(members).length!==members.length+1||
  !Number.isSafeInteger(stdoutLimit)||stdoutLimit<1||stdoutLimit>64*1024*1024+1||!Number.isSafeInteger(stderrLimit)||stderrLimit<0||stderrLimit>1024*1024||
  !Number.isFinite(deadline))throw fail('input');
 owner=decodeOwner(owner);
 const selected=Array.from({length:members.length},(_,i)=>{const d=Object.getOwnPropertyDescriptor(members,String(i));if(!d||!Object.hasOwn(d,'value'))throw fail('member');return inputMember(d.value);});if(new Set(selected).size!==selected.length||(mode==='metadata'&&(selected.length!==1||selected[0]!=='package/package.json')))throw fail('member');
 let remaining=Math.min(5000,deadline-performance.now());if(!(remaining>0))throw fail('deadline','before-journal');
 const row={spawn:'not-attempted',pid:null,exitCode:null,exitSignal:null,exitObserved:false,closeObserved:false,stdoutEof:false,stderrEof:false,
  stdoutBytes:0,stderrBytes:0,firstLoss:null,retirementRequested:false,retirementError:null,groupJoined:false,terminalReceipt:false,physicalMemberAuthenticated:false,claimReleaseAuthorized:false};
 Array.prototype.push.call(owner.journal,row);let request,eventId,channelClosed=false;
 const lose=reason=>{if(row.firstLoss===null)row.firstLoss=reason;if(!row.retirementRequested&&row.spawn!=='not-attempted'){
  row.retirementRequested=true;try{owner.channel.stop(eventId,reason);}catch{row.retirementError='channel';}try{request=Promise.resolve(owner.requestRetirement(row)).catch(()=>{row.retirementError='unavailable';});}catch{row.retirementError='unavailable';}
 }};
 try{await owner.guard();}catch{lose('guard');throw fail('guard');}
 remaining=Math.min(5000,deadline-performance.now());if(!(remaining>0)){lose('deadline');throw fail('deadline','after-guard-before-attempt');}
 try{eventId=owner.channel.attempt();}catch{lose('channel');throw fail('channel');}
 const option=mode==='names'?'-tzf':mode==='verbose'||mode==='whole-verbose'?'-tvzf':'-xOzf';
 let child;
 try{
  row.spawn='unknown';
  child=childProcess.spawn('/usr/bin/tar',mode==='whole-verbose'?[option,'/dev/fd/3']:[option,'/dev/fd/3','--',...selected],{stdio:['ignore','pipe','pipe',archiveFd],env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',TZ:'UTC'},shell:false,detached:false});
  if(Number.isSafeInteger(child.pid)&&child.pid>1){row.pid=child.pid;row.spawn='created';try{owner.channel.created(eventId,child.pid);}catch{lose('channel');}}
 }catch{lose('spawn');throw fail('spawn');}
 let guardPending=Promise.resolve(),guardRunning=false;const chunks=[];
 const sample=()=>{if(guardRunning)return;guardRunning=true;guardPending=Promise.resolve().then(()=>owner.guard()).catch(()=>lose('guard')).finally(()=>{guardRunning=false;});};
 const timer=setTimeout(()=>lose('deadline'),remaining);const sampler=setInterval(sample,100);
 try{
  await new Promise(resolve=>{
   child.stdout.on('data',chunk=>{if(!Buffer.isBuffer(chunk)){lose('stdout');return;}row.stdoutBytes+=chunk.length;
    if(row.stdoutBytes>stdoutLimit||row.stdoutBytes+row.stderrBytes>stdoutLimit+stderrLimit){lose('output');return;}
    if(row.firstLoss===null)chunks.push(chunk);
   });
   child.stderr.on('data',chunk=>{if(!Buffer.isBuffer(chunk)){lose('stderr');return;}row.stderrBytes+=chunk.length;
    if(row.stderrBytes>stderrLimit||row.stdoutBytes+row.stderrBytes>stdoutLimit+stderrLimit)lose('output');
   });
   child.stdout.once('error',()=>lose('stdout'));child.stderr.once('error',()=>lose('stderr'));
   child.stdout.once('end',()=>{row.stdoutEof=true;});child.stderr.once('end',()=>{row.stderrEof=true;});
   child.once('error',()=>lose('child-error'));
   child.once('exit',(code,signal)=>{row.exitObserved=true;row.exitCode=code;row.exitSignal=signal;});
   child.once('close',()=>{row.closeObserved=true;resolve();});
  });
  clearInterval(sampler);clearTimeout(timer);await guardPending;try{await owner.guard();}catch{lose('guard');}if(request)await request;
  if(row.spawn!=='created'||!row.exitObserved||!row.closeObserved||!row.stdoutEof||!row.stderrEof||row.exitCode!==0||row.exitSignal!==null||row.firstLoss!==null){lose('child');if(request)await request;}
  if(row.spawn==='created'&&row.exitObserved){try{owner.channel.closed(eventId,{code:row.exitCode,signal:row.exitSignal,stdoutEof:row.stdoutEof,stderrEof:row.stderrEof,stdoutBytes:row.stdoutBytes,stderrBytes:row.stderrBytes,loss:row.firstLoss});channelClosed=true;}catch{lose('channel');}}
  if(row.spawn!=='created'||!row.exitObserved||!row.closeObserved||!row.stdoutEof||!row.stderrEof||row.exitCode!==0||row.exitSignal!==null||row.firstLoss!==null)throw fail('child','collection');
  const bytes=Buffer.concat(chunks,row.stdoutBytes);
  return Object.freeze({bytes,row,provisional:true,physicalMemberAuthenticated:false,groupJoined:false,claimReleaseAuthorized:false});
 }catch(error){if(!channelClosed)lose('child');throw error;}finally{clearInterval(sampler);clearTimeout(timer);}
}
