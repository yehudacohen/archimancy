import {isAbsolute,resolve} from 'node:path';
import {writeLocalRuntimePrivateDiagnostic} from './local-runtime-private-diagnostic-file.js';
import {fileURLToPath,pathToFileURL} from 'node:url';

const fail=()=>new Error('LOCAL_DEV_PRIVATE_UNIT_REFUSAL_UNAVAILABLE');
/** Fixed cold-owner diagnostic only. No module/content read, import, unit
 * membership, credential, Ready or retirement grant. Retained only under the
 * already-issued private generation; never included in a public observation.
 * Exclusive failure bytes stay retained even if write/sync/close fails. */
export function writeLocalDevPrivateUnitRefusal(root:string,value:Readonly<{url:string;role:'sealed-asset'|'unlisted'}>):void{
  if(typeof root!=='string'||root.length>32768||!isAbsolute(root)||resolve(root)!==root||/[\0\r\n]/u.test(root)
    ||!['sealed-asset','unlisted'].includes(value.role)||typeof value.url!=='string'||value.url.length>32768)throw fail();
  const url=new URL(value.url);
  if(url.protocol!=='file:'||url.search||url.hash||pathToFileURL(fileURLToPath(url)).href!==value.url)throw fail();
  const bytes=Buffer.from(JSON.stringify({schema:'archimancy.private-unit-refusal/v1',url:value.url,role:value.role})+'\n');
  writeLocalRuntimePrivateDiagnostic(root,bytes);
}

/** Fixed entry's already-decoded policy only; ordinary cold and all warm
 * invocations retain the passive observer. No env or additional API option. */
export function requiredColdUnitRefusalRecorder(mode:'cold'|'warm',input:Readonly<{outDir:string;requireRootQueryBaseline?:true}>){
  if(mode!=='cold'||input.requireRootQueryBaseline!==true)return undefined;
  const root=input.outDir;
  return (value:Readonly<{url:string;role:'sealed-asset'|'unlisted'}>)=>writeLocalDevPrivateUnitRefusal(root,value);
}
