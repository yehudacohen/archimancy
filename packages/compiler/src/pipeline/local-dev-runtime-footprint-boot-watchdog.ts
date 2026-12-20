import { types } from 'node:util';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { ownCompilerParentWatchdogExpired } from './local-runtime-parent-watchdog.js';
import { preflightBatchWatchdogPollMs } from './local-runtime-preflight-batch-limits.js';

/** Fixed own-process DATA only. Receipt/decoding retains the original30s fence;
 * each decoded fixed entry arms this same Worker for its remaining original
 * request/initialization budget. No parent PID, descriptor, URL or executable input. */
export function localDevRuntimeStartupWatchdogBudget(value:unknown){
  const invalid=():never=>{throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');};
  if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return invalid();
  const keys=Reflect.ownKeys(value);if(keys.length!==1&&keys.length!==2||keys.some(key=>key!=='processId'&&key!=='timeBudgetMs'))return invalid();
  const read=(key:string)=>{const row=Object.getOwnPropertyDescriptor(value,key);if(!row?.enumerable||!Object.hasOwn(row,'value'))return invalid();return row.value;};
  const pid:unknown=read('processId'),budget:unknown=keys.length===1?30000:read('timeBudgetMs');
  if(pid!==process.pid||process.pid<=1||typeof budget!=='number'||!Number.isSafeInteger(budget)||budget<1||budget>2147483647)return invalid();
  return budget;
}
/** Called only by this fixed Worker in production. Both clocks cover suspend;
 * a denied own-group signal is never absence and repeats on the same group. */
export function monitorLocalDevRuntimeStartup(value:unknown){
  const budget=localDevRuntimeStartupWatchdogBudget(value),monotonicStarted=performance.now(),wallStarted=Date.now();let warned=false,imminent=false;
  setInterval(()=>{
    const monotonicElapsed=performance.now()-monotonicStarted,wallElapsed=Date.now()-wallStarted;
    if(process.pid<=1)return;
    if(!ownCompilerParentWatchdogExpired(budget,monotonicElapsed,wallElapsed)){
      if(!imminent&&ownCompilerParentWatchdogExpired(Math.max(1,budget-100),monotonicElapsed,wallElapsed)){
        imminent=true;try{parentPort?.postMessage({kind:'termination-notice',stage:'imminent',reason:'wall',index:0});}catch{/* The original kill deadline remains independent. */}
      }
      return;
    }
    if(!warned){warned=true;try{parentPort?.postMessage({kind:'termination-notice',stage:'retiring',reason:'wall',index:0});}catch{/* Notice cannot prevent own-group retirement. */}}
    try{process.kill(-process.pid,'SIGKILL');}catch{/* Never infer absence; the same group is retried. */}
  },preflightBatchWatchdogPollMs);
}
if(!isMainThread){monitorLocalDevRuntimeStartup(workerData);parentPort?.postMessage({kind:'ready'});}
