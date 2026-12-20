import {snapshotLocalDevFootprintDiagnostics,type LocalDevFootprintDiagnostics} from './local-dev-runtime-footprint-diagnostics.js';
export {localDevFootprintSubphases,localDevFootprintMisses,localDevFootprintObservationChecks,localDevFootprintTargetClasses,snapshotLocalDevFootprintDiagnostics} from './local-dev-runtime-footprint-diagnostics.js';
export type {LocalDevFootprintSubphase,LocalDevFootprintDiagnostics} from './local-dev-runtime-footprint-diagnostics.js';
import {snapshotCompilerExecutionUnitReference,type CompilerExecutionUnitReference} from '../bundling/compiler-execution-unit.js';
import { isAbsolute, parse, resolve } from 'node:path';
import { types } from 'node:util';
import type { LocalDevExternalBaseline, LocalDevExternalImport } from './local-dev-external-footprint.js';

export interface LocalDevRuntimeFootprintComplete {
  readonly compilerUnit?:CompilerExecutionUnitReference;readonly state: 'complete'; readonly sourceBundleDigest: string; readonly bundleURL: string;
  readonly roots: readonly string[]; readonly baseline: LocalDevExternalBaseline;
  readonly resolutions: readonly Readonly<{query:string;outcome:string}>[];
  readonly hostEntrypoint: string;
}
export type LocalDevRuntimeFootprint = LocalDevRuntimeFootprintComplete | Readonly<{state:'unavailable';check:'unobserved'|'unsupported'|'root'|'capacity'|'currentness';diagnostics?:LocalDevFootprintDiagnostics}>;
// Only this module's recursively frozen DATA copies can take the fast path.
// A caller's frozen value, decoded DTO or proxy still receives full validation.
// This is not a filesystem, resolution, compiler-unit or authority proof.
const ownedFootprints = new WeakMap<object, LocalDevRuntimeFootprint>();
const remember = <T extends LocalDevRuntimeFootprint>(value: T): T => { ownedFootprints.set(value, value); return value; };
const invalid = (): never => { throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_INVALID'); };
function fields(value: unknown, names: readonly string[]) {
  if (!value || typeof value!=='object' || types.isProxy(value) || ![Object.prototype,null].includes(Object.getPrototypeOf(value))) return invalid();
  const keys=Reflect.ownKeys(value);if(keys.length!==names.length || keys.some(key=>typeof key!=='string'||!names.includes(key))) return invalid();
  const result: Record<string,unknown>=Object.create(null);
  for(const key of names){const d=Object.getOwnPropertyDescriptor(value,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))return invalid();result[key]=d.value;}
  return result;
}
function array(value: unknown, maximum: number): readonly unknown[] {
  if(!Array.isArray(value)||types.isProxy(value)||value.length>maximum||Reflect.ownKeys(value).length!==value.length+1)return invalid();
  const result: unknown[]=[];
  for(let i=0;i<value.length;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d?.enumerable||!Object.hasOwn(d,'value'))return invalid();result.push(d.value);}
  return result;
}
function text(value: unknown, maximum=32768): string {if(typeof value!=='string'||value.length>maximum||/[\0\r\n]/u.test(value))return invalid();return value;}
function path(value: unknown): string {const p=text(value);if(!isAbsolute(p)||resolve(p)!==p||p===parse(p).root)return invalid();return p;}
function number(value: unknown): number {if(typeof value!=='number'||!Number.isFinite(value)||value<0)return invalid();return value;}
function digest(value: unknown, prefixed=false): string {const s=text(value,80);if(!(prefixed?/^sha256:[a-f0-9]{64}$/u:/^[a-f0-9]{64}$/u).test(s))return invalid();return s;}
/** Bounded immutable private DTO. Decoding grants no cold origin, launch or
 * credential authority; the real joined result/issuer remains its only source. */
export function snapshotLocalDevRuntimeFootprint(value: unknown): LocalDevRuntimeFootprint {
  if(!value||typeof value!=='object'||types.isProxy(value))return invalid();
  const prior = ownedFootprints.get(value); if (prior) return prior;
  const state=Object.getOwnPropertyDescriptor(value,'state')?.value;
  if(state==='unavailable'){
    const hasDiagnostics=Object.hasOwn(value,'diagnostics');
    const row=fields(value,hasDiagnostics?['state','check','diagnostics']:['state','check']);const check=['unobserved','unsupported','root','capacity','currentness'].find(x=>x===row.check);
    if(!check)return invalid();
    // typecast: the fixed unavailable-check vocabulary was matched above.
    return remember(Object.freeze({state:'unavailable',check,...(hasDiagnostics?{diagnostics:snapshotLocalDevFootprintDiagnostics(row.diagnostics)}:{})}) as LocalDevRuntimeFootprint);
  }
  const hasUnit=Object.hasOwn(value,'compilerUnit');
  const row=fields(value,hasUnit?['state','sourceBundleDigest','bundleURL','roots','baseline','resolutions','hostEntrypoint','compilerUnit']:['state','sourceBundleDigest','bundleURL','roots','baseline','resolutions','hostEntrypoint']);if(row.state!=='complete')return invalid();
  const rootRows=array(row.roots,16).map(path);if(!rootRows.length)return invalid();
  const base=fields(row.baseline,['tuple','imports','files']);
  const imports: readonly LocalDevExternalImport[]=Object.freeze(array(base.imports,2048).map(value=>{
    const item=fields(value,['path','kind','external']);if(item.external!==true||!['import-statement','dynamic-import','require-call','require-resolve'].includes(text(item.kind,64)))return invalid();
    return Object.freeze({path:text(item.path),kind:text(item.kind,64),external:true});
  }));
  const seen=new Set<string>();let bytes=0;
  const files=Object.freeze(array(base.files,4096).map(value=>{
    const item=fields(value,['path','realPath','before','digest']),before=fields(item.before,['dev','ino','mode','uid','gid','nlink','size','mtimeMs','ctimeMs']);
    const named=path(item.path);if(seen.has(named))return invalid();seen.add(named);
    const size=number(before.size);bytes+=size;if(!Number.isSafeInteger(size)||size>16*1024*1024||bytes>128*1024*1024)return invalid();
    return Object.freeze({path:named,realPath:path(item.realPath),digest:digest(item.digest),before:Object.freeze({dev:number(before.dev),ino:number(before.ino),mode:number(before.mode),uid:number(before.uid),gid:number(before.gid),nlink:number(before.nlink),size,mtimeMs:number(before.mtimeMs),ctimeMs:number(before.ctimeMs)})});
  }));
  const resolutions=Object.freeze(array(row.resolutions,16384).map(value=>{const item=fields(value,['query','outcome']);return Object.freeze({query:text(item.query,65536),outcome:text(item.outcome,65536)});}));
  const copied = Object.freeze({...(hasUnit?{compilerUnit:snapshotCompilerExecutionUnitReference(row.compilerUnit)}:{}),state:'complete' as const,sourceBundleDigest:digest(row.sourceBundleDigest,true),bundleURL:text(row.bundleURL),roots:Object.freeze(rootRows),
    baseline:Object.freeze({tuple:text(base.tuple),imports,files}),resolutions,hostEntrypoint:path(row.hostEntrypoint)});
  let strings=copied.baseline.tuple.length+copied.bundleURL.length+copied.roots.reduce((sum,row)=>sum+row.length,0);
  for(const row of copied.baseline.files)strings+=row.path.length+row.realPath.length+row.digest.length;
  for(const row of copied.baseline.imports)strings+=row.path.length+row.kind.length;
  for(const row of copied.resolutions){strings+=row.query.length+row.outcome.length;if(strings>6*1024*1024)return invalid();}
  if(strings>6*1024*1024||Buffer.byteLength(JSON.stringify(copied))>7864320)return invalid();return remember(copied);
}

