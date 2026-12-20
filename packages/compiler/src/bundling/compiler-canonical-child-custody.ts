import {ChildProcess} from 'node:child_process';
import {channel} from 'node:diagnostics_channel';
/** The Node22 child_process diagnostic is published in the constructor, BEFORE
 * spawn. Retain the real object/listeners then observe its actual spawn/close;
 * constructor notification is neither a PID nor a completed spawn. */
export interface CanonicalNativeChildJournal {
 nativeAttempt():number;
 created(id:number,pid:number):void;
 nativeClosed(id:number,record:{code:number|null;signal:NodeJS.Signals|null;retirementRequested:boolean}):void;
 /** Actual error+close without an observed PID: failed DATA, never a birth/OS absence proof. */
 nativeUnidentifiedClosed(id:number,record:{code:number;signal:null;errorObserved:true}):void;
}
export function observeCanonicalCompilerChildren(executable:string,version:string,journal?:CanonicalNativeChildJournal){
 const source=channel('child_process'),rows:{child:ChildProcess;spawned:boolean;closed:boolean;errorObserved:boolean;dispatchEntered:boolean;dispatchRefused:boolean;pid?:number;code?:number|null;signal?:NodeJS.Signals|null;joined:Promise<void>}[]=[];
 let lost=false,registrationLost=false,retired=false,retirementRequested=false;
 const fail=()=>new Error('COMPILER_CANONICAL_TOOLCHAIN_UNAVAILABLE check=child-custody');
 if(process.version!=='v22.22.1')throw fail();
 const observe=(message:unknown)=>{
  if(retired){lost=true;registrationLost=true;return;}
  const child=message&&typeof message==='object'?Object.getOwnPropertyDescriptor(message,'process')?.value:undefined;
  if(!(child instanceof ChildProcess)){lost=true;registrationLost=true;return;}
  let join:()=>void=()=>{};const joined=new Promise<void>(resolve=>{join=resolve;}),row:{child:ChildProcess;spawned:boolean;closed:boolean;errorObserved:boolean;dispatchEntered:boolean;dispatchRefused:boolean;pid?:number;code?:number|null;signal?:NodeJS.Signals|null;joined:Promise<void>}={child,spawned:false,closed:false,errorObserved:false,dispatchEntered:false,dispatchRefused:false,joined};
  // Register BEFORE any validation or fallible observation. Never lose a real
  // constructed child's custody just because its spawn shape later refuses.
  rows.push(row);if(rows.length>1)lost=true;
  let eventId:number|undefined;
  child.once('spawn',()=>{
   row.spawned=true;if(child.pid!==undefined)row.pid=child.pid;try{child.ref();}catch{lost=true;}
   if(journal&&eventId!==undefined&&Number.isSafeInteger(child.pid)&&child.pid&&child.pid>1){try{journal.created(eventId,child.pid);}catch{lost=true;}}
   if(!Number.isSafeInteger(child.pid)||!child.pid||child.spawnfile!==executable||child.spawnargs.length!==3||child.spawnargs[0]!==executable||child.spawnargs[1]!==`--service=${version}`||child.spawnargs[2]!=='--ping')lost=true;
  });
  child.once('error',()=>{row.errorObserved=true;lost=true;});
  child.once('close',(code:number|null,signal:NodeJS.Signals|null)=>{
   row.code=code;row.signal=signal;row.closed=true;
   if(!row.spawned||!((code===0&&signal===null)||(retirementRequested&&code===null&&signal==='SIGTERM')))lost=true;
   try{
    if(journal&&eventId!==undefined){
     if(row.pid!==undefined)journal.nativeClosed(eventId,{code,signal,retirementRequested});
     else if(!row.spawned&&child.pid===undefined&&row.errorObserved&&typeof code==='number'&&Number.isSafeInteger(code)&&code!==0&&signal===null)
      journal.nativeUnidentifiedClosed(eventId,{code,signal:null,errorObserved:true});
     // Any other no-PID shape remains an incomplete journal. No invented PID or close.
    }
   }catch{lost=true;}finally{join();}
  });
  // The constructor diagnostic cannot refuse spawn by throwing: Node reports
  // subscriber errors separately. Gate this exact real child's native dispatch
  // instead. Its object/close listeners above are retained before journal IO.
  const original=Object.getOwnPropertyDescriptor(ChildProcess.prototype,'spawn')?.value;
  try{
   if(typeof original!=='function'||Object.hasOwn(child,'spawn'))throw fail();
   Object.defineProperty(child,'spawn',{configurable:false,writable:false,value:function(this:ChildProcess,...args:unknown[]){
    if(this!==child||retired||registrationLost||row.dispatchEntered||row.dispatchRefused)throw fail();
    const options=args.length===1?args[0]:undefined;
    const detached=options&&typeof options==='object'?Object.getOwnPropertyDescriptor(options,'detached'):undefined;
    // Node22's normalized spawn options must explicitly preserve the creator's
    // group. Unknown options never gain a contained-child claim.
    if(!detached||!Object.hasOwn(detached,'value')||detached.value!==false){
     lost=true;row.dispatchRefused=true;join();throw fail();
    }
    try{if(journal){eventId=journal.nativeAttempt();if(!Number.isSafeInteger(eventId)||eventId<=0)throw fail();}}
    catch{lost=true;row.dispatchRefused=true;join();throw fail();}
    // Attempt persistence precedes the OS call. A later birth-write failure
    // cannot erase this child object or its already installed close join.
    row.dispatchEntered=true;return Reflect.apply(original,child,args);
   }});
  }catch{lost=true;registrationLost=true;}
 };
 source.subscribe(observe);
 return Object.freeze({
  beginRetirement(){retirementRequested=true;},
  async join(maximumMs:number){
   if(!Number.isSafeInteger(maximumMs)||maximumMs<1||maximumMs>30000)throw fail();
   let timer:ReturnType<typeof setTimeout>|undefined;
   try{await Promise.race([Promise.all(rows.map(row=>row.joined)),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(fail()),maximumMs);})]);}finally{if(timer)clearTimeout(timer);}
   if(registrationLost||rows.some(row=>!row.closed&&!row.dispatchRefused))throw fail();
  },
  assertSucceeded(){if(lost||registrationLost||rows.length!==1||!rows[0]?.dispatchEntered||!rows[0].spawned||!rows[0].closed)throw fail();},
  observation(){return Object.freeze({lost,registrationLost,children:Object.freeze(rows.map(row=>Object.freeze({pid:row.pid??null,spawned:row.spawned,closeJoined:row.closed,dispatchEntered:row.dispatchEntered,dispatchRefused:row.dispatchRefused,code:row.code??null,signal:row.signal??null})))});},
  retire(){if(registrationLost||rows.some(row=>!row.closed&&!row.dispatchRefused))throw fail();source.unsubscribe(observe);retired=true;},
 });
}
