let watchdogReady=()=>{};export const localRuntimeCompilerWatchdogReady=new Promise<void>(resolve=>{watchdogReady=resolve;});
import { localDevRuntimeFootprintScope,setLocalDevRuntimeFootprintBudget,setLocalDevRuntimeRootRefusalObservation,reportLocalDevRuntimeRootRefusal } from './local-dev-runtime-footprint-scope.js';
import { compilerExecutionUnitSealDigest } from '../bundling/compiler-execution-unit.js';
import { finalizeColdLocalDevRuntimeFootprint } from './local-dev-runtime-footprint.js';
import { localDevRuntimeProofBudget } from './local-dev-runtime-proof-budget.js';
import { localDevRuntimeWatchdogPacket, readLocalDevRuntimeWatchdogNotice } from './local-dev-runtime-watchdog-notice.js';
let entryComplete=()=>{}; export const localRuntimeCompilerEntryDone=new Promise<void>(resolve=>{entryComplete=resolve;});
let pendingReply:(()=>void)|undefined;
export function takeLocalRuntimeCompilerEntryReplyDelivery(){
  if(!pendingReply)throw new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
  const send=pendingReply;pendingReply=undefined;return send;
}
export function deliverLocalRuntimeCompilerEntryReply(){takeLocalRuntimeCompilerEntryReplyDelivery()();}
import { createLocalRuntimeCompilerReplyDelivery, localRuntimeCompilerFailureReply } from './local-runtime-compiler-failure-reply.js';
import { Worker } from 'node:worker_threads';
import { createCompilationObservation, observeCompilationPhase } from './compilation-observation.js';
import { withBundlingObservation } from '../bundling/observed-esbuild.js';
import { emitLocalRuntimeInCompilerProcess } from './local-runtime-compiler-emission.js';
import { applicationDiscoveryWorkerReply } from './application-discovery-reply.js';
import { flushDeferredTemporaryDirectoryCleanups } from './entrypoint-discovery-cleanup.js';
import { withOwnedCompilerDiscoverySnapshot } from './entrypoint-discovery.js';
import { discoverApplicationGraphWithExports } from './index.js';
import { failLocalRuntimeSourceReproof } from './local-runtime-source-reproof.js';
import { digestLocalRuntimeValue } from './local-runtime-value-digest.js';
import { LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,
  localRuntimeCompilerDiscoveryFrameFits, readLocalRuntimeCompilerDiscoveryContinuation, readLocalRuntimeCompilerProcessRequest,
  type LocalRuntimeCompilerObservation, type LocalRuntimeCompilerProcessReply, type LocalRuntimeCompilerProcessRequest } from './local-runtime-compiler-process.js';

function emitWithPreparedDiscovery(request: LocalRuntimeCompilerProcessRequest) {
  const { entrypoint, compositionName, profile, configurationEnvironment, declaredWebArtifactRoot } = request.input;
  return withOwnedCompilerDiscoverySnapshot(entrypoint, undefined, async () => {
    const found = await observeCompilationPhase('discovery', () => discoverApplicationGraphWithExports(entrypoint, compositionName,
      { profile, configuration: configurationEnvironment, ...(declaredWebArtifactRoot ? { declaredWebArtifactRoot } : {}) }));
    if (!found.ok) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED', undefined, found);
    const plan = found.value.selectedImplementationPlan;
    if (!plan) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_SELECTED_PLAN_MISSING');
    // The child only sees configuration declared by the serving plan.
    // A new declaration needs the issuer's fresh unprepared discovery.
    if (digestLocalRuntimeValue(plan) !== request.input.sourcePlanDigest) {
      failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_PLAN_MISMATCH');
    }
    const value = applicationDiscoveryWorkerReply(found, request.nonce);
    if (!localRuntimeCompilerDiscoveryFrameFits(value)) throw new Error('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
    let receive: (message: unknown) => void = () => {};
    const next = new Promise(resolve => { receive = resolve; process.once('message', receive); });
    try {
      await new Promise<void>((resolve, reject) => {
        if (!process.send) { reject(new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED')); return; }
        process.send(value, cause => { if (cause) reject(cause); else resolve(); });
      });
      const input = readLocalRuntimeCompilerDiscoveryContinuation(await next, request);
      if (!input) throw new Error('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
      return emitLocalRuntimeInCompilerProcess(input, found.value);
    } finally { process.removeListener('message', receive); }
  });
}

function retireOwnGroup(): void {
  flushDeferredTemporaryDirectoryCleanups();
  try { process.kill(-process.pid, 'SIGTERM'); } catch { process.exit(1); }
}
if (!process.connected || !process.send) process.exitCode = 1;
else {
  process.once('disconnect', retireOwnGroup);
  process.once('message', async value => {
    const request = readLocalRuntimeCompilerProcessRequest(value);
    if (!request) { retireOwnGroup(); return; }
    // Independent timer survives a blocked compiler event loop or parent death.
    // It can signal only this still-live process's own detached group.
    let watchdog: Worker;
    try { watchdog = new Worker(new URL('./local-runtime-compiler-watchdog.js', import.meta.url),
      { workerData: { processId: process.pid, timeBudgetMs: request.timeBudgetMs, maximumGroupRssBytes: request.maximumGroupRssBytes,
        proofDeadlineMs: request.proofDeadlineMs, root: request.input.outDir, nonce: request.nonce, binding: request.binding } }); }
    catch { retireOwnGroup(); return; }
    watchdog.once('error', retireOwnGroup);
    const peaks = new Map<number, { group: number; esbuild: number }>();
    let finalResolve: () => void = () => {};
    const finalObserved = new Promise<void>((resolve, reject) => {
      finalResolve = resolve; watchdog.once('error', reject);
      watchdog.once('exit', () => reject(new Error('LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE')));
    });
    void finalObserved.catch(() => {});
    let watchdogFrames = 0;
    const ready = new Promise<void>((resolve, reject) => {
      watchdog.once('error', reject); watchdog.once('exit', () => reject(new Error('LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE')));
      watchdog.on('message', value => {
        const notice = readLocalDevRuntimeWatchdogNotice(value);
        if (notice) {
          if (++watchdogFrames <= 128) {
            try { process.send?.(localDevRuntimeWatchdogPacket(request, notice), () => {}); }
            catch { /* Watchdog retirement never waits for this advisory. */ }
          }
          return;
        }
        if (!value || typeof value !== 'object') return;
        if (value.kind === 'ready') { resolve(); return; }
        if (value.kind !== 'sample' && value.kind !== 'final-observation') return;
        if ( !Number.isSafeInteger(value.groupRssBytes) || value.groupRssBytes < 0
          || !Number.isSafeInteger(value.esbuildRssBytes) || value.esbuildRssBytes < 0 || !Array.isArray(value.activeBuildIndices) || value.activeBuildIndices.length > 256) return;
        if (value.kind === 'final-observation') finalResolve();
        for (const index of value.activeBuildIndices) if (Number.isSafeInteger(index) && index >= 0 && index < 256) {
          const previous = peaks.get(index);
          peaks.set(index, { group: Math.max(previous?.group ?? 0, value.groupRssBytes), esbuild: Math.max(previous?.esbuild ?? 0, value.esbuildRssBytes) });
        }
      });
    });
    let observedFrames = 0;
    const observe = (observation: LocalRuntimeCompilerObservation) => {
      if (++observedFrames > 4096) return;
      try { process.send?.({ apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: request.nonce,
        binding: request.binding, kind: 'observation', observation }, () => {}); } catch { /* Passive bounded diagnostics. */ }
    };
    const observation = createCompilationObservation({ onSnapshot: snapshot => observe({ kind: 'compilation', observation: snapshot }) });
    let reply: LocalRuntimeCompilerProcessReply;
    try {
      await ready;
      setLocalDevRuntimeFootprintBudget(localDevRuntimeProofBudget(watchdog));watchdogReady();
      setLocalDevRuntimeRootRefusalObservation(refusal=>observe({kind:'root-refusal',refusal}));
      const result = await observation.run(() => withBundlingObservation(row => {
        const peak = peaks.get(row.index); peaks.delete(row.index);
        observe({ kind: 'bundling', ...row, ...(peak ? { sampledGroupRssPeakBytes: peak.group, sampledEsbuildRssPeakBytes: peak.esbuild } : {}) });
      }, async () => {
        const compiled = await (request.prepareDiscovery ? emitWithPreparedDiscovery(request) : emitLocalRuntimeInCompilerProcess(request.input));
        const runtimeFootprint = request.input.captureRuntimeFootprint ? await finalizeColdLocalDevRuntimeFootprint() : undefined;
        const compilerUnit = runtimeFootprint?.state === 'complete' && runtimeFootprint.compilerUnit ? localDevRuntimeFootprintScope()?.compilerUnit : undefined;
        const compilerUnitSealDigest = compilerUnit ? compilerExecutionUnitSealDigest(compilerUnit) : undefined;
        const result = runtimeFootprint ? { ...compiled, runtimeFootprint, ...(compilerUnitSealDigest ? { compilerUnitSealDigest } : {}) } : compiled;
        watchdog.postMessage({ kind: 'final-observation' }); await finalObserved; return result;
      }, index => watchdog.postMessage({ kind: 'bundle-started', index }),
      index => watchdog.postMessage({ kind: 'bundle-finished', index })));
      reply = { apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: request.nonce, binding: request.binding, kind: 'result', ok: true, result };
    } catch (cause) {
      // Keep the first closed hook context even if evaluation failed before
      // its normal discovery completion; never replace the original failure.
      reportLocalDevRuntimeRootRefusal();
      reply = localRuntimeCompilerFailureReply(cause, request);
    }
    // Flush deferred discovery scratch directories before sending the reply so
    // immediate parent retirement (SIGTERM/SIGKILL) cannot strand them in the
    // consumer's source tree.
    flushDeferredTemporaryDirectoryCleanups();
    // No application error text, stack, source bytes or secret values cross IPC.
    const deliver=()=>process.send?.(reply,error=>{void watchdog.terminate().then(()=>{
      if(error){retireOwnGroup();return;}process.removeListener('disconnect',retireOwnGroup);process.disconnect();
    }).catch(retireOwnGroup);});
    if(localDevRuntimeFootprintScope()){pendingReply=createLocalRuntimeCompilerReplyDelivery(reply,deliver);entryComplete();}
    else process.send?.(reply,error=>{void watchdog.terminate().catch(()=>{});if(error){retireOwnGroup();return;}process.disconnect();});
  });
}
