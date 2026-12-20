import {readCompilerBootstrapFailurePhase,retainCompilerBootstrapFailurePhase} from '../bundling/compiler-bootstrap-failure-phase.js';
import { basename, dirname } from 'node:path';
import { type CompilerFailureCause, compilerFailureRootCause } from './compiler-failure-cause.js';
import { Worker } from 'node:worker_threads';
import { type CompilerExecutionUnitOwner, closeCompilerExecutionUnit, compilerExecutionUnitCurrentnessCause, openCompilerExecutionUnit, snapshotCompilerExecutionUnitReference } from '../bundling/compiler-execution-unit.js';
import { withCompilerModuleLoadWitness } from '../bundling/compiler-module-load-witness-scope.js';
import { type CompilerOwnedApiPort, closeCompilerOwnedApiPort, openCompilerOwnedApiPort } from '../bundling/compiler-owned-api-port.js';
import { createCompilerOwnedToolchainReader, usesInstalledCompilerOwnedToolchain } from '../bundling/compiler-owned-toolchain-artifact.js';
import { type LocalDevQueryProcessFailurePhase, localDevQueryProcessFailurePhases } from './local-dev-query-failure-phases.js';
import { readLocalDevQueryProcessBoot } from './local-dev-query-process-protocol.js';
import { reportLocalDevRuntimeFootprintDiagnostic, reportLocalDevRuntimeStartupImminent } from './local-dev-runtime-footprint-refusal.js';
import { readLocalDevCompilerUnitOpenCheck, type LocalDevCompilerUnitOpenCheck } from './local-dev-runtime-footprint-diagnostics.js';
import { localDevRuntimeFootprintRoots,localDevRuntimeFootprintRootFamilies } from './local-dev-runtime-footprint-roots.js';
import { localDevRuntimeStartupHandoffRemaining } from './local-dev-runtime-startup-handoff.js';
import { readLocalRuntimeCompilerProcessRequest } from './local-runtime-compiler-process.js';
import { type RuntimeDiscoveryRootReader, openRuntimeDiscoveryRootReader, closeRuntimeDiscoveryRootReader } from './local-runtime-discovery-root.js';
import {requiredColdUnitRefusalRecorder} from './local-dev-private-unit-refusal.js';

/** Fixed entries only. Install before supplier/module startup, retain the exact
 * registration through its owned lifetime, retire before cold reply/normal exit.
 * The independent boot fence precedes every heavy import. No arbitrary URL/env. */
export async function runLocalDevRuntimeFootprintEntry(mode:'cold'|'warm'){
  if(!process.connected||!process.send){process.exitCode=1;return;}
  const retire=()=>{if(process.pid<=1)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');process.kill(-process.pid,'SIGKILL');};
  process.once('disconnect',retire);
  let boot=new Worker(new URL('./local-dev-runtime-footprint-boot-watchdog.js',import.meta.url),{workerData:{processId:process.pid}});
  let compilerUnit:CompilerExecutionUnitOwner|undefined,input:unknown,compilerUnitOpenCheck:LocalDevCompilerUnitOpenCheck|undefined;
  let discoveryReader:RuntimeDiscoveryRootReader|undefined;
  let toolchainReader:ReturnType<typeof createCompilerOwnedToolchainReader>|undefined,toolchainPort:CompilerOwnedApiPort|undefined;
  let phase:LocalDevQueryProcessFailurePhase='footprint-roots';
  const send=(packet:unknown)=>new Promise<void>(resolve=>{
    try{process.send?.(packet,()=>resolve());}catch{resolve();}
  });
  const diagnostic=(kind:'refused'|'startup',cause?:CompilerFailureCause)=>reportLocalDevRuntimeFootprintDiagnostic(input,phase,kind,send,cause);
  const bootObservers=new WeakSet<Worker>();
  const observeBoot=(worker:Worker)=>{bootObservers.add(worker);worker.on('message',notice=>{
    if(!bootObservers.has(worker))return;
    // Courtesy only: never await it from the Worker or change its deadline.
    void reportLocalDevRuntimeStartupImminent(input,notice,send);
  });};
  observeBoot(boot);
  try{
    const message=new Promise<unknown>(resolve=>process.once('message',resolve));
    await new Promise<void>((resolve,reject)=>{boot.once('message',value=>value?.kind==='ready'?resolve():reject(new Error('REFUSED')));boot.once('error',reject);});
    input=await message;const initializationStarted=performance.now(),initializationWallStarted=Date.now();await diagnostic('startup');
    // The original30s Worker bounds receipt/decoding of the full packet. Both
    // fixed entries then overlap a successor charged to the REMAINING original
    // initialization/request budget before unit opening or heavy imports. This
    // changes the decoded cold startup phase, not the parent's absolute timeout;
    // no caller gains a new budget, entrypoint, authority or success receipt.
    const warm=mode==='warm'?readLocalDevQueryProcessBoot(input):undefined;
    const cold=mode==='cold'?readLocalRuntimeCompilerProcessRequest(input):undefined;
    {
      const budget=mode==='warm'?warm?.initializationBudgetMs:cold?.timeBudgetMs;
      if(budget===undefined)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');
      phase=mode==='warm'?'warm-bootstrap-handoff':'cold-bootstrap-handoff';await diagnostic('startup');
      const next=new Worker(new URL('./local-dev-runtime-footprint-boot-watchdog.js',import.meta.url),{workerData:{processId:process.pid,timeBudgetMs:localDevRuntimeStartupHandoffRemaining(budget,performance.now()-initializationStarted,Date.now()-initializationWallStarted)}});
      observeBoot(next);
      await new Promise<void>((resolve,reject)=>{next.once('message',value=>value?.kind==='ready'?resolve():reject(new Error('REFUSED')));next.once('error',reject);});
      bootObservers.delete(boot);await boot.terminate();boot=next;
    }
    const bound=mode==='cold'?cold?.input:warm?.input;
    const proofDeadlineMs=mode==='cold'?cold?.proofDeadlineMs:warm?.proofDeadlineMs;
    if(!bound||proofDeadlineMs===undefined)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');
    // The decoded cold result must carry its original unit reference before
    // any installed toolchain/unit is opened. An unavailable/legacy baseline
    // is not a failed manifest read: no manifest has been consulted yet.
    let original:ReturnType<typeof snapshotCompilerExecutionUnitReference>|undefined;
    if(mode==='warm'){
      phase='warm-verify-cold-baseline';await diagnostic('startup');
      const baseline=bound.runtimeFootprintBaseline;
      if(baseline?.state!=='complete'||!baseline.compilerUnit)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=cold-baseline');
      original=snapshotCompilerExecutionUnitReference(baseline.compilerUnit);
    }
    phase='footprint-roots';
    if(bound.discoveryRoot){
      if((process.argv[2]??'')!==dirname(bound.entrypoint))throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');
      discoveryReader=await openRuntimeDiscoveryRootReader(bound.discoveryRoot,bound.outDir);
    }
    const roots=await localDevRuntimeFootprintRoots(process.argv[2]??'',discoveryReader);
    phase='compiler-unit-open';await diagnostic('startup');
    const entrypoint=bound.entrypoint;
    if(await usesInstalledCompilerOwnedToolchain()){
      if(basename(dirname(bound.outDir))!=='runtime')throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');
      if(!/^[a-f0-9]{64}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(basename(bound.outDir)))throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');
      toolchainReader=createCompilerOwnedToolchainReader(dirname(dirname(bound.outDir)));
      toolchainPort=await openCompilerOwnedApiPort(await toolchainReader.initialize());
    }
    try{
      if(typeof entrypoint!=='string')throw new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=installation');
      // Local development warm or selective/prepared refresh may reuse a held layout stat identity.
      const allowWarmStatIdentity=mode==='warm'||cold?.input.artifactTargets!==undefined||cold?.prepareDiscovery===true;
      compilerUnit=await openCompilerExecutionUnit(entrypoint,original,{proofDeadlineMs,...(allowWarmStatIdentity?{localWarmStatIdentity:true as const}:{})});
    }catch(cause){
      compilerUnitOpenCheck=readLocalDevCompilerUnitOpenCheck(cause);
      if(mode==='warm'||cold?.input.requireRootQueryBaseline===true){
        // Name the exact currentness check (closed names only) when recorded.
        const currentnessCause=compilerUnitOpenCheck==='currentness'?compilerExecutionUnitCurrentnessCause(cause):undefined;
        phase=localDevQueryProcessFailurePhases.find(value=>value===(currentnessCause?`compiler-unit-currentness-${currentnessCause}`:`compiler-unit-${compilerUnitOpenCheck}`))??'compiler-unit-currentness';
        throw retainCompilerBootstrapFailurePhase(new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=compiler-unit',{cause}),cause);
      }
      // Optional cold may still complete without a unit, but that never grants warm
      // eligibility. Preserve ONLY its original closed code in the result.
    }
    phase='witness-install';await diagnostic('startup');
    const result=await withCompilerModuleLoadWitness(async view=>{
      // This module is also imported by the compiler graph. Its FIRST load must
      // occur under the observer: a preloaded ESM resolve has no matching load.
      // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
      const {withLocalDevRuntimeFootprintScope}=await import('./local-dev-runtime-footprint-scope.js');
      const run=()=>withLocalDevRuntimeFootprintScope(view,roots,retire,async()=>{
      if(mode==='cold'){
        // Load the fixed future warm implementation under the COLD observer;
        // only definitions, no producer/worker/application is started here.
        phase='cold-entry-import';await diagnostic('startup');
        // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
        await import('./local-dev-query-compiler-boot.js');
        // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
        await import('./local-dev-query-child-channel.js');
        // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
        await import('./local-dev-query-entry-refusal.js');
        // Pure definitions used by the warm main entry must have an actual
        // COLD load-format observation; byte membership alone is insufficient.
        // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
        await import('./local-runtime-parent-watchdog.js');
        // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
        const entry=await import('./local-runtime-compiler-entry.js');
        phase='cold-watchdog-handoff';await diagnostic('startup');
        Reflect.apply(process.emit,process,['message',input]);await entry.localRuntimeCompilerWatchdogReady;bootObservers.delete(boot);await boot.terminate();
        phase='cold-entry-running';await diagnostic('startup');
        await entry.localRuntimeCompilerEntryDone;return entry.takeLocalRuntimeCompilerEntryReplyDelivery();
      }
      phase='warm-entry-import';await diagnostic('startup');
      // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
      const entry=await import('./local-dev-query-process-entry.js');
      phase='warm-watchdog-handoff';await diagnostic('startup');
      Reflect.apply(process.emit,process,['message',input]);await entry.localDevQueryWatchdogReady;bootObservers.delete(boot);await boot.terminate();
      phase='warm-entry-running';
      await entry.localDevQueryEntryDone;return ()=>process.disconnect();
    },mode,compilerUnit,true,compilerUnitOpenCheck,cold?.input.requireRootQueryBaseline===true,proofDeadlineMs);
      if(!discoveryReader)return run();
      // FIRST load under the observer; exact reader came from full decoded IPC.
      // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
      const {withOriginalRuntimeDiscoveryReader}=await import('./local-runtime-discovery-scope.js');
      return withOriginalRuntimeDiscoveryReader(discoveryReader,run);
    },roots,compilerUnit,localDevRuntimeFootprintRootFamilies(roots),requiredColdUnitRefusalRecorder(mode,bound));
    phase='footprint-close';if(discoveryReader)closeRuntimeDiscoveryRootReader(discoveryReader);
    if(compilerUnit)await closeCompilerExecutionUnit(compilerUnit);
    if(toolchainPort)await closeCompilerOwnedApiPort(toolchainPort);await toolchainReader?.close();
    process.removeListener('disconnect',retire);result.value();
  }catch(cause){phase=readCompilerBootstrapFailurePhase(cause)??phase;if(discoveryReader)closeRuntimeDiscoveryRootReader(discoveryReader);await diagnostic('refused',compilerFailureRootCause(cause));retire();}
}
