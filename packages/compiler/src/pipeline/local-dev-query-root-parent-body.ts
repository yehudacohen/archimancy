import type {ApplicationGraph} from '@archimancy/core';
import {joinCompilerExecutionStatProofs} from '../bundling/compiler-execution-file-proof-pool.js';
import {captureLocalRuntimeValueComparison} from './local-runtime-value-digest.js';
import {localDevWarmRequestSyncProof} from './local-dev-warm-request.js';
import {captureLocalDevBodyModuleBaseline,observeLocalDevBodyModuleBaseline,observeLocalDevModuleDigest} from './local-dev-body-module-currentness.js';
import {describeLocalDevQueryBuildTargets,prepareLocalDevQueryBodyCandidates,type LocalDevQueryBodyCandidate} from './local-dev-query-body.js';
import {createLocalDevQueryRootBodyTable} from './local-dev-query-root-body-table.js';
import {localDevQueryRequestCause,localDevQueryRootBodyRequest,type LocalDevQuerySession} from './local-dev-query-protocol.js';
import {createLocalDevQueryRootSourceLedger,type LocalDevQueryRootSourceCandidate} from './local-dev-query-root-source-ledger.js';

type Module=Readonly<{modulePath:string;baselineSource:string}>;
type Refusal=Readonly<{kind:'checkpoint-required';reason:'module'|'source'|'pending'|'capacity'|'capture'}>;
export interface LocalDevQueryRootParentBodyCandidate{readonly kind:'parent-root-query-body-candidate';readonly queryNodeId:string;readonly artifactNodeIds:readonly string[];readonly nextSourceDigest:string;}
type Identity=Awaited<ReturnType<typeof observeLocalDevBodyModuleBaseline>>;
interface Record{readonly candidate:LocalDevQueryRootParentBodyCandidate;readonly source:LocalDevQueryRootSourceCandidate;readonly selected:LocalDevQueryBodyCandidate;readonly bodies:readonly LocalDevQueryBodyCandidate[];identities?:readonly Identity[];state:'prepared'|'adopted'|'discarded';}
const failures=new WeakSet<Error>();
const fail=(check:'input'|'generation'|'closed'|'busy'|'candidate'|'state'|'source'|'capture')=>{const error=new Error(`LOCAL_DEV_QUERY_ROOT_PARENT_BODY_CHECKPOINT_REQUIRED check=${check}`);failures.add(error);return error;};
const key=(file:string,line:number,column:number)=>`${file}\0${line}:${column}`;
const refuse=(reason:Refusal['reason']):Refusal=>Object.freeze({kind:'checkpoint-required',reason});

/** @internal Independent parent syntax and descriptor proof only. Graph and
 * cold module text must come from the owning compiler baseline, not a child or
 * HTTP DTO. Every target is derived from its captured query location. Proposals
 * read actual fixed files; watcher hints never supply source/query authority.
 * This component starts no compiler or application and grants no Ready. The
 * real post-Ready owner must perform metadata adoption after its normal checks.
 * The isolated query owner selects it for root-wide body edits. */
export function createLocalDevQueryRootParentBodyTracker(input:{readonly graph:ApplicationGraph;readonly modules:readonly Module[]}){
 const graph=input.graph,graphMatches=captureLocalRuntimeValueComparison(graph);
 const table=createLocalDevQueryRootBodyTable(input),modules=[...table.modules],paths=new Map(modules.map((row,index)=>[row.modulePath,index]));
 const {eligibleQueries,rejectedCapturedQueries}=table.observation();
 const ledger=createLocalDevQueryRootSourceLedger(modules.map(row=>({sourceName:row.modulePath,source:row.baselineSource,callbacks:row.callbacks})));
 let phase:'open'|'closing'|'closed'='open',failed=false,current:LocalDevQueryRootParentBodyCandidate|undefined,lastAdopted:LocalDevQueryRootParentBodyCandidate|undefined;
 let committedIdentities:readonly Identity[]|undefined;
 let records=new WeakMap<object,Record>(),pending:Promise<unknown>|undefined,closing:Promise<void>|undefined;
 const graphProofKey=Object.freeze({});
 const checkState=()=>{if(phase!=='open')throw fail('closed');if(failed)throw fail('source');};
 const check=()=>{checkState();localDevWarmRequestSyncProof(graphProofKey,()=>{checkState();if(!graphMatches()){failed=true;throw fail('generation');}},checkState);};
 const record=(value:unknown)=>{check();const row=value&&typeof value==='object'?records.get(value):undefined;if(!row)throw fail('candidate');return row;};
 const run=<T>(use:()=>Promise<T>):Promise<T>=>{try{check();if(pending)throw fail('busy');}catch(cause){return Promise.reject(cause);}const work=Promise.resolve().then(async()=>{check();return use();}).finally(()=>{pending=undefined;});pending=work;return work;};
 const observe=async(row:Record)=>{
  check();
  const sources=row.state==='adopted'?ledger.committedSources():ledger.sources(row.source);
  const identities=await joinCompilerExecutionStatProofs<Identity>(sources.length, async index => {
   checkState();
   const source = sources[index];
   if (!source) throw fail('candidate');
   const module = modules[source.index];
   if (!module) throw fail('candidate');
   const previous = module.modulePath === row.source.body.sourceName ? undefined : (row.identities?.[source.index] ?? committedIdentities?.[source.index]);
   const observed = await observeLocalDevBodyModuleBaseline(module.modulePath, source.sourceDigest, previous);
   checkState();
   return observed;
  });
  check();
  if(row.identities?.some((before,index)=>{const after=identities[index];return !after||before.realPath!==after.realPath||before.device!==after.device||before.inode!==after.inode;}))throw fail('source');
  row.identities = identities;
  return row.identities;
 };
 const sourceFailure=(cause:unknown)=>{failed=true;return cause instanceof Error&&failures.has(cause)?cause:localDevQueryRequestCause(cause);};
 const owner=Object.freeze({
  observation(){return Object.freeze({state:phase==='open'&&failed?'checkpoint-required':phase,busy:pending!==undefined,eligibleQueries,rejectedCapturedQueries,source:ledger.observation()});},
  prepare(modulePath:string):Promise<LocalDevQueryRootParentBodyCandidate|Refusal|Readonly<{kind:'unchanged'}>>{
   return run(async()=>{
    if(current)return refuse('pending');if(!paths.has(modulePath))return refuse('module');
    let snapshot:Awaited<ReturnType<typeof captureLocalDevBodyModuleBaseline>>;
    try{snapshot=await captureLocalDevBodyModuleBaseline(modulePath);check();}catch(cause){throw sourceFailure(cause);}
    const proposed=ledger.prepare(modulePath,snapshot.source);
    if(proposed.kind==='unchanged')return proposed;
    if(proposed.kind!=='root-source-candidate')return refuse(proposed.reason==='capacity'?'capacity':proposed.reason==='pending'?'pending':'source');
    let token:LocalDevQueryRootParentBodyCandidate|undefined;
    try{
     const target=table.queryForBody(proposed.body);if(!target){ledger.discard(proposed);return refuse('capture');}
     const changed=new Map(ledger.bodies(proposed).map(body=>[key(body.sourceName,body.position.line,body.position.column),body]));changed.set(key(proposed.body.sourceName,proposed.body.position.line,proposed.body.position.column),proposed.body);
     const inputs=[...changed.values()].map(body=>{const query=table.queryForBody(body);if(!query)throw fail('capture');return{queryNodeId:query.id,candidate:body};});
     const preparedBodies=prepareLocalDevQueryBodyCandidates(graph,inputs),selectedIndex=inputs.findIndex(row=>row.queryNodeId===target.id),selected=preparedBodies[selectedIndex];
     if(selected?.kind!=='query-body-candidate'){ledger.discard(proposed);return refuse('capture');}
     const bodies:LocalDevQueryBodyCandidate[]=[];
     for(const prepared of preparedBodies){if(prepared.kind!=='query-body-candidate')throw fail('capture');if(prepared.artifactNodeIds.some(id=>selected.artifactNodeIds.includes(id)))bodies.push(prepared);}
     token=Object.freeze({kind:'parent-root-query-body-candidate',queryNodeId:target.id,artifactNodeIds:Object.freeze([...selected.artifactNodeIds]),nextSourceDigest:proposed.body.nextSourceDigest});
     const row:Record={candidate:token,source:proposed,selected,bodies:Object.freeze(bodies),state:'prepared'};records.set(token,row);current=token;
     const identities=await observe(row);const index=paths.get(modulePath),observed=index===undefined?undefined:identities[index];
     if(!observed||observed.realPath!==snapshot.realPath||observed.device!==snapshot.device||observed.inode!==snapshot.inode)throw fail('source');check();return token;
    }catch(cause){if(token)records.delete(token);current=undefined;ledger.discard(proposed);throw sourceFailure(cause);}
   });
  },
  async prepareNext():Promise<LocalDevQueryRootParentBodyCandidate|Refusal|Readonly<{kind:'unchanged'}>>{
   const changed=await run(async()=>{
    if(current)return refuse('pending');const before=ledger.committedSources();
    let changed:string[];
    try{
     const checked=await joinCompilerExecutionStatProofs<Readonly<{path:string|undefined;identity:Identity}>>(modules.length,async index=>{
      checkState();
      const module=modules[index];if(!module)throw fail('candidate');
      const observed=await observeLocalDevModuleDigest(module.modulePath,committedIdentities?.[index],false);
      checkState();
      return{path:observed.digest!==before[index]?.sourceDigest?module.modulePath:undefined,identity:observed.identity};
     });
     committedIdentities=checked.map((entry,index)=>entry.path===undefined?entry.identity:(committedIdentities?.[index]??entry.identity));
     changed=checked.flatMap(entry=>entry.path===undefined?[]:[entry.path]);
     check();
    }catch(cause){throw sourceFailure(cause);}
    if(changed.length>1)return refuse('source');return changed[0]??Object.freeze({kind:'unchanged'}as const); // typecast: private eligibility data only, not currentness or Ready.
   });
   return typeof changed==='string'?owner.prepare(changed):changed;
  },
  observeCurrent(value:unknown){let row:Record;try{row=record(value);if(!(row.state==='prepared'&&current===value||row.state==='adopted'&&lastAdopted===value))throw fail('state');}catch(cause){return Promise.reject(cause);}return run(()=>observe(row).catch(cause=>{throw sourceFailure(cause);}));},
  candidate(value:unknown){const row=record(value);if(row.state!=='prepared'||current!==value)throw fail('state');return row.candidate;},
  preparedBodies(value:unknown){const row=record(value);if(row.state!=='prepared'||current!==value)throw fail('state');return row.bodies;},
  buildTargets(value: unknown) {
    const row = record(value);
    if (row.state !== 'prepared' || current !== value) throw fail('state');
    return describeLocalDevQueryBuildTargets(row.selected, row.bodies);
  },
  selectedBody(value:unknown){const row=record(value);if(row.state!=='prepared'||current!==value)throw fail('state');return row.selected;},
  requestSources(value:unknown){const row=record(value);if(row.state!=='prepared'||current!==value)throw fail('state');return ledger.sources(row.source);},
  requestFrame(value:unknown,session:LocalDevQuerySession,revision:number){const row=record(value);if(row.state!=='prepared'||current!==value)throw fail('state');return localDevQueryRootBodyRequest(session,revision,row.selected.queryNodeId,ledger.sources(row.source));},
  adoptAfterReady(value:unknown){let row:Record;try{row=record(value);if(row.state==='adopted'&&lastAdopted===value)return Promise.resolve();if(row.state!=='prepared'||current!==value)throw fail('state');}catch(cause){return Promise.reject(cause);}return run(async()=>{try{const adoptedIdentities=await observe(row);check();ledger.adoptAfterReady(row.source);committedIdentities=adoptedIdentities;row.state='adopted';lastAdopted=current;current=undefined;}catch(cause){throw sourceFailure(cause);}});},
  discard(value:unknown){let row:Record;try{row=record(value);if(row.state==='discarded')return Promise.resolve();if(row.state!=='prepared'||current!==value)throw fail('state');}catch(cause){return Promise.reject(cause);}return run(async()=>{ledger.discard(row.source);row.state='discarded';current=undefined;});},
  close():Promise<void>{if(closing)return closing;phase='closing';closing=(async()=>{await pending?.catch(()=>{});ledger.close();records=new WeakMap();current=undefined;lastAdopted=undefined;committedIdentities=undefined;paths.clear();table.close();modules.length=0;phase='closed';})();return closing;},
 });return owner;
}
