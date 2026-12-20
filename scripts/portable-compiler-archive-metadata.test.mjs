// Inert actual private-function controls. Archive bytes are neutral fake DATA,
// never real TGZ, SDK, system tar or compiler output. One dynamic import is a
// fake reader port; the metadata parsers are exact first-party source.
import fs from'node:fs';import {test} from'node:test';import assert from'node:assert/strict';import{createHash}from'node:crypto';import{constants}from'node:fs';import{types,TextDecoder}from'node:util';import{dirname,join}from'node:path';import{fileURLToPath}from'node:url';
const W=dirname(fileURLToPath(import.meta.url));
const draft=fs.readFileSync(join(W,'portable-compiler-unit-publication.mjs'),'utf8');
// Deliberate snapshot removal inverse; never a selected production path.
const v1=draft.replace("archive=Object.freeze({path:field(archiveKey,'path'),bytes:field(archiveKey,'bytes'),sha256:field(archiveKey,'sha256')});",'').replace("expected=Object.freeze({name:field(expected,'name'),version:field(expected,'version')});",'');
const extract=s=>s.slice(s.indexOf('async function packedMetadata('),s.indexOf('/** Planned canonical pack hook.',s.indexOf('async function packedMetadata(')));
const parser=s=>s.slice(s.indexOf('export function packedCompilerPackageMetadata('),s.indexOf('async function ownedBuildData(')).replaceAll('export function','function');
const hash=b=>createHash('sha256').update(b).digest('hex'),sha=b=>'sha256:'+hash(b);
const same=(a,b)=>['dev','ino','mode','uid','gid','size','nlink','mtimeMs','ctimeMs'].every(k=>a[k]===b[k]);
const parserFactory=new Function('fail','sha',parser(draft)+';return {packedCompilerPackageMetadata,packedCompilerToolchainVersion};');
const readerSource=fs.readFileSync(join(W,'mixed-portable-archive-reader.mjs'),'utf8'),readerFn=readerSource.slice(readerSource.indexOf('export function validateMixedTarListings('),readerSource.indexOf('/** Verify one member using',readerSource.indexOf('export function validateMixedTarListings('))).replace('export function','function');
const reader=new Function('fail','decode','maxMembers','maxBatch',readerFn+';return {validateMixedTarListings};')(
 c=>Error('LIST:'+c),b=>new TextDecoder('utf-8',{fatal:true}).decode(b),64,64*1024*1024);
test('portable archive metadata must match the installed 0644 mode',()=>{
 const rows=[{member:'package.json'}],names=Buffer.from('package/package.json\n');
 const listing=mode=>Buffer.from(mode+' 0 neutral neutral 42 Oct 29 2026 package/package.json\n');
 assert.equal(reader.validateMixedTarListings(rows,names,listing('-rw-r--r--'))[0].listedBytes,42);
 for(const mode of ['-rw-------','-rwxr-xr-x','-rw-rw-rw-']){
  assert.throws(()=>reader.validateMixedTarListings(rows,names,listing(mode)),/LIST:manifest-mode/u);
 }
});
function fixture(source=draft,{compiler=false,focused=true}={}){
 const ctx={reads:0,readBytes:0,opens:0,closes:0,hashCloses:0,tar:[],guards:0,closeFailure:false,eof:false,statChange:false,tarFailure:false,firstGuard:null};
 ctx.body=Buffer.from('NEUTRAL-ARCHIVE-A-000000');ctx.other=Buffer.from('NEUTRAL-ARCHIVE-B-000000');
 ctx.metadata=Buffer.from(JSON.stringify({name:compiler?'@archimancy/compiler':'@fixture/pkg',version:'1.0.0',dependencies:{esbuild:'0.28.2'}}));
 ctx.identity={dev:1,ino:2,mode:0o100644,uid:process.geteuid(),gid:20,nlink:1,size:ctx.body.length,mtimeMs:10,ctimeMs:10};
 const archive={path:'/neutral-fake-archive-only.tgz',bytes:ctx.body.length,sha256:hash(ctx.body)},expected={name:compiler?'@archimancy/compiler':'@fixture/pkg',version:'1.0.0'};
 const stat=()=>({...ctx.identity,isFile:()=>true,isSymbolicLink:()=>false});
 async function open(){
  const index=ctx.opens++,hashFd=index===0||ctx.newCall;ctx.newCall=false;let closed=false;
  return{fd:100+index,async stat(){return stat();},async read(buffer,off,len,pos){ctx.reads++;if(ctx.eof)return{bytesRead:0};const n=Math.min(len,ctx.body.length-pos);ctx.body.copy(buffer,off,pos,pos+n);ctx.readBytes+=n;return{bytesRead:n};},async close(){if(closed)throw Error('DOUBLE_CLOSE');closed=true;ctx.closes++;if(hashFd){ctx.hashCloses++;if(ctx.closeFailure)throw Error('INERT_CLOSE');}}};
 }
 async function guard(){ctx.guards++;if(ctx.firstGuard){const fn=ctx.firstGuard;ctx.firstGuard=null;fn();}}
 async function tar({mode}){ctx.tar.push(mode);if(ctx.tarFailure)throw Error('INERT_TAR');if(mode==='names')return{bytes:Buffer.from('package/package.json\n')};if(mode==='verbose')return{bytes:Buffer.from('-rw-r--r-- 0 neutral neutral '+ctx.metadata.length+' Oct 29 2026 package/package.json\n')};assert.equal(mode,'metadata');return{bytes:ctx.metadata};}
 const fail=c=>Error('CHECK:'+c),pure=parserFactory(fail,sha),target="const {validateMixedTarListings}=await import('./mixed-portable-archive-reader.mjs');";
 let body=extract(source);assert.equal(body.split(target).length-1,1);body=body.replace(target,'const {validateMixedTarListings}=inertReaders;');
 const make=new Function('lstat','open','realpath','constants','createHash','types','fail','same','execFileSync','runFixedTar','archiveFailureObservations','failureChecks','projectPortableArchiveFailure','fixedTarFailureObservation','packedCompilerPackageMetadata','packedCompilerToolchainVersion','inertReaders',body+';return packedMetadata;');
 const fn=make(async()=>stat(),open,async p=>p,constants,createHash,types,fail,same,()=>{ctx.tar.push('sync-metadata');return ctx.metadata;},tar,new WeakMap(),new WeakMap(),()=>Object.freeze({diagnosticOnly:true}),()=>undefined,pure.packedCompilerPackageMetadata,pure.packedCompilerToolchainVersion,reader);
 const cache=new WeakMap();
 const call=(a=archive,e=expected,c=cache)=>{ctx.newCall=true;return fn(a,e,guard,focused?Object.freeze({inert:true}):undefined,performance.now()+10000,c);};
 return{ctx,archive,expected,cache,call};
}
async function run(name,fn){await test(name,fn);}
await run('same operation exact identity full reproof twice; only first call three tar stages',async()=>{const f=fixture();const a=await f.call(),firstGuards=f.ctx.guards;const b=await f.call();assert.deepEqual(a,b);assert.deepEqual(f.ctx.tar,['names','verbose','metadata']);assert.equal(f.ctx.readBytes,2*f.ctx.body.length);assert.equal(f.ctx.hashCloses,2);assert(f.ctx.guards>firstGuards);assert.equal(f.ctx.closes,5);assert(f.cache.has(f.archive));});
await run('compiler toolchain policy retained through current full reproof reuse',async()=>{const f=fixture(draft,{compiler:true});assert.equal((await f.call()).toolchainVersion,'0.28.2');assert.equal((await f.call()).toolchainVersion,'0.28.2');assert.equal(f.ctx.tar.length,3);assert.equal(f.ctx.readBytes,2*f.ctx.body.length);});
await run('nonfocused path retains exact packed metadata parser and sync adapter',async()=>{const f=fixture(draft,{focused:false});await f.call();await f.call();assert.deepEqual(f.ctx.tar,['sync-metadata']);assert.equal(f.ctx.hashCloses,2);});
await run('fresh publication map cannot borrow prior observation',async()=>{const f=fixture();await f.call();await f.call(f.archive,f.expected,new WeakMap());assert.equal(f.ctx.tar.length,6);});
await run('equal copied archive DTO has no issued observation identity',async()=>{const f=fixture();await f.call();await f.call({...f.archive});assert.equal(f.ctx.tar.length,6);});
await run('corrupt compressed bytes refuse BEFORE observation reuse',async()=>{const f=fixture();await f.call();f.ctx.body=f.ctx.other;await assert.rejects(()=>f.call(),/CHECK:archive/u);assert.equal(f.ctx.tar.length,3);assert.equal(f.ctx.readBytes,2*f.ctx.body.length);});
await run('changed inode with equal bytes refuses exact observation identity',async()=>{const f=fixture();await f.call();f.ctx.identity.ino++;await assert.rejects(()=>f.call(),/CHECK:archive/u);assert.equal(f.ctx.tar.length,3);});
for(const [k,v]of[['name','@fixture/other'],['version','2.0.0']])await run('changed expected '+k+' refuses after full reproof',async()=>{const f=fixture();await f.call();await assert.rejects(()=>f.call(f.archive,{...f.expected,[k]:v}),/CHECK:metadata/u);assert.equal(f.ctx.tar.length,3);assert.equal(f.ctx.hashCloses,2);});
await run('close failure cannot commit a complete parsed observation',async()=>{const f=fixture();f.ctx.closeFailure=true;await assert.rejects(()=>f.call(),/INERT_CLOSE/u);assert.equal(f.cache.has(f.archive),false);assert.equal(f.ctx.tar.length,3);});
await run('truncated full archive read cannot issue observation',async()=>{const f=fixture();f.ctx.eof=true;await assert.rejects(()=>f.call(),/CHECK:archive/u);assert.equal(f.cache.has(f.archive),false);assert.equal(f.ctx.tar.length,0);assert.equal(f.ctx.hashCloses,1);});
await run('failed metadata child keeps map empty',async()=>{const f=fixture();f.ctx.tarFailure=true;await assert.rejects(()=>f.call(),/CHECK:archive/u);assert.equal(f.cache.has(f.archive),false);assert.equal(f.ctx.hashCloses,1);});
await run('missing operation map refuses before IO',async()=>{const f=fixture();await assert.rejects(()=>f.call(f.archive,f.expected,{}),/CHECK:guard/u);assert.equal(f.ctx.opens,0);});
await run('accessor descriptor refuses without invoking getter/IO',async()=>{const f=fixture();let gets=0;const a={...f.archive};Object.defineProperty(a,'path',{get(){gets++;return'/wrong';}});await assert.rejects(()=>f.call(a),/CHECK:guard/u);assert.equal(gets,0);assert.equal(f.ctx.opens,0);});
await run('proxy descriptor refuses without traps/IO',async()=>{const f=fixture();let traps=0;const a=new Proxy(f.archive,{get(){traps++;throw Error('TRAP');},getOwnPropertyDescriptor(){traps++;throw Error('TRAP');}});await assert.rejects(()=>f.call(a),/CHECK:guard/u);assert.equal(traps,0);assert.equal(f.ctx.opens,0);});
async function mutationCase(source){
 const f=fixture(source);const secondSha=hash(f.ctx.other);f.ctx.firstGuard=()=>{f.archive.sha256=secondSha;};
 await f.call();f.ctx.body=f.ctx.other;
 try{await f.call();return{refused:false,tar:f.ctx.tar.length};}catch{return{refused:true,tar:f.ctx.tar.length};}
}
await run('descriptor snapshot prevents mid-await source-proof relabel',async()=>{assert.equal((await mutationCase(draft)).refused,true);});
await run('snapshot-removal inverse exposes mid-await metadata relabel',async()=>{const out=await mutationCase(v1);assert.equal(out.refused,false);assert.equal(out.tar,3);});
await run('full hash comparison removal is detected by changed-byte counterexample',async()=>{const needle="if(count!==archive.bytes||digest.digest('hex')!==archive.sha256)throw fail('archive');";assert.equal(draft.split(needle).length-1,1);const f=fixture(draft.replace(needle,"digest.digest('hex');"));await f.call();f.ctx.body=f.ctx.other;const result=await f.call();assert.equal(result.name,'@fixture/pkg');assert.equal(f.ctx.tar.length,3);});
await run('exact identity comparison removal is detected by replacement counterexample',async()=>{const needle='||!same(prior.identity,opened)';assert.equal(draft.split(needle).length-1,1);const f=fixture(draft.replace(needle,''));await f.call();f.ctx.identity.ino++;await f.call();assert.equal(f.ctx.tar.length,3);});

await run('actual finalization call supplies a fresh metadata map and retains full reproof',async()=>{
 const f=fixture(draft,{compiler:true});f.archive.packageName='@archimancy/compiler';f.archive.version='1.0.0';
 const token={},manifest=Buffer.from('NEUTRAL-MANIFEST'),state={guard:async()=>{},publication:{},catalog:[],mixedOwner:{},until:performance.now()+10000,manifestBytes:manifest.length,manifestSha:sha(manifest),processOwner:{},manifestPath:'/neutral-manifest',compiler:'/neutral-compiler',closure:[],plan:{}},pending=new WeakMap([[token,state]]);
 let body=draft.slice(draft.indexOf('export async function finishMixedPortablePublication(')).replace('export async function','async function');
 const imports=["const {planMixedPortableMembers,verifyMixedPortableFamilyTransition}=await import('./mixed-portable-member-proof.mjs');","const {attestMixedPortableFinalCompilerMembers}=await import('./mixed-portable-archive-reader.mjs');"];
 for(const literal of imports){assert.equal(body.split(literal).length-1,1);body=body.replace(literal,'');}
 const rootExpr="fileURLToPath(new URL('../',import.meta.url)).replace(/\\/$/u,'')";
 assert.equal(body.split(rootExpr).length-1,1);body=body.replace(rootExpr,"'/neutral-root'");
 let metadataCalls=0;
 const finish=new Function('mixedPending','fail','planMixedPortableMembers','verifyMixedPortableFamilyTransition','attestMixedPortableFinalCompilerMembers','packedMetadata','ownedBuildData','sha','verifiedPublishablePackageSourceClosure',body+';return finishMixedPortablePublication;')(
 pending,c=>Error('CHECK:'+c),()=>({archives:[f.archive],archiveCount:1}),()=>({retainedArchives:0}),async()=>({archivesChecked:1,matchedMembers:1,archiveBytesMatched:true,memberBytesMatched:true,portableManifestMatched:true,executionClosureQualified:false}),
 async(a,e,g,o,d,m)=>{assert(m instanceof WeakMap);assert.notEqual(m,f.cache);metadataCalls++;return f.call(a,e,m);},async()=>manifest,sha,async()=>[]);
 const result=await finish(token,[]);assert.equal(result.compilerArchiveMatched,true);assert.equal(result.retainedArchives,0);assert.equal(metadataCalls,1);assert.equal(f.ctx.hashCloses,1);assert.equal(f.ctx.tar.length,3);assert.equal(pending.has(token),false);
 await assert.rejects(()=>finish(token,[]),/CHECK:guard/u);
});

const sourceContract=extract(draft);assert(sourceContract.indexOf('finally{await fd.close();}')<sourceContract.indexOf('observations.set(archiveKey,issuedRecord)'));assert(draft.includes('const packedMetadataObservations=new WeakMap();'));assert.equal(draft.split('until,packedMetadataObservations)').length-1,2);
