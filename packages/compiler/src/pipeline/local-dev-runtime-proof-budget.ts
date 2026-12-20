import type { Worker } from 'node:worker_threads';
/** Capture only the exact already-armed own-process watchdog. Read work starts
 * after its ARM ack and does not finish until its JOIN ack. No signal API here. */
export function localDevRuntimeProofBudget(worker:Worker){
  const pending=new Map<number,{kind:string;resolve:()=>void;reject:(cause:Error)=>void}>();let failed=false;
  const refuse=()=>new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
  const send=worker.postMessage.bind(worker);
  const stop=()=>{failed=true;for(const row of pending.values())row.reject(refuse());pending.clear();};
  worker.once('error',stop);worker.once('exit',stop);
  worker.on('message',value=>{if(!value||typeof value!=='object'||(value.kind!=='proof-armed'&&value.kind!=='proof-joined'))return;
    const row=pending.get(value.index);if(!row||row.kind!==value.kind){stop();return;}pending.delete(value.index);row.resolve();});
  return (value:Readonly<{kind:'proof-started'|'proof-finished';index:number}>)=>new Promise<void>((resolve,reject)=>{
    if(failed||pending.has(value.index)){reject(refuse());return;}
    pending.set(value.index,{kind:value.kind==='proof-started'?'proof-armed':'proof-joined',resolve,reject});
    try{send(value);}catch{stop();}
  });
}
