import {snapshotCompilerModuleRootRefusal,type CompilerModuleRootRefusal} from '../bundling/compiler-module-root-refusal.js';
import { types } from 'node:util';

export const localDevFootprintSubphases=['scope','compiler-unit','discovery','budget-arm','observer','require-resolution','bundle-member','bundle-digest','initial-currentness','transitive-members','direct-members','descriptor-capture','descriptor-compare','final-currentness','encode','descriptor-close','budget-join'] as const;
export type LocalDevFootprintSubphase=typeof localDevFootprintSubphases[number];
export const localDevFootprintMisses=['input-changed','probe-changed','symlink-changed','virtual-changed','resolution-changed','supplier-changed','options-changed','output-corrupt','witness-bound','read-indeterminate','configuration-unclosed','resolution-unclosed','plugin-unclosed'] as const;
export const localDevCompilerUnitOpenChecks=['installation','manifest','layout','member','asset','currentness','closed','busy'] as const;
export type LocalDevCompilerUnitOpenCheck=typeof localDevCompilerUnitOpenChecks[number];
/** Closed diagnostic only: no exception hooks, paths, causes or stack escape.
 * Matching a message supplies no unit owner, reference or warm eligibility. */
export function readLocalDevCompilerUnitOpenCheck(cause:unknown):LocalDevCompilerUnitOpenCheck|undefined {
 if(types.isProxy(cause)||!types.isNativeError(cause))return;
 const message=Object.getOwnPropertyDescriptor(cause,'message');
 if(!message||!Object.hasOwn(message,'value')||typeof message.value!=='string')return;
 return localDevCompilerUnitOpenChecks.find(check=>message.value===`COMPILER_EXECUTION_UNIT_UNAVAILABLE check=${check}`);
}
export const localDevFootprintObservationChecks=['compiler-unit-unavailable','compiler-unit-installation','compiler-unit-manifest','compiler-unit-layout','compiler-unit-member','compiler-unit-asset','compiler-unit-currentness','compiler-unit-closed','compiler-unit-busy','closed','read','capacity','metadata-capacity','resolve-shape','load-shape','source-budget','source-unavailable','unit-non-module-asset','unit-unlisted-module','format-unsupported','root','root-normalization','root-lexical','root-physical','next-resolve-threw','next-load-threw','no-file-load','resolve-without-load'] as const;
export const localDevFootprintTargetClasses=['javascript','json','native','wasm','other'] as const;
export interface LocalDevFootprintDiagnostics {
 readonly rootRefusal?:CompilerModuleRootRefusal;
 readonly metadataBytes:number;readonly witnessCount:number;readonly observedReadBytes:number;
 readonly subphase:LocalDevFootprintSubphase;readonly files:number;readonly resolutions:number;readonly unobserved:number;readonly missingDirect:number;readonly unsupportedMembers:number;
 readonly checks:readonly Readonly<{code:typeof localDevFootprintObservationChecks[number];count:number}>[];
 readonly misses:readonly Readonly<{code:typeof localDevFootprintMisses[number];count:number}>[];
 readonly targets:readonly Readonly<{kind:typeof localDevFootprintTargetClasses[number];loaded:number;unobserved:number}>[];
}
const invalid = (): never => { throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_INVALID'); };
function fields(value: unknown, names: readonly string[], optional:readonly string[]=[]) {
  if (!value || typeof value!=='object' || types.isProxy(value) || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) return invalid();
  const keys=Reflect.ownKeys(value);if(keys.length<names.length||keys.length>names.length+optional.length||names.some(name=>!keys.includes(name))||keys.some(key=>typeof key!=='string'||(!names.includes(key)&&!optional.includes(key)))) return invalid();
  const result: Record<string,unknown>=Object.create(null);
  for(const key of [...names,...optional.filter(name=>keys.includes(name))]){const d=Object.getOwnPropertyDescriptor(value,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))return invalid();result[key]=d.value;}
  return result;
}
function array(value: unknown, maximum: number): readonly unknown[] {
  if(!Array.isArray(value)||types.isProxy(value)||value.length>maximum||Reflect.ownKeys(value).length!==value.length+1)return invalid();
  const result: unknown[]=[];
  for(let i=0;i<value.length;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d?.enumerable||!Object.hasOwn(d,'value'))return invalid();result.push(d.value);}
  return result;
}
function number(value: unknown): number {if(typeof value!=='number'||!Number.isFinite(value)||value<0)return invalid();return value;}

/** Diagnostic data only: fixed vocabularies, saturated counters, no paths or errors. */
export function snapshotLocalDevFootprintDiagnostics(value:unknown):LocalDevFootprintDiagnostics {
 const row=fields(value,['metadataBytes','witnessCount','observedReadBytes','subphase','files','resolutions','unobserved','missingDirect','unsupportedMembers','checks','misses','targets'],['rootRefusal']);
 const bounded=(value:unknown,maximum:number)=>{const n=number(value);if(!Number.isSafeInteger(n)||n>maximum)return invalid();return n;};
 const metadataBytes=bounded(row.metadataBytes,4*1024*1024),witnessCount=bounded(row.witnessCount,16384),observedReadBytes=bounded(row.observedReadBytes,256*1024*1024);
 const subphase=localDevFootprintSubphases.find(code=>code===row.subphase);if(!subphase)return invalid();
 const count=(value:unknown)=>{const n=number(value);if(!Number.isSafeInteger(n)||n>65535)return invalid();return n;};
 const seenMiss=new Set<string>(),seenTarget=new Set<string>(),seenCheck=new Set<string>();
 const checks=Object.freeze(array(row.checks,localDevFootprintObservationChecks.length).map(value=>{const item=fields(value,['code','count']);const code=localDevFootprintObservationChecks.find(code=>code===item.code);if(!code||seenCheck.has(code))return invalid();seenCheck.add(code);return Object.freeze({code,count:count(item.count)});}));
 const misses=Object.freeze(array(row.misses,localDevFootprintMisses.length).map(value=>{const item=fields(value,['code','count']);const code=localDevFootprintMisses.find(code=>code===item.code);if(!code||seenMiss.has(code))return invalid();seenMiss.add(code);return Object.freeze({code,count:count(item.count)});}));
 const targets=Object.freeze(array(row.targets,localDevFootprintTargetClasses.length).map(value=>{const item=fields(value,['kind','loaded','unobserved']);const kind=localDevFootprintTargetClasses.find(kind=>kind===item.kind);if(!kind||seenTarget.has(kind))return invalid();seenTarget.add(kind);return Object.freeze({kind,loaded:count(item.loaded),unobserved:count(item.unobserved)});}));
 return Object.freeze({metadataBytes,witnessCount,observedReadBytes,subphase,files:count(row.files),resolutions:count(row.resolutions),unobserved:count(row.unobserved),missingDirect:count(row.missingDirect),unsupportedMembers:count(row.unsupportedMembers),checks,misses,targets,...(Object.hasOwn(row,'rootRefusal')?{rootRefusal:snapshotCompilerModuleRootRefusal(row.rootRefusal)}:{})});
}

/** Passive projection only. A present unit reference is DATA, never a grant;
 * full source/path/digest/resolution tables are intentionally not copied. */
export type LocalDevRuntimeFootprintObservation =
  | Readonly<{state:'complete';compilerUnit:'present'|'absent'}>
  | Readonly<{state:'unavailable';check:'unobserved'|'unsupported'|'root'|'capacity'|'currentness';diagnostics?:LocalDevFootprintDiagnostics}>;
export function readLocalDevRuntimeFootprintObservation(value:unknown):LocalDevRuntimeFootprintObservation|undefined {
  try {
    if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return;
    const own=(key:string)=>{const d=Object.getOwnPropertyDescriptor(value,key);if(d&&(!d.enumerable||!Object.hasOwn(d,'value')))throw new Error('FOOTPRINT_OBSERVATION_INVALID');return d?.value;};
    const state=own('state');
    if(state==='complete')return Object.freeze({state,compilerUnit:own('compilerUnit')===undefined?'absent':'present'});
    if(state!=='unavailable')return;
    const check=own('check');if(check!=='unobserved'&&check!=='unsupported'&&check!=='root'&&check!=='capacity'&&check!=='currentness')return;
    const diagnostics=own('diagnostics');
    return Object.freeze({state,check,...(diagnostics===undefined?{}:{diagnostics:snapshotLocalDevFootprintDiagnostics(diagnostics)})});
  }catch{return;}
}
