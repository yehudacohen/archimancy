// Private syntax overlay set only. No Ready, artifact, authority or custody.
import {createLocalDevModuleBodyTracker,rebaseLocalDevModuleBodyTracker,refreshLocalDevModuleBodyCandidate,type LocalDevModuleBodyTracker,type LocalDevBodySourceCandidate,type LocalDevCallbackPosition}from './local-dev-body-source-tracker.js';
type Refusal=Readonly<{kind:'checkpoint-required';reason:'overlay-origin'|'overlay-capacity'|'overlay-module'|'overlay-source'}>;
type Input=Readonly<{sourceName:string;source:string;callbacks:readonly LocalDevCallbackPosition[]}>;
type Body=Readonly<{kind:'overlay-candidate';moduleName:string;body:LocalDevBodySourceCandidate}>;
export interface SourceOverlaySet{
 readonly kind:'source-overlays';
 inspect(moduleName:string,source:string):Body|Refusal|Readonly<{kind:'unchanged'}>;
 bodies():readonly LocalDevBodySourceCandidate[];
}
interface State{readonly modules:ReadonlyMap<string,LocalDevModuleBodyTracker>;readonly bodies:ReadonlyMap<string,LocalDevBodySourceCandidate>;}
const origins=new WeakMap<object,State>(),candidates=new WeakMap<object,{owner:object;moduleName:string;body:LocalDevBodySourceCandidate}>();
const refuse=(reason:Refusal['reason']):Refusal=>Object.freeze({kind:'checkpoint-required',reason});
function wrap(state:State):SourceOverlaySet{
 const value:SourceOverlaySet=Object.freeze({kind:'source-overlays',inspect(moduleName:string,source:string){
  const module=state.modules.get(moduleName);if(!module)return refuse('overlay-module');
  const body=module.inspect(source);if(body.kind==='unchanged')return Object.freeze({kind:'unchanged'});
  if(body.kind!=='body-candidate')return refuse('overlay-source');
  const result:Body=Object.freeze({kind:'overlay-candidate',moduleName,body});candidates.set(result,{owner:value,moduleName,body});return result;
 },bodies(){return Object.freeze([...state.bodies].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,body])=>body));}});
 origins.set(value,state);return value;
}
export function createSourceOverlaySet(input:readonly Input[]):SourceOverlaySet|Refusal{
 if(!Array.isArray(input)||input.length<1||input.length>64)return refuse('overlay-capacity');
 const modules=new Map<string,LocalDevModuleBodyTracker>();let bytes=0,callbacks=0;
 for(const row of input){
  if(typeof row.sourceName!=='string'||typeof row.source!=='string'||!Array.isArray(row.callbacks)||modules.has(row.sourceName))return refuse('overlay-module');
  bytes+=Buffer.byteLength(row.source);callbacks+=row.callbacks.length;if(bytes>16*1024*1024||callbacks>1024)return refuse('overlay-capacity');
  const tracker=createLocalDevModuleBodyTracker(row);if(tracker.kind!=='captured')return refuse('overlay-source');modules.set(row.sourceName,tracker);
 }
 return wrap({modules,bodies:new Map()});
}
/** A pure immutable rebase, not a commit. The owning API must call this only
 * after its real Ready adoption and must reject a stale owner itself. This
 * function intentionally does not consume a candidate or prove execution. */
export function advanceSourceOverlaySet(owner:unknown,candidate:unknown):SourceOverlaySet|Refusal{
 const state=owner&&typeof owner==='object'?origins.get(owner):undefined;
 const next=candidate&&typeof candidate==='object'?candidates.get(candidate):undefined;
 if(!state||!next||next.owner!==owner)return refuse('overlay-origin');
 const previous=state.modules.get(next.moduleName);if(!previous)return refuse('overlay-module');
 const tracker=rebaseLocalDevModuleBodyTracker(previous,next.body);if(tracker.kind!=='captured')return refuse('overlay-source');
 const modules=new Map(state.modules);modules.set(next.moduleName,tracker);const bodies=new Map(state.bodies);
 const key=next.moduleName+'\0'+next.body.position.line+':'+next.body.position.column;
 if(next.body.callbackSource===next.body.baselineCallbackSource)bodies.delete(key);else bodies.set(key,next.body);
 for(const[key,body]of bodies){if(body.sourceName!==next.moduleName)continue;const current=refreshLocalDevModuleBodyCandidate(tracker,body);if(current.kind!=='body-candidate')return refuse('overlay-source');if(current.callbackSource===current.baselineCallbackSource)bodies.delete(key);else bodies.set(key,current);}
 if(bodies.size>1024)return refuse('overlay-capacity');return wrap({modules,bodies});
}
