// Unselected DATA-only component. It does not authenticate an archive, run an
// extractor, read a file, mint an execution token, or publish a package.
import {createHash} from 'node:crypto';
import {isAbsolute,resolve} from 'node:path';
import {types} from 'node:util';
import {publishablePackageNames} from './publishable-packages.mjs';

const failure=check=>new Error(`MIXED_PORTABLE_MEMBER_UNAVAILABLE check=${check}`);
const packageCount=publishablePackageNames.length;
const hashes=/^[a-f0-9]{64}$/u, prefixed=/^sha256:[a-f0-9]{64}$/u;
const maxFile=64*1024*1024,maxTotal=256*1024*1024,maxFiles=16384,maxMetadata=4*1024*1024;
const plans=new WeakMap();
function fields(value,keys){
 if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).length!==keys.length)throw failure('input');
 const result=Object.create(null);
 for(const key of keys){const d=Object.getOwnPropertyDescriptor(value,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))throw failure('input');result[key]=d.value;}
 return result;
}
function array(value,maximum,minimum=0){
 if(!Array.isArray(value)||types.isProxy(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length<minimum||value.length>maximum||Reflect.ownKeys(value).length!==value.length+1)throw failure('input');
 return Array.from({length:value.length},(_,index)=>{const d=Object.getOwnPropertyDescriptor(value,String(index));if(!d||!Object.hasOwn(d,'value'))throw failure('input');return d.value;});
}
function text(value,maximum=256){if(typeof value!=='string'||!value||value.length>maximum||/[\0\r\n]/u.test(value))throw failure('input');return value;}
function size(value,maximum){if(!Number.isSafeInteger(value)||value<0||value>maximum)throw failure('capacity');return value;}
function packageName(value){const s=text(value);if(!/^(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+$/u.test(s)||['.','..','node_modules'].includes(s))throw failure('package');return s;}
function version(value){const s=text(value);if(!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?$/u.test(s))throw failure('package');return s;}
function member(value){
 const path=text(value,32768);
 if(isAbsolute(path)||/[\\\0\r\n*?\[\]]/u.test(path)||path.split('/').some(p=>!p||p==='.'||p==='..'||p==='node_modules'||/^\.env(?:\.|$)/iu.test(p)))throw failure('member');
 return path;
}
const key=(name,ver)=>`${name}\0${ver}`;

export function validateMixedArchiveDescriptors(input){
 const names=new Set(),paths=new Set();
 return Object.freeze(array(input,packageCount,packageCount).map(value=>{
  const row=fields(value,['packageName','version','path','bytes','sha256']),name=packageName(row.packageName),ver=version(row.version),path=text(row.path,4096),bytes=size(row.bytes,256*1024*1024);
  if(names.has(name)||paths.has(path)||!isAbsolute(path)||resolve(path)!==path||bytes===0||typeof row.sha256!=='string'||!hashes.test(row.sha256))throw failure('archive');
  names.add(name);paths.add(path);return Object.freeze({packageName:name,version:ver,path,bytes,sha256:row.sha256});
 }));
}

function decodeFamily(catalog,archives){
 const approved=new Map();
 for(const value of array(catalog,packageCount,packageCount)){
  const row=fields(value,['name','version']),name=packageName(row.name),ver=version(row.version),id=key(name,ver);
  if(approved.has(id)||[...approved.values()].some(x=>x.name===name))throw failure('duplicate');approved.set(id,{name,version:ver});
 }
 const matched=new Map();
 for(const row of validateMixedArchiveDescriptors(archives)){
  const id=key(row.packageName,row.version);if(!approved.has(id)||matched.has(id))throw failure('archive');matched.set(id,row);
 }
 if(matched.size!==approved.size)throw failure('archive');
 return {approved,matched};
}
/** DATA-only early family check. Physical archive bytes and metadata require
 * independent held-descriptor authentication in the selected owner. */
export function validateMixedArchiveFamily(catalog,archives){return Object.freeze([...decodeFamily(catalog,archives).matched.values()]);}

/** Build a bounded immutable DATA comparison plan. The caller must independently
 * bind catalog and archive descriptors to genuine producer/retained identities. */
export function planMixedPortableMembers(publication,catalog,archives){
 const {approved,matched}=decodeFamily(catalog,archives);
 const input=fields(publication,['schema','node','packages']);if(input.schema!=='compiler-portable-execution-files/v1')throw failure('input');
 const node=fields(input.node,['version','modules','v8','platform','arch']);for(const v of Object.values(node))text(v);
 const packages=array(input.packages,1024,1),seenPackages=new Set(),entries=[];let total=0,metadataBytes=0;
 for(const raw of packages){
  const pkg=fields(raw,['name','version','metadata','files']),name=text(pkg.name),ver=text(pkg.version),id=key(name,ver);
  if(seenPackages.has(id))throw failure('duplicate');seenPackages.add(id);
  const seenMetadata=new Set();for(const value of array(pkg.metadata,2,1)){const m=fields(value,['bytes','sha256']);size(m.bytes,1024*1024);if(typeof m.sha256!=='string'||!prefixed.test(m.sha256)||seenMetadata.has(m.sha256))throw failure('metadata');seenMetadata.add(m.sha256);}
  const memberRows=array(pkg.files,maxFiles),archive=matched.get(id);
  // All catalog identities, including an unscoped supplier package, require
  // archive correspondence. External non-catalog packages retain the separate
  // existing installation/layout seal. Unknown supplier identities refuse.
  if(!archive){if(name.startsWith('@archimancy/')||[...approved.values()].some(x=>x.name===name))throw failure('archive');continue;}
  packageName(name);version(ver);
  const seen=new Set();
  for(const rawMember of memberRows){
   const f=fields(rawMember,['path','bytes','sha256','module']),path=member(f.path),bytes=size(f.bytes,maxFile);
   if(path==='package.json'||seen.has(path)||typeof f.sha256!=='string'||!prefixed.test(f.sha256)||typeof f.module!=='boolean')throw failure('member');
   seen.add(path);total+=bytes;metadataBytes+=Buffer.byteLength(name)+Buffer.byteLength(ver)+Buffer.byteLength(path)+256;
   if(entries.length>=maxFiles||total>maxTotal||metadataBytes>maxMetadata)throw failure('capacity');
   entries.push(Object.freeze({archive,member:path,bytes,sha256:f.sha256,module:f.module}));
  }
 }
 const compiler=[...approved.values()].filter(row=>row.name==='@archimancy/compiler');
 if(compiler.length!==1||!seenPackages.has(key(compiler[0].name,compiler[0].version)))throw failure('package');
 if(!entries.some(row=>row.archive.packageName==='@archimancy/compiler'))throw failure('member');
 const result=Object.freeze({entries:Object.freeze(entries),archives:Object.freeze([...matched.values()]),archiveCount:matched.size,totalBytes:total});plans.set(result,result);return result;
}

/** Verify every expected observation exactly once. This is not physical archive
 * proof: the caller must separately authenticate held archive FDs, extraction,
 * member type, real exit/join, byte bounds and before/after currentness. */
function memberVerifier(plan,subset){
 if(!plan||typeof plan!=='object'||!plans.has(plan))throw failure('input');
 const expected=new Map();
 for(const row of plan.entries){if(!subset(row))continue;const id=`${row.archive.path}\0${row.member}`;if(expected.has(id))throw failure('duplicate');expected.set(id,row);}
 const seen=new Set();let lost=false,finished=false;
 return Object.freeze({
  observe(value){
   if(lost||finished)throw failure('closed');
   try{
    const row=fields(value,['archivePath','member','kind','bytes']);
    const id=`${text(row.archivePath,4096)}\0${member(row.member)}`,wanted=expected.get(id);
    if(!wanted||seen.has(id)||row.kind!=='regular'||!Buffer.isBuffer(row.bytes)||row.bytes.length!==wanted.bytes)throw failure('member');
    if('sha256:'+createHash('sha256').update(row.bytes).digest('hex')!==wanted.sha256)throw failure('content');
    seen.add(id);
   }catch(cause){lost=true;throw cause;}
  },
  finish(){
   if(lost||finished)throw failure('closed');finished=true;
   if(seen.size!==expected.size)throw failure('member');
   return Object.freeze({matchedMembers:seen.size,archiveCount:plan.archiveCount,physicalArchiveAuthenticated:false,executionClosureQualified:false});
  },
 });
}
export const createMixedPortableMemberVerifier=plan=>memberVerifier(plan,()=>true);
export const createMixedPortableRetainedVerifier=plan=>memberVerifier(plan,row=>row.archive.packageName!=='@archimancy/compiler');
export const createMixedPortableCompilerVerifier=plan=>memberVerifier(plan,row=>row.archive.packageName==='@archimancy/compiler');

/** A final archive family may replace ONLY the compiler archive. All other
 * descriptor identities and every expected supplier member stay byte-equal. */
export function verifyMixedPortableFamilyTransition(before,after){
 if(!plans.has(before)||!plans.has(after))throw failure('input');
 const keyArchive=row=>key(row.packageName,row.version);
 const final=new Map(after.archives.map(row=>[keyArchive(row),row]));
 let replaced=0;
 for(const prior of before.archives){
  const current=final.get(keyArchive(prior));if(!current)throw failure('archive');
  if(prior.packageName==='@archimancy/compiler'){
   if(prior.path===current.path)throw failure('archive');replaced++;
  }else if(JSON.stringify(prior)!==JSON.stringify(current))throw failure('archive');
 }
 const memberIdentity=plan=>plan.entries.map(row=>({name:row.archive.packageName,version:row.archive.version,member:row.member,bytes:row.bytes,sha256:row.sha256,module:row.module})).sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:JSON.stringify(a)>JSON.stringify(b)?1:0);
 if(replaced!==1||JSON.stringify(memberIdentity(before))!==JSON.stringify(memberIdentity(after)))throw failure('member');
 return Object.freeze({retainedArchives:before.archiveCount-replaced,compilerArchiveReplaced:true,executionClosureQualified:false});
}
export function verifyMixedPortableMembers(plan,observations){
 const verifier=createMixedPortableMemberVerifier(plan);
 for(const observation of array(observations,maxFiles))verifier.observe(observation);
 return verifier.finish();
}
