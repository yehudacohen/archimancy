import {createCompilerExecutionOpenGate,joinCompilerExecutionStatProofs} from './compiler-execution-file-proof-pool.js';
import { defaultCompilerProofDeadlineMs, isCompilerProofDeadlineMs } from './compiler-proof-deadline.js';
import {createHash} from 'node:crypto';
import {constants,type BigIntStats} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {types} from 'node:util';

export interface CompilerExecutionFile {readonly path:string;readonly bytes:number;readonly sha256:string;readonly module:boolean;}
export interface CompilerExecutionFileManifest {readonly schema:'compiler-execution-files/v1';readonly layoutDigest:string;readonly files:readonly CompilerExecutionFile[];}
const maximumFiles=16384,maximumBytes=256*1024*1024,maximumMetadata=4*1024*1024;
const hashes=/^sha256:[a-f0-9]{64}$/u;
const failures=new WeakSet<Error>();
const issuedSeals=new WeakSet<object>();
/** Private origin check only, never an authority inferred from shape/copy. */
export function isCompilerExecutionFileSeal(value:unknown):value is Awaited<ReturnType<typeof captureCompilerExecutionFileSeal>>{return Boolean(value&&typeof value==='object'&&issuedSeals.has(value));}
const failure=(check:'input'|'root'|'ownership'|'link'|'capacity'|'timeout'|'changed'|'closed'|'busy')=>{const error=new Error(`COMPILER_EXECUTION_FILE_SEAL_UNAVAILABLE check=${check}`);failures.add(error);return error;};
const same=(a:BigIntStats,b:BigIntStats)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.birthtimeNs===b.birthtimeNs;
interface FileProof { readonly stamp: BigIntStats; readonly wire: string; }
const plain=(v:unknown):v is Record<string,unknown>=>Boolean(v&&typeof v==='object'&&!types.isProxy(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v)));
function fields(v:unknown,keys:readonly string[]){if(!plain(v)||Reflect.ownKeys(v).length!==keys.length)throw failure('input');const row:Record<string,unknown>=Object.create(null);for(const key of keys){const d=Object.getOwnPropertyDescriptor(v,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))throw failure('input');row[key]=d.value;}return row;}
/** Strict private data decoder. This does not issue a loader exemption or establish
 * that a checkpoint manifest includes every executable/asset it may ever need.
 * An unlisted runtime load must remain unknown/cold, even inside vendor roots. */
export function decodeCompilerExecutionFileManifest(value:unknown):CompilerExecutionFileManifest{
 const data=fields(value,['schema','layoutDigest','files']);
 if(data.schema!=='compiler-execution-files/v1'||typeof data.layoutDigest!=='string'||!hashes.test(data.layoutDigest)||!Array.isArray(data.files)||types.isProxy(data.files)||Object.getPrototypeOf(data.files)!==Array.prototype||!data.files.length||data.files.length>maximumFiles||Reflect.ownKeys(data.files).length!==data.files.length+1)throw failure('input');
 const files:CompilerExecutionFile[]=[];let bytes=0,metadata=0,previous='';
 for(let index=0;index<data.files.length;index++){
  const d=Object.getOwnPropertyDescriptor(data.files,String(index));if(!d||!Object.hasOwn(d,'value'))throw failure('input');const row=fields(d.value,['path','bytes','sha256','module']),path=row.path;
  if(typeof row.module!=='boolean'||typeof path!=='string'||!path||path.length>32768||isAbsolute(path)||/[\\\0\r\n]/u.test(path)||path.split('/').some(p=>!p||p==='.'||p==='..'||/^\.env(?:\.|$)/iu.test(p))||path<=previous||typeof row.bytes!=='number'||!Number.isSafeInteger(row.bytes)||row.bytes<0||typeof row.sha256!=='string'||!hashes.test(row.sha256))throw failure('input');
  if(row.module&&!/\.(?:mjs|cjs|js|json)$/u.test(path))throw failure('input');
  previous=path;bytes+=row.bytes;metadata+=Buffer.byteLength(path)+128;if(bytes>maximumBytes||metadata>maximumMetadata)throw failure('capacity');files.push(Object.freeze({path,bytes:row.bytes,sha256:row.sha256,module:row.module}));
 }
 return Object.freeze({schema:'compiler-execution-files/v1',layoutDigest:data.layoutDigest,files:Object.freeze(files)});
}

/** Bounded exact-file content seal. One digest, no per-import resolve/load rows.
 * The original checkpoint list is fixed; new members cannot be added by reproof.
 * The caller still owes fixed install-root/manifest provenance, package namespace
 * currentness, toolchain binding, startup completeness and unknown=>cold policy.
 * No package code is evaluated; no chmod, process or authority operation occurs. */
export async function captureCompilerExecutionFileSeal(root:string,input:unknown,timeoutMs=defaultCompilerProofDeadlineMs){
 const manifest=decodeCompilerExecutionFileManifest(input);
 if(typeof root!=='string'||!isAbsolute(root)||resolve(root)!==root||root==='/'||!isCompilerProofDeadlineMs(timeoutMs))throw failure('input');
 const paths=new Set(manifest.files.map(row=>join(root,row.path)));
 const members=new Map(manifest.files.map(row=>[join(root,row.path),row]));
 let phase:'open'|'closing'|'closed'='open',pending:Promise<string>|undefined,closing:Promise<void>|undefined,lost=false;
 const measure=async(previous?: readonly FileProof[])=>{
  const until=performance.now()+timeoutMs,hash=createHash('sha256');
  const budget=()=>{if(performance.now()>=until)throw failure('timeout');};
  const rootStat=await lstat(root);if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||await realpath(root)!==root)throw failure('root');
  if(rootStat.uid!==process.geteuid?.()||(rootStat.mode&0o022)!==0)throw failure('ownership');
  hash.update(JSON.stringify(['compiler-execution-file-seal/v3',root,manifest.layoutDigest,process.execPath,process.versions.node,process.versions.modules,process.versions.v8,process.platform,process.arch]));
  // Share only this round's IN-FLIGHT ancestor validation. A member awaits
  // the entire chain before touching its file; a pending/failed directory is
  // never a completed check. No ancestor result survives a reproof round.
  const checked=new Map<string,Promise<void>>();
  const checkParent=(parent:string):Promise<void>=>{
   const prior=checked.get(parent);if(prior)return prior;
   const checking=(async()=>{budget();const s=await lstat(parent);if(s.isSymbolicLink())throw failure('link');if(!s.isDirectory()||s.uid!==process.geteuid?.()||(s.mode&0o022)!==0)throw failure('ownership');if(parent===root)return;const next=dirname(parent);if(next===parent||relative(root,parent).split(sep)[0]==='..')throw failure('root');await checkParent(next);if(await realpath(parent)!==parent)throw failure('changed');})();
   checked.set(parent,checking);return checking;
  };
  const openGate=createCompilerExecutionOpenGate(8);
  const measured=await joinCompilerExecutionStatProofs(manifest.files.length,async index=>{
   budget();const row=manifest.files[index];if(!row)throw failure('input');const path=join(root,row.path);await checkParent(dirname(path));
   const before=await lstat(path,{bigint:true});if(before.isSymbolicLink())throw failure('link');if(!before.isFile()||Number(before.uid)!==process.geteuid?.())throw failure('ownership');if(before.size!==BigInt(row.bytes))throw failure('changed');
   const original=previous?.[index];
   // The original seal already verified content and ownership. With ancestor
   // directories freshly checked above, an identical non-writable single-link
   // BigIntStats proves no chmod, write, unlink, or link occurred.
   if(original && before.nlink===1n && (before.mode&0o022n)===0n && same(original.stamp,before))return original;
   return openGate(async()=>{
    const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
     const opened=await fd.stat({bigint:true});if(!same(before,opened))throw failure('changed');
     const content=createHash('sha256'),buffer=Buffer.allocUnsafe(Math.min(65536,row.bytes));let count=0;
     while(count<row.bytes){budget();const read=await fd.read(buffer,0,Math.min(buffer.length,row.bytes-count),count);if(!read.bytesRead)throw failure('changed');content.update(buffer.subarray(0,read.bytesRead));count+=read.bytesRead;}
     if(`sha256:${content.digest('hex')}`!==row.sha256)throw failure('changed');
     if(!same(opened,await fd.stat({bigint:true}))||!same(opened,await lstat(path,{bigint:true}))||await realpath(path)!==path)throw failure('changed');
     // The digest names verified content and file identity. Link count and
     // ctime change when another installation hard-links the same shared
     // package-cache inode, without any byte changing, so they are not part of
     // it. A changed ctime still forces the content rehash above.
     const stamp=[opened.dev,opened.ino,opened.mode,opened.uid,opened.gid,opened.mtimeNs,opened.birthtimeNs].map(String);
     return {stamp:opened,wire:JSON.stringify([row.path,row.bytes,row.sha256,row.module,...stamp])};
    }finally{await fd.close();}
   });
  });
  if(await realpath(root)!==root)throw failure('changed');
  // Completion order cannot change the digest or substitute a replacement
  // baseline. All accepted descriptor work joined even when one member failed.
  for(const row of measured)hash.update(row.wire);
  budget();return {digest:`sha256:${hash.digest('hex')}`,files:measured};
 };
 const read=(previous?: readonly FileProof[])=>measure(previous).catch(cause=>{throw cause instanceof Error&&failures.has(cause)?cause:failure('changed');});
 const initial=await read(),confirmed=await read(initial.files),baseline=initial.digest;if(baseline!==confirmed.digest)throw failure('changed');
 const assertCurrent=()=>{
  if(phase!=='open')return Promise.reject(failure('closed'));if(lost)return Promise.reject(failure('changed'));if(pending)return Promise.reject(failure('busy'));
  pending=read(confirmed.files).then(value=>{if(value.digest!==baseline||phase!=='open')throw failure('changed');return value.digest;}).catch(()=>{lost=true;throw failure('changed');}).finally(()=>{pending=undefined;});return pending;
 };
 const close=()=>{if(closing)return closing;phase='closing';closing=(async()=>{await pending?.catch(()=>{});phase='closed';})();return closing;};
 // Data membership only; it deliberately does not take part in production hooks.
 const seal=Object.freeze({observation:()=>Object.freeze({executionClosureQualified:false,digest:baseline,files:manifest.files.length,bytes:manifest.files.reduce((sum,row)=>sum+row.bytes,0)}),contains:(path:string)=>phase==='open'&&!lost&&paths.has(path),matchesObservedBytes:(path:string,bytes:string|Uint8Array)=>{const row=members.get(path);if(phase!=='open'||lost||!row||(typeof bytes==='string'&&bytes.length>row.bytes)||Buffer.byteLength(bytes)!==row.bytes)return false;return `sha256:${createHash('sha256').update(bytes).digest('hex')}`===row.sha256;},assertCurrent,close});
 issuedSeals.add(seal);return seal;
}
