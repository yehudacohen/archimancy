import {createHash} from 'node:crypto';
import {constants,type Stats} from 'node:fs';
import {lstat,open,opendir,realpath} from 'node:fs/promises';
import {isAbsolute,join,relative,resolve} from 'node:path';
import {types} from 'node:util';

/** Content observation only. A caller-selected set of roots CANNOT establish
 * complete supplier/dependency membership or issue a loader/reuse exemption.
 * The future installation issuer must separately bind its complete package and
 * resolution namespace manifest before using this digest. Not publicly exported. */
export interface CompilerInstallationPackageContent {readonly root:string;readonly name:string;readonly version:string;}
export interface CompilerInstallationContent {
 readonly executionClosureQualified:false;readonly digest:string;
 readonly packages:number;readonly entries:number;readonly bytes:number;
}
type Check='input'|'root'|'link'|'ownership'|'file-type'|'changed'|'capacity'|'timeout'|'closed'|'busy';
const failures=new WeakSet<Error>();
const fail=(check:Check)=>{const error=new Error(`COMPILER_INSTALLATION_CONTENT_UNAVAILABLE check=${check}`);failures.add(error);return error;};
const maximumEntries=16384,maximumBytes=256*1024*1024,maximumMetadataBytes=4*1024*1024;
const same=(a:Stats,b:Stats)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
const inside=(root:string,path:string)=>{const local=relative(root,path);return local!== '..'&&!local.startsWith('../')&&!isAbsolute(local);};
function rows(input:readonly CompilerInstallationPackageContent[]){
 if(!Array.isArray(input)||types.isProxy(input)||Object.getPrototypeOf(input)!==Array.prototype||input.length===0||input.length>1024||Reflect.ownKeys(input).length!==input.length+1)throw fail('input');
 const seen=new Set<string>(),copied:CompilerInstallationPackageContent[]=[];for(let index=0;index<input.length;index++){
  const d=Object.getOwnPropertyDescriptor(input,String(index));if(!d||!Object.hasOwn(d,'value'))throw fail('input');const value:unknown=d.value;
  if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw fail('input');
  const keys=Reflect.ownKeys(value);if(keys.length!==3||keys.some(key=>!['root','name','version'].includes(String(key))))throw fail('input');
  const read=(key:string)=>{const descriptor=Object.getOwnPropertyDescriptor(value,key);if(!descriptor?.enumerable||!Object.hasOwn(descriptor,'value')||typeof descriptor.value!=='string'||descriptor.value.length>32768||/[\0\r\n]/u.test(descriptor.value))throw fail('input');return descriptor.value;};
  const root=read('root'),name=read('name'),version=read('version');
  if(!isAbsolute(root)||resolve(root)!==root||root==='/'||seen.has(root)||!name||!version)throw fail('input');seen.add(root);copied.push(Object.freeze({root,name,version}));
 }return Object.freeze(copied.sort((a,b)=>a.root<b.root?-1:a.root>b.root?1:0));
}
/** Bounded tree hash uses O(depth + one directory + 64KiB) working memory rather
 * than one resolve/load witness per compiler import. It reads bytes through
 * descriptors, never imports/evaluates them, never follows links, changes modes,
 * adds roots, starts processes or grants execution authority. All members,
 * including assets/package metadata, contribute; no extension whitelist/omission.
 * Check-use-check is currentness evidence, not a filesystem lock or custody. */
export async function captureCompilerInstallationContent(input:readonly CompilerInstallationPackageContent[],timeoutMs=30000,bounds:Readonly<{maximumEntries:number;maximumBytes:number;maximumMetadataBytes:number}>={maximumEntries,maximumBytes,maximumMetadataBytes}){
 const packages=rows(input);
 if(!bounds||types.isProxy(bounds)||![Object.prototype,null].includes(Object.getPrototypeOf(bounds))||Reflect.ownKeys(bounds).length!==3)throw fail('input');
 const limit=(key:'maximumEntries'|'maximumBytes'|'maximumMetadataBytes',maximum:number)=>{const d=Object.getOwnPropertyDescriptor(bounds,key);if(!d?.enumerable||!Object.hasOwn(d,'value')||!Number.isSafeInteger(d.value)||d.value<1||d.value>maximum)throw fail('input');return d.value;};
 const entryLimit=limit('maximumEntries',maximumEntries),byteLimit=limit('maximumBytes',maximumBytes),metadataLimit=limit('maximumMetadataBytes',maximumMetadataBytes);
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw fail('input');
 let phase:'open'|'closing'|'closed'='open',pending:Promise<CompilerInstallationContent>|undefined,failure:Error|undefined,closing:Promise<void>|undefined;
 const measure=async():Promise<CompilerInstallationContent>=>{
  const until=performance.now()+timeoutMs,hash=createHash('sha256');let entries=0,bytes=0,metadata=0;
  const budget=()=>{if(performance.now()>=until)throw fail('timeout');};
  const add=(value:unknown)=>{const text=JSON.stringify(value),size=Buffer.byteLength(text);if(size>metadataLimit-metadata)throw fail('capacity');metadata+=size;hash.update(`${size}:`).update(text);};
  const check=(s:Stats)=>{if(s.isSymbolicLink())throw fail('link');if(s.uid!==process.geteuid?.()||(s.isDirectory()&&(s.mode&0o022)!==0))throw fail('ownership');};
  const walk=async(root:string,path:string):Promise<void>=>{
   budget();if(++entries>entryLimit)throw fail('capacity');const before=await lstat(path);check(before);
   if(await realpath(path)!==path||!inside(root,path))throw fail('root');
   const local=relative(root,path);add([local,before.isDirectory()?'directory':before.isFile()?'file':'other',before.dev,before.ino,before.nlink,before.mode,before.uid,before.gid,before.mtimeMs,before.ctimeMs]);
   if(before.isDirectory()){
    const names:string[]=[],directory=await opendir(path);try{for(;;){budget();const entry=await directory.read();if(!entry)break;if(names.length>=entryLimit-entries)throw fail('capacity');names.push(entry.name);}}finally{await directory.close();}names.sort();
    for(const name of names){budget();if(name==='.'||name==='..'||name.includes('/')||name.includes('\0')||/^\.env(?:\.|$)/u.test(name))throw fail('file-type');await walk(root,join(path,name));}
    const after=await lstat(path);if(!same(before,after))throw fail('changed');
   }else if(before.isFile()){
    if(before.size>byteLimit-bytes)throw fail('capacity');
    const descriptor=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
     const opened=await descriptor.stat();if(!same(before,opened)||!opened.isFile())throw fail('changed');
     if(await realpath(path)!==path)throw fail('root');const fileHash=createHash('sha256'),buffer=Buffer.allocUnsafe(65536);let count=0;
     while(count<opened.size){budget();const read=await descriptor.read(buffer,0,Math.min(buffer.length,opened.size-count),count);if(!read.bytesRead)throw fail('changed');fileHash.update(buffer.subarray(0,read.bytesRead));count+=read.bytesRead;}
     const after=await descriptor.stat(),named=await lstat(path);if(!same(opened,after)||!same(opened,named)||await realpath(path)!==path)throw fail('changed');
     bytes+=count;add([count,fileHash.digest('hex')]);
    }finally{await descriptor.close();}
   }else throw fail('file-type');
  };
  add(['compiler-installation-content/v1',process.versions.node,process.versions.modules,process.versions.v8,process.platform,process.arch,process.execPath]);
  for(const row of packages){budget();const before=await lstat(row.root);check(before);if(!before.isDirectory())throw fail('file-type');add([row.root,row.name,row.version]);await walk(row.root,row.root);}
  budget();return Object.freeze({executionClosureQualified:false,digest:`sha256:${hash.digest('hex')}`,packages:packages.length,entries,bytes});
 };
 const read=()=>measure().catch(cause=>{throw cause instanceof Error&&failures.has(cause)?cause:fail('changed');});
 const baseline=await read();const confirmed=await read();if(confirmed.digest!==baseline.digest)throw fail('changed');
 const observation=()=>baseline;
 const assertCurrent=():Promise<CompilerInstallationContent>=>{
  if(phase!=='open')return Promise.reject(fail('closed'));if(failure)return Promise.reject(failure);if(pending)return Promise.reject(fail('busy'));
  pending=measure().then(value=>{if(value.digest!==baseline.digest||phase!=='open')throw fail('changed');return value;}).catch(()=>{failure??=fail('changed');throw failure;}).finally(()=>{pending=undefined;});return pending;
 };
 const close=():Promise<void>=>{if(closing)return closing;phase='closing';closing=(async()=>{await pending?.catch(()=>{});phase='closed';})();return closing;};
 return Object.freeze({observation,assertCurrent,close});
}
