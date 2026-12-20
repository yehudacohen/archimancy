import { defaultCompilerProofDeadlineMs } from '../bundling/compiler-proof-deadline.js';

/** Independent-worker proof timer policy. No PID, duration or signal is
 * accepted from IPC. The owning watchdog supplies its existing own-group stop. */
export function createLocalDevRuntimeProofDeadlines(send:(message:Readonly<{kind:'proof-armed'|'proof-joined';index:number}>)=>void,retire:(index?:number)=>void,warn?:(index:number)=>void, deadlineMs = defaultCompilerProofDeadlineMs){
  const active=new Map<number,{deadline:ReturnType<typeof setTimeout>;notice?:ReturnType<typeof setTimeout>}>();let last=0,failed=false;
  const clear=(timer:{deadline:ReturnType<typeof setTimeout>;notice?:ReturnType<typeof setTimeout>})=>{clearTimeout(timer.deadline);if(timer.notice!==undefined)clearTimeout(timer.notice);};
  const stop=(index=0)=>{if(failed)return;failed=true;for(const timer of active.values())clear(timer);active.clear();retire(index);};
  return Object.freeze({accept(message:Readonly<{kind:'proof-started'|'proof-finished';index:number}>){
    if(failed)return;
    if(!Number.isSafeInteger(message.index)||message.index<1||message.index>8192){stop();return;}
    if(message.kind==='proof-started'){
      if(message.index<=last||active.size>=32){stop();return;}
      last=message.index;const index=message.index,deadline=setTimeout(()=>stop(index),deadlineMs);
      const notice=warn&&deadlineMs>100?setTimeout(()=>{try{warn(index);}catch{/* The hard deadline remains armed. */}},deadlineMs-100):undefined;active.set(index,{deadline,...(notice===undefined?{}:{notice})});send({kind:'proof-armed',index:message.index});return;
    }
    const timer=active.get(message.index);if(!timer){stop();return;}
    clear(timer);active.delete(message.index);send({kind:'proof-joined',index:message.index});
  }});
}
