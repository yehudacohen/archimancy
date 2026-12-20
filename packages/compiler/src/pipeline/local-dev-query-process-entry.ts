import type {LocalDevDiscoveryWitnessBound} from '../bundling/artifact-witness-bound.js';
import { compilerFailureRootCause } from './compiler-failure-cause.js';
import {ownCompilerParentWatchdogExpired} from './local-runtime-parent-watchdog.js';
import {readLocalDevRuntimeWatchdogNotice} from './local-dev-runtime-watchdog-notice.js';
let watchdogReady=()=>{};export const localDevQueryWatchdogReady=new Promise<void>(resolve=>{watchdogReady=resolve;});
import { setLocalDevRuntimeFootprintBudget,setLocalDevRuntimeProofObservation,localDevRuntimeWarmFailurePhase } from './local-dev-runtime-footprint-scope.js';
import { localDevRuntimeProofBudget } from './local-dev-runtime-proof-budget.js';
let entryComplete=()=>{};export const localDevQueryEntryDone=new Promise<void>(resolve=>{entryComplete=resolve;});
import { reportLocalDevQueryEntryRefusal,reportLocalDevQueryStartup,reportLocalDevQueryWatchdog } from './local-dev-query-entry-refusal.js';
import {localDevQueryProcessFailurePhases} from './local-dev-query-failure-phases.js';
import type { LocalDevQueryProcessFailurePhase } from './local-dev-query-process-protocol.js';
import { Worker } from 'node:worker_threads';
import type { LocalDevQueryCompilerProducer } from './local-dev-query-compiler-boot.js';
import { createLocalDevQueryChildChannel } from './local-dev-query-child-channel.js';
import { localDevQueryProcessControl, localDevQueryProcessSession, readLocalDevQueryProcessBoot } from './local-dev-query-process-protocol.js';

// Fixed warm compiler entry. No arbitrary loader/executable/URL/env
// or foreign PID reaches this process. Parent still must confirm child close
// AND own-group absence; ready/validated/closed IPC is never cold completion.
function retireOwnGroup(): void {
  if (process.pid <= 1) return;
  try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exitCode = 1; }
}
function send(value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.connected || !process.send) { reject(new Error('LOCAL_DEV_QUERY_PROCESS_DISCONNECTED')); return; }
    try { process.send(value, cause => { if (cause) reject(new Error('LOCAL_DEV_QUERY_PROCESS_DISCONNECTED')); else resolve(); }); }
    catch { reject(new Error('LOCAL_DEV_QUERY_PROCESS_DISCONNECTED')); }
  });
}
if (!process.connected || !process.send) process.exitCode = 1;
else {
  process.once('disconnect', retireOwnGroup);
  // Independent child main-loop transport bound before any authored discovery.
  // Heavy compiler imports are delayed until the independent monitors are ready.
  const bootTimer = setTimeout(retireOwnGroup, 30_000);
  let booted = false, receive: (value: unknown) => void = retireOwnGroup;
  // Module-level retained slot survives a failed/uncertain baseline join until
  // own-process retirement. Nothing clears/deletes its staging directory.
  const held: { owner?: LocalDevQueryCompilerProducer } = {};
  const run = async (value: unknown) => {
    const boot = readLocalDevQueryProcessBoot(value);
    if (!boot) { retireOwnGroup(); return; }
    const initializationStarted=performance.now(),initializationWallStarted=Date.now();
    const assertInitializationCurrent=()=>{if(ownCompilerParentWatchdogExpired(boot.initializationBudgetMs,performance.now()-initializationStarted,Date.now()-initializationWallStarted))throw new Error('LOCAL_DEV_QUERY_INITIALIZATION_TIMEOUT');};
    let witnessBound:LocalDevDiscoveryWitnessBound|undefined;
    const workers: Worker[] = [], intentionallyRetired=new WeakSet<Worker>(); let retiring = false, phase: LocalDevQueryProcessFailurePhase = 'watchdog-start';
    const watchdog = (file: 'local-runtime-compiler-watchdog.js' | 'local-dev-query-parent-watchdog.js' | 'local-dev-runtime-footprint-boot-watchdog.js', data: unknown) => {
      // Finite literal members let the installed checkpoint close every
      // actual watchdog asset; a computed URL must remain ineligible.
      const url = () => {
        switch (file) {
          case 'local-runtime-compiler-watchdog.js': return new URL('./local-runtime-compiler-watchdog.js', import.meta.url);
          case 'local-dev-query-parent-watchdog.js': return new URL('./local-dev-query-parent-watchdog.js', import.meta.url);
          case 'local-dev-runtime-footprint-boot-watchdog.js': return new URL('./local-dev-runtime-footprint-boot-watchdog.js', import.meta.url);
          default: throw new Error('LOCAL_DEV_QUERY_WATCHDOG_FAILED');
        }
      };
      const worker = new Worker(url(), { workerData: data }); workers.push(worker);
      return new Promise<void>((resolve, reject) => {
        worker.on('message', value => {
          const notice=readLocalDevRuntimeWatchdogNotice(value);if(notice){void reportLocalDevQueryWatchdog(boot,notice,send);return;}
          if (value && typeof value === 'object' && Reflect.get(value, 'kind') === 'ready' && Object.keys(value).length === 1) resolve();
          // Memory samples are internal diagnostics; only that fixed Worker
          // determines whether the measured budget permits continued work.
        });
        worker.once('error', () => { reject(new Error('LOCAL_DEV_QUERY_WATCHDOG_FAILED')); retireOwnGroup(); });
        worker.once('exit', () => { if (!retiring&&!intentionallyRetired.has(worker)) { reject(new Error('LOCAL_DEV_QUERY_WATCHDOG_FAILED')); retireOwnGroup(); } });
      });
    };
    try {
      // All three monitors start before discovery. fd4 must be the canonical parent's
      // extra no-data pipe; the forthcoming parent launcher must supply it.
      await Promise.all([
        watchdog('local-runtime-compiler-watchdog.js', { processId: process.pid, timeBudgetMs: boot.timeBudgetMs,
          maximumGroupRssBytes: boot.maximumGroupRssBytes, proofDeadlineMs: boot.proofDeadlineMs,
          root: boot.input.outDir, nonce: boot.nonce, binding: boot.binding }),
        watchdog('local-dev-query-parent-watchdog.js', { processId: process.pid, timeBudgetMs: boot.timeBudgetMs }),
        watchdog('local-dev-runtime-footprint-boot-watchdog.js', { processId: process.pid, timeBudgetMs: boot.initializationBudgetMs }),
      ]);
      clearTimeout(bootTimer); // Independent session and initialization monitors are armed.
      const memoryWatchdog=workers[0];if(!memoryWatchdog)throw new Error('LOCAL_DEV_QUERY_WATCHDOG_FAILED');
      setLocalDevRuntimeFootprintBudget(localDevRuntimeProofBudget(memoryWatchdog));watchdogReady();
      phase='warm-entry-running';await reportLocalDevQueryStartup(boot,phase,send);
      setLocalDevRuntimeProofObservation(async label=>{if(label==='other')return;const selected=localDevQueryProcessFailurePhases.find(value=>value===`warm-proof-${label}`);if(selected){phase=selected;await reportLocalDevQueryStartup(boot,phase,send);}});
      phase = 'source-boot';await reportLocalDevQueryStartup(boot,phase,send);
      // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
      const { withLocalDevQueryCompilerProducer } = await import('./local-dev-query-compiler-boot.js');
      let channel: ReturnType<typeof createLocalDevQueryChildChannel> | undefined;
      await withLocalDevQueryCompilerProducer(boot.input, { ...boot.selection, session: localDevQueryProcessSession(boot),
        retain: owner => { held.owner = owner; },
        onPhase: (value,bound) => { phase = value; witnessBound ??= bound;void reportLocalDevQueryStartup(boot,value,send,bound); },
        onStaged: frame => {
          if (!channel) return Promise.reject(new Error('LOCAL_DEV_QUERY_PROCESS_NOT_READY'));
          return channel.staged(frame);
        } }, async owner => {
        channel = createLocalDevQueryChildChannel({ boot, owner, send, retire: retireOwnGroup });
        let prewarmTimer: ReturnType<typeof setTimeout> | undefined;
        const cancelPrewarm = () => { if (prewarmTimer !== undefined) { clearTimeout(prewarmTimer); prewarmTimer = undefined; } };
        receive = value => { cancelPrewarm(); channel?.receive(value); }; // Install request handling before Ready send.
        setLocalDevRuntimeProofObservation(undefined);
        const startupWatchdog=workers[2];if(!startupWatchdog)throw new Error('LOCAL_DEV_QUERY_WATCHDOG_FAILED');
        assertInitializationCurrent();intentionallyRetired.add(startupWatchdog);await startupWatchdog.terminate();assertInitializationCurrent();
        phase = 'ready-send'; await send(localDevQueryProcessControl(boot, 'ready'));
        if (boot.selection.rootModules && owner.prewarm) {
          const prewarm = owner.prewarm;
          prewarmTimer = setTimeout(() => { prewarmTimer = undefined; void prewarm().catch(() => {}); }, 200);
        }
        phase = 'request-loop';
        try { await channel.done; } finally { cancelPrewarm(); }
        phase = 'producer-close';
        receive = retireOwnGroup;
      });
      phase = 'watchdog-close'; retiring = true;
      const joined = await Promise.allSettled(workers.map(worker => worker.terminate()));
      if (joined.some(result => result.status === 'rejected')) { retireOwnGroup(); return; }
      // Both producer joins completed. Parent still fences any surviving helper
      // group and is the only party that can attest its confirmed absence.
      process.removeListener('disconnect', retireOwnGroup); entryComplete();
    } catch (cause) { const comparisonPhase=localDevRuntimeWarmFailurePhase();if(comparisonPhase)phase=comparisonPhase;setLocalDevRuntimeProofObservation(undefined);await reportLocalDevQueryEntryRefusal(boot, phase, send,phase==='source-closure-witness-witness-bound'?witnessBound:undefined,compilerFailureRootCause(cause)); retireOwnGroup(); }
  };
  process.on('message', value => {
    if (!booted) { booted = true; void run(value).catch(retireOwnGroup); }
    else receive(value); // Any early, repeated boot or late message refuses.
  });
}
