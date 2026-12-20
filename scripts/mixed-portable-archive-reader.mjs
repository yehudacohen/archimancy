// First-party portable archive reader used by portable compiler publication.
// No caller-selected executable or shell; physical archive access stays bounded.
import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {TextDecoder,types} from 'node:util';
import {createMixedPortableRetainedVerifier,createMixedPortableCompilerVerifier} from './mixed-portable-member-proof.mjs';
import {runFixedTar} from './fixed-tar-courier.mjs';
const fail=check=>new Error(`MIXED_PORTABLE_ARCHIVE_UNAVAILABLE check=${check}`);
const maxArchive=256*1024*1024,maxBatch=64*1024*1024,maxArgs=32768,maxMembers=64;
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const decode=buffer=>{try{return new TextDecoder('utf-8',{fatal:true}).decode(buffer);}catch{throw fail('listing');}};
const manifestMember='dist/compiler-execution-unit-portable.json';
function manifestInfo(value){
 if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).length!==2)throw fail('manifest');
 const b=Object.getOwnPropertyDescriptor(value,'bytes'),s=Object.getOwnPropertyDescriptor(value,'sha256');
 if(!b?.enumerable||!s?.enumerable||!Object.hasOwn(b,'value')||!Object.hasOwn(s,'value')||!Number.isSafeInteger(b.value)||b.value<1||b.value>4*1024*1024||typeof s.value!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(s.value))throw fail('manifest');
 return Object.freeze({bytes:b.value,sha256:s.value});
}
export function createFinalCompilerManifestVerifier(verifier,manifest){
 if(!verifier||typeof verifier.observe!=='function')throw fail('manifest');manifest=manifestInfo(manifest);
 let seen=false,lost=false,finished=false;
 return Object.freeze({observe(value){
  if(lost||finished)throw fail('manifest');
  try{if(value.member!==manifestMember)return verifier.observe(value);if(seen||value.kind!=='regular'||!Buffer.isBuffer(value.bytes)||value.bytes.length!==manifest.bytes||'sha256:'+createHash('sha256').update(value.bytes).digest('hex')!==manifest.sha256)throw fail('manifest');seen=true;}catch(cause){lost=true;throw cause;}
 },finish(){if(lost||finished||!seen)throw fail('manifest');finished=true;return true;}});
}

/** Listing/type checks MUST complete before any tar content extraction. */
export function validateMixedTarListings(rows,namesBuffer,verboseBuffer){
 if(!Array.isArray(rows)||rows.length<1||rows.length>maxMembers||!Buffer.isBuffer(namesBuffer)||!Buffer.isBuffer(verboseBuffer)||namesBuffer.length>4*1024*1024||verboseBuffer.length>4*1024*1024)throw fail('capacity');
 const expected=new Map();for(const row of rows){const target='package/'+row.member;if(expected.has(target))throw fail('duplicate');expected.set(target,row);}
 const lines=buffer=>{const value=decode(buffer);if(!value.endsWith('\n')||value.includes('\r'))throw fail('listing');return value.slice(0,-1).split('\n');};
 const names=lines(namesBuffer),verbose=lines(verboseBuffer);if(names.length!==rows.length||verbose.length!==rows.length||new Set(names).size!==names.length)throw fail('listing');
 const ordered=[];
 for(let i=0;i<names.length;i++){
  const name=names[i],row=expected.get(name),line=verbose[i];
  if(!row||!line.endsWith(' '+name))throw fail('listing');
  // LANG/LC_ALL=C and the fixed system tar select this closed listing shape.
  // These are ACTUAL listed member lengths, not expected-length partitions.
  // Unknown modes/owners/date fields refuse before any body is requested.
  const fields=line.slice(0,-name.length-1).trim().split(/ +/u);
  if(fields.length!==8||!/^-[rwxStTs-]{9}$/u.test(fields[0])||!/^(?:0|[1-9][0-9]*)$/u.test(fields[1])||
   !fields.slice(2,4).every(x=>/^[A-Za-z0-9_.+-]{1,64}$/u.test(x))||!/^(?:0|[1-9][0-9]*)$/u.test(fields[4])||
   !/^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/u.test(fields[5])||!/^(?:[1-9]|[12][0-9]|3[01])$/u.test(fields[6])||!/^(?:(?:[01][0-9]|2[0-3]):[0-5][0-9]|[0-9]{4})$/u.test(fields[7]))throw fail('listing');
  if(name==='package/package.json'&&fields[0]!=='-rw-r--r--')throw fail('manifest-mode');
  const listedBytes=Number(fields[4]);
  if(!Number.isSafeInteger(listedBytes)||listedBytes<0||listedBytes>maxBatch||(row.bytes!==undefined&&listedBytes!==row.bytes))throw fail('member');
  ordered.push(Object.freeze({...row,listedBytes}));
 }
 return ordered;
}
/** Verify one member using the previously authenticated actual listing length. */
export function validateMixedTarMember(row,bytes,verifier,archivePath){
 if(!Buffer.isBuffer(bytes)||bytes.length!==row.bytes||bytes.length>maxBatch)throw fail('member');
 verifier.observe({archivePath,member:row.member,kind:'regular',bytes});
}
/** DATA-only test seam. Production supplies only the fixed tar adapter below. */
export async function collectMixedTarBatch(rows,read,verifier,archivePath){
 if(typeof read!=='function')throw fail('input');
 const names=await read('names'),verbose=await read('verbose');
 const ordered=validateMixedTarListings(rows,names,verbose),total=ordered.reduce((n,row)=>n+row.listedBytes,0);
 if(!Number.isSafeInteger(total)||total>maxBatch)throw fail('capacity');
 const content=await read('content',ordered);
 if(!Buffer.isBuffer(content)||content.length!==total)throw fail('member');
 let offset=0;
 for(const row of ordered){const end=offset+row.listedBytes;validateMixedTarMember(row,content.subarray(offset,end),verifier,archivePath);offset=end;}
}

async function stable(path,fd,expected){
 const opened=await fd.stat({bigint:true}),current=await lstat(path,{bigint:true});
 if(!same(opened,expected)||!same(current,expected)||await realpath(path)!==path)throw fail('changed');
}
async function hashOpened(fd,expected){
 const digest=createHash('sha256'),buffer=Buffer.allocUnsafe(65536);let count=0,total=Number(expected.size);
 while(count<total){const part=await fd.read(buffer,0,Math.min(buffer.length,total-count),count);if(!part.bytesRead)throw fail('archive');digest.update(buffer.subarray(0,part.bytesRead));count+=part.bytesRead;}
 return digest.digest('hex');
}
async function runTar(archive,expected,mode,limit,guard,owner,deadline){
 await guard();const fd=await open(archive.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  await stable(archive.path,fd,expected);let result;
  try{result=await runFixedTar({archiveFd:fd.fd,mode,members:archive.members,stdoutLimit:limit,stderrLimit:1024*1024,owner,deadline});}catch{throw fail('tar');}
  await stable(archive.path,fd,expected);await guard();return result.bytes;
 }finally{await fd.close();}
}
function batches(rows){
 const output=[];let batch=[],bytes=0,args=0;
 for(const row of rows){const n=Buffer.byteLength('package/'+row.member)+1;if(n>maxArgs||row.bytes>maxBatch)throw fail('capacity');
  if(batch.length&&(batch.length>=maxMembers||bytes+row.bytes>maxBatch||args+n>maxArgs)){output.push(batch);batch=[];bytes=0;args=0;}
  batch.push(row);bytes+=row.bytes;args+=n;
 }
 if(batch.length)output.push(batch);return output;
}

/** Authenticate all caller-bound archive bytes and selected published
 * members. The caller still proves the catalog, archive metadata, source
 * provenance and caller/child custody; this emits no installed/runtime token. */
async function attest(plan,beforeCommand,phase,manifest,processOwner){
 if(typeof beforeCommand!=='function'||types.isProxy(beforeCommand))throw fail('guard');
 if(!processOwner||typeof processOwner!=='object'||types.isProxy(processOwner)||![Object.prototype,null].includes(Object.getPrototypeOf(processOwner))||Reflect.ownKeys(processOwner).length!==3)throw fail('guard');
 const j=Object.getOwnPropertyDescriptor(processOwner,'journal'),r=Object.getOwnPropertyDescriptor(processOwner,'requestRetirement'),c=Object.getOwnPropertyDescriptor(processOwner,'channel');
 if(!j?.enumerable||!r?.enumerable||!c?.enumerable||!Object.hasOwn(j,'value')||!Object.hasOwn(r,'value')||!Object.hasOwn(c,'value'))throw fail('guard');
 if(phase==='compiler-final')manifest=manifestInfo(manifest);
 const verifier=phase==='retained'?createMixedPortableRetainedVerifier(plan):createMixedPortableCompilerVerifier(plan),until=performance.now()+480000;
 const guard=async()=>{if(performance.now()>=until)throw fail('timeout');await beforeCommand();if(performance.now()>=until)throw fail('timeout');};
 const owner={journal:j.value,guard,requestRetirement:r.value,channel:c.value};
 let checked=0,manifestObserver;
 for(const archive of plan.archives){
  await guard();const before=await lstat(archive.path,{bigint:true});
  if(!before.isFile()||before.isSymbolicLink()||before.uid!==BigInt(process.geteuid())||(before.mode&0o022n)!==0n||before.nlink!==1n||before.size!==BigInt(archive.bytes)||before.size<1n||before.size>BigInt(maxArchive)||await realpath(archive.path)!==archive.path)throw fail('archive');
  const held=await open(archive.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   await stable(archive.path,held,before);if(await hashOpened(held,before)!==archive.sha256)throw fail('archive');await stable(archive.path,held,before);
   const rows=plan.entries.filter(row=>row.archive.path===archive.path&&(phase==='retained'?archive.packageName!=='@archimancy/compiler':archive.packageName==='@archimancy/compiler'));
   let observer=verifier;
   if(phase==='compiler-final'&&archive.packageName==='@archimancy/compiler'){
    if(rows.some(row=>row.member===manifestMember))throw fail('manifest');
    rows.push({member:manifestMember,bytes:manifest.bytes});
    manifestObserver=createFinalCompilerManifestVerifier(verifier,manifest);observer=manifestObserver;
   }
   for(const batch of batches(rows)){
    const item={path:archive.path,members:batch.map(row=>'package/'+row.member)};
    await collectMixedTarBatch(batch,(kind,listed)=>{
     if(kind==='names')return runTar(item,before,'names',4*1024*1024,guard,owner,until);
     if(kind==='verbose')return runTar(item,before,'verbose',4*1024*1024,guard,owner,until);
     if(kind==='content')return runTar({path:archive.path,members:listed.map(row=>'package/'+row.member)},before,'content',Math.max(1,listed.reduce((n,row)=>n+row.listedBytes,0)+1),guard,owner,until);
     throw fail('input');
    },observer,archive.path);
   }
   await guard();await stable(archive.path,held,before);if(await hashOpened(held,before)!==archive.sha256)throw fail('changed');await stable(archive.path,held,before);checked++;
  }finally{await held.close();}
 }
 const result=verifier.finish();if(checked!==result.archiveCount)throw fail('archive');if(phase==='compiler-final'&&(!manifestObserver||manifestObserver.finish()!==true))throw fail('manifest');
 return Object.freeze({phase,archivesChecked:checked,matchedMembers:result.matchedMembers,archiveBytesMatched:true,memberBytesMatched:true,...(phase==='compiler-final'?{portableManifestMatched:true}:{}),archiveMetadataSeparatelyRequired:true,processCustodyQualified:false,executionClosureQualified:false});
}
export const attestMixedPortableRetainedMembers=(plan,beforeCommand,processOwner)=>attest(plan,beforeCommand,'retained',undefined,processOwner);
export const attestMixedPortableFinalCompilerMembers=(plan,beforeCommand,manifest,processOwner)=>attest(plan,beforeCommand,'compiler-final',manifest,processOwner);
