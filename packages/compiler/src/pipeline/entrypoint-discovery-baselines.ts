import {isAbsolute,resolve} from 'node:path';

export interface CompilerDiscoveryBaseline{readonly path:string;readonly source:string;}
export type CompilerDiscoveryBaselines=CompilerDiscoveryBaseline|readonly CompilerDiscoveryBaseline[];
/** @internal Fixed compiler-owned byte substitutions only. This helper never
 * reads/evaluates files or supplies loader/resolver/credential capabilities. */
export function snapshotCompilerDiscoveryBaselines(value:CompilerDiscoveryBaselines|undefined):ReadonlyMap<string,CompilerDiscoveryBaseline>{
 const isList=(entry:CompilerDiscoveryBaselines):entry is readonly CompilerDiscoveryBaseline[]=>Array.isArray(entry);
 const rows=value===undefined?[]:isList(value)?value:[value];
 if(rows.length>64)throw new Error('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=input');
 const result=new Map<string,CompilerDiscoveryBaseline>();let bytes=0;
 for(const row of rows){
  if(typeof row.path!=='string'||row.path.length>32768||!isAbsolute(row.path)||resolve(row.path)!==row.path||/[\0\r\n]/u.test(row.path)||result.has(row.path)||typeof row.source!=='string')throw new Error('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=input');
  const size=Buffer.byteLength(row.source);bytes+=size;
  if(size>4*1024*1024||bytes>16*1024*1024)throw new Error('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=input');
  result.set(row.path,Object.freeze({path:row.path,source:row.source}));
 }
 return result;
}
