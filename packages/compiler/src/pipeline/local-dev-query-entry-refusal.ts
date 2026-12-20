import type {CompilerFailureCause} from './compiler-failure-cause.js';
import type {LocalDevDiscoveryWitnessBound} from '../bundling/artifact-witness-bound.js';
import type {LocalDevRuntimeWatchdogNotice} from './local-dev-runtime-watchdog-notice.js';
import {localDevQueryStartupPacket} from './local-dev-query-failure-phases.js';
import { localDevQueryProcessRefusal,localDevQueryProcessWatchdog, type LocalDevQueryProcessBoot, type LocalDevQueryProcessFailurePhase } from './local-dev-query-process-protocol.js';

/** Best-effort diagnostic before the fixed entry's existing own-group retirement.
 * Async transport waiting has a main-loop timer; independent watchdogs stay armed.
 * Only a bounded, redacted cause is forwarded. Missing data is inconclusive. */
export async function reportLocalDevQueryEntryRefusal(boot: Pick<LocalDevQueryProcessBoot, 'nonce' | 'binding'>,
  phase: LocalDevQueryProcessFailurePhase, send: (value: unknown) => Promise<void>, bound?:LocalDevDiscoveryWitnessBound, cause?:CompilerFailureCause): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([send(localDevQueryProcessRefusal(boot, phase,bound,cause)), new Promise<void>(resolve => { timer = setTimeout(resolve, 100); })]);
  } catch { /* Retirement proceeds even when a closed diagnostic cannot be sent. */ }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

/** Same bounded courtesy channel; startup is never a Ready/continuation grant. */
export async function reportLocalDevQueryStartup(boot:Pick<LocalDevQueryProcessBoot,'nonce'|'binding'>,phase:LocalDevQueryProcessFailurePhase,send:(value:unknown)=>Promise<void>,bound?:LocalDevDiscoveryWitnessBound){
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{await Promise.race([send(localDevQueryStartupPacket(boot,phase,bound)),new Promise<void>(resolve=>{timer=setTimeout(resolve,100);})]);}
  catch{/* Independent retirement is not conditional on advisory delivery. */}
  finally{if(timer!==undefined)clearTimeout(timer);}
}

/** Best effort only. Imminent means <=100ms until an unchanged hard deadline;
 * it is not a refusal and the parent must not interpret it as an actual kill. */
export async function reportLocalDevQueryWatchdog(boot:Pick<LocalDevQueryProcessBoot,'nonce'|'binding'>,notice:LocalDevRuntimeWatchdogNotice,send:(value:unknown)=>Promise<void>){
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{await Promise.race([send(localDevQueryProcessWatchdog(boot,notice)),new Promise<void>(resolve=>{timer=setTimeout(resolve,100);})]);}
  catch{/* Kill remains independent of delivery or this main loop. */}
  finally{if(timer!==undefined)clearTimeout(timer);}
}
