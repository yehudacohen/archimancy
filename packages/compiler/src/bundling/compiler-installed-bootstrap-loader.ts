import {retainCompilerBootstrapFailurePhase} from './compiler-bootstrap-failure-phase.js';
import {compilerOwnedApiForCheckpoint,type CompilerOwnedApiPort} from './compiler-owned-api-port.js';
import {createRequire,isBuiltin,registerHooks} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {isCompilerExecutionFileSeal} from './compiler-execution-file-seal.js';
import {assertCompilerExecutionToolchainAsset} from './compiler-execution-toolchain-assets.js';
import {fixedCompilerCheckpointBootstrapFile,importFixedCompilerCheckpointBootstrap,importFixedCompilerCheckpointApi} from './compiler-bootstrap-import.js';
import type {CompilerInstallationLayout} from './compiler-installation-layout.js';
import type {prepareCompilerExecutionUnitCheckpointCore} from './compiler-execution-unit-checkpoint-core.js';
import type {build as esbuildBuild} from 'esbuild';
type Core=typeof prepareCompilerExecutionUnitCheckpointCore;
type Program={prepareCompilerExecutionUnitCheckpointCore:Core;assertCompilerCheckpointBootstrapClosed:()=>void};
type Api={version:string;build:typeof esbuildBuild};
type BootstrapStep='hook-install'|'api-import'|'entry-import'|'entry-validate'|'guard-before'|'seal-before'|'checkpoint-call'|'guard-after'|'seal-after';
const failures=new WeakSet<Error>();
const fail=(check:BootstrapStep|'seal'|'busy'|'member'|'cache'|'format'|'source'|'program'|'version'|'install-incomplete'|'retirement-incomplete',options?:ErrorOptions)=>{const error=new Error(`COMPILER_INSTALLED_BOOTSTRAP_UNAVAILABLE check=${check}`,options);failures.add(error);return error;};
let selected=false;
const own=(value:unknown,key:string)=>value&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,key)?.value:undefined;
const program=(value:unknown):value is Program=>typeof own(value,'prepareCompilerExecutionUnitCheckpointCore')==='function'&&typeof own(value,'assertCompilerCheckpointBootstrapClosed')==='function';
const api=(value:unknown):value is Api=>typeof own(value,'version')==='string'&&typeof own(value,'build')==='function';
/** Exactly one proved bootstrap initialization per fresh compiler process.
 * The canonical bundle contains its TypeScript/first-party initialization;
 * only the exact sealed esbuild API is an external executable. Node-only
 * builtin require guard is part of that sealed producer's program. Unknown
 * code loads refuse BEFORE evaluation; cached API/entry without a load event
 * cannot stand in for observed bytes. No root-prefix/module-list exemption.
 *
 * During the trusted checkpoint body, Node resolution may inspect installed
 * package metadata; that permits no extra module load. The bundled require
 * guard withholds nonbuiltin runtime requires even if a CJS cache exists.
 * Actual Node hooks/library/native selection needs the focused component gate. */
export async function executeInstalledCompilerCheckpointBootstrap(seal:unknown,version:unknown,assets:(layout:CompilerInstallationLayout)=>readonly string[],ownedPort?:CompilerOwnedApiPort,applicationEntrypoint?:string,proofDeadlineMs?:number){
 if(!isCompilerExecutionFileSeal(seal)||typeof version!=='string'||typeof assets!=='function')throw fail('seal');
 if(selected)throw fail('busy');selected=true;
 const entry=fixedCompilerCheckpointBootstrapFile(),lookup=createRequire(import.meta.url);let apiFile:string;try{apiFile=lookup.resolve('esbuild');}catch{throw fail('member');}const entryURL=pathToFileURL(entry).href,apiURL=pathToFileURL(apiFile).href;
 if(!seal.contains(entry)||!seal.contains(apiFile))throw fail('member');
 assertCompilerExecutionToolchainAsset(entry);assertCompilerExecutionToolchainAsset(apiFile);await seal.assertCurrent();
 if((!ownedPort&&Object.hasOwn(lookup.cache,apiFile))||Object.hasOwn(lookup.cache,entry))throw fail('cache');
 let phase:'initialization'|'checkpoint'='initialization',refused=false,entryLoaded=false,apiLoaded=false;
 const deny=(check:'member'|'format'|'source'):never=>{refused=true;throw fail(check);};
 const allowed=(url:string)=>url===entryURL||url===apiURL;
 let retire:(()=>void)|undefined;let step:BootstrapStep='hook-install';
 let outcome:{readonly ok:true;readonly value:Awaited<ReturnType<Core>>}|{readonly ok:false;readonly cause:Error};
 try{
  const registration=registerHooks({
   resolve(specifier,context,next){const result=next(specifier,context);if(phase==='initialization'&&!isBuiltin(result.url)&&!allowed(result.url))return deny('member');return result;},
   load(url,context,next){
    if(isBuiltin(url))return next(url,context);if(!allowed(url))return deny('member');const result=next(url,context),format=own(result,'format'),raw=own(result,'source');
    if(url===entryURL?format!=='module':format!==undefined&&format!==null&&format!=='commonjs')return deny('format');
    const bytes=typeof raw==='string'?raw:raw instanceof ArrayBuffer?new Uint8Array(raw):ArrayBuffer.isView(raw)?new Uint8Array(raw.buffer,raw.byteOffset,raw.byteLength):undefined;
    if(bytes===undefined||Buffer.byteLength(bytes)>32*1024*1024||!seal.matchesObservedBytes(fileURLToPath(url),bytes))return deny('source');
    if(url===entryURL)entryLoaded=true;else apiLoaded=true;return result;
   },
  });const deregister=registration.deregister;if(typeof deregister!=='function')throw fail('install-incomplete');retire=()=>{Reflect.apply(deregister,registration,[]);};
  step='api-import';const library=ownedPort?compilerOwnedApiForCheckpoint(ownedPort,seal,apiFile,version):await importFixedCompilerCheckpointApi();
  step='entry-import';const loaded=await importFixedCompilerCheckpointBootstrap();step='entry-validate';
  if(refused||!entryLoaded||(!ownedPort&&!apiLoaded))throw fail('cache');if(!api(library)||library.version!==version)throw fail('version');if(!program(loaded))throw fail('program');
  const prepare=loaded.prepareCompilerExecutionUnitCheckpointCore,assertClosed=loaded.assertCompilerCheckpointBootstrapClosed,build=library.build;
  step='guard-before';assertClosed();step='seal-before';await seal.assertCurrent();phase='checkpoint';step='checkpoint-call';const result=await prepare(build,assets,undefined,applicationEntrypoint,proofDeadlineMs);step='guard-after';assertClosed();if(refused)throw fail('member');step='seal-after';await seal.assertCurrent();outcome={ok:true,value:result};
 }catch(cause){outcome={ok:false,cause:cause instanceof Error&&failures.has(cause)?cause:retainCompilerBootstrapFailurePhase(fail(step,{cause}),cause)};}
 // Retire the exact registration outside finally, retaining both closed causes
 // when work failed and loader retirement is also unconfirmed.
 if(!retire){const error=fail('install-incomplete');if(!outcome.ok)throw new AggregateError([outcome.cause,error],error.message);throw error;}
 try{retire();}catch{const error=fail('retirement-incomplete');if(!outcome.ok)throw new AggregateError([outcome.cause,error],error.message);throw error;}
 if(!outcome.ok)throw outcome.cause;return outcome.value;
}
