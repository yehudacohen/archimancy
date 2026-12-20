// Neutral DATA and real owned files. Checkpoint/build and toolchain selection
// are inert seams; no package code, esbuild binary, loader hook or child runs.
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,readdir,readFile,writeFile,chmod,rm} from 'node:fs/promises';
import {join,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {observeCompilerInstallationLayout} from '../src/bundling/compiler-installation-layout.js';
import {openCompilerExecutionUnit,compilerExecutionUnitReference,compilerExecutionUnitContains,assertCompilerExecutionUnitCurrent,closeCompilerExecutionUnit,withCompilerCheckpointCacheDirectory,type CompilerExecutionUnitOwner} from '../src/bundling/compiler-execution-unit.js';
import {decodeInstalledCompilerExecutionPublication,publishInstalledCompilerExecutionPublication,joinInstalledCompilerCheckpoint} from '../src/bundling/compiler-installed-execution-publication.js';
import {decodeCompilerPortableExecutionFiles} from '../src/bundling/compiler-portable-execution-files.js';
import type {CompilerExecutionFileManifest} from '../src/bundling/compiler-execution-file-seal.js';
interface InstalledFixtureState {compilerPackageRoot:string;installationRoot:string;manifestFile:string;portableManifestFile:string;shape:string;binary:string;calls:number;actual:CompilerExecutionFileManifest|undefined;}
const state=vi.hoisted(()=>{const value:InstalledFixtureState={compilerPackageRoot:'',installationRoot:'',manifestFile:'',portableManifestFile:'',shape:'installed',binary:'',calls:0,actual:undefined};return value;});
vi.mock('../src/bundling/compiler-execution-unit-location.js',()=>({fixedCompilerExecutionUnitLocation:()=>Object.freeze({...state})}));
vi.mock('../src/bundling/compiler-installed-bootstrap-loader.js',()=>({executeInstalledCompilerCheckpointBootstrap:async()=>{state.calls++;if(!state.actual)throw Error('NEUTRAL_CHECKPOINT_REQUIRED');return {manifest:state.actual};}}));
vi.mock('../src/bundling/compiler-execution-toolchain-assets.js',async original=>{const real=await original<typeof import('../src/bundling/compiler-execution-toolchain-assets.js')>();return {...real,compilerExecutionToolchainAssets:()=>{real.assertCompilerExecutionToolchainAsset(state.binary);return [state.binary];}};});
const roots:string[]=[],owners:CompilerExecutionUnitOwner[]=[];
const hash=(value:string)=>`sha256:${createHash('sha256').update(value).digest('hex')}`;
const tuple=()=>({version:process.versions.node,modules:process.versions.modules,v8:process.versions.v8,platform:process.platform,arch:process.arch});
const meta=(text:string)=>[{bytes:Buffer.byteLength(text),sha256:hash(text)}];
const file=(path:string,text:string,module:boolean)=>({path,bytes:Buffer.byteLength(text),sha256:hash(text),module});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(), 'neutral-installed-bootstrap-'));roots.push(root);await chmod(root,0o700);
 const compiler=join(root,'node_modules/@archimancy/compiler'),api=join(root,'node_modules/esbuild'),name=`@esbuild/${process.platform}-${process.arch}`,native=join(root,'node_modules',name),vendor=join(root,'node_modules/neutral-vendor'),app=join(root,'app.mjs');
 for(const p of [join(compiler,'dist/pipeline'),join(compiler,'dist/bootstrap'),join(api,'lib'),join(native,'bin'),vendor])await mkdir(p,{recursive:true,mode:0o700});
 const compilerMetadata=JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{esbuild:'1','neutral-vendor':'2'}}),apiMetadata=JSON.stringify({name:'esbuild',version:'1',main:'lib/main.js',optionalDependencies:{[name]:'1'}}),nativeMetadata=JSON.stringify({name,version:'1'}),vendorMetadata=JSON.stringify({name:'neutral-vendor',version:'2',main:'index.js'});
 for(const [p,text]of [[join(compiler,'package.json'),compilerMetadata],[join(api,'package.json'),apiMetadata],[join(native,'package.json'),nativeMetadata],[join(vendor,'package.json'),vendorMetadata]]){if(!p||text===undefined)throw Error('NEUTRAL_METADATA_REQUIRED');await writeFile(p,text,{mode:0o600});}
 const bootstrap='dist/bootstrap/compiler-execution-checkpoint.mjs',cold='dist/pipeline/local-runtime-compiler-footprint-entry.js',warm='dist/pipeline/local-dev-query-footprint-entry.js',sibling='dist/unqualified.js',program='throw Error("NEUTRAL_CODE_MUST_NOT_EXECUTE");',binary='NEUTRAL_BINARY_NEVER_EXECUTED';
 for(const p of [join(compiler,bootstrap),join(compiler,cold),join(compiler,warm),join(compiler,sibling),join(api,'lib/main.js'),join(vendor,'index.js')])await writeFile(p,program,{mode:0o600});await writeFile(join(native,'bin/esbuild'),binary,{mode:0o600});await writeFile(app,'throw Error("APP_MUST_NOT_EXECUTE");',{mode:0o600});
 Object.assign(state,{installationRoot:root,compilerPackageRoot:compiler,manifestFile:join(compiler,'dist/compiler-execution-unit.json'),portableManifestFile:join(compiler,'dist/compiler-execution-unit-portable.json'),binary:join(native,'bin/esbuild'),calls:0,actual:undefined});
 const layout=await observeCompilerInstallationLayout({...state,applicationEntrypoint:app});
 const legacy={schema:'compiler-portable-execution-files/v1',node:tuple(),packages:[
  {name:'@archimancy/compiler',version:'1',metadata:meta(compilerMetadata),files:[file(bootstrap,program,false),file(cold,program,true),file(warm,program,true),file(sibling,program,true)].sort((a,b)=>a.path<b.path?-1:1)},
  {name,version:'1',metadata:meta(nativeMetadata),files:[file('bin/esbuild',binary,false)]},
  {name:'esbuild',version:'1',metadata:meta(apiMetadata),files:[file('lib/main.js',program,true)]},
  {name:'neutral-vendor',version:'1',metadata:meta('BUILDER_METADATA_NOT_INSTALLED'),files:[file('index.js','BUILDER_VENDOR_CODE',true)]},
 ]};
 const publication=publishInstalledCompilerExecutionPublication(legacy,'1');
 state.actual={schema:'compiler-execution-files/v1',layoutDigest:layout.digest,files:[file(relative(root,join(compiler,cold)),program,true),file(relative(root,join(compiler,warm)),program,true),file(relative(root,join(api,'lib/main.js')),program,true),file(relative(root,join(vendor,'index.js')),program,true),file(relative(root,state.binary),binary,false)].sort((a,b)=>a.path<b.path?-1:1)};
 await writeFile(state.manifestFile,JSON.stringify(state.actual),{mode:0o600});await writeFile(state.portableManifestFile,JSON.stringify(publication),{mode:0o600});return {root,compiler,api,native,vendor,app,bootstrap,cold,warm,sibling,program,binary,legacy,publication};
}
async function open(app:string,expected?:Parameters<typeof openCompilerExecutionUnit>[1]){const owner=await openCompilerExecutionUnit(app,expected);owners.push(owner);return owner;}
afterEach(async()=>{let uncertain=false;for(const owner of owners.splice(0))try{await closeCompilerExecutionUnit(owner);}catch{uncertain=true;}if(uncertain)throw Error('NEUTRAL_UNIT_CLOSE_INCOMPLETE_FIXTURES_RETAINED');for(const root of roots.splice(0)){if(!root.startsWith(join(realpathSync(tmpdir()), 'neutral-installed-bootstrap-')))throw Error('NEUTRAL_PREFIX_REQUIRED');await rm(root,{recursive:true,force:true});}});
it('projects only exact first-party bootstrap and direct toolchain data, leaving unrelated installed vendor choice to the fixed checkpoint',async()=>{
 const f=await fixture();expect(f.publication.packages.map(p=>p.name)).not.toContain('neutral-vendor');expect(decodeCompilerPortableExecutionFiles(f.legacy).packages.map(p=>p.name)).toContain('neutral-vendor');expect(()=>decodeCompilerPortableExecutionFiles(f.publication)).toThrow();expect(Object.isFrozen(f.publication)).toBe(true);
});
it('opens the actual installed graph once before app evaluation, then retains its ORIGINAL identity on warm reopen',async()=>{
 const f=await fixture(),cold=await open(f.app),original=compilerExecutionUnitReference(cold);expect(state.calls).toBe(1);expect(compilerExecutionUnitContains(cold,pathToFileURL(join(f.vendor,'index.js')).href)).toBe(true);expect(compilerExecutionUnitContains(cold,pathToFileURL(f.app).href)).toBe(false);
 await closeCompilerExecutionUnit(cold);const warm=await open(f.app,original);expect(state.calls).toBe(2);expect(compilerExecutionUnitReference(warm)).toEqual(original);await assertCompilerExecutionUnitCurrent(warm);expect(state.calls).toBe(2);
});
it('does not turn a published bootstrap module into a module grant without actual fixed-checkpoint membership',async()=>{
 const f=await fixture(),owner=await open(f.app);expect(compilerExecutionUnitContains(owner,pathToFileURL(join(f.compiler,f.sibling)).href)).toBe(false);await writeFile(join(f.compiler,f.sibling),'DRIFT');await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=currentness');
});
it.each(['bootstrap','metadata','toolchain'])('refuses changed %s before the static checkpoint can run',async kind=>{
 const f=await fixture();if(kind==='bootstrap')await writeFile(join(f.compiler,f.cold),'ALTERED');if(kind==='metadata')await writeFile(join(f.compiler,'package.json'),'{}');if(kind==='toolchain')await chmod(state.binary,0o777);await expect(open(f.app)).rejects.toThrow('COMPILER_EXECUTION_UNIT_UNAVAILABLE');expect(state.calls).toBe(0);
});
it.each(['initialization','schema','extra'])('refuses malformed %s with no legacy fallback despite a valid retained legacy manifest',async kind=>{
 const f=await fixture(),value={...f.publication,...(kind==='extra'?{extra:true}:{[kind]:'UNKNOWN'})};await writeFile(state.portableManifestFile,JSON.stringify(value));await expect(open(f.app)).rejects.toThrow('COMPILER_EXECUTION_UNIT_UNAVAILABLE');expect(state.calls).toBe(0);
});
it('never adopts a new installed vendor table when the original baseline no longer matches',async()=>{
 const f=await fixture(),owner=await open(f.app),original=compilerExecutionUnitReference(owner);await closeCompilerExecutionUnit(owner);const changed='CHANGED_VENDOR_CODE';await writeFile(join(f.vendor,'index.js'),changed);const layout=await observeCompilerInstallationLayout({...state,applicationEntrypoint:f.app}),prior=state.actual;if(!prior)throw Error('NEUTRAL_CHECKPOINT_REQUIRED');state.actual={...prior,layoutDigest:layout.digest,files:prior.files.map(row=>row.path===relative(f.root,join(f.vendor,'index.js'))?file(row.path,changed,true):row)};await expect(open(f.app,original)).rejects.toThrow('check=currentness');
});
it('rejects accessor/proxy publications without invoking caller code',async()=>{
 const f=await fixture();let reads=0;const bad=[{...f.publication,get initialization(){reads++;throw Error('PRIVATE');}},new Proxy(f.publication,{ownKeys(){reads++;throw Error('PRIVATE');}})];for(const value of bad)expect(()=>decodeInstalledCompilerExecutionPublication(value)).toThrow('check=input');expect(reads).toBe(0);
});
it('refuses bootstrap replacement, changed original digest, and unknown supplier loads',async()=>{
 const f=await fixture(),owner=await open(f.app),original=compilerExecutionUnitReference(owner);await closeCompilerExecutionUnit(owner);await expect(open(f.app,{...original,digest:hash('FORGED')})).rejects.toThrow('check=currentness');await writeFile(state.portableManifestFile,JSON.stringify({...f.publication,node:{...f.publication.node,v8:'CHANGED'}}));await expect(open(f.app,original)).rejects.toThrow('check=currentness');
});
it('preserves checkpoint-only module grants and refuses conflicting hashes/layouts without growing proof caps',()=>{
 const h=hash('X'),bootstrap:CompilerExecutionFileManifest={schema:'compiler-execution-files/v1',layoutDigest:h,files:[file('supplier/a.js','A',true)]},checkpoint:CompilerExecutionFileManifest={schema:'compiler-execution-files/v1',layoutDigest:h,files:[file('supplier/b.js','B',true)]};
 expect(joinInstalledCompilerCheckpoint(bootstrap,checkpoint).files).toEqual([file('supplier/a.js','A',false),file('supplier/b.js','B',true)]);expect(()=>joinInstalledCompilerCheckpoint(bootstrap,{...checkpoint,files:[file('supplier/a.js','B',true)]})).toThrow('check=conflict');expect(()=>joinInstalledCompilerCheckpoint(bootstrap,{...checkpoint,layoutDigest:hash('OTHER')})).toThrow('check=conflict');
});

it.each(['omitted','changed','substituted'])('refuses an %s fixed bootstrap BEFORE the executable import seam',async kind=>{
 const f=await fixture();if(kind==='changed')await writeFile(join(f.compiler,f.bootstrap),'CHANGED_CHECKPOINT_PROGRAM');else{const packages=f.publication.packages.map(pkg=>pkg.name==='@archimancy/compiler'?{...pkg,files:pkg.files.filter(row=>row.path!==f.bootstrap).concat(kind==='substituted'?[file('dist/bootstrap/other.mjs',f.program,false)]:[]).sort((a,b)=>a.path<b.path?-1:1)}:pkg);await writeFile(state.portableManifestFile,JSON.stringify({...f.publication,packages}));}await expect(open(f.app)).rejects.toThrow('COMPILER_EXECUTION_UNIT_UNAVAILABLE');expect(state.calls).toBe(0);
});

it('reuses a verified local checkpoint manifest cache on warm stat-identity open and falls back fail-closed on tampering or corruption',async()=>{
 const f=await fixture();
 const cacheDir=await mkdtemp(join(tmpdir(), 'neutral-installed-bootstrap-cache-'));
 roots.push(cacheDir);
 await chmod(cacheDir,0o700);
 const listCacheFiles=async()=>{
  const out:string[]=[];
  for(const bucket of await readdir(cacheDir,{withFileTypes:true})){
   if(!bucket.isDirectory())continue;
   for(const entry of await readdir(join(cacheDir,bucket.name)))if(entry.endsWith('.json'))out.push(join(cacheDir,bucket.name,entry));
  }
  return out;
 };
 await withCompilerCheckpointCacheDirectory(cacheDir,async()=>{
  // 1. Cold open runs the bootstrap once and writes the derived manifest cache.
  const cold=await openCompilerExecutionUnit(f.app,undefined,{localWarmStatIdentity:true});
  owners.push(cold);
  const original=compilerExecutionUnitReference(cold);
  expect(state.calls).toBe(1);
  expect(compilerExecutionUnitContains(cold,pathToFileURL(join(f.vendor,'index.js')).href)).toBe(true);
  await closeCompilerExecutionUnit(cold);

  const cachedFiles=await listCacheFiles();
  expect(cachedFiles).toHaveLength(1);
  const cacheFile=cachedFiles[0];
  if(!cacheFile)throw Error('NEUTRAL_CACHE_FILE_EXPECTED');

  // 2. Warm reopen reuses the cached file list while still running full disk sealing.
  const warm=await openCompilerExecutionUnit(f.app,original,{localWarmStatIdentity:true});
  owners.push(warm);
  expect(state.calls).toBe(1);
  expect(compilerExecutionUnitReference(warm)).toEqual(original);
  expect(compilerExecutionUnitContains(warm,pathToFileURL(join(f.vendor,'index.js')).href)).toBe(true);
  await assertCompilerExecutionUnitCurrent(warm);
  await closeCompilerExecutionUnit(warm);

  // 3. Tampering with the cached manifest (bad file hash) must fail seal verification and fall back cleanly to full bootstrap.
  const stored:unknown=JSON.parse(await readFile(cacheFile,'utf8'));
  const priorManifest=stored&&typeof stored==='object'?Reflect.get(stored,'manifest'):undefined;
  if(!priorManifest||typeof priorManifest!=='object')throw Error('NEUTRAL_STORED_MANIFEST_EXPECTED');
  const priorFiles:unknown=Reflect.get(priorManifest,'files');
  if(!Array.isArray(priorFiles))throw Error('NEUTRAL_STORED_FILES_EXPECTED');
  const tampered={
   ...priorManifest,
   files:priorFiles.map(row=>row&&typeof row==='object'&&String(Reflect.get(row,'path')).endsWith('neutral-vendor/index.js')?{...row,sha256:hash('TAMPERED')}:row),
  };
  await writeFile(cacheFile,JSON.stringify({...(stored&&typeof stored==='object'?stored:{}),manifest:tampered}),{mode:0o600});
  const recovered=await openCompilerExecutionUnit(f.app,original,{localWarmStatIdentity:true});
  owners.push(recovered);
  expect(state.calls).toBe(2);
  expect(compilerExecutionUnitReference(recovered)).toEqual(original);
  await closeCompilerExecutionUnit(recovered);

  // 4. Corrupting the cache file must also fail closed to full bootstrap.
  await writeFile(cacheFile,'{corrupt-json',{mode:0o600});
  const recoveredCorrupt=await openCompilerExecutionUnit(f.app,original,{localWarmStatIdentity:true});
  owners.push(recoveredCorrupt);
  expect(state.calls).toBe(3);
  expect(compilerExecutionUnitReference(recoveredCorrupt)).toEqual(original);
  await closeCompilerExecutionUnit(recoveredCorrupt);

  // 5. Mutating a real vendor file on disk while the cache exists must still refuse fail-closed.
  const drifted='REAL_VENDOR_DRIFT';
  await writeFile(join(f.vendor,'index.js'),drifted);
  const nextLayout=await observeCompilerInstallationLayout({...state,applicationEntrypoint:f.app});
  const priorActual=state.actual;
  if(!priorActual)throw Error('NEUTRAL_CHECKPOINT_REQUIRED');
  state.actual={...priorActual,layoutDigest:nextLayout.digest,files:priorActual.files.map(row=>row.path===relative(f.root,join(f.vendor,'index.js'))?file(row.path,drifted,true):row)};
  await expect(openCompilerExecutionUnit(f.app,original,{localWarmStatIdentity:true})).rejects.toThrow('check=currentness');
 });
});
