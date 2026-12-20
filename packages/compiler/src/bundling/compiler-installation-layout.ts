import {createHash} from 'node:crypto';
import {constants,type Stats} from 'node:fs';
import {lstat,open,opendir,readlink,realpath} from 'node:fs/promises';
import {createRequire,findPackageJSON} from 'node:module';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isNativeError,isProxy} from 'node:util/types';
import type {CompilerInstallationPackageContent} from './compiler-installation-content.js';

export interface CompilerInstallationLayout {
 readonly executionClosureQualified:false;readonly digest:string;
 readonly packages:readonly Readonly<{name:string;version:string;root:string;contentRoots:readonly CompilerInstallationPackageContent[]}>[];
 readonly metadataFiles:readonly string[];readonly namespaceCount:number;readonly namespaceEntries:number;
}
export interface CompilerInstallationPackageMetadata {readonly root:string;readonly bytes:number;readonly sha256:string;}
const layoutMetadata=new WeakMap<CompilerInstallationLayout,readonly CompilerInstallationPackageMetadata[]>();
const layoutEntries=new WeakMap<CompilerInstallationLayout,readonly string[]>();
/** Every path the walk that issued this layout stated or listed. */
export function compilerInstallationLayoutEntries(layout:CompilerInstallationLayout):readonly string[]{
 const entries=layoutEntries.get(layout);if(!entries)throw fail('root');return entries;
}
/** Bytes from the SAME descriptor-bound metadata reads that issued this layout.
 * A shape copy cannot supply package-baseline metadata to portable publication. */
export function compilerInstallationPackageMetadata(layout:CompilerInstallationLayout){const rows=layoutMetadata.get(layout);if(!rows)throw new Error('COMPILER_INSTALLATION_LAYOUT_UNAVAILABLE check=package');return rows;}
export type CompilerInstallationLayoutFailurePhase='unknown'|'input'|'root'|'package-selection'|'package-metadata'|'package-content'|'dependency-resolution'|'dependency-screen'|'complete';
type LayoutFailureCheck='root'|'capacity'|'timeout'|'link'|'ownership'|'changed'|'package'|'dependency'|'workspace-files'|'application-overlap';
type LayoutFailureSystemCode='EACCES'|'EPERM'|'ENOENT'|'ENOTDIR'|'ELOOP'|'EIO'|'EBADF'|'EMFILE'|'ENFILE'|'ENOMEM'|'EINVAL'|'ENAMETOOLONG'|'EISDIR';
/** Source-issued diagnostic DATA only. No path/message/cause or proof authority. */
export interface CompilerInstallationLayoutFailureObservation {
 readonly check:LayoutFailureCheck;readonly phase:CompilerInstallationLayoutFailurePhase;readonly osCode:LayoutFailureSystemCode|null;
 readonly diagnosticOnly:true;readonly classificationAuthoritative:false;
}
/** Companion DATA for the SAME issued failure observation. Counters and
 * operation labels do not identify paths or confer layout/runtime authority. */
export type CompilerInstallationLayoutFailureOperation='unknown'|'root-stat'|'root-canonical'|'ancestor-stat'|'ancestor-link'|'member-stat'|'member-open'|'member-descriptor'|'member-canonical'|'member-close'|'metadata-stat'|'metadata-open'|'metadata-descriptor'|'metadata-read'|'metadata-close'|'directory-open'|'directory-read'|'directory-close'|'namespace-stat'|'namespace-link'|'namespace-member-stat'|'namespace-member-link'|'namespace-recheck'|'workspace-member-stat'|'package-member-stat'|'dependency-require'|'dependency-paths'|'dependency-package-json';
export interface CompilerInstallationLayoutFailureOperationObservation {
 readonly operation:CompilerInstallationLayoutFailureOperation;readonly packageOrdinal:number|null;
 readonly namespaceCount:number;readonly namespaceEntries:number;
 readonly diagnosticOnly:true;readonly classificationAuthoritative:false;
}
const failureOperationObservations=new WeakMap<object,CompilerInstallationLayoutFailureOperationObservation>();
/** Only the exact Source-issued observation object supplies companion DATA.
 * Copies, Errors, DTOs and proxies do not issue operation observations. */
export function compilerInstallationLayoutFailureOperationObservation(observation:unknown):CompilerInstallationLayoutFailureOperationObservation|undefined{
 return observation!==null&&typeof observation==='object'?failureOperationObservations.get(observation):undefined;
}
const failureObservations=new WeakMap<object,CompilerInstallationLayoutFailureObservation>();
export function compilerInstallationLayoutFailureObservation(cause:unknown):CompilerInstallationLayoutFailureObservation|undefined{
 return cause!==null&&typeof cause==='object'?failureObservations.get(cause):undefined;
}
const failures=new WeakSet<Error>();
const fail=(check:LayoutFailureCheck)=>{const error=new Error(`COMPILER_INSTALLATION_LAYOUT_UNAVAILABLE check=${check}`);failures.add(error);failureObservations.set(error,Object.freeze({check,phase:'unknown',osCode:null,diagnosticOnly:true,classificationAuthoritative:false}));return error;};
function rememberLayoutFailure(error:Error,phase:CompilerInstallationLayoutFailurePhase,osCode:LayoutFailureSystemCode|null,location?:CompilerInstallationLayoutFailureOperationObservation):Error{
 const first=failureObservations.get(error);if(first?.phase==='unknown'){
  const issued=Object.freeze({...first,phase,osCode});failureObservations.set(error,issued);
  failureOperationObservations.set(issued,location??Object.freeze({operation:'unknown',packageOrdinal:null,namespaceCount:0,namespaceEntries:0,diagnosticOnly:true,classificationAuthoritative:false}));
 }return error;
}
function ownNativeErrorCode(cause:unknown):unknown{
 if(isProxy(cause)||!isNativeError(cause))return undefined;
 return Object.getOwnPropertyDescriptor(cause,'code')?.value;
}
function layoutFailureSystemCode(cause:unknown):LayoutFailureSystemCode|null{
 const value=ownNativeErrorCode(cause);
 switch(value){case'EACCES':case'EPERM':case'ENOENT':case'ENOTDIR':case'ELOOP':case'EIO':case'EBADF':case'EMFILE':case'ENFILE':case'ENOMEM':case'EINVAL':case'ENAMETOOLONG':case'EISDIR':return value;default:return null;}
}
const inside=(root:string,path:string)=>{const p=relative(root,path);return p!=='..'&&!p.startsWith('../')&&!isAbsolute(p);};
const same=(a:Stats,b:Stats)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.size===b.size&&a.nlink===b.nlink&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
// Digest identity. Link count and ctime change when another installation
// hard-links the same shared package-cache inode, without any byte or entry
// changing, so they are not part of the layout identity (the read-time race
// checks above still compare them).
const identity=(s:Stats)=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.size,s.mtimeMs];
const nameOK=(name:string)=>/^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+$/u.test(name)&&!['.','..','node_modules'].includes(name);
const metadataConcurrency=16;
/** Each finite batch joins ALL observations before ordered consumption or
 * failure. This changes scheduling only: no path/identity result is cached,
 * no future batch starts after refusal, and transcript order remains fixed. */
async function observeMetadataInOrder<T,R>(members:readonly T[],observe:(member:T)=>Promise<R>,consume:(member:T,row:R)=>Promise<void>|void):Promise<void>{
 for(let start=0;start<members.length;start+=metadataConcurrency){
  const batch=members.slice(start,start+metadataConcurrency),rows=await Promise.allSettled(batch.map(member=>observe(member)));
  for(let index=0;index<rows.length;index++){
   const row=rows[index];if(!row)throw fail('changed');if(row.status==='rejected')throw row.reason;
   const member=batch[index];if(member===undefined)throw fail('changed');await consume(member,row.value);
  }
 }
}
/** Data-only inventory. Default Node package lookup selects directories, never
 * infers module format or evaluates a package. The nominal issuer must supply
 * its fixed compiler/install root, bind the whole content digest and retain the
 * ORIGINAL cold identity; caller-selected rows cannot issue a loader exemption. */
export async function observeCompilerInstallationLayout(input:{readonly compilerPackageRoot:string;readonly installationRoot:string;readonly applicationEntrypoint:string;readonly timeoutMs?:number}):Promise<CompilerInstallationLayout>{
 // Every entry whose stat or listing enters this walk's digest; the Local
 // warm stat identity covers exactly these (ancestors and the root only
 // canonicalize paths and are not recorded).
 const observedEntries=new Set<string>();
 const observedLstat=(path:string)=>{observedEntries.add(path);return lstat(path);};
 const packageMetadata:CompilerInstallationPackageMetadata[]=[];
 // The isolated layout checks load this reader with Node built-ins only.
 const root=input.installationRoot,compiler=input.compilerPackageRoot,app=input.applicationEntrypoint,timeout=input.timeoutMs??30_000;
 if(![root,compiler,app].every(p=>typeof p==='string'&&isAbsolute(p)&&resolve(p)===p&&p!=='/')||!inside(root,compiler)
  ||!Number.isSafeInteger(timeout)||timeout<1||timeout>120_000)throw rememberLayoutFailure(fail('root'),'input',null);
 const until=performance.now()+timeout,hash=createHash('sha256'),packages=new Map<string,CompilerInstallationLayout['packages'][number]>(),namespaces=new Set<string>(),metadataFiles=new Set<string>();let namespaceEntries=0,metadataBytes=0,readBytes=0;let sourcePhase:CompilerInstallationLayoutFailurePhase='root';
 // Per-invocation, per-error capture: overlapping metadata promises cannot
 // overwrite one another's operation with a shared last-operation variable.
 let packageOrdinal:number|null=null;
 const operationFailures=new WeakMap<object,CompilerInstallationLayoutFailureOperationObservation>();
 const operationLocation=(operation:CompilerInstallationLayoutFailureOperation):CompilerInstallationLayoutFailureOperationObservation=>Object.freeze({operation,packageOrdinal,namespaceCount:namespaces.size,namespaceEntries,diagnosticOnly:true,classificationAuthoritative:false});
 const rememberOperation=(cause:unknown,location:CompilerInstallationLayoutFailureOperationObservation)=>{
  if(!isProxy(cause)&&isNativeError(cause)&&!operationFailures.has(cause))operationFailures.set(cause,location);
  return cause;
 };
 const observeOperation=<T>(operation:CompilerInstallationLayoutFailureOperation,observe:()=>Promise<T>):Promise<T>=>{
  const location=operationLocation(operation);
  try{return observe().catch(cause=>{throw rememberOperation(cause,location);});}catch(cause){throw rememberOperation(cause,location);}
 };
 const observeSyncOperation=<T>(operation:CompilerInstallationLayoutFailureOperation,observe:()=>T):T=>{
  const location=operationLocation(operation);try{return observe();}catch(cause){throw rememberOperation(cause,location);}
 };

 const budget=()=>{if(performance.now()>=until)throw fail('timeout');};
 const add=(value:unknown)=>{const text=JSON.stringify(value),bytes=Buffer.byteLength(text);if(bytes>4*1024*1024-metadataBytes)throw fail('capacity');metadataBytes+=bytes;hash.update(`${bytes}:`).update(text);};
 const ownership=(s:Stats)=>{if(s.uid!==process.geteuid?.()||(s.isDirectory()&&(s.mode&0o022)!==0))throw fail('ownership');};
 // Resolve each named link only after checking its text stays in the fixed
 // installation. In particular a foreign/undeclared namespace link is hashed
 // as text by namespace(), never passed to this directory selector implicitly.
 // Share ONLY an already pending ancestor observation in this invocation.
 // A fulfilled or rejected result is deleted before its consumers resume;
 // no completed filesystem/currentness result survives for another read.
 const pendingAncestorStats=new Map<string,Promise<Stats>>();
 const statAncestorFresh=(path:string):Promise<Stats>=>{
  const active=pendingAncestorStats.get(path);if(active)return active;
  // Ancestors only canonicalize paths; their stats are not layout content.
  const pending:Promise<Stats>=lstat(path).finally(()=>{if(pendingAncestorStats.get(path)===pending)pendingAncestorStats.delete(path);});
  pendingAncestorStats.set(path,pending);return pending;
 };
 const canonical=async(path:string):Promise<string>=>{
  if(!inside(root,path))throw fail('root');let current=root,parts=relative(root,path).split(sep).filter(Boolean),links=0;
  for(let index=0;index<parts.length;index++){budget();current=join(current,parts[index]??'');const s=await observeOperation('ancestor-stat',()=>statAncestorFresh(current));ownership(s);if(s.isSymbolicLink()){
   if(++links>32)throw fail('link');const target=resolve(dirname(current),await observeOperation('ancestor-link',()=>readlink(current)));if(!inside(root,target))throw fail('root');parts=[...relative(root,target).split(sep).filter(Boolean),...parts.slice(index+1)];current=root;index=-1;
  }}return current;
 };
 // Layout observes names, metadata and original member identities. It does
 // not hash unrelated dependency payloads as executable compiler content.
 // Selected code/data/native members still receive complete byte proofs in
 // the checkpoint and execution-file seal; this candidate grants no load.
 const stampRootMember=async(path:string)=>{
  budget();const actual=await canonical(path),before=await observeOperation('member-stat',()=>observedLstat(actual));ownership(before);if(!before.isFile())throw fail('package');
  const fd=await observeOperation('member-open',()=>open(actual,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK));
  try{
   const opened=await observeOperation('member-descriptor',()=>fd.stat());if(!opened.isFile()||!same(before,opened))throw fail('changed');
   if(!same(opened,await observeOperation('member-descriptor',()=>fd.stat()))||!same(opened,await observeOperation('member-stat',()=>observedLstat(actual)))||await observeOperation('member-canonical',()=>realpath(actual))!==actual)throw fail('changed');
   return {actual,identity:identity(opened)};
  }finally{await observeOperation('member-close',()=>fd.close());}
 };
 const recordRootMember=(row:Awaited<ReturnType<typeof stampRootMember>>)=>{metadataFiles.add(row.actual);add(['member',row.actual,row.identity]);};
 const read=async(path:string)=>{
  budget();const actual=await canonical(path),before=await observeOperation('metadata-stat',()=>observedLstat(actual));ownership(before);if(!before.isFile()||before.size>1024*1024||before.size>16*1024*1024-readBytes)throw fail('capacity');
  const fd=await observeOperation('metadata-open',()=>open(actual,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK));
  try{const opened=await observeOperation('metadata-descriptor',()=>fd.stat());if(!same(before,opened))throw fail('changed');const bytes=Buffer.alloc(opened.size);let count=0;while(count<bytes.length){budget();const row=await observeOperation('metadata-read',()=>fd.read(bytes,count,bytes.length-count,count));if(!row.bytesRead)throw fail('changed');count+=row.bytesRead;}if(!same(opened,await observeOperation('metadata-descriptor',()=>fd.stat()))||!same(opened,await observeOperation('metadata-stat',()=>observedLstat(actual))))throw fail('changed');
   readBytes+=count;metadataFiles.add(actual);const digest=createHash('sha256').update(bytes).digest('hex');add([actual,identity(opened),digest]);return {bytes,sha256:`sha256:${digest}`};
  }finally{await observeOperation('metadata-close',()=>fd.close());}
 };
 const list=async(path:string)=>{observedEntries.add(path);const names:string[]=[],directory=await observeOperation('directory-open',()=>opendir(path));try{for(;;){budget();const row=await observeOperation('directory-read',()=>directory.read());if(!row)break;if(names.length>=16384)throw fail('capacity');names.push(row.name);}}finally{await observeOperation('directory-close',()=>directory.close());}return names.sort();};
 const namespace=async(path:string):Promise<void>=>{
  budget();if(namespaces.has(path))return;if(namespaces.size>=16384||!inside(root,path))throw fail('capacity');namespaces.add(path);
  let before:Stats;try{before=await observeOperation('namespace-stat',()=>observedLstat(path));}catch(cause){if(ownNativeErrorCode(cause)==='ENOENT'){add(['namespace',path,'absent']);return;}throw cause;}
  ownership(before);if(before.isSymbolicLink()){const target=await observeOperation('namespace-link',()=>readlink(path));add(['namespace-link',path,identity(before),target]);await namespace(await canonical(path));return;}if(!before.isDirectory())throw fail('package');
  add(['namespace',path,identity(before)]);
  await observeMetadataInOrder(await list(path),async name=>{budget();const member=join(path,name),s=await observeOperation('namespace-member-stat',()=>observedLstat(member));return {member,s,target:s.isSymbolicLink()?await observeOperation('namespace-member-link',()=>readlink(member)):null};},async(name,{member,s,target})=>{
   if(++namespaceEntries>16384)throw fail('capacity');add([name,s.isSymbolicLink()?'link':s.isDirectory()?'directory':s.isFile()?'file':'other',identity(s),target]);
   // @scope is a lookup namespace, not package content; package/store dirs do
   // not recurse here. Their selected complete contents are sealed separately.
   if(name.startsWith('@')&&s.isDirectory()&&!s.isSymbolicLink())await namespace(member);
  });
  if(!same(before,await observeOperation('namespace-recheck',()=>observedLstat(path))))throw fail('changed');
 };
 const packageRows: {path:string;requested?:string;spec?:string}[]=[{path:join(compiler,'package.json')}];
 try{
  const r=await observeOperation('root-stat',()=>lstat(root));ownership(r);if(r.isSymbolicLink()||!r.isDirectory()||await observeOperation('root-canonical',()=>realpath(root))!==root)throw fail('root');
  add(['compiler-installation-layout/v3',root,compiler,process.versions.node,process.versions.modules,process.versions.v8,process.execPath]);
  for(let index=0;index<packageRows.length;index++){
   budget();packageOrdinal=index;sourcePhase='package-selection';const selected=packageRows[index];if(!selected)throw fail('package');const jsonPath=await canonical(selected.path),packageRoot=dirname(jsonPath);if(inside(packageRoot,app))throw fail('application-overlap');
   const prior=packages.get(packageRoot);if(prior){if(selected.requested&&selected.requested!==prior.name&&!selected.spec?.startsWith(`npm:${prior.name}@`))throw fail('package');continue;}if(packages.size>=1024)throw fail('capacity');
   sourcePhase='package-metadata';const observedMetadata=await read(jsonPath);packageMetadata.push(Object.freeze({root:packageRoot,bytes:observedMetadata.bytes.length,sha256:observedMetadata.sha256}));
   const json:unknown=JSON.parse(observedMetadata.bytes.toString('utf8'));if(!json||typeof json!=='object'||Array.isArray(json))throw fail('package');
   const data:Record<string,unknown>=Object.assign(Object.create(null),json);const name=data.name,version=data.version;
   if(typeof name!=='string'||!nameOK(name)||typeof version!=='string'||!version||version.length>256)throw fail('package');
   if(selected.requested&&selected.requested!==name&&!selected.spec?.startsWith(`npm:${name}@`))throw fail('package');
   sourcePhase='package-content';const contentRoots:CompilerInstallationPackageContent[]=[];
   // Workspace compiler packages use the already-maintained published dist
   // contract. Source/test/node_modules are not members; a load there is UNKNOWN.
   const workspace=inside(join(root,'packages'),packageRoot)&&name.startsWith('@archimancy/');
   if(workspace){
    if(!Array.isArray(data.files)||!data.files.length||data.files.length>32)throw fail('workspace-files');const seen=new Set<string>();
    for(const member of data.files){if(typeof member!=='string'||!member||member==='.'||isAbsolute(member)||/[\\*?{}[\]\0]/u.test(member)||member.split('/').some(part=>part==='..'||part==='node_modules'||/^\.env(?:\.|$)/iu.test(part))||seen.has(member))throw fail('workspace-files');seen.add(member);const path=join(packageRoot,member);if(!inside(packageRoot,path))throw fail('workspace-files');let memberStat:Stats;try{memberStat=await observeOperation('workspace-member-stat',()=>observedLstat(path));}catch{throw fail('workspace-files');}ownership(memberStat);if(memberStat.isSymbolicLink())throw fail('link');if(memberStat.isDirectory())contentRoots.push({root:path,name:`${name}:${member}`,version});else if(memberStat.isFile())recordRootMember(await stampRootMember(path));else throw fail('workspace-files');}
   }
   else{
    await observeMetadataInOrder(await list(packageRoot),async member=>{
     budget();if(/^\.env(?:\.|$)/iu.test(member))throw fail('package');const path=join(packageRoot,member),s=await observeOperation('package-member-stat',()=>observedLstat(path));ownership(s);
     if(member==='node_modules')return {path,s};if(s.isSymbolicLink())throw fail('link');
     if(s.isDirectory())return {path,s};if(s.isFile())return {path,s,...(path!==jsonPath?{stamp:await stampRootMember(path)}:{})};throw fail('package');
    },async(member,row)=>{
     if(member==='node_modules'){await namespace(row.path);return;}
     if(row.s.isDirectory())contentRoots.push({root:row.path,name:`${name}:${member}`,version});else if('stamp'in row&&row.stamp)recordRootMember(row.stamp);
    });
   }
   packages.set(packageRoot,Object.freeze({name,version,root:packageRoot,contentRoots:Object.freeze(contentRoots.map(row=>Object.freeze(row)))}));add(['package',packageRoot,name,version,workspace]);
   sourcePhase='dependency-resolution';const required=new Map<string,{spec:string;optional:boolean}>();
   for(const [key,optional] of [['dependencies',false],['peerDependencies',true],['optionalDependencies',true]] as const){const deps=data[key];if(deps===undefined)continue;if(!deps||typeof deps!=='object'||Array.isArray(deps))throw fail('package');for(const [dependency,spec]of Object.entries(deps)){if(!nameOK(dependency)||typeof spec!=='string'||spec.length>4096)throw fail('dependency');required.set(dependency,{spec,optional:key==='optionalDependencies'?true:required.get(dependency)?.optional===false?false:optional});}}
   const resolver=observeSyncOperation('dependency-require',()=>createRequire(pathToFileURL(jsonPath)));
   // Bind lookup namespaces even for a package with NO declared dependencies;
   // adding a previously absent directory must never evade unit currentness.
   for(const lookup of observeSyncOperation('dependency-paths',()=>resolver.resolve.paths('__archimancy_execution_namespace__'))??[])if(inside(root,lookup))await namespace(lookup);
   const resolvedDependencies:{path:string;requested:string;spec:string}[]=[];
   for(const [dependency,row]of [...required].sort(([a],[b])=>a<b?-1:a>b?1:0)){
    budget();let found:string|undefined;try{found=observeSyncOperation('dependency-package-json',()=>findPackageJSON(dependency,pathToFileURL(jsonPath)));}catch(cause){const code=ownNativeErrorCode(cause);if(code!=='ERR_MODULE_NOT_FOUND'&&code!=='MODULE_NOT_FOUND')throw cause;}
    for(const lookup of observeSyncOperation('dependency-paths',()=>resolver.resolve.paths(dependency))??[]){if(!inside(root,lookup))continue;await namespace(lookup);if(found&&inside(join(lookup,dependency),found))break;}
    add(['dependency',packageRoot,dependency,row.spec,found??'absent']);if(!found){if(!row.optional)throw fail('dependency');continue;}
    resolvedDependencies.push({path:found,requested:dependency,spec:row.spec});
   }
   // Lookup/namespace selection and transcript writes above remain ordered.
   // Only independent canonical path screens overlap; the finite helper joins
   // every started read before ordered queue insertion or refusal. Each queued
   // path is screened again when subsequently selected, and its metadata is read from
   // a checked descriptor. No completed filesystem result or unit proof is cached.
   sourcePhase='dependency-screen';await observeMetadataInOrder(resolvedDependencies,row=>canonical(row.path),(row,actual)=>{
    if(packageRows.length>=16384)throw fail('capacity');packageRows.push({path:actual,requested:row.requested,spec:row.spec});
   });
  }
  sourcePhase='complete';budget();const result:CompilerInstallationLayout=Object.freeze({executionClosureQualified:false,digest:`sha256:${hash.digest('hex')}`,packages:Object.freeze([...packages.values()].sort((a,b)=>a.root<b.root?-1:a.root>b.root?1:0)),metadataFiles:Object.freeze([...metadataFiles].sort()),namespaceCount:namespaces.size,namespaceEntries});layoutMetadata.set(result,Object.freeze(packageMetadata));layoutEntries.set(result,Object.freeze([...observedEntries].sort()));return result;
 }catch(cause){
  const location=!isProxy(cause)&&isNativeError(cause)?operationFailures.get(cause):undefined;
  if(!isProxy(cause)&&isNativeError(cause)&&failures.has(cause))throw rememberLayoutFailure(cause,sourcePhase,null,location??operationLocation('unknown'));
  throw rememberLayoutFailure(fail('changed'),sourcePhase,layoutFailureSystemCode(cause),location??operationLocation('unknown'));
 }
}
