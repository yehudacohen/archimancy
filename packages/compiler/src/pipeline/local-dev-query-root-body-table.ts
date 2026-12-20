import {registerLocalDevQueryRootEmission,withLocalDevQueryRootEmission} from './local-dev-query-root-emission.js';
import {isAbsolute,resolve} from 'node:path';
import type {ApplicationGraph,ApplicationQueryNode} from '@archimancy/core';
import {captureLocalRuntimeValueComparison} from './local-runtime-value-digest.js';
import {localDevWarmRequestSyncProof} from './local-dev-warm-request.js';
import {createLocalDevModuleBodyTracker,selectLocalDevModuleBodyCallbacks,type LocalDevBodySourceCandidate} from './local-dev-body-source-tracker.js';
import {prepareLocalDevQueryBodyCandidates,withPreparedLocalDevQueryBodies,type LocalDevQueryBodyCandidate} from './local-dev-query-body.js';
import {maximumLocalDevQueryRootModules,readLocalDevQueryRootSources,type LocalDevQueryRootSourceRow} from './local-dev-query-protocol.js';
import { joinCompilerExecutionStatProofs } from '../bundling/compiler-execution-file-proof-pool.js';
import { observeLocalDevBodyModuleBaseline } from './local-dev-body-module-currentness.js';

type Input=Readonly<{graph:ApplicationGraph;modules:readonly Readonly<{modulePath:string;baselineSource:string}>[]}>;
export interface LocalDevQueryRootBodyPreparation{readonly kind:'root-query-body-preparation';readonly queryNodeId:string;readonly artifactNodeIds:readonly string[];}
interface Prepared{readonly selected:LocalDevQueryBodyCandidate;readonly bodies:readonly LocalDevQueryBodyCandidate[];readonly sources:readonly LocalDevQueryRootSourceRow[];readonly sourceBodies:readonly LocalDevBodySourceCandidate[];readonly unchangedModules:readonly LocalDevBodySourceCandidate[];readonly emission:object;}
const key=(file:string,line:number,column:number)=>`${file}\0${line}:${column}`;
const fail=(check:'input'|'generation'|'closed'|'candidate'|'source'|'capture')=>new Error(`LOCAL_DEV_QUERY_ROOT_BODY_TABLE_CHECKPOINT_REQUIRED check=${check}`);

/** @internal Shared cold capture rules, independently instantiated by parent
 * and child from their own baseline. Every preparation compares the COMPLETE
 * proposed source table with original cold syntax. No child commit/Ready state,
 * path-selected request, module evaluation, resolver or lifecycle authority.
 * The actual emitter scope still reproves source descriptors and completion. */
export function createLocalDevQueryRootBodyTable(input:Input){
 const graph=input.graph,graphMatches=captureLocalRuntimeValueComparison(graph),queries=graph.nodes.filter(node=>node.kind==='query');
 if(new Set(graph.nodes.map(node=>node.id)).size!==graph.nodes.length||!Array.isArray(input.modules)||input.modules.length<1||input.modules.length>maximumLocalDevQueryRootModules)throw fail('input');
 const suppliedPaths=new Set<string>(),targets=new Map<string,ApplicationQueryNode>();
 const captures:{moduleIndex:number;query:ApplicationQueryNode;body:LocalDevBodySourceCandidate}[]=[];let capturedQueries=0;
 for(const[index,row]of input.modules.entries()){
  if(typeof row.modulePath!=='string'||!isAbsolute(row.modulePath)||resolve(row.modulePath)!==row.modulePath||/[\0\r\n]/u.test(row.modulePath)||suppliedPaths.has(row.modulePath)||typeof row.baselineSource!=='string')throw fail('input');
  suppliedPaths.add(row.modulePath);const members=queries.filter(query=>query.handlerLocation?.file===row.modulePath);capturedQueries+=members.length;
  const callbacks=members.flatMap(query=>query.handlerLocation?[{line:query.handlerLocation.line,column:query.handlerLocation.column}]:[]);
  const selected=selectLocalDevModuleBodyCallbacks({sourceName:row.modulePath,source:row.baselineSource,callbacks});
  if(selected.kind!=='callback-selection'||!selected.callbacks.length)continue;
  const tracker=createLocalDevModuleBodyTracker({sourceName:row.modulePath,source:row.baselineSource,callbacks:selected.callbacks});if(tracker.kind!=='captured')continue;
  const bodies=tracker.inspectAll(row.baselineSource,true);if(bodies.kind!=='body-set-candidate')continue;
  for(const body of bodies.bodies){const matching=members.filter(query=>query.handlerLocation?.line===body.position.line&&query.handlerLocation.column===body.position.column);const query=matching[0];if(matching.length===1&&query)captures.push({moduleIndex:index,query,body});}
 }
 const prepared=prepareLocalDevQueryBodyCandidates(graph,captures.map(row=>({queryNodeId:row.query.id,candidate:row.body})));
 const eligible=captures.filter((_,index)=>prepared[index]?.kind==='query-body-candidate');
 const modules=Object.freeze(input.modules.flatMap((row,index)=>{
  const members=eligible.filter(capture=>capture.moduleIndex===index);if(!members.length)return[];
  for(const capture of members)targets.set(key(row.modulePath,capture.body.position.line,capture.body.position.column),capture.query);
  return[Object.freeze({modulePath:row.modulePath,baselineSource:row.baselineSource,callbacks:Object.freeze(members.map(capture=>capture.body.position))})];
 }));
 if(!modules.length)throw fail('capture');
 const trackers=modules.map(row=>createLocalDevModuleBodyTracker({sourceName:row.modulePath,source:row.baselineSource,callbacks:row.callbacks}));
 const baselineBodies = modules.map(module => eligible.filter(row => row.body.sourceName === module.modulePath)
  .map(row => ({ queryNodeId: row.query.id, candidate: row.body })));
 const eligibleQueries=targets.size,rejectedCapturedQueries=capturedQueries-eligibleQueries;
 const verifiedModules = new Map<string, Awaited<ReturnType<typeof observeLocalDevBodyModuleBaseline>>>();
 let closed=false,records=new WeakMap<object,Prepared>();
 const graphProofKey=Object.freeze({});
 const checkOpen=()=>{if(closed)throw fail('closed');};
 const check=()=>{checkOpen();localDevWarmRequestSyncProof(graphProofKey,()=>{checkOpen();if(!graphMatches())throw fail('generation');},checkOpen);};
 const queryForBody=(body:LocalDevBodySourceCandidate)=>{check();return targets.get(key(body.sourceName,body.position.line,body.position.column));};
 const record=(token:unknown)=>{check();const found=token&&typeof token==='object'?records.get(token):undefined;if(!found)throw fail('candidate');return found;};
 return Object.freeze({
  modules,queryNodeIds:Object.freeze([...targets.values()].map(query=>query.id)),
  observation(){return Object.freeze({state:closed?'closed':'open',eligibleQueries,rejectedCapturedQueries,moduleCount:modules.length});},
  queryForBody,
  prepare(sources:unknown,queryNodeId:string):LocalDevQueryRootBodyPreparation{
   check();const rows=readLocalDevQueryRootSources(sources,modules.length);if(!rows)throw fail('source');
   const inputs:{queryNodeId:string;candidate:LocalDevBodySourceCandidate}[]=[];
   for(const row of rows){
    const baseline = modules[row.index], retained = baselineBodies[row.index];
    if (!baseline || !retained) throw fail('source');
    // Exact original bytes already have a parsed syntax and capture record.
    // Keep those source witnesses without re-creating unchanged body overlays.
    if (row.source === baseline.baselineSource) { inputs.push(...retained); continue; }
    const tracker=trackers[row.index];if(tracker?.kind!=='captured')throw fail('capture');
    const inspected=tracker.inspectAll(row.source,true);if(inspected.kind!=='body-set-candidate')throw fail('source');
    for(const body of inspected.bodies){const query=targets.get(key(body.sourceName,body.position.line,body.position.column));if(!query)throw fail('capture');inputs.push({queryNodeId:query.id,candidate:body});}
   }
   const changed = inputs.filter(({ queryNodeId: id, candidate }) =>
    id === queryNodeId || candidate.callbackSource !== candidate.baselineCallbackSource);
   const candidates=prepareLocalDevQueryBodyCandidates(graph,changed),bodies:LocalDevQueryBodyCandidate[]=[];
   for(const candidate of candidates){if(candidate.kind!=='query-body-candidate')throw fail('capture');bodies.push(candidate);}
   const selected=bodies.find(body=>body.queryNodeId===queryNodeId);if(!selected)throw fail('capture');check();
   const overlays = new Set(changed.map(row => row.candidate.sourceName));
   const sourceBodies = inputs.map(row => row.candidate);
   const unchangedModules = [...new Map(sourceBodies.filter(body => !overlays.has(body.sourceName))
    .map(body => [body.sourceName, body])).values()];
   const token:LocalDevQueryRootBodyPreparation=Object.freeze({kind:'root-query-body-preparation',queryNodeId,artifactNodeIds:Object.freeze([...selected.artifactNodeIds])});
   const emission=registerLocalDevQueryRootEmission({graph,queryNodeId,assertCurrent:check});
   records.set(token,{selected,bodies:Object.freeze(bodies),sources:rows,sourceBodies:Object.freeze(sourceBodies),
    unchangedModules:Object.freeze(unchangedModules),emission});return token;
  },
  selectedBody(token:unknown){return record(token).selected;},
  preparedBodies(token:unknown){return record(token).bodies;},
  sources(token:unknown){return record(token).sources;},
  sourceBodies(token:unknown){return record(token).sourceBodies;},
  async withBodyScope<T>(token:unknown,use:()=>Promise<T>):Promise<T>{
   const row = record(token);
   const beforeList = await joinCompilerExecutionStatProofs(row.unchangedModules.length, async index => {
    const module = row.unchangedModules[index];
    if (!module) throw fail('source');
    return observeLocalDevBodyModuleBaseline(module.sourceName, module.nextSourceDigest, verifiedModules.get(module.sourceName));
   });
   check();
   const result = await withPreparedLocalDevQueryBodies(row.bodies,row.selected,()=>withLocalDevQueryRootEmission(row.emission,use));
   const afterList = await joinCompilerExecutionStatProofs(row.unchangedModules.length, async index => {
    const module = row.unchangedModules[index];
    const prior = beforeList[index];
    if (!module || !prior) throw fail('source');
    const current = await observeLocalDevBodyModuleBaseline(module.sourceName, module.nextSourceDigest, prior);
    if (prior.realPath !== current.realPath || prior.inode !== current.inode || prior.device !== current.device) throw fail('source');
    return current;
   });
   for (let index = 0; index < row.unchangedModules.length; index++) {
    const module = row.unchangedModules[index], current = afterList[index];
    if (module && current) verifiedModules.set(module.sourceName, current);
   }
   check();
   return result;
  },
  close(){if(closed)return;closed=true;records=new WeakMap();targets.clear();verifiedModules.clear();},
 });
}
