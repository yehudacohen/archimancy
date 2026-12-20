import { withLocalDevQueryEmissionProgress } from './local-dev-query-emission-progress.js';
import { observeCompilationPhase } from './compilation-observation.js';
import type { LocalDevQueryRequestStep } from './local-dev-query-request-step.js';
import { createCompilationObservation, type CompilationObservation } from './compilation-observation.js';
import { withLocalDevCompilerUnitRequestBoundary } from './local-dev-runtime-footprint-scope.js';
import { createHash } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import type { ApplicationGraph } from '@archimancy/core';
import type { ApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import { applicationQueryEmissionGateways } from '../application-query-gateways.js';
import { applicationOperationCatalogForLocalRuntime, compileApplicationOperationCatalog } from '../application-operations/index.js';
import { emitGeneratedApplicationReactive } from '../application-reactive/index.js';
import { joinCompilerExecutionStatProofs } from '../bundling/compiler-execution-file-proof-pool.js';
import { createLocalDevReactiveBuildOwner, withLocalDevReactiveWriterQuiescence } from '../bundling/local-dev-reactive-build-owner.js';
import { type LocalDevBodySourceCandidate, createLocalDevModuleBodyTracker } from './local-dev-body-source-tracker.js';
import { observeLocalDevBodyModuleCurrent } from './local-dev-body-module-currentness.js';
import { composeLocalDevQueryArtifacts, inspectLocalDevQueryArtifactComposition, prepareLocalDevQueryBodyCandidate, withPreparedLocalDevQueryBody } from './local-dev-query-body.js';
import {createLocalDevQueryRootBodyTable} from './local-dev-query-root-body-table.js';
import { createLocalDevQueryStagePlan, localDevQueryStageDirectory, localDevQueryStagedFrame, type LocalDevQueryStageFrame } from './local-dev-query-stage.js';
import { localDevQueryRequestCause, localDevQueryRequestFailure as failure, localDevQueryStageExchange,
  maximumLocalDevQueryRequests, readLocalDevQueryRootBodyRequest, readLocalDevQueryBodyRequest, readLocalDevQuerySession, readLocalDevQueryStageExchange, type LocalDevQuerySession } from './local-dev-query-protocol.js';

/** @internal Source-owned staging role only. No parent byte publisher, pins or
 * application authority enter this component. The trusted transport callback
 * receives path-free data while the actual writer is paused. Its acknowledgement
 * is followed by local source/graph reproof; neither reply is cold completion.
 *
 * Retain this synchronous handle before opening requests. A missing
 * advance still holds close. The isolated host must supply its independent
 * watchdog and confirmed retirement before selecting this for DEV. */
type CommonInput={
 readonly graph:ApplicationGraph;readonly applicationEntrypoint:string;readonly privateRoot:string;readonly session:LocalDevQuerySession;
 readonly withEmissionScope?:<T>(run:()=>Promise<T>)=>Promise<T>;
 readonly privateConfiguration?:readonly ApplicationLocalPrivateConfiguration[];
 readonly onStaged:(frame:LocalDevQueryStageFrame)=>Promise<unknown>;
};
type SingleInput=CommonInput&{readonly modulePath:string;readonly baselineSource:string;readonly queryNodeId:string;
 readonly assertSourceClosure?:(candidate:LocalDevBodySourceCandidate)=>Promise<void>};
type RootInput=CommonInput&{readonly modules:readonly Readonly<{modulePath:string;baselineSource:string}>[];
 readonly assertSourceClosure?:(candidates:readonly LocalDevBodySourceCandidate[])=>Promise<void>};
type Emission=()=>ReturnType<typeof emitGeneratedApplicationReactive>;
interface Work{readonly sources:readonly LocalDevBodySourceCandidate[];readonly plan:ReturnType<typeof createLocalDevQueryStagePlan>;emit(run:Emission):ReturnType<Emission>;assertClosure():Promise<void>;}
interface Mode{
 read(value:unknown):ReturnType<typeof readLocalDevQueryBodyRequest>|ReturnType<typeof readLocalDevQueryRootBodyRequest>;
 prepare(value:unknown):Work;
 prewarm?(run:Emission):Promise<void>;
 close():void;
}
export function createLocalDevQueryProducer(input:SingleInput){return createProducer(input,session=>{
 const{graph,modulePath,baselineSource,queryNodeId,privateRoot,assertSourceClosure}=input;
 if(typeof modulePath!=='string'||!isAbsolute(modulePath)||resolve(modulePath)!==modulePath||/[\r\n\0]/u.test(modulePath)||typeof baselineSource!=='string'||assertSourceClosure!==undefined&&typeof assertSourceClosure!=='function')throw failure('input');
 const query=graph.nodes.find(node=>node.kind==='query'&&node.id===queryNodeId);if(query?.kind!=='query'||query.handlerLocation?.file!==modulePath)throw failure('capture');
 const tracker=createLocalDevModuleBodyTracker({sourceName:modulePath,source:baselineSource,callbacks:[query.handlerLocation]});if(tracker.kind!=='captured')throw failure('capture');
 const plan=createLocalDevQueryStagePlan(graph,queryNodeId,privateRoot);
 return{read:value=>readLocalDevQueryBodyRequest(value,session),prepare(value){
  const request=readLocalDevQueryBodyRequest(value,session);if(!request)throw failure('request');
  const change=tracker.inspect(request.source);if(change.kind!=='body-candidate')throw failure('body');
  const prepared=prepareLocalDevQueryBodyCandidate(graph,queryNodeId,change);if(prepared.kind!=='query-body-candidate')throw failure('capture');
  return{sources:[change],plan,emit:run=>withPreparedLocalDevQueryBody(prepared,run),assertClosure:async()=>{await assertSourceClosure?.(change);}};
 },close(){}};
});}
/** @internal Root-wide producer for selective query-body edits. Uses
 * the same writer, quiescent exchange, deadlines supplied by the isolated host,
 * staging plan and byte composition as the single-query producer. Each request
 * reconstructs ALL proposed bodies against its own cold table. No child Ready
 * state or request-selected filesystem path enters the producer. */
export function createLocalDevRootQueryProducer(input:RootInput){return createProducer(input,session=>{
 const{graph,privateRoot,assertSourceClosure}=input;if(assertSourceClosure!==undefined&&typeof assertSourceClosure!=='function')throw failure('input');
 const table=createLocalDevQueryRootBodyTable(input);if(table.modules.length!==input.modules.length){table.close();throw failure('capture');}
 let primaryQueryNodeId:string|undefined;
 {
  const counts=new Map<string,number>(),firstQuery=new Map<string,string>();
  for(const queryId of table.queryNodeIds){
   for(const gateway of applicationQueryEmissionGateways(graph,queryId)){
    counts.set(gateway.id,(counts.get(gateway.id)??0)+1);
    if(!firstQuery.has(gateway.id))firstQuery.set(gateway.id,queryId);
   }
  }
  let bestGateway:string|undefined,bestCount=-1;
  for(const[gatewayId,count]of counts){
   if(count>bestCount||(count===bestCount&&(bestGateway===undefined||gatewayId<bestGateway))){bestCount=count;bestGateway=gatewayId;}
  }
  if(bestGateway!==undefined)primaryQueryNodeId=firstQuery.get(bestGateway);
 }
 return{read:value=>readLocalDevQueryRootBodyRequest(value,session,table.modules.length),prepare(value){
  const request=readLocalDevQueryRootBodyRequest(value,session,table.modules.length);if(!request)throw failure('request');
  const prepared=table.prepare(request.modules,request.queryNodeId),sources=table.sourceBodies(prepared);
  return{sources,plan:createLocalDevQueryStagePlan(graph,request.queryNodeId,privateRoot),emit:run=>table.withBodyScope(prepared,run),assertClosure:async()=>{await assertSourceClosure?.(sources);}};
 },async prewarm(run){
  if(!primaryQueryNodeId)return;
  const baselineSources=table.modules.map((row,index)=>({
   index,
   source:row.baselineSource,
   sourceDigest:`sha256:${createHash('sha256').update(row.baselineSource).digest('hex')}`,
  }));
  const prepared=table.prepare(baselineSources,primaryQueryNodeId);
  await table.withBodyScope(prepared,run);
 },close:table.close};
});}
function createProducer(input:CommonInput,configure:(session:LocalDevQuerySession)=>Mode){
 const{graph,applicationEntrypoint,privateRoot,onStaged,withEmissionScope,privateConfiguration}=input;
 if([applicationEntrypoint,privateRoot].some(path=>typeof path!=='string'||!isAbsolute(path)||resolve(path)!==path||/[\r\n\0]/u.test(path))||typeof onStaged!=='function'||withEmissionScope!==undefined&&typeof withEmissionScope!=='function')throw failure('input');
 const session=readLocalDevQuerySession(input.session);if(!session)throw failure('input');
 const mode=configure(session),owner=createLocalDevReactiveBuildOwner({graph,applicationEntrypoint});
 const operationCatalog=applicationOperationCatalogForLocalRuntime(
  compileApplicationOperationCatalog(graph,{requireClassified:false}),
 );
  const emit: Emission = () => {
    const generate = () => emitGeneratedApplicationReactive({
      graph,
      operationCatalog,
      entrypoint: applicationEntrypoint,
      outDir: localDevQueryStageDirectory(privateRoot), executionTarget: 'local',
      ...(privateConfiguration === undefined ? {} : { privateConfiguration }),
    });
    return withEmissionScope ? withEmissionScope(generate) : generate();
  };
  let phase: 'uninitialized' | 'open' | 'checkpoint-required' | 'closing' | 'closed' = 'uninitialized';
  let revision = 0, completed = 0, waitingForAdvance = false, prewarmed = false;
  let requestObservation: CompilationObservation | undefined;
  let pending: Promise<unknown> | undefined, initialization: Promise<void> | undefined, closing: Promise<void> | undefined;
  const observedIdentities = new Map<string, Awaited<ReturnType<typeof observeLocalDevBodyModuleCurrent>>>();
  const refused = (cause: unknown) => { if (phase !== 'closing' && phase !== 'closed') phase = 'checkpoint-required'; throw localDevQueryRequestCause(cause); };
  return Object.freeze({
    observation() { return Object.freeze({ state: phase, revision, completed, waitingForAdvance, busy: pending !== undefined, maximumRequests: maximumLocalDevQueryRequests, ...(requestObservation ? { requestObservation } : {}) }); },
    initialize(): Promise<void> {
      if (initialization) return initialization;
      if (phase !== 'uninitialized') return Promise.reject(failure('closed'));
      phase = 'open';
      initialization = Promise.resolve();
      return initialization;
    },
    prewarm(): Promise<void> {
      if (prewarmed || phase !== 'open' || revision > 0 || pending !== undefined || !mode.prewarm) return Promise.resolve();
      prewarmed = true;
      return owner.run(async () => {
        if (phase !== 'open' || revision > 0) return;
        await mode.prewarm?.(emit);
      }).catch(() => {});
    },
    request(value: unknown, onStep?: (step: LocalDevQueryRequestStep) => Promise<void>) {
      if (phase !== 'open') return Promise.reject(failure('closed'));
      if (pending) return Promise.reject(failure('busy'));
      const request = mode.read(value);
      if (!request) return Promise.reject(failure('request'));
      if (request.revision !== revision + 1) return Promise.reject(failure('revision'));
      revision = request.revision;
      const observer = createCompilationObservation(); requestObservation = undefined;
      const run = owner.run(() => observer.run(async () => {
        // The fixed channel awaits each fixed progress write in this SAME owned
        // request. The bounded request-only emission marks use the same joined
        // transport. No detached task, timer, budget or completion grant.
        await onStep?.('unit-before');
        return withLocalDevCompilerUnitRequestBoundary(async () => {
        const work=mode.prepare(request);
        await onStep?.('source-before-emit');
        await observeCompilationPhase('query-warm-closure',()=>work.assertClosure());
        await onStep?.('emission');
        const changed=await observeCompilationPhase('query-warm-emission',()=>withLocalDevQueryEmissionProgress(onStep,()=>work.emit(emit)));
        await onStep?.('composition');
        const composition=composeLocalDevQueryArtifacts(graph,changed);
        const sourceModules=[...new Map(work.sources.map(source=>[source.sourceName,source])).values()];
        const observe=async(prior?:readonly Awaited<ReturnType<typeof observeLocalDevBodyModuleCurrent>>[])=>joinCompilerExecutionStatProofs(sourceModules.length,async index=>{
          const source=sourceModules[index];if(!source)throw failure('module-currentness');
          const observed=await observeLocalDevBodyModuleCurrent(source,prior?.[index]??observedIdentities.get(source.sourceName));
          observedIdentities.set(source.sourceName,observed);
          return observed;
        });
        await onStep?.('source-before-publication');
        const before=await observe();
        await onStep?.('writer-quiescence');
        return withLocalDevReactiveWriterQuiescence(async () => {
          await onStep?.('stage-preparation');
          const expected = Object.freeze({ nonce: session.nonce, binding: session.binding, revision: request.revision, sourceDigest: request.sourceDigest });
          const staged = localDevQueryStagedFrame(work.plan, expected, composition);
          waitingForAdvance = true;
          let response: unknown;
          try { await onStep?.('publication'); response = await observeCompilationPhase('query-warm-publication-wait',()=>onStaged(staged)); }
          catch (cause) { throw localDevQueryRequestCause(cause); }
          finally { waitingForAdvance = false; }
          const advance = readLocalDevQueryStageExchange(response, { ...staged, kind: 'advance-stage' });
          inspectLocalDevQueryArtifactComposition(composition);
          await onStep?.('source-after-publication');
          await observeCompilationPhase('query-warm-closure',()=>work.assertClosure());
          const after=await observe(before);
          if(before.some((row,index)=>{const next=after[index];return !next||row.realPath!==next.realPath||row.device!==next.device||row.inode!==next.inode;}))throw failure('module-currentness');
          await onStep?.('unit-after');
          return localDevQueryStageExchange('validated-stage', staged, advance.outputDigest);
        });
      }); })).finally(() => { requestObservation = observer.snapshot(); });
      const accepted = run.then(reply => { completed++; return reply; }).catch(refused).finally(() => { pending = undefined; });
      pending = accepted; return accepted;
    },
    close(): Promise<void> {
      if (closing) return closing;
      phase = 'closing';
      closing = (async () => {
        await pending?.catch(() => {});
        try { await owner.close(); } catch (cause) { throw failure('close-incomplete', { cause }); }
        observedIdentities.clear();
        mode.close();phase = 'closed';
      })();
      return closing;
    },
  });
}
