import {createHash} from 'node:crypto';
import {advanceSourceOverlaySet,createSourceOverlaySet,type SourceOverlaySet} from './local-dev-query-source-overlays.js';
import type {LocalDevBodySourceCandidate,LocalDevCallbackPosition} from './local-dev-body-source-tracker.js';
import {maximumLocalDevQueryRootModules,maximumLocalDevQueryRootSourceBytes,maximumLocalDevQueryRequests} from './local-dev-query-protocol.js';

// Private syntax/data bookkeeping only. The actual issuer's durable Ready
// callback must own adoption; this object cannot authenticate or perform Ready.
const maximumModules=maximumLocalDevQueryRootModules,maximumSourceBytes=maximumLocalDevQueryRootSourceBytes,maximumPreparations=maximumLocalDevQueryRequests;
const digest=(source:string)=>`sha256:${createHash('sha256').update(source).digest('hex')}`;
type Input=Readonly<{sourceName:string;source:string;callbacks:readonly LocalDevCallbackPosition[]}>;
type Refusal=Readonly<{kind:'checkpoint-required';reason:'closed'|'pending'|'module'|'source'|'capacity'|'origin'}>;
export interface LocalDevQueryRootSourceCandidate{
 readonly kind:'root-source-candidate';readonly syntaxRevision:number;readonly proposal:number;readonly body:LocalDevBodySourceCandidate;
}
export interface LocalDevQueryRootModuleSource{readonly index:number;readonly source:string;readonly sourceDigest:string;}
interface State{readonly overlays:SourceOverlaySet;readonly sources:readonly LocalDevQueryRootModuleSource[];readonly bytes:number;readonly revision:number;}
interface Prepared{readonly from:State;readonly next:State;phase:'prepared'|'adopted'|'discarded';}
const refuse=(reason:Refusal['reason']):Refusal=>Object.freeze({kind:'checkpoint-required',reason});
const fail=(check:'closed'|'candidate'|'state')=>new Error(`LOCAL_DEV_QUERY_ROOT_SOURCE_CHECKPOINT_REQUIRED check=${check}`);

/** @internal Owning cold captures only, never caller-selected query/runtime
 * authority. Each proposal carries the complete current source table by fixed
 * ordinal, not request-selected filesystem paths. The child must independently
 * compare these sources with its own cold captures and reprove actual files.
 * Unknown/structural edits can request a cold checkpoint before warm work starts;
 * a later proof/apply failure must never be converted into such a fallback.
 * No producer, IPC, resolver, credential, process, byte pin or API selects this
 * component yet. Adoption here is metadata, not an execution/Ready receipt. */
export function createLocalDevQueryRootSourceLedger(input:readonly Input[]){
 if(!Array.isArray(input)||input.length<1||input.length>maximumModules)throw fail('candidate');
 const overlays=createSourceOverlaySet(input);if(overlays.kind!=='source-overlays')throw fail('candidate');
 const indices=new Map<string,number>();let bytes=0;
 const sources=input.map((row,index)=>{if(indices.has(row.sourceName))throw fail('candidate');indices.set(row.sourceName,index);bytes+=Buffer.byteLength(row.source);return Object.freeze({index,source:row.source,sourceDigest:digest(row.source)});});
 if(bytes>maximumSourceBytes)throw fail('candidate');
 let current:State|undefined=Object.freeze({overlays,sources:Object.freeze(sources),bytes,revision:0});
 let records=new WeakMap<object,Prepared>(),pending:LocalDevQueryRootSourceCandidate|undefined,lastAdopted:LocalDevQueryRootSourceCandidate|undefined;
 let prepared=0,adopted=0,discarded=0,closed=false,committedRevision=0;
 const open=()=>{if(closed||!current)throw fail('closed');return current;};
 const record=(value:unknown)=>{open();const row=value&&typeof value==='object'?records.get(value):undefined;if(!row)throw fail('candidate');return row;};
 return Object.freeze({
  observation(){return Object.freeze({state:closed?'closed':'open',committedSyntaxRevision:committedRevision,pending:pending!==undefined,prepared,adopted,discarded,moduleCount:indices.size,sourceBytes:current?.bytes??0,maximumModules,maximumSourceBytes,maximumPreparations});},
  prepare(sourceName:string,source:string):LocalDevQueryRootSourceCandidate|Refusal|Readonly<{kind:'unchanged'}>{
   if(closed||!current)return refuse('closed');if(pending)return refuse('pending');
   if(prepared>=maximumPreparations)return refuse('capacity');
   const index=indices.get(sourceName);if(index===undefined)return refuse('module');
   if(typeof source!=='string')return refuse('source');const previous=current.sources[index];if(!previous)return refuse('origin');
   const nextBytes=current.bytes-Buffer.byteLength(previous.source)+Buffer.byteLength(source);if(nextBytes>maximumSourceBytes)return refuse('capacity');
   const inspected=current.overlays.inspect(sourceName,source);if(inspected.kind==='unchanged')return Object.freeze({kind:'unchanged'});
   if(inspected.kind!=='overlay-candidate')return refuse('source');
   const nextOverlays=advanceSourceOverlaySet(current.overlays,inspected);if(nextOverlays.kind!=='source-overlays')return refuse('origin');
   const nextSources=[...current.sources];nextSources[index]=Object.freeze({index,source,sourceDigest:inspected.body.nextSourceDigest});
   const next:State=Object.freeze({overlays:nextOverlays,sources:Object.freeze(nextSources),bytes:nextBytes,revision:current.revision+1});
   // These are syntax bookkeeping counters, never the child IPC sequence.
   const value:LocalDevQueryRootSourceCandidate=Object.freeze({kind:'root-source-candidate',syntaxRevision:next.revision,proposal:prepared+1,body:inspected.body});
   records.set(value,{from:current,next,phase:'prepared'});pending=value;prepared++;return value;
  },
  sources(value:unknown){const row=record(value);if(row.phase!=='prepared'||pending!==value||row.from!==current)throw fail('state');return row.next.sources;},
  bodies(value:unknown){const row=record(value);if(row.phase!=='prepared'||pending!==value||row.from!==current)throw fail('state');return row.next.overlays.bodies();},
  committedSources(){return open().sources;},
  committedBodies(){return open().overlays.bodies();},
  /** The real API owner must call ONLY from its existing successful post-Ready
   * adoption boundary. No invocation of this bookkeeping proves that event. */
  adoptAfterReady(value:unknown):void{
   const row=record(value);if(row.phase==='adopted'&&lastAdopted===value&&row.next===current)return;
   if(row.phase!=='prepared'||pending!==value||row.from!==current)throw fail('state');
   current=row.next;committedRevision=current.revision;row.phase='adopted';lastAdopted=pending;pending=undefined;adopted++;
  },
  discard(value:unknown):void{
   const row=record(value);if(row.phase==='discarded')return;
   if(row.phase!=='prepared'||pending!==value||row.from!==current)throw fail('state');
   row.phase='discarded';pending=undefined;discarded++;
  },
  /** Metadata close only: no byte retirement, process join or claim release. */
  close():void{if(closed)return;closed=true;current=undefined;pending=undefined;lastAdopted=undefined;records=new WeakMap();indices.clear();},
 });
}
