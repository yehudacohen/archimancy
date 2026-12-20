import {createHash} from 'node:crypto';
import {constants,lstatSync,openSync,fstatSync,readSync,realpathSync,closeSync,type Stats} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {retainCompilerBootstrapFailurePhase} from './compiler-bootstrap-failure-phase.js';
import {canonicalCompilerToolchainContract} from './compiler-canonical-toolchain-contract.js';
import {decodeInstalledCompilerExecutionPublication} from './compiler-installed-execution-publication.js';
import {decodeCompilerPortableExecutionFiles} from './compiler-portable-execution-files.js';
import {fixedCompilerExecutionUnitLocation} from './compiler-execution-unit-location.js';
import {describeArtifactOutputPlacement} from './artifact-output-placement.js';
import {assertArtifactOutputPlacementCurrent} from './artifact-output-reproof.js';
import {createPrivateArtifactOutputPublisher,type ArtifactOutputPlacementPin} from './artifact-output-publisher.js';

/** Private artifact DATA only. This token grants no spawn, environment override,
 * module membership, source baseline, application authority or Ready. */
export interface CompilerOwnedToolchainArtifact {readonly kind:'compiler-owned-toolchain-artifact';}
export interface CompilerOwnedToolchainUse {readonly kind:'compiler-owned-toolchain-use';}
type Publisher=Awaited<ReturnType<typeof createPrivateArtifactOutputPublisher>>;
type State='uninitialized'|'initializing'|'prepared'|'failed'|'closing'|'closed';
interface OwnedToolchainRecord {
 state:State;lost:boolean;uses:number;pending:number;bytes:number;canonical:boolean;
 publicationPath?:string;publicationDigest?:string;apiRoot?:string;apiEntrypoint?:string;version?:string;digest?:string;
 originalNativePath?:string;ownedApiRoot?:string;ownedApiEntrypoint?:string;syncCurrent?:()=>string;syncBaseline?:string;apiDigest?:string;
 apiProofs?:readonly Readonly<{path:string;bytes:number;sha256:string;sourceData?:boolean}>[];
 publisher?:Publisher;pin?:ArtifactOutputPlacementPin;creationStarted:boolean;
 initialization?:Promise<CompilerOwnedToolchainArtifact>;closing?:Promise<void>;
 drain?:()=>void;drained?:Promise<void>;
}
const artifacts=new WeakMap<object,OwnedToolchainRecord>(),uses=new WeakMap<object,{readonly record:OwnedToolchainRecord;released:boolean}>();
const failures=new WeakSet<Error>();
const fail=(check:'input'|'publication'|'package'|'toolchain'|'source'|'changed'|'storage'|'closed'|'busy'|'timeout'|'close-incomplete'|'capacity')=>{const error=new Error(`COMPILER_OWNED_TOOLCHAIN_UNAVAILABLE check=${check}`);failures.add(error);return error;};
const sha=(bytes:Uint8Array)=>`sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const field=(object:unknown,key:string)=>object&&typeof object==='object'&&!Array.isArray(object)?Object.getOwnPropertyDescriptor(object,key)?.value:undefined;
const inside=(root:string,path:string)=>{const p=relative(root,path);return p!=='..'&&!p.startsWith('../')&&!isAbsolute(p);};
const same=(a:Stats,b:Stats)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
function budget(until:number){if(performance.now()>=until)throw fail('timeout');}
/** A writable SOURCE is acquired as non-executable DATA only, and is usable
 * solely when its complete hash equals the supplier publication's original
 * expected native bytes. Only the private published OUTPUT can become a port.
 * No source mode is modified. Metadata/program inputs still refuse 022. */
async function read(path:string,maximum:number,until:number,sourceData=false){
 try{
 budget(until);const before=await lstat(path);
 if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.geteuid?.()||before.nlink!==1||(!sourceData&&(before.mode&0o022)!==0)||before.size>maximum||await realpath(path)!==path)throw fail('source');
 const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const opened=await fd.stat();if(!same(before,opened))throw fail('changed');const bytes=Buffer.alloc(opened.size);let count=0;
  while(count<bytes.length){budget(until);const row=await fd.read(bytes,count,bytes.length-count,count);if(!row.bytesRead)throw fail('changed');count+=row.bytesRead;}
  if(!same(opened,await fd.stat())||!same(opened,await lstat(path))||await realpath(path)!==path)throw fail('changed');budget(until);return bytes;
 }finally{await fd.close();}
 }catch(cause){throw cause instanceof Error&&failures.has(cause)?cause:fail('source');}
}
/** Same bounded descriptor policy for a synchronous compiler transform. No
 * stat-only fast path or I/O result survives this complete proof round. */
function readNow(path:string,maximum:number,until:number,sourceData=false){
 budget(until);let fd:number|undefined;
 try{
  const before=lstatSync(path);if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.geteuid?.()||before.nlink!==1||(!sourceData&&(before.mode&0o022)!==0)||before.size>maximum||realpathSync(path)!==path)throw fail('source');
  fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const info=fstatSync(fd);if(!same(before,info))throw fail('changed');
  const bytes=Buffer.alloc(info.size);let count=0;while(count<bytes.length){budget(until);const n=readSync(fd,bytes,count,Math.min(65536,bytes.length-count),count);if(!n)throw fail('changed');count+=n;}
  if(!same(info,fstatSync(fd))||!same(info,lstatSync(path))||realpathSync(path)!==path)throw fail('changed');budget(until);return {bytes,info};
 }catch(cause){throw cause instanceof Error&&failures.has(cause)?cause:fail('source');}finally{if(fd!==undefined)closeSync(fd);}
}
const stamp=(s:Stats)=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.mtimeMs,s.ctimeMs];
async function metadataCurrent(record:OwnedToolchainRecord){
 const until=performance.now()+30000;
 if(!record.apiProofs)throw fail('closed');
 if(!record.canonical){if(!record.publicationPath||!record.publicationDigest)throw fail('closed');if(sha(await read(record.publicationPath,4*1024*1024,until))!==record.publicationDigest)throw fail('changed');}
 for(const row of record.apiProofs){const bytes=await read(row.path,32*1024*1024,until,row.sourceData===true);if(bytes.length!==row.bytes||sha(bytes)!==row.sha256)throw fail('changed');}
}
function assertUseActive(use:{readonly record:OwnedToolchainRecord;readonly released:boolean}){
 if(use.released||use.record.state==='closed'||use.record.lost)throw fail('closed');
}
function drain(record:OwnedToolchainRecord){if(record.uses===0&&record.pending===0){record.drain?.();delete record.drain;}}
async function source(){
 const until=performance.now()+30000,location=fixedCompilerExecutionUnitLocation();
 if(Object.keys(process.env).some(key=>key.startsWith('ESBUILD_')))throw fail('toolchain');
 const publicationPath=location.portableManifestFile,raw=await read(publicationPath,4*1024*1024,until);
 let value:unknown;try{value=JSON.parse(raw.toString('utf8'));}catch{throw fail('publication');}
 let publication:Pick<ReturnType<typeof decodeCompilerPortableExecutionFiles>,'node'|'packages'>;try{publication=value&&typeof value==='object'&&Object.getOwnPropertyDescriptor(value,'schema')?.value==='compiler-portable-execution-files/v2'?decodeInstalledCompilerExecutionPublication(value):decodeCompilerPortableExecutionFiles(value);}catch{throw fail('publication');}
 const node=publication.node;
 if(node.version!==process.versions.node||node.modules!==process.versions.modules||node.v8!==process.versions.v8||node.platform!==process.platform||node.arch!==process.arch)throw fail('toolchain');
 const compilerJson=join(location.compilerPackageRoot,'package.json'),compilerBytes=await read(compilerJson,1024*1024,until);let compiler:unknown;try{compiler=JSON.parse(compilerBytes.toString('utf8'));}catch{throw fail('package');}
 const compilerVersion=field(compiler,'version'),declaredVersion=field(field(compiler,'dependencies'),'esbuild');
 const compilerContract=publication.packages.find(row=>row.name==='@archimancy/compiler'&&row.version===compilerVersion);
 if(field(compiler,'name')!=='@archimancy/compiler'||!compilerContract?.metadata.some(row=>row.bytes===compilerBytes.length&&row.sha256===sha(compilerBytes))||typeof declaredVersion!=='string')throw fail('publication');
 const names:Readonly<Record<string,string>>={'darwin:arm64':'@esbuild/darwin-arm64','darwin:x64':'@esbuild/darwin-x64','linux:arm64':'@esbuild/linux-arm64','linux:x64':'@esbuild/linux-x64'};
 const name=names[`${process.platform}:${process.arch}`];if(!name)throw fail('toolchain');
 let apiJson:string,binaryJson:string,apiEntry:string;
 try{const own=createRequire(import.meta.url);apiJson=await realpath(own.resolve('esbuild/package.json'));apiEntry=await realpath(own.resolve('esbuild'));binaryJson=await realpath(createRequire(apiJson).resolve(`${name}/package.json`));}catch{throw fail('package');}
 const apiRoot=dirname(apiJson),binaryRoot=dirname(binaryJson),binary=join(binaryRoot,'bin/esbuild');
 if(![apiRoot,binaryRoot,apiEntry,binary].every(path=>resolve(path)===path&&inside(location.installationRoot,path))||!inside(apiRoot,apiEntry))throw fail('package');
 const apiBytes=await read(apiJson,1024*1024,until),binaryBytes=await read(binaryJson,1024*1024,until);
 let api:unknown,binaryPackage:unknown;try{api=JSON.parse(apiBytes.toString('utf8'));binaryPackage=JSON.parse(binaryBytes.toString('utf8'));}catch{throw fail('package');}
 const version:unknown=field(api,'version');if(field(api,'name')!=='esbuild'||typeof version!=='string'||field(binaryPackage,'name')!==name||field(binaryPackage,'version')!==version||declaredVersion!==version||field(field(api,'optionalDependencies'),name)!==version)throw fail('toolchain');
 const expectedApi=publication.packages.find(row=>row.name==='esbuild'&&row.version===version),expectedBinary=publication.packages.find(row=>row.name===name&&row.version===version);
 const matches=(expected:typeof expectedApi,bytes:Uint8Array)=>expected?.metadata.some(row=>row.bytes===bytes.byteLength&&row.sha256===sha(bytes));
 if(!matches(expectedApi,apiBytes)||!matches(expectedBinary,binaryBytes))throw fail('publication');
 const entry=expectedApi?.files.find(row=>row.path===relative(apiRoot,apiEntry)&&row.module),native=expectedBinary?.files.find(row=>row.path==='bin/esbuild'&&!row.module);
 if(!entry||entry.path!=='lib/main.js'||field(api,'main')!=='lib/main.js'||!native||native.bytes<1)throw fail('publication');
 const apiSource=await read(apiEntry,32*1024*1024,until);if(apiSource.length!==entry.bytes||sha(apiSource)!==entry.sha256)throw fail('changed');
 const bytes=await read(binary,32*1024*1024,until,true);if(bytes.length!==native.bytes||sha(bytes)!==native.sha256)throw fail('changed');
 if(sha(await read(publicationPath,4*1024*1024,until))!==sha(raw))throw fail('changed');
 return {publicationPath,publicationDigest:sha(raw),apiRoot,apiEntrypoint:apiEntry,originalNativePath:binary,version,digest:native.sha256,apiDigest:entry.sha256,bytes,apiSource,apiBytes,binaryBytes,name,apiProofs:Object.freeze([Object.freeze({path:compilerJson,bytes:compilerBytes.length,sha256:sha(compilerBytes)}),Object.freeze({path:apiJson,bytes:apiBytes.length,sha256:sha(apiBytes)}),Object.freeze({path:apiEntry,bytes:entry.bytes,sha256:entry.sha256}),Object.freeze({path:binaryJson,bytes:binaryBytes.length,sha256:sha(binaryBytes)})])};
}
/** Canonical producer bootstrap only. This is not an installed-publication
 * fallback: its fixed supplier contract independently pins the original public
 * pair BEFORE any private output exists. No caller can supply a digest/version.
 * The writable native is read as DATA; it is never executed or modified here. */
async function canonicalSource(){
 const until=performance.now()+30000,location=fixedCompilerExecutionUnitLocation();
 if(location.shape!=='workspace'||Object.keys(process.env).some(key=>key.startsWith('ESBUILD_')))throw fail('toolchain');
 const contract=canonicalCompilerToolchainContract(process.platform,process.arch);
 const compilerJson=join(location.compilerPackageRoot,'package.json'),compilerBytes=await read(compilerJson,1024*1024,until);
 let compiler:unknown;try{compiler=JSON.parse(compilerBytes.toString('utf8'));}catch{throw fail('package');}
 if(field(compiler,'name')!=='@archimancy/compiler'||field(field(compiler,'dependencies'),'esbuild')!==contract.version)throw fail('toolchain');
 let apiJson:string,apiEntry:string,binaryJson:string;
 try{const own=createRequire(import.meta.url);apiJson=await realpath(own.resolve('esbuild/package.json'));apiEntry=await realpath(own.resolve('esbuild'));binaryJson=await realpath(createRequire(apiJson).resolve(`${contract.name}/package.json`));}catch{throw fail('package');}
 const apiRoot=dirname(apiJson),binaryRoot=dirname(binaryJson),binary=join(binaryRoot,'bin/esbuild');
 if(![apiRoot,binaryRoot,apiEntry,binary].every(path=>resolve(path)===path&&inside(location.installationRoot,path))||apiEntry!==join(apiRoot,'lib/main.js'))throw fail('package');
 const checked=async(path:string,expected:Readonly<{bytes:number;sha256:string}>,sourceData=false)=>{const bytes=await read(path,32*1024*1024,until,sourceData);if(bytes.length!==expected.bytes||sha(bytes)!==expected.sha256)throw fail('changed');return bytes;};
 const apiBytes=await checked(apiJson,contract.apiMetadata),apiSource=await checked(apiEntry,contract.apiProgram),binaryBytes=await checked(binaryJson,contract.nativeMetadata),bytes=await checked(binary,contract.nativeProgram,true);
 let api:unknown,native:unknown;try{api=JSON.parse(apiBytes.toString('utf8'));native=JSON.parse(binaryBytes.toString('utf8'));}catch{throw fail('package');}
 if(field(api,'name')!=='esbuild'||field(api,'version')!==contract.version||field(api,'main')!=='lib/main.js'||field(field(api,'optionalDependencies'),contract.name)!==contract.version||field(native,'name')!==contract.name||field(native,'version')!==contract.version)throw fail('toolchain');
 return {publicationPath:undefined,publicationDigest:undefined,apiRoot,apiEntrypoint:apiEntry,originalNativePath:binary,version:contract.version,digest:contract.nativeProgram.sha256,apiDigest:contract.apiProgram.sha256,bytes,apiSource,apiBytes,binaryBytes,name:contract.name,apiProofs:Object.freeze([
  Object.freeze({path:compilerJson,bytes:compilerBytes.length,sha256:sha(compilerBytes)}),Object.freeze({path:apiJson,...contract.apiMetadata}),Object.freeze({path:apiEntry,...contract.apiProgram}),Object.freeze({path:binaryJson,...contract.nativeMetadata}),Object.freeze({path:binary,...contract.nativeProgram,sourceData:true}),
 ])};
}
type SelectedSource=Awaited<ReturnType<typeof source>>|Awaited<ReturnType<typeof canonicalSource>>;
function outputsFor(root:string,selected:SelectedSource){
 const input=join(root,'compiler-toolchain-input'),entrypoint=join(input,`node_modules/${selected.name}/bin/esbuild`);
 return {input,entrypoint,outputs:[{path:entrypoint,mode:0o755,contents:new Uint8Array(selected.bytes)},
  {path:join(input,'node_modules/esbuild/package.json'),mode:0o644,contents:new Uint8Array(selected.apiBytes)},
  {path:join(input,'node_modules/esbuild/lib/main.js'),mode:0o644,contents:new Uint8Array(selected.apiSource)},
  {path:join(input,'node_modules',selected.name,'package.json'),mode:0o644,contents:new Uint8Array(selected.binaryBytes)}]};
}
/** Read-only borrower of the existing publisher. Exact expected bytes issue the
 * description; pointer/lock text cannot select another root or file set. This
 * neither acquires/releases a writer lock nor accounts for another process's
 * join. The API issuer must keep its writer alive until its children join. */
async function borrowPublished(root:string,selected:SelectedSource):Promise<ArtifactOutputPlacementPin&{readonly assertCurrentSync:()=>string}>{
 const {input,entrypoint,outputs}=outputsFor(root,selected),description=describeArtifactOutputPlacement(input,entrypoint,outputs,{maximumOutputs:4,maximumOutputBytes:66*1024*1024});
 const publisherRoot=join(root,'compiler-toolchain'),lockPath=join(publisherRoot,'.publisher-lock'),pointer=join(publisherRoot,description.digest.slice(7)+'.json');
 const directory=async(path:string,expected?:Stats)=>{const row=await lstat(path);if(!row.isDirectory()||row.isSymbolicLink()||row.uid!==process.geteuid?.()||(row.mode&0o777)!==0o700||await realpath(path)!==path||expected&&(row.dev!==expected.dev||row.ino!==expected.ino||row.uid!==expected.uid||row.gid!==expected.gid))throw fail('storage');return row;};
 const rootIdentity=await directory(root),publisherIdentity=await directory(publisherRoot),lockIdentity=await lstat(lockPath);
 if((lockIdentity.mode&0o777)!==0o600)throw fail('storage');
 const lock=await read(lockPath,128,performance.now()+30000);if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\n$/u.test(lock.toString('utf8')))throw fail('storage');
 const pointerIdentity=await lstat(pointer);if((pointerIdentity.mode&0o777)!==0o600)throw fail('storage');
 const bytes=await read(pointer,128*1024,performance.now()+30000);let value:unknown;try{value=JSON.parse(bytes.toString('utf8'));}catch{throw fail('storage');}
 const name=field(value,'directory');if(typeof name!=='string'||!/^object-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(name))throw fail('storage');
 if(bytes.toString('utf8')!==JSON.stringify({version:1,directory:name,description})+'\n')throw fail('changed');
 const placement=Object.freeze({directory:join(publisherRoot,name),entrypoint:join(publisherRoot,name,description.entrypoint),digest:description.digest});
 const assertCurrent=async()=>{
  await directory(root,rootIdentity);await directory(publisherRoot,publisherIdentity);
  if(!same(lockIdentity,await lstat(lockPath))||sha(await read(lockPath,128,performance.now()+30000))!==sha(lock))throw fail('changed');
  if(!same(pointerIdentity,await lstat(pointer))||sha(await read(pointer,128*1024,performance.now()+30000))!==sha(bytes))throw fail('changed');
  await assertArtifactOutputPlacementCurrent(placement.directory,description);
  if(!same(pointerIdentity,await lstat(pointer))||sha(await read(pointer,128*1024,performance.now()+30000))!==sha(bytes))throw fail('changed');
  if(!same(lockIdentity,await lstat(lockPath))||sha(await read(lockPath,128,performance.now()+30000))!==sha(lock))throw fail('changed');
  await directory(root,rootIdentity);await directory(publisherRoot,publisherIdentity);
 };
 const assertCurrentSync=()=>{
  const until=performance.now()+30000,digest=createHash('sha256'),checked=new Set<string>();
  const dir=(path:string,expected?:Stats)=>{budget(until);const row=lstatSync(path);if(!row.isDirectory()||row.isSymbolicLink()||row.uid!==process.geteuid?.()||(row.mode&0o777)!==0o700||realpathSync(path)!==path||expected&&(row.dev!==expected.dev||row.ino!==expected.ino||row.uid!==expected.uid||row.gid!==expected.gid))throw fail('storage');if(!checked.has(path)){checked.add(path);digest.update(JSON.stringify([path,row.dev,row.ino,row.mode,row.uid,row.gid]));}};
  const fixed=(path:string,expected:Stats,bytes:Buffer,maximum:number)=>{const row=readNow(path,maximum,until);if(!same(expected,row.info)||sha(row.bytes)!==sha(bytes))throw fail('changed');digest.update(JSON.stringify([path,stamp(row.info),sha(row.bytes)]));};
  dir(root,rootIdentity);dir(publisherRoot,publisherIdentity);fixed(lockPath,lockIdentity,lock,128);fixed(pointer,pointerIdentity,bytes,128*1024);dir(placement.directory);
  for(const entry of description.entries){
   const parts=entry.path.split('/');let parent=placement.directory;for(const part of parts.slice(0,-1)){parent=join(parent,part);dir(parent);}
   const path=join(placement.directory,entry.path),row=readNow(path,entry.bytes,until);if(row.bytes.length!==entry.bytes||(row.info.mode&0o777)!==entry.mode||sha(row.bytes)!==entry.digest)throw fail('changed');digest.update(JSON.stringify([path,stamp(row.info),entry.digest]));
  }
  fixed(pointer,pointerIdentity,bytes,128*1024);fixed(lockPath,lockIdentity,lock,128);dir(root,rootIdentity);dir(publisherRoot,publisherIdentity);budget(until);return `sha256:${digest.digest('hex')}`;
 };
 await assertCurrent();return Object.freeze({placement,assertCurrent,assertCurrentSync,release(){/* Read-only; the parent retains its real writer/pin. */}});
}
/** Synchronous retained lifetime BEFORE any source read or storage creation.
 * Root is existing private issuer storage, never application/HTTP input. This
 * component remains unselected; a future closed compiler port owes own-process
 * selection, API/version binding and child/user join before releasing its use. */
function createToolchain(root:string,borrow:boolean,canonical=false){
 if(typeof root!=='string'||!isAbsolute(root)||resolve(root)!==root||root==='/'||root.length>32768||/[\\\0\r\n]/u.test(root))throw fail('input');
 const record:OwnedToolchainRecord={state:'uninitialized',lost:false,uses:0,pending:0,bytes:0,creationStarted:false,canonical};
 const assertInitializing=()=>{if(record.state!=='initializing')throw fail('closed');};
 return Object.freeze({
  initialize():Promise<CompilerOwnedToolchainArtifact>{
   if(record.state==='closing'||record.state==='closed')return Promise.reject(fail('closed'));
   if(record.initialization)return record.initialization;
   record.state='initializing';record.initialization=(async()=>{
    const storage=await lstat(root);if(!storage.isDirectory()||storage.isSymbolicLink()||storage.uid!==process.geteuid?.()||(storage.mode&0o777)!==0o700||await realpath(root)!==root)throw fail('storage');assertInitializing();
    const selected=await (canonical?canonicalSource():source());assertInitializing();
    if(selected.publicationPath!==undefined)record.publicationPath=selected.publicationPath;if(selected.publicationDigest!==undefined)record.publicationDigest=selected.publicationDigest;record.apiRoot=selected.apiRoot;record.apiEntrypoint=selected.apiEntrypoint;record.originalNativePath=selected.originalNativePath;record.version=selected.version;record.digest=selected.digest;record.apiDigest=selected.apiDigest;record.bytes=selected.bytes.length;record.apiProofs=selected.apiProofs;
    if(borrow){const held=await borrowPublished(root,selected);record.pin=held;record.syncCurrent=held.assertCurrentSync;assertInitializing();}
    else{
     record.creationStarted=true;
     record.publisher=await createPrivateArtifactOutputPublisher(join(root,'compiler-toolchain'),{maximumPlacements:1,maximumStoredBytes:72*1024*1024,maximumOutputBytes:66*1024*1024,maximumOutputs:4});assertInitializing();
     const output=outputsFor(root,selected),placement=await record.publisher.publish(output.input,output.entrypoint,output.outputs);assertInitializing();
     record.pin=await record.publisher.pin(placement);assertInitializing();
     const sync=await borrowPublished(root,selected);record.syncCurrent=sync.assertCurrentSync;assertInitializing();
    }
    const placement=record.pin.placement;
    record.ownedApiRoot=join(placement.directory,'node_modules/esbuild');record.ownedApiEntrypoint=join(record.ownedApiRoot,'lib/main.js');
    await record.pin.assertCurrent();assertInitializing();
    const current=await read(placement.entrypoint,32*1024*1024,performance.now()+30000);if(sha(current)!==selected.digest)throw fail('changed');assertInitializing();
    await metadataCurrent(record);assertInitializing();
    record.syncBaseline=record.syncCurrent?.();if(!record.syncBaseline)throw fail('storage');assertInitializing();
    const token:CompilerOwnedToolchainArtifact=Object.freeze({kind:'compiler-owned-toolchain-artifact'});artifacts.set(token,record);record.state='prepared';return token;
   })().catch(cause=>{record.lost=true;if(record.state!=='closing'&&record.state!=='closed')record.state='failed';throw cause instanceof Error&&failures.has(cause)?cause:fail(record.creationStarted?'storage':'source');});
   return record.initialization;
  },
  observation(){return Object.freeze({state:record.state,lost:record.lost,activeUses:record.uses,pendingReproofs:record.pending,maximumUses:8,bytes:record.bytes});},
  close():Promise<void>{
   if(record.closing)return record.closing;if(record.state==='closed')return Promise.resolve();record.state='closing';
   record.closing=(async()=>{
    await record.initialization?.catch(()=>{});
    if(record.uses||record.pending){record.drained??=new Promise<void>(resolve=>{record.drain=resolve;});await record.drained;}
    if(record.creationStarted&&!record.publisher)throw fail('close-incomplete');
    record.pin?.release();await record.publisher?.close();delete record.pin;delete record.publisher;record.state='closed';
   })();return record.closing;
  },
 });
}
/** Writer owned by the API issuer; close only after its compiler children join. */
export function createCompilerOwnedToolchain(root:string){return createToolchain(root,false);}
/** Internal canonical producer only; fixed workspace/public pair, never an
 * installed fallback, authoring option or caller-supplied publication. */
export function createCanonicalCompilerOwnedToolchain(root:string){return createToolchain(root,false,true);}
/** Read-only child component. Production must derive root from the fully bound
 * owner generation, not caller paths; this DATA reader still grants no import. */
export function createCompilerOwnedToolchainReader(root:string){return createToolchain(root,true);}
export function retainCompilerOwnedToolchain(value:unknown):CompilerOwnedToolchainUse{
 const record=value&&typeof value==='object'?artifacts.get(value):undefined;
 if(!record||record.state!=='prepared'||record.lost)throw fail('closed');
 if(record.uses>=8)throw fail('capacity');
 const use:CompilerOwnedToolchainUse=Object.freeze({kind:'compiler-owned-toolchain-use'});record.uses++;uses.set(use,{record,released:false});return use;
}
/** Exact selected OUTPUT only. It is not a permission to run that path; the
 * future owning child protocol must still select/reprove the genuine use. */
export async function reproveCompilerOwnedToolchain(value:unknown){
 const use=value&&typeof value==='object'?uses.get(value):undefined;
 if(!use)throw fail('closed');const record=use.record;assertUseActive(use);
 if(!record.pin||(!record.canonical&&(!record.publicationPath||!record.publicationDigest))||!record.apiRoot||!record.apiEntrypoint||!record.originalNativePath||!record.ownedApiRoot||!record.ownedApiEntrypoint||!record.apiDigest||!record.syncCurrent||!record.syncBaseline||!record.version||!record.digest)throw fail('closed');
 if(record.pending)throw fail('busy');record.pending++;
 try{
  await metadataCurrent(record);await record.pin.assertCurrent();await metadataCurrent(record);if(record.syncCurrent()!==record.syncBaseline)throw fail('changed');assertUseActive(use);
  return Object.freeze({originalApiEntrypoint:record.apiEntrypoint,originalNativePath:record.originalNativePath,executable:record.pin.placement.entrypoint,apiRoot:record.ownedApiRoot,apiEntrypoint:record.ownedApiEntrypoint,version:record.version,digest:record.digest,apiDigest:record.apiDigest,currentnessDigest:record.syncBaseline});
 }catch(cause){record.lost=true;throw cause instanceof Error&&failures.has(cause)?cause:fail('changed');}finally{record.pending--;drain(record);}
}
export function releaseCompilerOwnedToolchain(value:unknown):void{
 const use=value&&typeof value==='object'?uses.get(value):undefined;if(!use)throw fail('closed');
 if(!use.released){use.released=true;use.record.uses--;drain(use.record);}
}

/** Genuine use only, before/after a synchronous API call. This returns DATA,
 * never an executor. Read budgets remain cooperative; an outer child watchdog
 * and exact process/group join are still mandatory for actual execution. */
export function assertCompilerOwnedToolchainCurrentSync(value:unknown):void{
 const use=value&&typeof value==='object'?uses.get(value):undefined;if(!use)throw fail('closed');assertUseActive(use);const record=use.record;
 if(record.pending)throw fail('busy');
 try{
  if(!record.syncCurrent||!record.syncBaseline||!record.apiProofs)throw fail('closed');
  const until=performance.now()+30000;
  if(!record.canonical){if(!record.publicationPath||!record.publicationDigest)throw fail('closed');if(sha(readNow(record.publicationPath,4*1024*1024,until).bytes)!==record.publicationDigest)throw fail('changed');}
  for(const proof of record.apiProofs){const row=readNow(proof.path,32*1024*1024,until,proof.sourceData===true);if(row.bytes.length!==proof.bytes||sha(row.bytes)!==proof.sha256)throw fail('changed');}
  if(record.syncCurrent()!==record.syncBaseline)throw fail('changed');assertUseActive(use);
 }catch(cause){record.lost=true;throw cause instanceof Error&&failures.has(cause)?cause:fail('changed');}
}

/** Fixed supplier publication check only. Unknown/malformed installed protocol
 * never chooses legacy or another storage/executable. No caller selector. */
export async function usesInstalledCompilerOwnedToolchain():Promise<boolean>{
 const location=fixedCompilerExecutionUnitLocation();
 try{await lstat(location.portableManifestFile);}catch(cause){
  const absent=cause&&typeof cause==='object'&&Object.getOwnPropertyDescriptor(cause,'code')?.value==='ENOENT';
  if(absent){
   // A standard public npm package cannot ship a machine-specific cohort seal
   // (dist/compiler-execution-unit-portable.json), so ordinary npm installs use
   // the standard local compiler path unless strict cohort verification is requested.
   // @environment runtime ARCHIMANCY_REQUIRE_PORTABLE_COMPILER_UNIT
   if(location.shape!=='workspace'&&process.env.ARCHIMANCY_REQUIRE_PORTABLE_COMPILER_UNIT==='1'){
    const error=new Error('COMPILER_OWNED_TOOLCHAIN_UNAVAILABLE check=publication: dist/compiler-execution-unit-portable.json is missing from the installed compiler; install the cohort packed by scripts/pack-source-cohort.mjs --portable-compiler-unit, not a plain npm pack');failures.add(error);throw retainCompilerBootstrapFailurePhase(error,fail('publication'));
   }
   return false;
  }
  throw fail('publication');
 }
 const raw=await read(location.portableManifestFile,4*1024*1024,performance.now()+30000);let value:unknown;
 try{value=JSON.parse(raw.toString('utf8'));}catch{throw fail('publication');}
 try{
  if(field(value,'schema')==='compiler-portable-execution-files/v2'){decodeInstalledCompilerExecutionPublication(value);return true;}
  if(field(value,'schema')==='compiler-portable-execution-files/v1'){decodeCompilerPortableExecutionFiles(value);return false;}
 }catch{throw fail('publication');}
 throw fail('publication');
}
