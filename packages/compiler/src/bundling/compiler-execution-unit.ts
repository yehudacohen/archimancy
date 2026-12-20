import {retainCompilerBootstrapFailurePhase} from './compiler-bootstrap-failure-phase.js';
import {currentCompilerOwnedApiPort,compilerOwnedApiReference,compilerOwnedApiCheckpointAssets,compilerOwnedApiContains,compilerOwnedApiContainsToolchainAsset,compilerOwnedApiSourceMatches,assertCompilerOwnedApiCurrent,type CompilerOwnedApiPort} from './compiler-owned-api-port.js';
import {executeInstalledCompilerCheckpointBootstrap} from './compiler-installed-bootstrap-loader.js';
import {observeCompilationPhase} from '../pipeline/compilation-observation.js';
import {compilerExecutionToolchainAssets} from './compiler-execution-toolchain-assets.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash,randomBytes} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,mkdir,open,readFile,realpath,rename,unlink,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {types} from 'node:util';
import {captureCompilerExecutionFileSeal,decodeCompilerExecutionFileManifest,type CompilerExecutionFileManifest} from './compiler-execution-file-seal.js';
import {decodeInstalledCompilerExecutionPublication,materializeInstalledCompilerBootstrap,joinInstalledCompilerCheckpoint} from './compiler-installed-execution-publication.js';
import {materializeCompilerPortableExecutionFiles} from './compiler-portable-execution-files.js';
import {compilerInstallationLayoutEntries,compilerInstallationPackageMetadata,observeCompilerInstallationLayout} from './compiler-installation-layout.js';
import {fixedCompilerExecutionUnitLocation} from './compiler-execution-unit-location.js';
import { defaultCompilerProofDeadlineMs, isCompilerProofDeadlineMs } from './compiler-proof-deadline.js';

export interface CompilerExecutionUnitReference {readonly digest:string;readonly manifestDigest:string;readonly layoutDigest:string;readonly tupleDigest:string;readonly files:number;}
export interface CompilerExecutionUnitOwner {readonly kind:'compiler-execution-unit-owner';}
const hashes=/^sha256:[a-f0-9]{64}$/u,sha=(value:string|Uint8Array)=>`sha256:${createHash('sha256').update(value).digest('hex')}`;
const failures=new WeakSet<Error>();
const fail=(check:'installation'|'manifest'|'layout'|'member'|'asset'|'currentness'|'closed'|'busy',options?:ErrorOptions)=>{const error=new Error(`COMPILER_EXECUTION_UNIT_UNAVAILABLE check=${check}`,options);failures.add(error);return error;};
/** Which open-time currentness check refused (closed names, no paths or contents). */
export const compilerExecutionUnitCurrentnessCauses=['manifest','tuple','reference-layout','reference-files','reference-sealed','seal-read'] as const;
export type CompilerExecutionUnitCurrentnessCause=typeof compilerExecutionUnitCurrentnessCauses[number];
const currentnessCauses=new WeakMap<Error,CompilerExecutionUnitCurrentnessCause>();
const currentness=(cause:CompilerExecutionUnitCurrentnessCause,options?:ErrorOptions)=>{const error=fail('currentness',options);currentnessCauses.set(error,cause);return error;};
/** @internal The closed currentness cause of an open refusal, if recorded. */
export function compilerExecutionUnitCurrentnessCause(error:unknown):CompilerExecutionUnitCurrentnessCause|undefined{return error instanceof Error?currentnessCauses.get(error):undefined;}
const records=new WeakMap<object,{localWarmStatIdentity?:true;layoutIdentity?:LayoutStatIdentity;reference:CompilerExecutionUnitReference;buildCacheIdentity:string;ownedPort?:CompilerOwnedApiPort;seal:Awaited<ReturnType<typeof captureCompilerExecutionFileSeal>>;modules:ReadonlySet<string>;toolchainAssets:ReadonlySet<string>;supplierRoots:ReadonlySet<string>;manifestFile:string;readonlyManifest:boolean;applicationEntrypoint:string;proofDeadlineMs:number;state:'open'|'closing';lost:boolean;pending?:Promise<void>;closing?:Promise<void>}>();
const checkpointCacheFixtureDirectory=new AsyncLocalStorage<string|null>();
const maximumCheckpointCacheBytes=16*1024*1024;
/** @internal Tests choose a disposable checkpoint manifest cache directory, or `null` to disable disk caching. */
export function withCompilerCheckpointCacheDirectory<T>(path:string|null,run:()=>Promise<T>):Promise<T>{return checkpointCacheFixtureDirectory.run(path,run);}
function compilerCheckpointCacheRoot():string|undefined{
 const selected=checkpointCacheFixtureDirectory.getStore();
 if(selected!==undefined)return selected&&isAbsolute(selected)&&resolve(selected)===selected?selected:undefined;
 // @environment user XDG_CACHE_HOME
 const xdg=process.env.XDG_CACHE_HOME;
 const directory=process.platform==='darwin'?join(homedir(),'Library','Caches'):xdg&&isAbsolute(xdg)?xdg:join(homedir(),'.cache');
 return resolve(directory,'archimancy','local','compiler-unit-checkpoint');
}
async function readCompilerCheckpointCache(cacheRoot:string,key:string):Promise<CompilerExecutionFileManifest|undefined>{
 const filePath=join(cacheRoot,key.slice(0,2),`${key}.json`);
 try{
  const stat=await lstat(filePath);const uid=process.geteuid?.();
  if(!stat.isFile()||stat.isSymbolicLink()||(uid!==undefined&&stat.uid!==uid)||stat.size<=0||stat.size>maximumCheckpointCacheBytes)return undefined;
  const parsed:unknown=JSON.parse(await readFile(filePath,'utf8'));
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return undefined;
  if(Reflect.get(parsed,'v')!==1||Reflect.get(parsed,'key')!==key)return undefined;
  return decodeCompilerExecutionFileManifest(Reflect.get(parsed,'manifest'));
 }catch{return undefined;}
}
async function writeCompilerCheckpointCache(cacheRoot:string,key:string,manifest:CompilerExecutionFileManifest):Promise<void>{
 const bucket=join(cacheRoot,key.slice(0,2)),filePath=join(bucket,`${key}.json`),tmpPath=`${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
 try{
  const payload=JSON.stringify({v:1,key,manifest});
  if(Buffer.byteLength(payload,'utf8')>maximumCheckpointCacheBytes)return;
  await mkdir(bucket,{recursive:true,mode:0o700});
  await writeFile(tmpPath,payload,{mode:0o600});
  await rename(tmpPath,filePath);
 }catch{await unlink(tmpPath).catch(()=>{});}
}
const inside=(root:string,path:string)=>{const p=relative(root,path);return p!=='..'&&!p.startsWith('../')&&!isAbsolute(p);};
// @environment user NODE_OPTIONS: Part of the compiler's cache key: changing it makes the next compile start without
//   reusing cached work.
// @environment user NODE_PATH: Part of the compiler's cache key: changing it makes the next compile start without
//   reusing cached work.
const tuple=()=>sha(JSON.stringify([process.execPath,process.versions.node,process.versions.modules,process.versions.v8,process.platform,process.arch,process.execArgv,process.cwd(),process.env.NODE_OPTIONS,process.env.NODE_PATH]));
export function snapshotCompilerExecutionUnitReference(value:unknown):CompilerExecutionUnitReference{
 if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).length!==5)throw fail('manifest');
 const row:Record<string,unknown>=Object.create(null);for(const key of ['digest','manifestDigest','layoutDigest','tupleDigest','files']){const d=Object.getOwnPropertyDescriptor(value,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))throw fail('manifest');row[key]=d.value;}
 const hash=(key:string)=>{const value=row[key];if(typeof value!=='string'||!hashes.test(value))throw fail('manifest');return value;};
 const files=row.files;if(typeof files!=='number'||!Number.isSafeInteger(files)||files<1||files>16384)throw fail('manifest');
 return Object.freeze({digest:hash('digest'),manifestDigest:hash('manifestDigest'),layoutDigest:hash('layoutDigest'),tupleDigest:hash('tupleDigest'),files});
}
async function manifestBytes(path:string,readonlyManifest=false){
 const before=await lstat(path);if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.geteuid?.()||(before.mode&(readonlyManifest?0o022:0o077))!==0||before.size>4*1024*1024||await realpath(path)!==path)throw fail('manifest');
 const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{
  const opened=await fd.stat();const same=(a:typeof before,b:typeof before)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.nlink===b.nlink&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
  if(!same(before,opened))throw fail('manifest');const bytes=Buffer.alloc(opened.size);let count=0;while(count<bytes.length){const row=await fd.read(bytes,count,bytes.length-count,count);if(!row.bytesRead)throw fail('manifest');count+=row.bytesRead;}
  if(!same(opened,await fd.stat())||!same(opened,await lstat(path))||await realpath(path)!==path)throw fail('manifest');return bytes;
 }finally{await fd.close();}
}
async function portableManifestAbsent(path:string){
 try{await lstat(path);return false;}catch(cause){if(cause&&typeof cause==='object'&&'code'in cause&&cause.code==='ENOENT')return true;throw fail('manifest');}
}
/** Fixed-location checkpoint manifest only, never a caller-provided root/list.
 * This nominal owner remains private/default-off. Missing/stale/unknown units
 * withhold warm eligibility. It must be re-proved before AND after app use.
 * A digest fixes expected identity; it is not an OS write lock or custody. */
export async function openCompilerExecutionUnit(applicationEntrypoint:string,expected?:CompilerExecutionUnitReference,options?:{readonly localWarmStatIdentity?:true; readonly proofDeadlineMs?:number}):Promise<CompilerExecutionUnitOwner>{
 let phase:'manifest'|'layout'|'asset'|'currentness'='manifest';
 let seal:Awaited<ReturnType<typeof captureCompilerExecutionFileSeal>>|undefined;
 try{
  const ownedPort=currentCompilerOwnedApiPort(),location=fixedCompilerExecutionUnitLocation(),original=expected&&snapshotCompilerExecutionUnitReference(expected),tupleDigest=tuple();
  const proofDeadlineMs=options?.proofDeadlineMs??defaultCompilerProofDeadlineMs;
  if(!isCompilerProofDeadlineMs(proofDeadlineMs))throw fail('installation');
  if(!isAbsolute(applicationEntrypoint)||resolve(applicationEntrypoint)!==applicationEntrypoint||inside(location.compilerPackageRoot,applicationEntrypoint))throw fail('installation');
  // Only an INITIAL absent portable member may select workspace legacy.
  // An ENOENT during a later descriptor/read/currentness check is a refusal,
  // never permission to switch manifests after observing the portable member.
  const portableAbsent=await portableManifestAbsent(location.portableManifestFile);
  if(portableAbsent&&location.shape!=='workspace')throw fail('manifest');
  const readonlyManifest=!portableAbsent,manifestFile=readonlyManifest?location.portableManifestFile:location.manifestFile;
  const raw=await manifestBytes(manifestFile,readonlyManifest);
  const manifestDigest=sha(raw),publication:unknown=JSON.parse(raw.toString('utf8'));
  if(original&&(original.manifestDigest!==manifestDigest||original.tupleDigest!==tupleDigest))throw currentness(original.manifestDigest!==manifestDigest?'manifest':'tuple');
  phase='layout';const layout=await observeCompilerInstallationLayout({...location,applicationEntrypoint,timeoutMs:proofDeadlineMs});
  const initialLayoutIdentity=options?.localWarmStatIdentity?await captureLayoutStatIdentity(compilerInstallationLayoutEntries(layout)):undefined;
  const installedStatic=publication&&typeof publication==='object'&&Object.getOwnPropertyDescriptor(publication,'schema')?.value==='compiler-portable-execution-files/v2';
  const metadata=new Set(layout.metadataFiles);
  const api=ownedPort&&compilerOwnedApiReference(ownedPort);
  const verifyCandidateManifest=async(candidate:ReturnType<typeof decodeCompilerExecutionFileManifest>,candidateAssets:ReadonlySet<string>)=>{
   if(layout.digest!==candidate.layoutDigest)throw fail('layout',{cause:new Error('COMPILER_EXECUTION_UNIT_LAYOUT_MISMATCH')});
   const candidateDeclared=new Set<string>();
   for(const row of candidate.files){const path=resolve(location.installationRoot,row.path);candidateDeclared.add(path);if(!metadata.has(path)&&!layout.packages.some(pkg=>pkg.contentRoots.some(member=>inside(member.root,path))))throw fail('member');}
   for(const asset of candidateAssets)if(!candidateDeclared.has(asset))throw fail('asset');
   const candidateSeal=await captureCompilerExecutionFileSeal(location.installationRoot,candidate,proofDeadlineMs);
   try{
    const sealDigest=candidateSeal.observation().digest;
    const digest=compilerExecutionUnitDigestForApi({manifestDigest,layoutDigest:layout.digest,tupleDigest},sealDigest,api);
    const reference=snapshotCompilerExecutionUnitReference({digest,manifestDigest,layoutDigest:layout.digest,tupleDigest,files:candidate.files.length+(ownedPort?4:0)});
    if(original&&JSON.stringify(original)!==JSON.stringify(reference))throw currentness(original.layoutDigest!==reference.layoutDigest?'reference-layout':original.files!==reference.files?'reference-files':'reference-sealed');
    return {seal:candidateSeal,sealDigest,reference};
   }catch(cause){await candidateSeal.close();throw cause;}
  };
  let manifest:ReturnType<typeof decodeCompilerExecutionFileManifest>;
  let verifiedFromCache:{readonly seal:Awaited<ReturnType<typeof captureCompilerExecutionFileSeal>>;readonly sealDigest:string;readonly reference:CompilerExecutionUnitReference;readonly toolchainAssets:ReadonlySet<string>}|undefined;
  if(installedStatic){
   // Explicit v2 only. Malformed/new/removed publications never fall back to a
   // different protocol. First-party bootstrap is proved BEFORE loading the
   // static checkpoint or evaluating any application code.
   const published=decodeInstalledCompilerExecutionPublication(publication),bootstrap=materializeInstalledCompilerBootstrap(published,location.installationRoot,layout,compilerInstallationPackageMetadata(layout),{version:process.versions.node,modules:process.versions.modules,v8:process.versions.v8,platform:process.platform,arch:process.arch});
   const bootstrapSeal=await captureCompilerExecutionFileSeal(location.installationRoot,bootstrap,proofDeadlineMs);
   try{
    const compiler:unknown=JSON.parse((await manifestBytes(resolve(location.compilerPackageRoot,'package.json'),true)).toString('utf8'));
    const field=(value:unknown,key:string)=>value&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,key)?.value:undefined;
    const expectedVersion=published.packages.find(pkg=>pkg.name==='esbuild')?.version;
    if(field(compiler,'name')!=='@archimancy/compiler'||field(field(compiler,'dependencies'),'esbuild')!==expectedVersion)throw fail('asset');
    // The checkpoint invokes esbuild: retain its pre-invocation native policy,
    // including on a fresh installation whose original bin is writable.
    const assets=ownedPort?(selected:typeof layout)=>compilerOwnedApiCheckpointAssets(ownedPort,selected):compilerExecutionToolchainAssets;
    const expectedAssets=new Set(assets(layout));await bootstrapSeal.assertCurrent();
    const cacheRoot=compilerCheckpointCacheRoot();
    const cacheKey=cacheRoot?createHash('sha256').update(JSON.stringify(['compiler-unit-checkpoint-cache/v1',manifestDigest,layout.digest,bootstrapSeal.observation().digest,tupleDigest,expectedVersion,api?[api.apiURL,api.apiDigest]:null,location.installationRoot])).digest('hex'):undefined;
    let cachedCandidate:ReturnType<typeof decodeCompilerExecutionFileManifest>|undefined;
    if(options?.localWarmStatIdentity&&cacheRoot&&cacheKey){
     const cachedActual=await readCompilerCheckpointCache(cacheRoot,cacheKey);
     if(cachedActual){
      let candidateSeal:Awaited<ReturnType<typeof captureCompilerExecutionFileSeal>>|undefined;
      try{
       const joined=joinInstalledCompilerCheckpoint(bootstrap,cachedActual);
       const verified=await verifyCandidateManifest(joined,expectedAssets);
       candidateSeal=verified.seal;
       await bootstrapSeal.assertCurrent();
       cachedCandidate=joined;
       verifiedFromCache={...verified,toolchainAssets:expectedAssets};
       candidateSeal=undefined;
      }catch{await candidateSeal?.close();}
     }
    }
    if(cachedCandidate){manifest=cachedCandidate;}
    else{
     const actual=await executeInstalledCompilerCheckpointBootstrap(bootstrapSeal,expectedVersion,assets,ownedPort,applicationEntrypoint,proofDeadlineMs);await bootstrapSeal.assertCurrent();
     manifest=joinInstalledCompilerCheckpoint(bootstrap,actual.manifest);
     if(cacheRoot&&cacheKey)await writeCompilerCheckpointCache(cacheRoot,cacheKey,actual.manifest);
    }
   }finally{await bootstrapSeal.close();}
  }else manifest=readonlyManifest?decodeCompilerExecutionFileManifest(materializeCompilerPortableExecutionFiles(publication,location.installationRoot,layout,compilerInstallationPackageMetadata(layout),{version:process.versions.node,modules:process.versions.modules,v8:process.versions.v8,platform:process.platform,arch:process.arch})):decodeCompilerExecutionFileManifest(publication);
  let toolchainAssets:ReadonlySet<string>,sealDigest:string,reference:CompilerExecutionUnitReference;
  if(verifiedFromCache){
   seal=verifiedFromCache.seal;toolchainAssets=verifiedFromCache.toolchainAssets;sealDigest=verifiedFromCache.sealDigest;reference=verifiedFromCache.reference;
   if(!readonlyManifest&&!await portableManifestAbsent(location.portableManifestFile))throw fail('currentness');
  }else{
   // The installed layout differs from the one the unit's manifest was made for.
   if(layout.digest!==manifest.layoutDigest)throw fail('layout',{cause:new Error('COMPILER_EXECUTION_UNIT_LAYOUT_MISMATCH')});
   // A manifest cannot turn application/tmp files into supplier members. Only
   // maintained published package content or exact package metadata is allowed.
   for(const row of manifest.files){const path=resolve(location.installationRoot,row.path);if(!metadata.has(path)&&!layout.packages.some(pkg=>pkg.contentRoots.some(member=>inside(member.root,path))))throw fail('member');}
   phase='asset';const declared=new Set(manifest.files.map(row=>resolve(location.installationRoot,row.path)));toolchainAssets=new Set(ownedPort?compilerOwnedApiCheckpointAssets(ownedPort,layout):compilerExecutionToolchainAssets(layout));for(const asset of toolchainAssets)if(!declared.has(asset))throw fail('asset');
   phase='currentness';try{seal=await captureCompilerExecutionFileSeal(location.installationRoot,manifest,proofDeadlineMs);}catch(cause){throw currentness('seal-read',{cause});}
   if(!readonlyManifest&&!await portableManifestAbsent(location.portableManifestFile))throw fail('currentness');
   sealDigest=seal.observation().digest;
   const digest=compilerExecutionUnitDigestForApi({manifestDigest,layoutDigest:layout.digest,tupleDigest},sealDigest,api);
   reference=snapshotCompilerExecutionUnitReference({digest,manifestDigest,layoutDigest:layout.digest,tupleDigest,files:manifest.files.length+(ownedPort?4:0)});
   if(original&&JSON.stringify(original)!==JSON.stringify(reference))throw currentness(original.layoutDigest!==reference.layoutDigest?'reference-layout':original.files!==reference.files?'reference-files':'reference-sealed');
  }
  const originalParts:unknown[]=[manifestDigest,layout.digest,tupleDigest,sealDigest];
  // A later publisher lease changes API currentness (including its lock), but
  // keeps the exact sealed installation, fixed API location and API bytes.
  // Cache identity is DATA only. Keep the complete original reference below.
  const buildCacheIdentity=sha(JSON.stringify(['compiler-execution-unit-build-cache/v1',...originalParts,api?[api.apiURL,api.apiDigest]:null]));
  const layoutIdentity=initialLayoutIdentity&&await sameLayoutStatIdentity(initialLayoutIdentity)?initialLayoutIdentity:undefined;
  const token=Object.freeze({kind:'compiler-execution-unit-owner' as const}),held=seal;seal=undefined;
  records.set(token,{...(options?.localWarmStatIdentity?{localWarmStatIdentity:true as const}:{}),...(layoutIdentity?{layoutIdentity}:{}),reference,buildCacheIdentity,...(ownedPort?{ownedPort}:{}),seal:held,modules:new Set(manifest.files.filter(row=>row.module).map(row=>resolve(location.installationRoot,row.path))),toolchainAssets,supplierRoots:new Set(layout.packages.map(pkg=>pkg.root)),manifestFile,readonlyManifest,applicationEntrypoint,proofDeadlineMs,state:'open',lost:false});return token;
 }catch(cause){await seal?.close();throw cause instanceof Error&&failures.has(cause)?cause:retainCompilerBootstrapFailurePhase(fail(phase,{cause}),cause);}
}
/** @internal Pure digest derivation shared between unit open and verified local cache rebinding. */
export function compilerExecutionUnitDigestForApi(
  reference:Pick<CompilerExecutionUnitReference,'manifestDigest'|'layoutDigest'|'tupleDigest'>,
  sealDigest:string,
  api?:Readonly<{apiURL:string;apiDigest:string;currentnessDigest:string}>,
){
  const parts:unknown[]=[reference.manifestDigest,reference.layoutDigest,reference.tupleDigest,sealDigest];
  if(api)parts.push(api);
  return sha(JSON.stringify(parts));
}
export function compilerExecutionUnitReference(owner:CompilerExecutionUnitOwner){const record=records.get(owner);if(record?.state!=='open'||record.lost)throw fail('closed');return record.reference;}
/** @internal Seal digest of an open unit; paired with a live owned-API lease when restoring a verified cache hit. */
export function compilerExecutionUnitSealDigest(owner:CompilerExecutionUnitOwner){const record=records.get(owner);if(record?.state!=='open'||record.lost)throw fail('closed');return record.seal.observation().digest;}
/** Cache namespace for a real current unit. Callers must still reprove the
 * original owner and loaded API before considering cache contents. */
export function compilerExecutionUnitBuildCacheIdentity(owner:CompilerExecutionUnitOwner){const record=records.get(owner);if(record?.state!=='open'||record.lost)throw fail('closed');return record.buildCacheIdentity;}
/** Exact canonical file URL only, never prefix membership or a duck-typed grant. */
export function compilerExecutionUnitContains(owner:CompilerExecutionUnitOwner|undefined,url:string){
 const record=owner&&records.get(owner);if(record?.state!=='open'||record.lost)return false;
 try{const parsed=new URL(url);return parsed.protocol==='file:'&&!parsed.search&&!parsed.hash&&((record.ownedPort&&compilerOwnedApiContains(record.ownedPort,url))||record.modules.has(fileURLToPath(parsed))&&record.seal.contains(fileURLToPath(parsed)));}catch{return false;}
}
/** Exact sealed maintained helper for metadata lookup ONLY, never a module
 * grant or permission to execute. Unknown assets and copied owners stay false. */
export function compilerExecutionUnitContainsToolchainAsset(owner:CompilerExecutionUnitOwner|undefined,url:string){
 const record=owner&&records.get(owner);if(record?.state!=='open'||record.lost)return false;
 try{const parsed=new URL(url),path=fileURLToPath(parsed);return parsed.protocol==='file:'&&!parsed.search&&!parsed.hash&&((record.ownedPort&&compilerOwnedApiContainsToolchainAsset(record.ownedPort,url))||record.toolchainAssets.has(path)&&record.seal.contains(path));}catch{return false;}
}
/** Exact direct resolve-only self-edge from the sealed owned compiler API to
 * its own sealed native executable (e.g. lazy service boot after a cached unit
 * checkpoint). Never authorizes loading the executable or any other edge. */
export function compilerExecutionUnitOwnedToolchainResolveEdge(owner:CompilerExecutionUnitOwner|undefined,parent:string,specifier:string,target:string){
 const record=owner&&records.get(owner);if(record?.state!=='open'||record.lost||!record.ownedPort)return false;
 try{const parsedParent=new URL(parent),parsedTarget=new URL(target);return parsedParent.protocol==='file:'&&!parsedParent.search&&!parsedParent.hash&&parsedTarget.protocol==='file:'&&!parsedTarget.search&&!parsedTarget.hash&&specifier===target&&compilerOwnedApiContains(record.ownedPort,parent)&&compilerOwnedApiContainsToolchainAsset(record.ownedPort,target);}catch{return false;}
}
function withinSupplierPackage(roots:ReadonlySet<string>,path:string){let parent=dirname(path);for(let depth=0;depth<128;depth++){if(roots.has(parent))return true;const next=dirname(parent);if(next===parent)return false;parent=next;}return true;}
/** Known supplier code without a closed asset contract is NOT a file grant.
 * Its actual load must withhold warm eligibility, even with readable JS bytes. */
export function compilerExecutionUnitHasUnqualifiedCode(owner:CompilerExecutionUnitOwner|undefined,url:string){
 const record=owner&&records.get(owner);if(record?.state!=='open'||record.lost)return false;
 try{const parsed=new URL(url),path=fileURLToPath(parsed);return parsed.protocol==='file:'&&!parsed.search&&!parsed.hash&&/\.(?:[cm]?js|json)$/u.test(path)&&withinSupplierPackage(record.supplierRoots,path)&&!record.modules.has(path);}catch{return false;}
}
/** Passive classification of the SAME refused coordinate. No file read,
 * pathname projection, new membership or executable-asset grant. */
export function compilerExecutionUnitUnqualifiedCodeObservation(owner:CompilerExecutionUnitOwner|undefined,url:string):'sealed-asset'|'unlisted'|undefined{
 const record=owner&&records.get(owner);if(record?.state!=='open'||record.lost||record.pending)return;
 try{if(!compilerExecutionUnitHasUnqualifiedCode(owner,url))return;
  return record.seal.contains(fileURLToPath(url))?'sealed-asset':'unlisted';
 }catch{return;}
}
export function compilerExecutionUnitSourceMatches(owner:CompilerExecutionUnitOwner|undefined,url:string,bytes:string|Uint8Array){const record=owner&&records.get(owner);if(record?.state!=='open'||record.lost)return false;try{return record.ownedPort&&compilerOwnedApiSourceMatches(record.ownedPort,url,bytes)||compilerExecutionUnitContains(owner,url)&&record.seal.matchesObservedBytes(fileURLToPath(url),bytes);}catch{return false;}}
export async function assertCompilerExecutionUnitCurrent(owner:CompilerExecutionUnitOwner){
 const record=records.get(owner);if(record?.state!=='open')throw fail('closed');if(record.lost)throw fail('currentness');if(record.pending)throw fail('busy');
 record.pending=observeCompilationPhase('compiler-unit-proof',async()=>{
  if(record.ownedPort)assertCompilerOwnedApiCurrent(record.ownedPort);
  const location=fixedCompilerExecutionUnitLocation();if(!record.readonlyManifest&&!await portableManifestAbsent(location.portableManifestFile))throw fail('currentness');if(tuple()!==record.reference.tupleDigest||sha(await manifestBytes(record.manifestFile,record.readonlyManifest))!==record.reference.manifestDigest)throw fail('currentness');
  // Local development warm path only: an unchanged stat identity (device,
  // inode, size, mtime and ctime of every entry the last full walk observed)
  // stands for the layout. Any missing, changed or unreadable entry falls back
  // to the full walks. The cold start, releases, packaging and every other
  // target always walk the full layout.
  const identity=record.layoutIdentity;
  const reused=record.localWarmStatIdentity&&identity?await observeCompilationPhase('compiler-unit-layout-identity',()=>sameLayoutStatIdentity(identity)):false;
  // Record the reuse decision in the observation (closed names only).
  if(record.localWarmStatIdentity)await observeCompilationPhase(reused?'compiler-unit-layout-identity-applied':identity?'compiler-unit-layout-identity-changed':'compiler-unit-layout-identity-absent',async()=>{});
  if(!reused){
   const before=await observeCompilationPhase('compiler-unit-layout',()=>observeCompilerInstallationLayout({...location,applicationEntrypoint:record.applicationEntrypoint,timeoutMs:record.proofDeadlineMs}));if(before.digest!==record.reference.layoutDigest)throw fail('layout');
   const captured=record.localWarmStatIdentity?await captureLayoutStatIdentity(compilerInstallationLayoutEntries(before)):undefined;
   await observeCompilationPhase('compiler-unit-files',()=>record.seal.assertCurrent());
   const after=await observeCompilationPhase('compiler-unit-layout',()=>observeCompilerInstallationLayout({...location,applicationEntrypoint:record.applicationEntrypoint,timeoutMs:record.proofDeadlineMs}));if(after.digest!==record.reference.layoutDigest||record.state!=='open'||!record.readonlyManifest&&!await portableManifestAbsent(location.portableManifestFile))throw fail('currentness');
   // The identity becomes the reference only when it held across a full walk
   // that matched the reference layout.
   delete record.layoutIdentity;
   if(captured&&await sameLayoutStatIdentity(captured))record.layoutIdentity=captured;
  }else{
   await observeCompilationPhase('compiler-unit-files',()=>record.seal.assertCurrent());
   if(!identity||record.state!=='open'||!record.readonlyManifest&&!await portableManifestAbsent(location.portableManifestFile)||!await sameLayoutStatIdentity(identity))throw fail('currentness');
  }
  if(record.ownedPort)assertCompilerOwnedApiCurrent(record.ownedPort);
 }).catch(()=>{record.lost=true;throw fail('currentness');}).finally(()=>{delete record.pending;});await record.pending;
}
export function closeCompilerExecutionUnit(owner:CompilerExecutionUnitOwner):Promise<void>{const record=records.get(owner);if(!record)return Promise.resolve();if(record.closing)return record.closing;record.state='closing';record.closing=(async()=>{await record.pending?.catch(()=>{});await record.seal.close();records.delete(owner);})();return record.closing;}

/** Stat identity of every entry a full layout walk observed. Equality needs
 * all of device, inode, size, mtime and ctime (nanoseconds) for every present
 * entry, and every entry the walk found absent must still be absent. */
type LayoutStatIdentity=readonly Readonly<{path:string;absent:true}|{path:string;dev:bigint;ino:bigint;size:bigint;mtimeNs:bigint;ctimeNs:bigint}>[];
const absentEntry=(cause:unknown)=>!!cause&&typeof cause==='object'&&Reflect.get(cause,'code')==='ENOENT';
async function captureLayoutStatIdentity(paths:readonly string[]):Promise<LayoutStatIdentity|undefined>{
 if(!paths.length||paths.length>65536)return undefined;
 const rows:LayoutStatIdentity[number][]=new Array<LayoutStatIdentity[number]>(paths.length);
 let next=0,failed=false;
 const worker=async()=>{
  while(!failed&&next<paths.length){
   const index=next++,path=paths[index];if(!path){failed=true;return;}
   try{const stat=await lstatBigint(path);rows[index]=Object.freeze({path,dev:stat.dev,ino:stat.ino,size:stat.size,mtimeNs:stat.mtimeNs,ctimeNs:stat.ctimeNs});}
   catch(cause){if(!absentEntry(cause)){failed=true;return;}rows[index]=Object.freeze({path,absent:true as const});}
  }
 };
 await Promise.all(Array.from({length:Math.min(32,paths.length)},()=>worker()));
 return failed?undefined:Object.freeze(rows);
}
const lstatBigint=(path:string)=>lstat(path,{bigint:true});
/** @internal Exported for the identity test; a doubt is never a match. */
export async function sameLayoutStatIdentity(identity:LayoutStatIdentity):Promise<boolean>{
 if(!identity.length)return false;
 let next=0,matched=true;
 const worker=async()=>{
  while(matched&&next<identity.length){
   const row=identity[next++];if(!row){matched=false;return;}
   let stat:Awaited<ReturnType<typeof lstatBigint>>;
   try{stat=await lstatBigint(row.path);}catch(cause){if('absent'in row&&absentEntry(cause))continue;matched=false;return;}
   if('absent'in row||stat.dev!==row.dev||stat.ino!==row.ino||stat.size!==row.size||stat.mtimeNs!==row.mtimeNs||stat.ctimeNs!==row.ctimeNs){matched=false;return;}
  }
 };
 await Promise.all(Array.from({length:Math.min(32,identity.length)},()=>worker()));
 return matched;
}
/** @internal Exported for the identity test. */
export {captureLayoutStatIdentity};
