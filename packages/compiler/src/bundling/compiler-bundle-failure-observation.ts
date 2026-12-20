import {isNativeError,isProxy} from 'node:util/types';
import type {Plugin} from 'esbuild';
/** Closed diagnostic projection only. Never emit message, stack, cause, path,
 * errors/detail or an arbitrary code; this supplies no execution authority.
 * The formatter classifier inspects a bounded own message DATA prefix. */
export type CompilerBundleFailureRuntimeCode='EACCES'|'EPERM'|'ENOENT'|'ENOTDIR'|'ELOOP'|'EIO'|'EBADF'|'EMFILE'|'ENFILE'|'ENOMEM'|'EINVAL'|'ENOSYS'|'EAGAIN'|'ERR_INVALID_ARG_TYPE'|'ERR_INVALID_ARG_VALUE'|'ERR_OUT_OF_RANGE'|'ERR_ACCESS_DENIED'|'ERR_INVALID_STATE'|'ERR_MODULE_NOT_FOUND'|'MODULE_NOT_FOUND'|'ERR_PACKAGE_PATH_NOT_EXPORTED';
const compilerBundleFailureRuntimeCodes:readonly CompilerBundleFailureRuntimeCode[]=['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'ELOOP', 'EIO', 'EBADF', 'EMFILE', 'ENFILE', 'ENOMEM', 'EINVAL', 'ENOSYS', 'EAGAIN', 'ERR_INVALID_ARG_TYPE', 'ERR_INVALID_ARG_VALUE', 'ERR_OUT_OF_RANGE', 'ERR_ACCESS_DENIED', 'ERR_INVALID_STATE', 'ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'];
export type CompilerOwnedBuildSystemCall='spawn'|'spawn-sync'|'open'|'read'|'write'|'stat'|'lstat'|'access'|'mkdir'|'rmdir'|'unlink'|'rename';
export type CompilerOwnedBuildMessageCategory='resolution'|'missing-export'|'file-read'|'service'|'options'|'multiple'|'unclassified'|'unavailable'|'plugin-filter'|'build-diagnostics';
export interface CompilerOwnedBuildFailureObservation {
 readonly origin:'owned-api-build';
 readonly syscall:CompilerOwnedBuildSystemCall|null;
 readonly nativeTargetMatched:boolean|null;
 readonly messageCategory:CompilerOwnedBuildMessageCategory;
 readonly messagePrefixTruncated:boolean|null;
 readonly envelope:'operation'|'operation-and-currentness';
 readonly operationRuntimeCode:CompilerBundleFailureRuntimeCode|null;
 readonly diagnosticOnly:true;
 readonly classificationAuthoritative:false;
}
const ownedBuildFailures=new WeakMap<object,CompilerOwnedBuildFailureObservation>();
const fileSystemCalls:readonly CompilerOwnedBuildSystemCall[]=['open','read','write','stat','lstat','access','mkdir','rmdir','unlink','rename'];
function ownNativeErrorData(cause:unknown,key:string):unknown {
 if(isProxy(cause)||!isNativeError(cause))return undefined;
 const descriptor=Object.getOwnPropertyDescriptor(cause,key);
 return descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value:undefined;
}
/** Heuristic only: inspect at most4096 UTF-16 code units of an own NativeError
 * message DATA value. No getter, coercion, cause/detail traversal or raw text
 * is emitted. A marker can be authored/spoofed; it never identifies a denied
 * path, changes a refusal or proves an OS/loader cause. */
function ownedBuildMessage(cause:unknown):{readonly messageCategory:CompilerOwnedBuildMessageCategory;readonly messagePrefixTruncated:boolean|null}{
 const message=ownNativeErrorData(cause,'message');
 if(typeof message!=='string')return {messageCategory:'unavailable',messagePrefixTruncated:null};
 const prefix=message.slice(0,4096),categories=new Set<CompilerOwnedBuildMessageCategory>();
 const classify=(body:string)=>{
  if(body.startsWith('Could not resolve '))categories.add('resolution');
  if(body.startsWith('No matching export in '))categories.add('missing-export');
  if(body.startsWith('Could not read from file:')||body.startsWith('Cannot read file ')||body.startsWith('Cannot read directory '))categories.add('file-read');
  if(body.startsWith('The service was stopped')||body.startsWith('The service is no longer running')||body.startsWith('Cannot start service:'))categories.add('service');
  if(body.startsWith('Invalid option ')||body.startsWith('Invalid build flag:')||['"filter"','"plugins"','"namespace"','"absWorkingDir"','"entryPoints"','"tsconfigRaw"','"mainFields"','"conditions"'].some(key=>body.startsWith(key+' must be ')))categories.add('options');
  if(body.includes('filter is not a valid Go regular expression:')&&(body.includes('"onResolve"')||body.includes('"onLoad"')))categories.add('plugin-filter');
 };
 // Versioned public esbuild formatter has a locationless lowercase form and
 // a located uppercase form with an optional plugin label before message text.
 // All parsing stays in the same bounded own-DATA prefix; no label is emitted.
 classify(prefix);
 for(const line of prefix.split(String.fromCharCode(10))){
  const marker=line.indexOf(': ERROR: ');
  let body=line.startsWith('error: ')?line.slice(7):line.startsWith('ERROR: ')?line.slice(7):marker>=0?line.slice(marker+9):undefined;
  if(body===undefined)continue;
  if(body.startsWith('[plugin: ')){const close=body.indexOf('] ');if(close<9)continue;body=body.slice(close+2);}
  classify(body);
 }
 const formatted=/^Build failed(?: with [1-9][0-9]{0,5} errors?:)?(?:\n|$)/u.test(prefix);
 const messageCategory:CompilerOwnedBuildMessageCategory=categories.size>1?'multiple':categories.values().next().value??(formatted?'build-diagnostics':'unclassified');
 return {messageCategory,messagePrefixTruncated:message.length>4096};
}
/** @internal Only for an exception attributed to the compiler's bundling
 * phase. Report the formatter's category without exposing its private operands. */
export function compilerBundleModuleBindingFailure(cause: unknown): 'bundle-resolution' | 'bundle-missing-export' | undefined {
  const category = ownedBuildMessage(cause).messageCategory;
  if (category === 'resolution') return 'bundle-resolution';
  if (category === 'missing-export') return 'bundle-missing-export';
  return undefined;
}

/** Internal diagnostic writer, called only inside the nominal owned build
 * callback with the executable already retained by its private record. The
 * string is never a caller execution selector, grant or emitted value. */
export function rememberCompilerOwnedBuildFailure(cause:unknown,executable:string):void {
 if(isProxy(cause)||!isNativeError(cause)||typeof executable!=='string'||!executable.startsWith('/')||executable.length>4096||executable.includes('\0'))return;
 const rawCall=ownNativeErrorData(cause,'syscall'),path=ownNativeErrorData(cause,'path');
 let syscall:CompilerOwnedBuildSystemCall|null=null;
 let callTarget:boolean|null=null;
 if(typeof rawCall==='string'){
  if(rawCall==='spawn'||rawCall.startsWith('spawn ')){syscall='spawn';if(rawCall.length>6)callTarget=rawCall==='spawn '+executable;}
  else if(rawCall==='spawnSync'||rawCall.startsWith('spawnSync ')){syscall='spawn-sync';if(rawCall.length>10)callTarget=rawCall==='spawnSync '+executable;}
  else syscall=fileSystemCalls.find(value=>value===rawCall)??null;
 }
 const pathTarget=typeof path==='string'?path===executable:null;
 const nativeTargetMatched=pathTarget!==null&&callTarget!==null&&pathTarget!==callTarget?null:pathTarget??callTarget;
 const rawCode=ownNativeErrorData(cause,'code'),operationRuntimeCode=compilerBundleFailureRuntimeCodes.find(value=>value===rawCode)??null;
 ownedBuildFailures.set(cause,Object.freeze({origin:'owned-api-build',syscall,nativeTargetMatched,...ownedBuildMessage(cause),envelope:'operation',operationRuntimeCode,diagnosticOnly:true,classificationAuthoritative:false}));
}
/** Called only for the exact new aggregate created by an owned BUILD's
 * after-currentness failure. Copy already-issued finite operation DATA only:
 * never inspect errors/cause or attach context to transform/context failures. */
export function rememberCompilerOwnedBuildCurrentnessFailure(aggregate:unknown,operationCause:unknown):void {
 if(aggregate===operationCause||isProxy(aggregate)||!isNativeError(aggregate)||isProxy(operationCause)||!isNativeError(operationCause))return;
 const prior=ownedBuildFailures.get(operationCause);
 if(prior)ownedBuildFailures.set(aggregate,Object.freeze({...prior,envelope:'operation-and-currentness'}));
}
export interface CompilerBundleFailureObservation {
 readonly phase:'static-bundle';
 readonly nativeError:boolean;
 readonly runtimeCode:CompilerBundleFailureRuntimeCode|null;
 readonly ownedBuild:CompilerOwnedBuildFailureObservation|null;
 readonly diagnosticOnly:true;
 readonly classificationAuthoritative:false;
}
export function projectCompilerBundleFailure(cause:unknown):CompilerBundleFailureObservation {
 const nativeError=!isProxy(cause)&&isNativeError(cause);
 const code=ownNativeErrorData(cause,'code');
 const runtimeCode=compilerBundleFailureRuntimeCodes.find(value=>value===code)??null;
 const ownedBuild=nativeError&&cause!==null&&typeof cause==='object'?ownedBuildFailures.get(cause)??null:null;
 return Object.freeze({phase:'static-bundle',nativeError,runtimeCode,ownedBuild,diagnosticOnly:true,classificationAuthoritative:false});
}


/** Private causal request metadata ONLY. A callback's role is not the failed
 * file, a completed read, byte membership, proof or loader exemption. */
export interface CompilerCheckpointReadRoleCounts {readonly coldEntry:number;readonly warmEntry:number;readonly discoveryEntry:number;readonly literalAsset:number;readonly other:number;}

export type CompilerCheckpointReportedReadRole='cold-entry'|'warm-entry'|'discovery-entry'|'literal-asset'|'package-metadata'|'package-content'|'package-other'|'installation-ancestor'|'outside'|'protected'|'other';
export interface CompilerCheckpointReadLocation {
 readonly key:string;
 readonly role:CompilerCheckpointReportedReadRole;
 readonly packageMetadataSha256:string|null;
}
export interface CompilerCheckpointReadErrorCorrelation {
 readonly schema:'compiler-checkpoint-read-error-correlation/v1';
 readonly registered:boolean;readonly observed:boolean;
 readonly errorCount:number|null;readonly scanned:number;
 readonly truncated:boolean;readonly observationLost:boolean;
 readonly fileLoadPathsComplete:boolean;
 readonly trackedFileLoadPaths:number;readonly trackedPathChars:number;
 readonly firstReadError:Readonly<{
  operation:'file'|'directory';
  reportedTargetRole:CompilerCheckpointReportedReadRole;
  reportedPackageMetadataSha256:string|null;
  reportedTargetWasRequested:boolean|null;
  importerRole:CompilerCheckpointReportedReadRole|'absent';
  importerPackageMetadataSha256:string|null;
  reportedOnly:true;
 }>|null;
 readonly reportedOnly:true;readonly failedFileIdentified:false;
 readonly textOrPathEmitted:false;readonly diagnosticOnly:true;
 readonly classificationAuthoritative:false;
}

export interface CompilerCheckpointReadBoundary {
 readonly schema:'compiler-checkpoint-read-boundary/v1';
 readonly pass:'initial'|'literal-asset'|'unavailable';
 readonly invocation:number|null;
 readonly registered:Readonly<{resolve:boolean;load:boolean}>;
 readonly resolveRequests:number;readonly loadRequests:number;
 readonly resolveRoles:CompilerCheckpointReadRoleCounts;readonly loadRoles:CompilerCheckpointReadRoleCounts;
 readonly truncated:boolean;readonly observationLost:boolean;
 readonly snapshotAtFailure:true;readonly requestRolesOnly:true;readonly failedFileIdentified:false;
 readonly diagnosticOnly:true;readonly classificationAuthoritative:false;
}
/** Entries originate in this checkpoint's fixed private location/AST flow.
 * They label exact metadata equality only: no filesystem call, resolve/load
 * replacement, source bytes, caller-selected module grant or persisted path. */
export function createCompilerCheckpointReadWitness(fixedEntries:readonly string[],entries:readonly string[],pass:'initial'|'literal-asset',invocation:number,classifyLocation?:(path:string)=>CompilerCheckpointReadLocation,includesApplicationEntry=false){
 const kind=pass==='initial'||pass==='literal-asset'?pass:'unavailable';
 const sequence=Number.isSafeInteger(invocation)&&invocation>=1&&invocation<=32768?invocation:null;
 const fixed=[fixedEntries[0],fixedEntries[1],fixedEntries[2]],literal=entries.slice(0,3);
 const resolveRoles={coldEntry:0,warmEntry:0,discoveryEntry:0,literalAsset:0,other:0},loadRoles={coldEntry:0,warmEntry:0,discoveryEntry:0,literalAsset:0,other:0};
 let resolveRequests=0,loadRequests=0,truncated=false,observationLost=sequence===null||kind==='unavailable'||fixedEntries.length!==3||entries.length>(pass==='initial'&&includesApplicationEntry?4:3),resolveRegistered=false,loadRegistered=false;
 const own=(value:unknown,key:string):unknown=>{
  if(!value||typeof value!=='object'||isProxy(value)){observationLost=true;return;}
  const row=Object.getOwnPropertyDescriptor(value,key);
  if(!row||!Object.hasOwn(row,'value')){observationLost=true;return;}
  return row.value;
 };
 const role=(args:unknown):keyof CompilerCheckpointReadRoleCounts=>{
  const path=own(args,'path'),namespace=own(args,'namespace');
  if(typeof path!=='string'||path.length>32768||typeof namespace!=='string'||namespace.length>64){observationLost=true;return 'other';}
  if(namespace!=='file')return 'other';
  if(path===fixed[0])return 'coldEntry';if(path===fixed[1])return 'warmEntry';if(path===fixed[2])return 'discoveryEntry';
  if(kind==='literal-asset'&&literal.includes(path))return 'literalAsset';
  return 'other';
 };
 const observe=(hook:'resolve'|'load',args:unknown)=>{
  try{
   if((hook==='resolve'?resolveRequests:loadRequests)>=16384){truncated=true;return;}
   const key=role(args);if(hook==='resolve'){resolveRequests++;resolveRoles[key]++;}else{loadRequests++;loadRoles[key]++;}
  }catch{observationLost=true;}
 };

 // A separate on-end channel correlates reported read errors with requests.
 // It never reads Error.errors/getters, emits text/paths, or supplies bytes.
 const errorState:{registered:boolean;observed:boolean;errorCount:number|null;scanned:number;truncated:boolean;observationLost:boolean;firstReadError:CompilerCheckpointReadErrorCorrelation['firstReadError']}={registered:false,observed:false,errorCount:null,scanned:0,truncated:false,observationLost:false,firstReadError:null};
 const loadedPaths=new Set<string>();let loadedPathChars=0,loadPathsLost=false;
 const errorOwn=(value:unknown,key:string):unknown=>{
  if(!value||typeof value!=='object'||isProxy(value)){errorState.observationLost=true;return;}
  const row=Object.getOwnPropertyDescriptor(value,key);
  if(!row||!Object.hasOwn(row,'value')){errorState.observationLost=true;return;}
  return row.value;
 };
 const rememberLoad=(args:unknown)=>{
  try{
   const namespace=errorOwn(args,'namespace'),path=errorOwn(args,'path');
   if(typeof namespace!=='string'||namespace.length>64){loadPathsLost=true;errorState.observationLost=true;return;}
   if(namespace!=='file')return;
   if(typeof path!=='string'||!path||path.length>4096){loadPathsLost=true;errorState.observationLost=true;return;}
   if(loadedPaths.has(path))return;
   if(loadedPaths.size>=8192||loadedPathChars+path.length>2097152){loadPathsLost=true;return;}
   loadedPaths.add(path);loadedPathChars+=path.length;
  }catch{loadPathsLost=true;errorState.observationLost=true;}
 };
 const roles:readonly CompilerCheckpointReportedReadRole[]=['cold-entry','warm-entry','discovery-entry','literal-asset','package-metadata','package-content','package-other','installation-ancestor','outside','protected','other'];
 const classify=(path:string):CompilerCheckpointReadLocation|null=>{
  try{
   const value=classifyLocation?classifyLocation(path):{key:path,role:path===fixed[0]?'cold-entry':path===fixed[1]?'warm-entry':path===fixed[2]?'discovery-entry':kind==='literal-asset'&&literal.includes(path)?'literal-asset':'other',packageMetadataSha256:null};
   const key=errorOwn(value,'key'),rawRole=errorOwn(value,'role'),rawSha=errorOwn(value,'packageMetadataSha256');
   const selectedRole=roles.find(item=>item===rawRole);
   if(typeof key!=='string'||!key||key.length>32768||!selectedRole||(rawSha!==null&&(typeof rawSha!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(rawSha)))){errorState.observationLost=true;return null;}
   if((selectedRole==='protected'||selectedRole==='outside'||selectedRole==='installation-ancestor')&&rawSha!==null){errorState.observationLost=true;return {key,role:selectedRole,packageMetadataSha256:null};}
   return {key,role:selectedRole,packageMetadataSha256:rawSha};
  }catch{errorState.observationLost=true;return null;}
 };
 const reportedRead=(text:string):{operation:'file'|'directory';path:string}|null=>{
  const match=/^Cannot read (file|directory) ("(?:[^"\\]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*")(?::|$)/u.exec(text);
  if(!match)return null;
  const quoted=match[2];if(!quoted)return null;
  try{const decoded:unknown=JSON.parse(quoted);if(typeof decoded!=='string'||!decoded||decoded.length>4096||decoded.includes('\0'))return null;return {operation:match[1]==='directory'?'directory':'file',path:decoded};}catch{return null;}
 };
 const observeEnd=(result:unknown)=>{
  try{
   if(errorState.observed){errorState.observationLost=true;return;}
   errorState.observed=true;
   const errors=errorOwn(result,'errors');
   if(!errors||typeof errors!=='object'||isProxy(errors)||!Array.isArray(errors)){errorState.observationLost=true;return;}
   const length=errorOwn(errors,'length');
   if(typeof length!=='number'||!Number.isSafeInteger(length)||length<0){errorState.observationLost=true;return;}
   errorState.errorCount=Math.min(length,16384);errorState.truncated=length>16;
   for(let index=0;index<Math.min(length,16);index++){
    errorState.scanned=index+1;
    const row=errorOwn(errors,String(index));
    // Other plugins may author messages. Their text never enters this reader.
    if(errorOwn(row,'pluginName')!=='')continue;
    const text=errorOwn(row,'text');
    if(typeof text!=='string'){errorState.observationLost=true;continue;}
    if(text.length>4096){errorState.truncated=true;continue;}
    const reported=reportedRead(text);if(!reported)continue;
    const target=classify(reported.path),location=errorOwn(row,'location');
    let importer:CompilerCheckpointReadLocation|null=null,importerAbsent=location===null;
    if(!importerAbsent){
     const namespace=errorOwn(location,'namespace'),file=errorOwn(location,'file');
     if((namespace===''||namespace==='file')&&typeof file==='string'&&file.length<=4096)importer=classify(file);
     else errorState.observationLost=true;
    }
    const requested=target?(loadedPaths.has(target.key)?true:loadPathsLost?null:false):null;
    errorState.firstReadError=Object.freeze({operation:reported.operation,reportedTargetRole:target?.role??'other',reportedPackageMetadataSha256:target?.packageMetadataSha256??null,reportedTargetWasRequested:requested,importerRole:importerAbsent?'absent':importer?.role??'other',importerPackageMetadataSha256:importer?.packageMetadataSha256??null,reportedOnly:true});
    errorState.truncated=errorState.truncated||length>errorState.scanned;
    break;
   }
  }catch{errorState.observationLost=true;}
 };

 const plugin:Plugin={name:'compiler-unit-read-boundary',setup(owner){
  // Observation registration/failure never changes the denial-only plugin,
  // native default resolver/loader, thrown build error or source proofs.
  try{owner.onResolve({filter:/.*/},args=>{observe('resolve',args);return undefined;});resolveRegistered=true;}catch{observationLost=true;}
  try{owner.onLoad({filter:/.*/},args=>{observe('load',args);rememberLoad(args);return undefined;});loadRegistered=true;}catch{observationLost=true;loadPathsLost=true;errorState.observationLost=true;}
  try{owner.onEnd(result=>{observeEnd(result);return undefined;});errorState.registered=true;}catch{errorState.observationLost=true;}
 }};
 const snapshot=():CompilerCheckpointReadBoundary=>Object.freeze({
  schema:'compiler-checkpoint-read-boundary/v1',pass:kind,invocation:sequence,
  registered:Object.freeze({resolve:resolveRegistered,load:loadRegistered}),
  resolveRequests,loadRequests,resolveRoles:Object.freeze({...resolveRoles}),loadRoles:Object.freeze({...loadRoles}),
  truncated,observationLost,snapshotAtFailure:true,requestRolesOnly:true,failedFileIdentified:false,
  diagnosticOnly:true,classificationAuthoritative:false
 });

 const readErrorSnapshot=():CompilerCheckpointReadErrorCorrelation=>Object.freeze({
  schema:'compiler-checkpoint-read-error-correlation/v1',
  registered:errorState.registered,observed:errorState.observed,errorCount:errorState.errorCount,scanned:errorState.scanned,
  truncated:errorState.truncated,observationLost:errorState.observationLost,fileLoadPathsComplete:loadRegistered&&!loadPathsLost,trackedFileLoadPaths:loadedPaths.size,trackedPathChars:loadedPathChars,
  firstReadError:errorState.firstReadError?Object.freeze({...errorState.firstReadError}):null,
  reportedOnly:true,failedFileIdentified:false,textOrPathEmitted:false,diagnosticOnly:true,classificationAuthoritative:false
 });

 return Object.freeze({plugin,snapshot,readErrorSnapshot});
}
