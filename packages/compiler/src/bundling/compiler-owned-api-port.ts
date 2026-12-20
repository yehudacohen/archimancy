import {createHash} from 'node:crypto';
import {createRequire,isBuiltin,registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {isCompilerExecutionFileSeal} from './compiler-execution-file-seal.js';
import type {CompilerInstallationLayout} from './compiler-installation-layout.js';
import {dirname} from 'node:path';
import {importCompilerOwnedApi} from './compiler-owned-api-import.js';
import {rememberCompilerOwnedBuildFailure,rememberCompilerOwnedBuildCurrentnessFailure} from './compiler-bundle-failure-observation.js';
import type * as Esbuild from 'esbuild';
import {retainCompilerOwnedToolchain,reproveCompilerOwnedToolchain,assertCompilerOwnedToolchainCurrentSync,releaseCompilerOwnedToolchain,type CompilerOwnedToolchainUse} from './compiler-owned-toolchain-artifact.js';

/** Private nominal compiler-only executor. Draft, no caller or first selection. */
export interface CompilerOwnedApiPort {readonly kind:'compiler-owned-api-port';}
interface CompilerOwnedBuildSupplier {
 readonly version:string;
 readonly apiDigest:string;
 readonly executableDigest:string;
}
type Library=Pick<typeof Esbuild,'version'|'build'|'transform'|'transformSync'|'context'>;
type RecordValue={readonly use:CompilerOwnedToolchainUse;readonly library:Library;readonly apiURL:string;readonly apiDigest:string;readonly observedApiBytes:Uint8Array;readonly originalApiEntrypoint:string;readonly originalNativePath:string;readonly executable:string;readonly currentnessDigest:string;readonly buildSupplier:CompilerOwnedBuildSupplier;phase:'open'|'closing'|'closed';lost:boolean;pending:number;contexts:number;drained?:Promise<void>;drain?:()=>void;closing?:Promise<void>};
const records=new WeakMap<object,RecordValue>();
const completedBuilds = new WeakMap<object, CompilerOwnedApiPort>();
let active:CompilerOwnedApiPort|undefined,selected=false,originalSelected=false;
/** Original cold API cannot be used after any owned initialization attempt. */
export function claimOriginalCompilerApi(){if(selected||active)throw fail('closed');originalSelected=true;}
const fail=(check:'busy'|'input'|'member'|'source'|'api'|'version'|'cache'|'closed'|'currentness'|'retirement'|'unsupported')=>new Error(`COMPILER_OWNED_API_UNAVAILABLE check=${check}`);
const own=(value:unknown,key:string)=>value&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,key)?.value:undefined;
function library(value:unknown):value is Library{return typeof own(value,'version')==='string'&&['build','transform','transformSync','context'].every(key=>typeof own(value,key)==='function');}
function state(port:unknown){const row=port&&typeof port==='object'?records.get(port):undefined;if(!row||row.phase!=='open'||row.lost)throw fail('closed');return row;}
function current(row:RecordValue){try{assertCompilerOwnedToolchainCurrentSync(row.use);}catch{row.lost=true;throw fail('currentness');}}
function drained(row:RecordValue){if(!row.pending&&!row.contexts){row.drain?.();delete row.drain;}}
/** Fixed exact owned API from a genuine artifact. No external path, library,
 * version, loaded-source boolean or resolver callback can issue this port. */
export async function openCompilerOwnedApiPort(artifact:unknown):Promise<CompilerOwnedApiPort>{
 if(selected||active||originalSelected)throw fail('busy');selected=true;
 const use=retainCompilerOwnedToolchain(artifact);let observedApiBytes:Uint8Array|undefined;let retire:(()=>void)|undefined,loaded=false,denied=false,registrationAttempted=false;
 let outcome:{readonly ok:true;readonly token:CompilerOwnedApiPort}|{readonly ok:false;readonly cause:unknown};
 try{
  const proof=await reproveCompilerOwnedToolchain(use),url=pathToFileURL(proof.apiEntrypoint).href;
  const lookup=createRequire(import.meta.url);if(Object.hasOwn(lookup.cache,proof.apiEntrypoint))throw fail('cache');
  const deny=()=>{denied=true;throw fail('member');};
  registrationAttempted=true;const hooks=registerHooks({
   resolve(specifier,context,next){const result=next(specifier,context);if(!isBuiltin(result.url)&&result.url!==url)return deny();return result;},
   load(target,context,next){
    if(isBuiltin(target))return next(target,context);if(target!==url)return deny();
    const result=next(target,context),format=own(result,'format'),raw=own(result,'source');
    if(format!==undefined&&format!==null&&format!=='commonjs')throw fail('source');
    const bytes=typeof raw==='string'?raw:raw instanceof ArrayBuffer?new Uint8Array(raw):ArrayBuffer.isView(raw)?new Uint8Array(raw.buffer,raw.byteOffset,raw.byteLength):undefined;
    if(!bytes||Buffer.byteLength(bytes)>32*1024*1024||'sha256:'+createHash('sha256').update(bytes).digest('hex')!==proof.apiDigest)throw fail('source');
    observedApiBytes=Buffer.from(bytes);loaded=true;return result;
   },
  });
  if(typeof hooks.deregister!=='function')throw fail('retirement');retire=()=>hooks.deregister();
  const value:unknown=await importCompilerOwnedApi(use);
  if(denied||!loaded||!observedApiBytes)throw fail('cache');if(!library(value))throw fail('api');if(value.version!==proof.version)throw fail('version');
  assertCompilerOwnedToolchainCurrentSync(use);
  const token:CompilerOwnedApiPort=Object.freeze({kind:'compiler-owned-api-port'});
  const buildSupplier = Object.freeze({ version: proof.version, apiDigest: proof.apiDigest, executableDigest: proof.digest });
  records.set(token,{use,library:value,apiURL:url,apiDigest:proof.apiDigest,observedApiBytes,originalApiEntrypoint:proof.originalApiEntrypoint,originalNativePath:proof.originalNativePath,executable:proof.executable,currentnessDigest:proof.currentnessDigest,buildSupplier,phase:'open',lost:false,pending:0,contexts:0});outcome={ok:true,token};
 }catch(cause){outcome={ok:false,cause};}
 // Uncertain registration/retirement conservatively retains the toolchain use.
 // Its parent writer still cannot retire until this actual child/group joins.
 if(!registrationAttempted){releaseCompilerOwnedToolchain(use);if(!outcome.ok)throw outcome.cause;throw fail('retirement');}
 if(!retire){const error=fail('retirement');if(!outcome.ok)throw new AggregateError([outcome.cause,error],error.message);throw error;}
 try{retire();}catch(cause){if(!outcome.ok)throw new AggregateError([outcome.cause,cause],'COMPILER_OWNED_API_UNAVAILABLE check=retirement');throw fail('retirement');}
 if(!outcome.ok){releaseCompilerOwnedToolchain(use);throw outcome.cause;}
 active=outcome.token;return outcome.token;
}
export function currentCompilerOwnedApiPort(){if(!active)return;state(active);return active;}
export function compilerOwnedApiReference(port:CompilerOwnedApiPort){const row=state(port);current(row);return Object.freeze({apiURL:row.apiURL,apiDigest:row.apiDigest,currentnessDigest:row.currentnessDigest});}
/** Reprove the selected supplier before a caller can consider disk bytes.
 * The returned DATA is process-independent. The port and the observed build
 * identity are still nominal, and this does not attest the caller's inputs. */
export function reproveCompilerOwnedBuildSupplier(port: CompilerOwnedApiPort): CompilerOwnedBuildSupplier {
 const row = state(port);
 current(row);
 return row.buildSupplier;
}
/** Content identities of the API and executable used by an actual completed
 * build. Its existing before/after currentness checks have already run. A copy,
 * raw SDK result or retired port cannot supply this observation. */
export function compilerOwnedBuildSupplier(result: object): CompilerOwnedBuildSupplier | undefined {
 const port = completedBuilds.get(result);
 if (!port || port !== active) return undefined;
 const row = records.get(port);
 return row?.phase === 'open' && !row.lost ? row.buildSupplier : undefined;
}
async function invoke<T>(port:CompilerOwnedApiPort,use:(value:Library)=>Promise<T>,ownedBuildOperation=false):Promise<T>{
 const row=state(port);if(row.pending>=8)throw fail('busy');current(row);row.pending++;
 let result:{readonly ok:true;readonly value:T}|{readonly ok:false;readonly cause:unknown};
 try{try{result={ok:true,value:await use(row.library)};}catch(cause){result={ok:false,cause};}
  try{current(row);}catch(cause){
   if(!result.ok){
    const error=new AggregateError([result.cause,cause],'COMPILER_OWNED_API_UNAVAILABLE check=currentness');
    if(ownedBuildOperation)try{rememberCompilerOwnedBuildCurrentnessFailure(error,result.cause);}catch{/* Never replace the actual aggregate/refusal. */}
    throw error;
   }
   throw cause;
  }
  if(!result.ok)throw result.cause;
  if (ownedBuildOperation && result.value && typeof result.value === 'object' && row.phase === 'open') {
   completedBuilds.set(result.value, port);
  }
  return result.value;
 }finally{row.pending--;drained(row);}
}
export function buildWithCompilerOwnedApi<T extends Esbuild.BuildOptions>(port:CompilerOwnedApiPort,options:T&{[K in Exclude<keyof T,keyof Esbuild.BuildOptions>]:never}):Promise<Esbuild.BuildResult<T>>{return invoke(port,async value=>{
 try{return await value.build<T>(options);}catch(cause){
  // Diagnostic only: private issued identity, never a new executable selector.
  try{const row=records.get(port);if(row?.library===value)rememberCompilerOwnedBuildFailure(cause,row.executable);}catch{/* Preserve the actual build failure. */}
  throw cause;
 }
},true);}
export function transformWithCompilerOwnedApi(port:CompilerOwnedApiPort,input:string|Uint8Array,options?:Esbuild.TransformOptions){return invoke(port,value=>value.transform(input,options));}
export function transformWithCompilerOwnedApiSync(port:CompilerOwnedApiPort,input:string|Uint8Array,options?:Esbuild.TransformOptions){
 const row=state(port);current(row);let result:{readonly ok:true;readonly value:Esbuild.TransformResult}|{readonly ok:false;readonly cause:unknown};
 try{result={ok:true,value:row.library.transformSync(input,options)};}catch(cause){result={ok:false,cause};}
 try{current(row);}catch(cause){if(!result.ok)throw new AggregateError([result.cause,cause],'COMPILER_OWNED_API_UNAVAILABLE check=currentness');throw cause;}
 if(!result.ok)throw result.cause;return result.value;
}
export async function contextWithCompilerOwnedApi<T extends Esbuild.BuildOptions>(port:CompilerOwnedApiPort,options:T&{[K in Exclude<keyof T,keyof Esbuild.BuildOptions>]:never}):Promise<Esbuild.BuildContext<T>>{
 const row=state(port);if(row.contexts>=8)throw fail('busy');row.contexts++;let context:Esbuild.BuildContext<T>;
 try{context=await invoke(port,value=>value.context<T>(options));}catch(cause){row.contexts--;drained(row);throw cause;}
 let closing:Promise<void>|undefined,closed=false;const pending=new Set<Promise<unknown>>();
 const accepted=<V>(use:()=>Promise<V>,build=false):Promise<V>=>{if(closed||closing)return Promise.reject(fail('closed'));const work=invoke(port,use,build);pending.add(work);void work.then(()=>pending.delete(work),()=>pending.delete(work));return work;};
 return Object.freeze({
  rebuild:()=>accepted(()=>context.rebuild(),true),
  cancel:()=>accepted(()=>context.cancel()),
  watch:()=>Promise.reject(fail('unsupported')),
  serve:()=>Promise.reject(fail('unsupported')),
  dispose(){closing??=(async()=>{await Promise.allSettled([...pending]);current(row);await context.dispose();current(row);closed=true;row.contexts--;drained(row);})();return closing;},
 });
}
/** Canonical issuer retirement only. This asks the genuine selected library to
 * stop its own service; it is NOT a child join or permission to release storage.
 * The issuer must separately await the actual ChildProcess close event before
 * closing this port/writer. No PID, signal, override or callback is accepted. */
export async function stopCompilerOwnedApiService(port:CompilerOwnedApiPort):Promise<void>{
 const row=state(port);if(row.pending||row.contexts)throw fail('busy');
 const stop=own(row.library,'stop');if(typeof stop!=='function')throw fail('api');
 row.phase='closing';await Reflect.apply(stop,row.library,[]);
}
export function closeCompilerOwnedApiPort(port:CompilerOwnedApiPort):Promise<void>{
 const row=records.get(port);if(!row)return Promise.reject(fail('input'));if(row.closing)return row.closing;row.phase='closing';
 row.closing=(async()=>{if(row.pending||row.contexts){row.drained??=new Promise<void>(resolve=>{row.drain=resolve;});await row.drained;}releaseCompilerOwnedToolchain(row.use);row.phase='closed'; // Keep active sticky: closed owned port cannot use ambient API.
 })();return row.closing;
}

/** A genuine loaded port may supply only its original sealed API identity. */
export function compilerOwnedApiForCheckpoint(port:CompilerOwnedApiPort,seal:unknown,originalApiFile:string,version:string){
 const row=state(port);current(row);
 if(!isCompilerExecutionFileSeal(seal)||originalApiFile!==row.originalApiEntrypoint||version!==row.library.version||!seal.contains(originalApiFile)||!seal.matchesObservedBytes(originalApiFile,row.observedApiBytes))throw fail('source');
 function build<T extends Esbuild.BuildOptions>(options:T&{[K in Exclude<keyof T,keyof Esbuild.BuildOptions>]:never}){return buildWithCompilerOwnedApi(port,options);}
 return Object.freeze({version:row.library.version,build});
}
/** Original native stays a sealed DATA member. Only the genuine owned API
 * executes the checked private output; this is no original-bin spawn grant. */
export function compilerOwnedApiCheckpointAssets(port:CompilerOwnedApiPort,layout:CompilerInstallationLayout):readonly string[]{
 const row=state(port);current(row);
 const api=layout.packages.find(value=>value.name==='esbuild'&&value.root===dirname(dirname(row.originalApiEntrypoint))&&value.version===row.library.version);
 const binary=layout.packages.find(value=>value.name.startsWith('@esbuild/')&&value.root===dirname(dirname(row.originalNativePath))&&value.version===row.library.version);
 if(!api||!binary)throw fail('member');return Object.freeze([row.originalNativePath]);
}
/** Exact nominal private-file membership only. No prefix, supplied list or token
 * copy can qualify code loaded outside the installed package namespace. */
export function compilerOwnedApiSourceMatches(port:CompilerOwnedApiPort,url:string,bytes:string|Uint8Array){
 const row=records.get(port);if(!row||row.phase!=='open'||row.lost||url!==row.apiURL||Buffer.byteLength(bytes)!==row.observedApiBytes.byteLength)return false;
 return 'sha256:'+createHash('sha256').update(bytes).digest('hex')===row.apiDigest;
}
export function compilerOwnedApiContains(port:CompilerOwnedApiPort,url:string){const row=records.get(port);return Boolean(row&&row.phase==='open'&&!row.lost&&url===row.apiURL);}
export function compilerOwnedApiContainsToolchainAsset(port:CompilerOwnedApiPort,url:string){const row=records.get(port);return Boolean(row&&row.phase==='open'&&!row.lost&&url===pathToFileURL(row.executable).href);}
export function assertCompilerOwnedApiCurrent(port:CompilerOwnedApiPort){current(state(port));}
