import { createApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import {localDevQueryRequestObservation,readLocalDevQueryRequestObservation} from '../src/pipeline/local-dev-query-request-observation.js';
import {createLocalDevQueryChildChannel} from '../src/pipeline/local-dev-query-child-channel.js';
import {localDevQueryBodyRequest,localDevQueryStageExchange} from '../src/pipeline/local-dev-query-protocol.js';
import {localDevQueryProcessBoot,localDevQueryProcessControl,localDevQueryProcessSession} from '../src/pipeline/local-dev-query-process-protocol.js';
import type {LocalDevQueryCompilerProducer} from '../src/pipeline/local-dev-query-compiler-boot.js';
import {LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,localRuntimeCompilerBinding,readLocalRuntimeCompilerProcessRequest,readLocalRuntimeCompilerProcessReply} from '../src/pipeline/local-runtime-compiler-process.js';
import {AsyncResource} from 'node:async_hooks';
import {withLocalDevCompilerUnitRequestBoundary,withLocalDevCompilerUnitProofBoundary,assertLocalDevCompilerUnitCurrent,localDevRuntimeFootprintScope} from '../src/pipeline/local-dev-runtime-footprint-scope.js';
import {createCompilationObservation,recordCompilerProcessObservation,recordCompilerRuntimeFootprintObservation} from '../src/pipeline/compilation-observation.js';
// Real owned files + package lookup + hashing; only fixed-location discovery is
// injected. No Node hooks, package fixture code, compiler build, helper or Worker.
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm,chmod,symlink,realpath} from 'node:fs/promises';
import {join,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,expect,it,vi} from 'vitest';
import {compilerInstallationPackageMetadata,observeCompilerInstallationLayout} from '../src/bundling/compiler-installation-layout.js';
import * as ownedApi from '../src/bundling/compiler-owned-api-port.js';
import {compilerExecutionUnitCurrentnessCause,openCompilerExecutionUnit,compilerExecutionUnitBuildCacheIdentity,compilerExecutionUnitContains,compilerExecutionUnitOwnedToolchainResolveEdge,compilerExecutionUnitSourceMatches,compilerExecutionUnitReference,assertCompilerExecutionUnitCurrent,closeCompilerExecutionUnit,snapshotCompilerExecutionUnitReference,compilerExecutionUnitUnqualifiedCodeObservation} from '../src/bundling/compiler-execution-unit.js';
import type {CompilerExecutionFileManifest} from '../src/bundling/compiler-execution-file-seal.js';
import {publishCompilerPortableExecutionFiles} from '../src/bundling/compiler-portable-execution-publication.js';
import {ArtifactWitnessSession} from '../src/bundling/artifact-build-witnesses.js';
import {fileURLToPath} from 'node:url';
import { tmpdir } from 'node:os';
import {recordColdLocalDevRuntimeFootprint,finalizeColdLocalDevRuntimeFootprint,openColdLocalDevRuntimeFootprint,assertColdLocalDevRuntimeFootprintCurrent,closeColdLocalDevRuntimeFootprint} from '../src/pipeline/local-dev-runtime-footprint.js';
import {withLocalDevRuntimeFootprintScope,setLocalDevRuntimeFootprintBudget} from '../src/pipeline/local-dev-runtime-footprint-scope.js';
import {createCompilerModuleLoadWitnessWithSession} from '../src/bundling/compiler-module-load-witness-core.js';
const state=vi.hoisted(()=>({compilerPackageRoot:'',installationRoot:'',manifestFile:'',portableManifestFile:'',shape:'workspace',binary:''}));
vi.mock('../src/bundling/compiler-execution-unit-location.js',()=>({fixedCompilerExecutionUnitLocation:()=>Object.freeze({...state})}));
vi.mock('../src/pipeline/local-dev-runtime-resolver.js',()=>({checkLocalDevRuntimeResolutions:async()=>{}}));
vi.mock('../src/bundling/compiler-execution-toolchain-assets.js',()=>({compilerExecutionToolchainAssets:()=>[state.binary]}));
const roots:string[]=[],sha=(v:string):`sha256:${string}`=>`sha256:${createHash('sha256').update(v).digest('hex')}`;
async function fixture(){const root=await mkdtemp(join(tmpdir(), 'neutral-execution-unit-'));roots.push(root);await chmod(root,0o700);const compiler=join(root,'packages','compiler'),entry=join(compiler,'dist','entry.js'),app=join(root,'application.mjs');await mkdir(join(compiler,'dist'),{recursive:true,mode:0o700});await writeFile(join(compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist']}),{mode:0o600});const bytes='throw Error("MUST_NOT_EXECUTE");';await writeFile(entry,bytes,{mode:0o600});await writeFile(app,'export const result=1;',{mode:0o600});Object.assign(state,{installationRoot:root,compilerPackageRoot:compiler,manifestFile:join(compiler,'dist','compiler-execution-unit.json'),portableManifestFile:join(compiler,'dist','compiler-execution-unit-portable.json')});state.binary=join(compiler,'dist','esbuild-neutral.bin');await writeFile(state.binary,'neutral-binary-never-executed',{mode:0o600});const layout=await observeCompilerInstallationLayout({...state,applicationEntrypoint:app});const manifest={schema:'compiler-execution-files/v1',layoutDigest:layout.digest,files:[{path:relative(root,entry),bytes:Buffer.byteLength(bytes),sha256:sha(bytes),module:true},{path:relative(root,state.binary),bytes:29,sha256:sha('neutral-binary-never-executed'),module:false}].sort((a,b)=>a.path<b.path?-1:1)};await writeFile(state.manifestFile,JSON.stringify(manifest),{mode:0o600});return {root,compiler,entry,app,bytes,manifest};}
afterEach(async()=>{vi.restoreAllMocks();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
it('retains the ORIGINAL unit identity through close/reopen; exact bytes, not a fresh warm table',async()=>{const f=await fixture(),cold=await openCompilerExecutionUnit(f.app),original=compilerExecutionUnitReference(cold);await closeCompilerExecutionUnit(cold);const warm=await openCompilerExecutionUnit(f.app,original);try{expect(compilerExecutionUnitReference(warm)).toEqual(original);expect(compilerExecutionUnitContains(warm,pathToFileURL(f.entry).href)).toBe(true);expect(compilerExecutionUnitContains(warm,pathToFileURL(f.app).href)).toBe(false);expect(compilerExecutionUnitContains(warm,`${pathToFileURL(f.entry).href}?unknown`)).toBe(false);await assertCompilerExecutionUnitCurrent(warm);}finally{await closeCompilerExecutionUnit(warm);}});
it.each(['file','manifest','namespace','metadata'] as const)('refuses original-cold %s drift, never recaptures it',async kind=>{const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),original=compilerExecutionUnitReference(owner);await closeCompilerExecutionUnit(owner);if(kind==='file')await writeFile(f.entry,'export const changed=1;');if(kind==='manifest')await writeFile(state.manifestFile,JSON.stringify({...f.manifest,layoutDigest:sha('replacement')}));if(kind==='namespace'){await mkdir(join(f.root,'node_modules'),{mode:0o700});await symlink('/neutral/must-not-follow',join(f.root,'node_modules','unknown'));}if(kind==='metadata')await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'2',files:['dist']}));await expect(openCompilerExecutionUnit(f.app,original)).rejects.toThrow(kind==='namespace'||kind==='metadata'?'check=layout':'check=currentness');});
it('nominality refuses a copied token; malformed references never execute accessors',async()=>{const f=await fixture(),owner=await openCompilerExecutionUnit(f.app);try{expect(compilerExecutionUnitContains({...owner},pathToFileURL(f.entry).href)).toBe(false);let calls=0;expect(()=>snapshotCompilerExecutionUnitReference({...compilerExecutionUnitReference(owner),get digest(){calls++;throw Error('PRIVATE');}})).toThrow('check=manifest');expect(calls).toBe(0);}finally{await closeCompilerExecutionUnit(owner);}});
it('never permits the manifest to classify application/tmp files as supplier code',async()=>{const f=await fixture();await writeFile(state.manifestFile,JSON.stringify({...f.manifest,files:[{path:relative(f.root,f.app),bytes:22,sha256:sha('export const result=1;'),module:true}]}));await expect(openCompilerExecutionUnit(f.app)).rejects.toThrow('check=member');});
it('refuses writable manifest, seals exact observed supplier bytes, and sticks after loss',async()=>{const f=await fixture();await chmod(state.manifestFile,0o640);await expect(openCompilerExecutionUnit(f.app)).rejects.toThrow('check=manifest');await chmod(state.manifestFile,0o600);const owner=await openCompilerExecutionUnit(f.app);try{expect(compilerExecutionUnitSourceMatches(owner,pathToFileURL(f.entry).href,f.bytes)).toBe(true);expect(compilerExecutionUnitSourceMatches(owner,pathToFileURL(f.entry).href,'export const changed=1;')).toBe(false);await writeFile(f.entry,'export const changed=1;');await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=currentness');expect(compilerExecutionUnitContains(owner,pathToFileURL(f.entry).href)).toBe(false);}finally{await closeCompilerExecutionUnit(owner);}});
it('joins an accepted reproof before close and refuses new membership once closing',async()=>{const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),pending=assertCompilerExecutionUnitCurrent(owner);await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=busy');const closing=closeCompilerExecutionUnit(owner);expect(compilerExecutionUnitContains(owner,pathToFileURL(f.entry).href)).toBe(false);await expect(pending).rejects.toThrow('check=currentness');await closing;await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=closed');});
it.each([undefined,null])('scopes the real observer to app bytes with supplied CJS format %s; opaque source stays refused',async format=>{const f=await fixture(),owner=await openCompilerExecutionUnit(f.app);try{const witness=new ArtifactWitnessSession(),view=createCompilerModuleLoadWitnessWithSession(witness,[f.root],owner),supplier=pathToFileURL(f.entry).href,application=pathToFileURL(f.app).href;
 Reflect.apply(view.hooks.resolve,undefined,[supplier,{conditions:['node','require'],importAttributes:undefined,parentURL:supplier},()=>({url:supplier,format:undefined})]);
 Reflect.apply(view.hooks.load,undefined,[supplier,{conditions:['node','require'],importAttributes:undefined,format:undefined},()=>({format,source:f.bytes})]);
 view.hooks.resolve(application,{conditions:['node','import'],importAttributes:{},parentURL:supplier},()=>({url:application,format:'module'}));
 view.hooks.load(application,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({format:'module',source:'export const result=1;'}));
 expect(view.snapshot().fileWitnesses.ineligible).toEqual([]);expect(view.snapshot().fileWitnesses.files.map(row=>row.path)).toEqual([f.app]);expect(view.snapshot().unobservedFileTargets).toBe(0);expect(view.observation().metadataBytes).toBeLessThan(2048);
 }finally{await closeCompilerExecutionUnit(owner);}});
it.each(['unknown-app','tampered-source','unknown-format','opaque-supplier'] as const)('keeps %s ineligible; the unit never loosens app load policy',async kind=>{const f=await fixture(),owner=await openCompilerExecutionUnit(f.app);try{const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),url=pathToFileURL(kind==='unknown-app'?f.app:f.entry).href;
 Reflect.apply(view.hooks.load,undefined,[url,{conditions:['node','require'],importAttributes:undefined,format:undefined},()=>({format:kind==='unknown-format'?'addon':undefined,source:kind==='tampered-source'?'export const changed=1;':undefined})]);
 expect(view.snapshot().fileWitnesses.ineligible.length).toBeGreaterThan(0);expect(view.snapshot().diagnostics?.checks.map(row=>row.code)).toContain(kind==='tampered-source'||kind==='opaque-supplier'?'source-unavailable':'format-unsupported');
 }finally{await closeCompilerExecutionUnit(owner);}});

it('keeps one build cache identity across API leases without letting an original proof transfer',async()=>{
 const f=await fixture();
 vi.spyOn(ownedApi,'currentCompilerOwnedApiPort').mockReturnValue({kind:'compiler-owned-api-port'});
 vi.spyOn(ownedApi,'compilerOwnedApiCheckpointAssets').mockReturnValue([state.binary]);
 const firstApi={apiURL:pathToFileURL(f.entry).href,apiDigest:sha(f.bytes),currentnessDigest:sha('first-lease')};
 const observed=vi.spyOn(ownedApi,'compilerOwnedApiReference').mockReturnValue(firstApi);
 const first=await openCompilerExecutionUnit(f.app),original=compilerExecutionUnitReference(first),key=compilerExecutionUnitBuildCacheIdentity(first);
 await closeCompilerExecutionUnit(first);
 expect(()=>compilerExecutionUnitBuildCacheIdentity(first)).toThrow('check=closed');
 observed.mockReturnValue({...firstApi,currentnessDigest:sha('second-lease')});
 await expect(openCompilerExecutionUnit(f.app,original)).rejects.toThrow('check=currentness');
 const second=await openCompilerExecutionUnit(f.app);
 try{
  expect(compilerExecutionUnitReference(second).digest).not.toBe(original.digest);
  expect(compilerExecutionUnitBuildCacheIdentity(second)).toBe(key);
 }finally{await closeCompilerExecutionUnit(second);}
 observed.mockReturnValue({...firstApi,apiDigest:sha('changed-api')});
 const changed=await openCompilerExecutionUnit(f.app);
 try{expect(compilerExecutionUnitBuildCacheIdentity(changed)).not.toBe(key);}
 finally{await closeCompilerExecutionUnit(changed);}
});
it('refuses a forged original digest even when the fresh installed unit is valid',async()=>{const f=await fixture(),cold=await openCompilerExecutionUnit(f.app),original=compilerExecutionUnitReference(cold);await closeCompilerExecutionUnit(cold);await expect(openCompilerExecutionUnit(f.app,{...original,digest:sha('forged-original')})).rejects.toThrow('check=currentness');});
it('PRODUCTION warm-footprint currentness checks the original unit before any rebuild/helper',async()=>{
 const f=await fixture(),cold=await openCompilerExecutionUnit(f.app),roots=[f.root,await realpath(fileURLToPath(new URL('../src',import.meta.url)))].sort(),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),roots,cold),source='export const result=1;',bundleURL=pathToFileURL(f.app).href,imports=[{path:pathToFileURL(f.entry).href,kind:'import-statement',external:true}];
 view.hooks.resolve(bundleURL,{conditions:['node','import'],importAttributes:{},parentURL:pathToFileURL(f.entry).href},()=>({url:bundleURL,format:'module'}));view.hooks.load(bundleURL,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({source,format:'module'}));
 const data=await withLocalDevRuntimeFootprintScope(view,roots,()=>{throw Error('NO_SIGNAL');},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});await recordColdLocalDevRuntimeFootprint(f.app,sha(source),imports);return finalizeColdLocalDevRuntimeFootprint();},'cold',cold,true);
 expect(data.state).toBe('complete');await closeCompilerExecutionUnit(cold);if(data.state!=='complete'||!data.compilerUnit)throw Error('UNIT_BASELINE');const unit=await openCompilerExecutionUnit(f.app,data.compilerUnit);
 try{await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),roots,unit),roots,()=>{throw Error('NO_SIGNAL');},async()=>{
  setLocalDevRuntimeFootprintBudget(async()=>{});const owner=await openColdLocalDevRuntimeFootprint(data,sha(source));try{await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'2',files:['dist']}));await expect(assertColdLocalDevRuntimeFootprintCurrent(owner,sha(source),imports)).rejects.toThrow('check=currentness');}finally{await closeColdLocalDevRuntimeFootprint(owner);}
 },'warm',unit,true);}finally{await closeCompilerExecutionUnit(unit);}
});
it('missing required unit is a typed cold omission before expensive final proof',async()=>{const f=await fixture(),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root]);const result=await withLocalDevRuntimeFootprintScope(view,[f.root],()=>{throw Error('NO_SIGNAL');},finalizeColdLocalDevRuntimeFootprint,'cold',undefined,true);expect(result).toMatchObject({state:'unavailable',check:'unsupported',diagnostics:{subphase:'compiler-unit',checks:[{code:'compiler-unit-unavailable',count:1}]}});});

it('a new loader condition never enters the sealed supplier exemption',async()=>{const f=await fixture(),owner=await openCompilerExecutionUnit(f.app);try{const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),url=pathToFileURL(f.entry).href;view.hooks.resolve(url,{conditions:['node','new-condition'],importAttributes:{},parentURL:url},()=>({url,format:'module'}));expect(view.snapshot().diagnostics?.checks.map(row=>row.code)).toContain('resolve-shape');expect(view.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');}finally{await closeCompilerExecutionUnit(owner);}});

it('hashed non-module assets cannot gain a loader exemption',async()=>{const f=await fixture(),owner=await openCompilerExecutionUnit(f.app);try{expect(compilerExecutionUnitContains(owner,pathToFileURL(state.binary).href)).toBe(false);}finally{await closeCompilerExecutionUnit(owner);}});
it('retains bare unit lookup and load-format evidence instead of treating all sealed edges alike',async()=>{const f=await fixture(),owner=await openCompilerExecutionUnit(f.app);try{const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),url=pathToFileURL(f.entry).href;Reflect.apply(view.hooks.resolve,undefined,['neutral-name',{conditions:['node','require'],importAttributes:undefined,parentURL:url},()=>({url,format:undefined})]);Reflect.apply(view.hooks.load,undefined,[url,{conditions:['node','require'],importAttributes:undefined,format:undefined},()=>({format:undefined,source:f.bytes})]);expect(view.snapshot().fileWitnesses.resolutions.map(row=>JSON.parse(row.query)[0])).toEqual(['node-load','node-resolve']);}finally{await closeCompilerExecutionUnit(owner);}});

it('records each completed unit proof through the existing closed compilation observer',async()=>{const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),observation=createCompilationObservation();try{await observation.run(async()=>{await assertCompilerExecutionUnitCurrent(owner);await assertCompilerExecutionUnitCurrent(owner);});expect(observation.snapshot().phases).toEqual([expect.objectContaining({phase:'compiler-unit-proof',calls:2,active:0,failures:0,inclusiveMs:expect.any(Number)}),expect.objectContaining({phase:'compiler-unit-layout',calls:4,active:0,failures:0,inclusiveMs:expect.any(Number)}),expect.objectContaining({phase:'compiler-unit-files',calls:2,active:0,failures:0,inclusiveMs:expect.any(Number)})]);}finally{await closeCompilerExecutionUnit(owner);}});

it('a supplier JS asset with an unclosed asset contract cannot enter the ordinary app witness',async()=>{
 const f=await fixture();for(const row of f.manifest.files)if(row.path===relative(f.root,f.entry))row.module=false;
 await writeFile(state.manifestFile,JSON.stringify(f.manifest));const owner=await openCompilerExecutionUnit(f.app);
 try{const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),url=pathToFileURL(f.entry).href;
  const loaded={format:'module',source:f.bytes};expect(view.hooks.load(url,{conditions:['node','import'],importAttributes:{},format:'module'},()=>loaded)).toBe(loaded);
  expect(view.snapshot().fileWitnesses.ineligible).toContain('configuration-unclosed');
  expect(view.snapshot().diagnostics?.checks).toContainEqual({code:'source-unavailable',count:1});
 }finally{await closeCompilerExecutionUnit(owner);}
});

it.each(['sealed-asset','unlisted'] as const)('retains the refused supplier %s classification through the cold reply and parent projection',async role=>{
 const f=await fixture();
 if(role==='sealed-asset'){
  for(const row of f.manifest.files)if(row.path===relative(f.root,f.entry))row.module=false;
  await writeFile(state.manifestFile,JSON.stringify(f.manifest));
 }
 const unit=await openCompilerExecutionUnit(f.app),url=pathToFileURL(role==='sealed-asset'?f.entry:join(f.compiler,'dist/UNKNOWN.js')).href;
 try{
  expect(compilerExecutionUnitUnqualifiedCodeObservation(unit,url)).toBe(role);
  expect(compilerExecutionUnitUnqualifiedCodeObservation({...unit},url)).toBeUndefined();
  expect(compilerExecutionUnitContains(unit,url)).toBe(false);
  const proving=assertCompilerExecutionUnitCurrent(unit);
  expect(compilerExecutionUnitUnqualifiedCodeObservation(unit,url)).toBeUndefined();
  await proving;
  expect(compilerExecutionUnitUnqualifiedCodeObservation(unit,url)).toBe(role);
  const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],unit),loaded={format:'module',source:f.bytes};
  expect(view.hooks.load(url,{conditions:['node','import'],importAttributes:{},format:'module'},()=>loaded)).toBe(loaded);
  const footprint=await withLocalDevRuntimeFootprintScope(view,[f.root],()=>{throw Error('NO_SIGNAL');},async()=>{
   setLocalDevRuntimeFootprintBudget(async()=>{});
   await recordColdLocalDevRuntimeFootprint(f.app,sha('neutral-app'),[]);
   return finalizeColdLocalDevRuntimeFootprint();
  },'cold',unit,true);
  const code=role==='sealed-asset'?'unit-non-module-asset':'unit-unlisted-module';
  expect(footprint).toMatchObject({state:'unavailable',check:'unobserved',diagnostics:{checks:expect.arrayContaining([{code,count:1},{code:'source-unavailable',count:1}]),misses:expect.arrayContaining([{code:'configuration-unclosed',count:1}])}});
  expect(JSON.stringify(footprint)).not.toContain(f.root);
  const digest=sha('neutral-wire'),input:Parameters<typeof localRuntimeCompilerBinding>[0]={entrypoint:f.app,compositionName:'composition',profile:'local',outDir:join(f.root,'output'),sourceBundleDigest:digest,graphDigest:digest,sourcePlanDigest:digest,requirementsDigest:digest,expectedRuntimeSourceIdentity:digest,retainedOutputBudgetBytes:1024*1024,configurationEnvironment:{},privateConfiguration:[],privateCredentialMetadata:[],captureRuntimeFootprint:true};
  const request=readLocalRuntimeCompilerProcessRequest({apiVersion:LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,nonce:'e'.repeat(64),binding:localRuntimeCompilerBinding(input),input,timeBudgetMs:60000,maximumGroupRssBytes:1024*1024*1024});
  if(!request)throw Error('NEUTRAL_COLD_REQUEST_REQUIRED');
  const frame={apiVersion:request.apiVersion,nonce:request.nonce,binding:request.binding,kind:'result',ok:true,result:{manifestJsonPath:join(input.outDir,'typekro','typekro-composition.json'),manifestDigest:digest,consumedWeb:false,privateConfigurationFiles:[],privateCredentialRegistrations:[],capturedHostMembers:[],runtimeFootprint:footprint}};
  const reply=readLocalRuntimeCompilerProcessReply(JSON.parse(JSON.stringify(frame)),request);
  if(reply?.kind!=='result'||!reply.ok)throw Error('NEUTRAL_COLD_REPLY_REQUIRED');
  expect(reply.result.runtimeFootprint).toEqual(footprint);
  expect(readLocalRuntimeCompilerProcessReply({...frame,result:{...frame.result,manifestJsonPath:join(f.root,'manifest.json')}},request)).toBeUndefined();
  const {captureRuntimeFootprint,...withoutFootprintInput}=input;expect(captureRuntimeFootprint).toBe(true);
  const withoutFootprintRequest=readLocalRuntimeCompilerProcessRequest({...request,input:withoutFootprintInput,binding:localRuntimeCompilerBinding(withoutFootprintInput)});
  if(!withoutFootprintRequest)throw Error('NEUTRAL_NO_FOOTPRINT_REQUEST_REQUIRED');
  expect(readLocalRuntimeCompilerProcessReply({...frame,binding:withoutFootprintRequest.binding},withoutFootprintRequest)).toBeUndefined();
  const parent=createCompilationObservation();
  await parent.run(async()=>{recordCompilerRuntimeFootprintObservation(reply.result.runtimeFootprint);});
  expect(parent.snapshot().compilerProcess?.runtimeFootprint).toEqual(footprint);
  if(footprint.state!=='unavailable'||!footprint.diagnostics)throw Error('NEUTRAL_REFUSAL_REQUIRED');
  const invalid={...frame,result:{...frame.result,runtimeFootprint:{...footprint,diagnostics:{...footprint.diagnostics,checks:[{code:'PRIVATE_UNKNOWN_ROLE',count:1}]}}}};
  expect(readLocalRuntimeCompilerProcessReply(invalid,request)).toBeUndefined();
 }finally{await closeCompilerExecutionUnit(unit);}
 expect(compilerExecutionUnitUnqualifiedCodeObservation(unit,url)).toBeUndefined();
});

it('reproof still binds original layout-sealed assets omitted from the execution seal',async()=>{
 const f=await fixture(),vendor=join(f.root,'store/vendor');await mkdir(vendor,{recursive:true,mode:0o700});await writeFile(join(vendor,'package.json'),JSON.stringify({name:'neutral-vendor',version:'1',main:'index.js'}),{mode:0o600});await writeFile(join(vendor,'index.js'),'throw Error("NEVER_EVALUATE");',{mode:0o600});await writeFile(join(vendor,'library.bin'),'ORIGINAL',{mode:0o600});
 await mkdir(join(f.root,'node_modules'),{mode:0o700});await symlink(vendor,join(f.root,'node_modules/neutral-vendor'));await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-vendor':'1'}}));
 const layout=await observeCompilerInstallationLayout({...state,applicationEntrypoint:f.app});await writeFile(state.manifestFile,JSON.stringify({...f.manifest,layoutDigest:layout.digest}));const owner=await openCompilerExecutionUnit(f.app);
 try{await writeFile(join(vendor,'library.bin'),'MODIFIED');await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=currentness');}finally{await closeCompilerExecutionUnit(owner);}
});

it('records only a sealed supplier import lookup of its native helper without requiring a module load',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app);
 try{const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),helper=pathToFileURL(state.binary).href,supplier=pathToFileURL(f.entry).href;
  view.hooks.resolve(helper,{conditions:['node','import'],importAttributes:{},parentURL:supplier},()=>({url:helper,format:null}));
  expect(compilerExecutionUnitContains(owner,helper)).toBe(false);expect(view.snapshot().unobservedFileTargets).toBe(0);
  expect(view.snapshot().fileWitnesses.resolutions.map(row=>JSON.parse(row.query)[0])).toEqual(['node-resolve']);
  const app=pathToFileURL(f.app).href;view.hooks.load(app,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({format:'module',source:'export const result=1;'}));
  expect(view.snapshot().fileWitnesses.ineligible).toEqual([]);
 }finally{await closeCompilerExecutionUnit(owner);}
});
it.each(['application','require','unknown-condition','copied-owner','query-url','unknown-asset'] as const)('withholds unclosed native-helper lookup from %s',async kind=>{
 const f=await fixture(),other=join(f.compiler,'dist/other.bin');
 if(kind==='unknown-asset'){await writeFile(other,'OTHER_SEALED_ASSET');f.manifest.files.push({path:relative(f.root,other),bytes:18,sha256:sha('OTHER_SEALED_ASSET'),module:false});f.manifest.files.sort((a,b)=>a.path<b.path?-1:1);await writeFile(state.manifestFile,JSON.stringify(f.manifest));}
 const owner=await openCompilerExecutionUnit(f.app);
 try{const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],kind==='copied-owner'?{...owner}:owner),helper=pathToFileURL(kind==='unknown-asset'?other:state.binary).href+(kind==='query-url'?'?not-owned':'');
  view.hooks.resolve(helper,{conditions:kind==='require'?['node','require']:kind==='unknown-condition'?['node','custom']:['node','import'],importAttributes:{},parentURL:pathToFileURL(kind==='application'?f.app:f.entry).href},()=>({url:helper,format:null}));
  const app=pathToFileURL(f.app).href;view.hooks.load(app,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({format:'module',source:'export const result=1;'}));if(kind==='unknown-condition')expect(view.snapshot().diagnostics?.checks).toContainEqual({code:'resolve-shape',count:1});else{expect(view.observation().fileLoads).toBe(1);expect(view.snapshot().unobservedFileTargets).toBe(1);}
 }finally{await closeCompilerExecutionUnit(owner);}
});
it('an attempted load of the sealed native helper stays ineligible even with fabricated readable JS bytes',async()=>{
 const f=await fixture(),bytes='export const fake=1;';await writeFile(state.binary,bytes);for(const row of f.manifest.files)if(row.path===relative(f.root,state.binary)){row.bytes=Buffer.byteLength(bytes);row.sha256=sha(bytes);}await writeFile(state.manifestFile,JSON.stringify(f.manifest));const owner=await openCompilerExecutionUnit(f.app);
 try{const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),helper=pathToFileURL(state.binary).href,returned={format:'module',source:bytes};
  expect(view.hooks.load(helper,{conditions:['node','import'],importAttributes:{},format:'module'},()=>returned)).toBe(returned);
  expect(view.snapshot().fileWitnesses.ineligible).toContain('configuration-unclosed');expect(view.snapshot().diagnostics?.checks).toContainEqual({code:'format-unsupported',count:1});
 }finally{await closeCompilerExecutionUnit(owner);}
});

it('helper-byte drift still loses the original unit before use',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app);
 try{await writeFile(state.binary,'MODIFIED_HELPER');await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=currentness');
  const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),helper=pathToFileURL(state.binary).href;
  view.hooks.resolve(helper,{conditions:['node','import'],importAttributes:{},parentURL:pathToFileURL(f.entry).href},()=>({url:helper,format:null}));expect(view.snapshot().unobservedFileTargets).toBe(1);
 }finally{await closeCompilerExecutionUnit(owner);}
});


it('brackets eight inner checks with exactly two FULL unit proofs, without accepting late scope reuse',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),observation=createCompilationObservation();let late:()=>Promise<void>=async()=>{throw new Error('NEUTRAL_UNSET');};
 try{await withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});
  const value=await observation.run(()=>withLocalDevCompilerUnitProofBoundary(async()=>{late=AsyncResource.bind(()=>assertLocalDevCompilerUnitCurrent());for(let i=0;i<8;i++)await assertLocalDevCompilerUnitCurrent();return 'neutral-result';}));expect(value).toBe('neutral-result');
  await expect(late()).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
 },'warm',owner,true);
 expect(observation.snapshot().phases).toEqual([expect.objectContaining({phase:'compiler-unit-proof',calls:2,failures:0,active:0}),expect.objectContaining({phase:'compiler-unit-layout',calls:4,failures:0,active:0}),expect.objectContaining({phase:'compiler-unit-files',calls:2,failures:0,active:0})]);
 }finally{await closeCompilerExecutionUnit(owner);}
});
it('withholds a completed closure result after any supplier byte drift and latches unit loss',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner);let bodyCompleted=false;
 try{await expect(withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});return withLocalDevCompilerUnitProofBoundary(async()=>{await assertLocalDevCompilerUnitCurrent();await writeFile(f.entry,'export const modified=1;');await assertLocalDevCompilerUnitCurrent();bodyCompleted=true;return 'MUST_NOT_ESCAPE';});},'warm',owner,true)).rejects.toThrow('check=currentness');expect(bodyCompleted).toBe(true);expect(compilerExecutionUnitContains(owner,pathToFileURL(f.entry).href)).toBe(false);await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=currentness');
 }finally{await closeCompilerExecutionUnit(owner);}
});
it('still joins its final full unit proof when the closure fails and refuses nested borrowing',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),observation=createCompilationObservation(),cause=new Error('NEUTRAL_BODY_FAILURE');
 try{await expect(withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});return observation.run(()=>withLocalDevCompilerUnitProofBoundary(async()=>{await expect(withLocalDevCompilerUnitProofBoundary(async()=>0)).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');throw cause;}));},'warm',owner,true)).rejects.toBe(cause);expect(observation.snapshot().phases).toEqual([expect.objectContaining({phase:'compiler-unit-proof',calls:2,failures:0,active:0}),expect.objectContaining({phase:'compiler-unit-layout',calls:4,failures:0,active:0}),expect.objectContaining({phase:'compiler-unit-files',calls:2,failures:0,active:0})]);
 }finally{await closeCompilerExecutionUnit(owner);}
});

it('refuses a different scope, replaced unit and removed unit inside a borrowed boundary',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),other=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner);
 try{await withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});await withLocalDevCompilerUnitProofBoundary(async()=>{
  const scope=localDevRuntimeFootprintScope();if(!scope)throw new Error('NEUTRAL_SCOPE_MISSING');
  try{Reflect.set(scope,'compilerUnit',other);await expect(assertLocalDevCompilerUnitCurrent()).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');Reflect.deleteProperty(scope,'compilerUnit');await expect(assertLocalDevCompilerUnitCurrent()).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');}finally{Reflect.set(scope,'compilerUnit',owner);}
  await expect(withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});await assertLocalDevCompilerUnitCurrent();},'warm',owner,true)).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
 });},'warm',owner,true);}finally{await closeCompilerExecutionUnit(other);await closeCompilerExecutionUnit(owner);}
});


it('joins one FULL pair around both sequential request closures; the next request proves again',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),observation=createCompilationObservation();
 let late:()=>Promise<void>=async()=>{throw new Error('NEUTRAL_UNSET');};
 try{await withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{
  setLocalDevRuntimeFootprintBudget(async()=>{});
  await observation.run(async()=>{
   for(let request=0;request<2;request++){
    const value=await withLocalDevCompilerUnitRequestBoundary(async()=>{
     late=AsyncResource.bind(()=>assertLocalDevCompilerUnitCurrent());
     for(let closure=0;closure<2;closure++)await withLocalDevCompilerUnitProofBoundary(async()=>{
      for(let inner=0;inner<8;inner++)await assertLocalDevCompilerUnitCurrent();
     });
     return request;
    });
    expect(value).toBe(request);
    await expect(late()).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
    expect(observation.snapshot().phases).toEqual([expect.objectContaining({phase:'compiler-unit-proof',calls:2*(request+1),failures:0,active:0}),expect.objectContaining({phase:'compiler-unit-layout',calls:4*(request+1),failures:0,active:0}),expect.objectContaining({phase:'compiler-unit-files',calls:2*(request+1),failures:0,active:0})]);
   }
  });
 },'warm',owner,true);}finally{await closeCompilerExecutionUnit(owner);}
});
it('refuses pre-existing unit drift before entering a request body',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner);let entered=false;
 try{
  await writeFile(f.entry,'export const changed=1;');
  await expect(withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{
   setLocalDevRuntimeFootprintBudget(async()=>{});
   return withLocalDevCompilerUnitRequestBoundary(async()=>{entered=true;return 'MUST_NOT_ESCAPE';});
  },'warm',owner,true)).rejects.toThrow('check=currentness');
  expect(entered).toBe(false);
 }finally{await closeCompilerExecutionUnit(owner);}
});
it('withholds the request result when supplier bytes change between its closure checks',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner);let bodyCompleted=false,resultEscaped=false;
 try{
  await expect(withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{
   setLocalDevRuntimeFootprintBudget(async()=>{});
   return withLocalDevCompilerUnitRequestBoundary(async()=>{
    await withLocalDevCompilerUnitProofBoundary(assertLocalDevCompilerUnitCurrent);
    await writeFile(f.entry,'export const changed=1;');
    await withLocalDevCompilerUnitProofBoundary(assertLocalDevCompilerUnitCurrent);
    bodyCompleted=true;return 'MUST_NOT_ESCAPE';
   }).then(result=>{resultEscaped=true;return result;});
  },'warm',owner,true)).rejects.toThrow('check=currentness');
  expect(bodyCompleted).toBe(true);expect(resultEscaped).toBe(false);
  expect(compilerExecutionUnitContains(owner,pathToFileURL(f.entry).href)).toBe(false);
  await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=currentness');
 }finally{await closeCompilerExecutionUnit(owner);}
});
it('joins the final request proof on failure and rejects nested requests and concurrent closures',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),observation=createCompilationObservation(),cause=new Error('NEUTRAL_REQUEST_FAILURE');
 try{
  await expect(withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{
   setLocalDevRuntimeFootprintBudget(async()=>{});
   return observation.run(()=>withLocalDevCompilerUnitRequestBoundary(async()=>{
    await expect(withLocalDevCompilerUnitRequestBoundary(async()=>0)).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
    await withLocalDevCompilerUnitProofBoundary(async()=>{
     await expect(withLocalDevCompilerUnitProofBoundary(async()=>0)).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
    });
    throw cause;
   }));
  },'warm',owner,true)).rejects.toBe(cause);
  expect(observation.snapshot().phases).toEqual([expect.objectContaining({phase:'compiler-unit-proof',calls:2,failures:0,active:0}),expect.objectContaining({phase:'compiler-unit-layout',calls:4,failures:0,active:0}),expect.objectContaining({phase:'compiler-unit-files',calls:2,failures:0,active:0})]);
 }finally{await closeCompilerExecutionUnit(owner);}
});
it('keeps the original request error when the final unit proof also refuses', async () => {
 const f = await fixture(), owner = await openCompilerExecutionUnit(f.app);
 const view = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(), [f.root], owner);
 const original = new Error('NEUTRAL_REQUEST_FAILED');
 try {
  const failure = await withLocalDevRuntimeFootprintScope(view, [f.root], () => {}, async () => {
   setLocalDevRuntimeFootprintBudget(async () => {});
   return withLocalDevCompilerUnitRequestBoundary(async () => {
    await writeFile(f.entry, 'export const changed=1;');
    throw original;
   });
  }, 'warm', owner, true).then(() => undefined, (cause: unknown) => cause);
  expect(failure).toBeInstanceOf(AggregateError);
  if (!(failure instanceof AggregateError)) throw Error('NEUTRAL_EXPECTED_AGGREGATE');
  expect(failure.cause).toBe(original);
  expect(failure.errors[0]).toBe(original);
  expect(failure.errors[1]).toMatchObject({ message: expect.stringContaining('check=currentness') });
  expect(compilerExecutionUnitContains(owner, pathToFileURL(f.entry).href)).toBe(false);
 } finally { await closeCompilerExecutionUnit(owner); }
});
it('cannot borrow a request proof from a foreign scope, replaced unit, missing unit or cold scope',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),other=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner);
 try{await withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{
  setLocalDevRuntimeFootprintBudget(async()=>{});
  await withLocalDevCompilerUnitRequestBoundary(async()=>{
   const scope=localDevRuntimeFootprintScope();if(!scope)throw new Error('NEUTRAL_SCOPE_MISSING');
   try{
    Reflect.set(scope,'compilerUnit',other);
    await expect(withLocalDevCompilerUnitProofBoundary(async()=>0)).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
    Reflect.deleteProperty(scope,'compilerUnit');
    await expect(withLocalDevCompilerUnitProofBoundary(async()=>0)).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
   }finally{Reflect.set(scope,'compilerUnit',owner);}
   for(const mode of ['cold','warm'] as const)await expect(withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{
    setLocalDevRuntimeFootprintBudget(async()=>{});
    return withLocalDevCompilerUnitProofBoundary(async()=>0);
   },mode,owner,true)).rejects.toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BUDGET_UNAVAILABLE');
  });
 },'warm',owner,true);}finally{await closeCompilerExecutionUnit(other);await closeCompilerExecutionUnit(owner);}
});
it('cannot publish the request result before its final full proof has joined',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app),view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner);
 let release=()=>{},started=()=>{};const paused=new Promise<void>(resolve=>{release=resolve;}),atFinal=new Promise<void>(resolve=>{started=resolve;});let proofStarts=0,escaped=false;
 try{
  const pending=withLocalDevRuntimeFootprintScope(view,[f.root],()=>{},async()=>{
   setLocalDevRuntimeFootprintBudget(async message=>{if(message.kind==='proof-started'&&++proofStarts===2){started();await paused;}});
   return withLocalDevCompilerUnitRequestBoundary(async()=>{
    await withLocalDevCompilerUnitProofBoundary(assertLocalDevCompilerUnitCurrent);
    await withLocalDevCompilerUnitProofBoundary(assertLocalDevCompilerUnitCurrent);
    return 'NEUTRAL_VALIDATED_STAGE';
   }).then(value=>{escaped=true;return value;});
  },'warm',owner,true);
  const rejected=expect(pending).rejects.toThrow('check=currentness');
  await atFinal;expect(escaped).toBe(false);
  await writeFile(f.entry,'export const changed=1;');release();
  await rejected;expect(escaped).toBe(false);
 }finally{release();await closeCompilerExecutionUnit(owner);}
});


it('round trips actual completed full proofs through warm IPC, cold reply and parent observation storage',async()=>{
 const f=await fixture(),unit=await openCompilerExecutionUnit(f.app),childObservation=createCompilationObservation();
 try{
  await childObservation.run(async()=>{await assertCompilerExecutionUnitCurrent(unit);await assertCompilerExecutionUnitCurrent(unit);});
  const snapshot=childObservation.snapshot(),digest=sha('neutral-wire');
  expect(snapshot.phases.map(row=>[row.phase,row.calls,row.active,row.failures])).toEqual([['compiler-unit-proof',2,0,0],['compiler-unit-layout',4,0,0],['compiler-unit-files',2,0,0]]);
  const input={entrypoint:f.app,compositionName:'composition',profile:'local',outDir:join(f.root,'output'),sourceBundleDigest:digest,graphDigest:digest,sourcePlanDigest:digest,requirementsDigest:digest,expectedRuntimeSourceIdentity:digest,retainedOutputBudgetBytes:1024*1024,configurationEnvironment:{},privateConfiguration:[],privateCredentialMetadata:[]};
  const coldRequest=readLocalRuntimeCompilerProcessRequest({apiVersion:LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,nonce:'b'.repeat(64),binding:localRuntimeCompilerBinding(input),input,timeBudgetMs:60000,maximumGroupRssBytes:1024*1024*1024});
  if(!coldRequest)throw Error('NEUTRAL_COLD_REQUEST_REQUIRED');
  const coldReply=readLocalRuntimeCompilerProcessReply({apiVersion:LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,nonce:coldRequest.nonce,binding:coldRequest.binding,kind:'observation',observation:{kind:'compilation',observation:snapshot}},coldRequest);
  expect(coldReply?.kind).toBe('observation');
  if(coldReply?.kind!=='observation'||coldReply.observation.kind!=='compilation')throw Error('NEUTRAL_COLD_OBSERVATION_REQUIRED');
  expect(coldReply.observation.observation.phases).toEqual(snapshot.phases);
  const boot=localDevQueryProcessBoot(input,{modulePath:f.app,baselineSource:'export const query=()=>1;',queryNodeId:'query:neutral'},'c'.repeat(64),{timeBudgetMs:60000,maximumGroupRssBytes:1024*1024*1024});
  const body=localDevQueryBodyRequest(localDevQueryProcessSession(boot),1,'export const query=()=>2;');
  const encoded=localDevQueryRequestObservation(body,snapshot);expect(readLocalDevQueryRequestObservation(JSON.parse(JSON.stringify(encoded)),body)).toEqual(encoded);
  const first=snapshot.phases[0];if(!first)throw Error('NEUTRAL_PHASE_REQUIRED');
  for(const phases of [[...snapshot.phases,{...first,phase:'PRIVATE_UNKNOWN_PHASE'}],[first,first],[{...first,active:1}],[{...first,failures:1}],[{...first,inclusiveMs:NaN}],[{...first,calls:-1}]]){
   expect(readLocalDevQueryRequestObservation({...encoded,observation:{...snapshot,phases}},body)).toBeUndefined();
  }
  const staged={apiVersion:'archimancy.localDevQueryStage/v1alpha1' as const,kind:'staged' as const,nonce:boot.nonce,binding:boot.binding,revision:1,sourceDigest:body.sourceDigest,planDigest:digest,stageDigest:digest,entries:[{index:0,entryDigest:digest,executionFiles:createApplicationRuntimeExecutionFiles([{path:'runtime.mjs',kind:'entrypoint',bytes:0,mode:0o600,digest},{path:'Dockerfile',kind:'dockerfile',bytes:0,mode:0o600,digest},{path:'.dockerignore',kind:'dockerignore',bytes:0,mode:0o600,digest}])}]}; // typecast: Fixed neutral stage DATA for the real in-memory child channel, not file publication.
  const parent=createCompilationObservation(),sent:unknown[]=[],retire=vi.fn(()=>{});let channel:ReturnType<typeof createLocalDevQueryChildChannel>;
  const producer:LocalDevQueryCompilerProducer={request:async()=>{const ack=await channel.staged(staged);return localDevQueryStageExchange('validated-stage',staged,ack.outputDigest);},close:async()=>{},observation:()=>({state:'open',revision:1,completed:1,waitingForAdvance:false,busy:false,maximumRequests:1024,requestObservation:snapshot})};
  channel=createLocalDevQueryChildChannel({boot,owner:producer,retire,send:async packet=>{
   sent.push(packet);const kind=packet&&typeof packet==='object'?Reflect.get(packet,'kind'):undefined;
   if(kind==='staged')channel.receive(localDevQueryStageExchange('advance-stage',staged,digest));
   if(kind==='request-observation'){const decoded=readLocalDevQueryRequestObservation(packet,body);if(!decoded)throw Error('NEUTRAL_WARM_OBSERVATION_REQUIRED');recordCompilerProcessObservation({kind:'compilation',observation:decoded.observation});}
  }});
  await parent.run(async()=>{recordCompilerProcessObservation(coldReply.observation);channel.receive(body);await vi.waitFor(()=>expect(sent.map(row=>row&&typeof row==='object'?Reflect.get(row,'kind'):undefined)).toEqual(['staged','request-observation','validated-stage']));channel.receive(localDevQueryProcessControl(boot,'close'));await channel.done;});
  expect(parent.snapshot().compilerProcess?.observation?.phases).toEqual(snapshot.phases);expect(retire).not.toHaveBeenCalled();
 }finally{await closeCompilerExecutionUnit(unit);}
});


it('retains package metadata from the original layout descriptor read, never a later recapture or shape copy',async()=>{
 const f=await fixture(),layout=await observeCompilerInstallationLayout({...state,applicationEntrypoint:f.app}),before=compilerInstallationPackageMetadata(layout);
 expect(before).toEqual([{root:f.compiler,bytes:Buffer.byteLength(JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist']})),sha256:sha(JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist']}))}]);
 expect(Object.isFrozen(before)).toBe(true);expect(Object.isFrozen(before[0])).toBe(true);
 expect(()=>compilerInstallationPackageMetadata({...layout})).toThrow('check=package');
 await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'2',files:['dist']}));
 expect(compilerInstallationPackageMetadata(layout)).toBe(before);const next=await observeCompilerInstallationLayout({...state,applicationEntrypoint:f.app});expect(compilerInstallationPackageMetadata(next)).not.toEqual(before);
});


async function portableFixture(){
 const f=await fixture(),layout=await observeCompilerInstallationLayout({...state,applicationEntrypoint:f.app}),metadata=compilerInstallationPackageMetadata(layout),row=metadata.find(value=>value.root===f.compiler);if(!row)throw Error('FIXTURE_METADATA_MISSING');
 // The legacy fixture intentionally seals only executable/toolchain members.
 // Portable publication additionally requires the SAME descriptor-observed
 // package metadata member. Do not weaken that production invariant.
 const manifest:CompilerExecutionFileManifest={schema:'compiler-execution-files/v1',layoutDigest:f.manifest.layoutDigest,files:[...f.manifest.files,{path:relative(f.root,join(f.compiler,'package.json')),bytes:row.bytes,sha256:row.sha256,module:true}].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)};
 const publication=publishCompilerPortableExecutionFiles(manifest,f.root,layout,metadata,[{name:'@archimancy/compiler',version:'1',bytes:row.bytes,sha256:row.sha256}],{version:process.versions.node,modules:process.versions.modules,v8:process.versions.v8,platform:process.platform,arch:process.arch});
 await writeFile(state.portableManifestFile,JSON.stringify(publication),{mode:0o644});return {...f,publication};
}
it('uses exact portable package data with regular euid-owned readonly permissions and full currentness',async()=>{
 const f=await portableFixture(),owner=await openCompilerExecutionUnit(f.app);try{expect(compilerExecutionUnitContains(owner,pathToFileURL(f.entry).href)).toBe(true);await assertCompilerExecutionUnitCurrent(owner);await writeFile(state.portableManifestFile,JSON.stringify({...f.publication,node:{...f.publication.node,version:'CHANGED'}}));await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=currentness');}finally{await closeCompilerExecutionUnit(owner);}
});
it('does not fall back from invalid portable bytes or permissions to an otherwise valid legacy manifest',async()=>{
 const f=await portableFixture();await writeFile(state.portableManifestFile,'{}');await expect(openCompilerExecutionUnit(f.app)).rejects.toThrow('check=layout');await writeFile(state.portableManifestFile,JSON.stringify(f.publication));await chmod(state.portableManifestFile,0o666);await expect(openCompilerExecutionUnit(f.app)).rejects.toThrow('check=manifest');
});
it('refuses an unknown supplier module outside the portable seal rather than treating it as an app witness',async()=>{
 const f=await portableFixture(),owner=await openCompilerExecutionUnit(f.app);try{const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],owner),url=pathToFileURL(join(f.compiler,'dist/UNKNOWN.js')).href;view.hooks.load(url,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({format:'module',source:'export const unknown=1;'}));expect(view.snapshot().fileWitnesses.ineligible).toContain('configuration-unclosed');}finally{await closeCompilerExecutionUnit(owner);}
});


it('does not silently adopt a newly introduced portable manifest after a legacy baseline',async()=>{
 const f=await fixture(),owner=await openCompilerExecutionUnit(f.app);try{await writeFile(state.portableManifestFile,'{}',{mode:0o600});await expect(assertCompilerExecutionUnitCurrent(owner)).rejects.toThrow('check=currentness');expect(()=>compilerExecutionUnitReference(owner)).toThrow('check=closed');}finally{await closeCompilerExecutionUnit(owner);}
});


it('refuses portable publication from the old real-file fixture without its required metadata member',async()=>{
 const f=await fixture(),layout=await observeCompilerInstallationLayout({...state,applicationEntrypoint:f.app}),metadata=compilerInstallationPackageMetadata(layout),row=metadata.find(value=>value.root===f.compiler);if(!row)throw Error('FIXTURE_METADATA_MISSING');
 expect(()=>publishCompilerPortableExecutionFiles({...f.manifest,schema:'compiler-execution-files/v1'},f.root,layout,metadata,[{name:'@archimancy/compiler',version:'1',bytes:row.bytes,sha256:row.sha256}],{version:process.versions.node,modules:process.versions.modules,v8:process.versions.v8,platform:process.platform,arch:process.arch})).toThrow('check=metadata');
});

it.each([
  ['manifest', { manifestDigest: 'sha256:' + 'a'.repeat(64) }],
  ['tuple', { tupleDigest: 'sha256:' + 'b'.repeat(64) }],
  ['reference-layout', { layoutDigest: 'sha256:' + 'c'.repeat(64) }],
  ['reference-files', { files: 999 }],
  ['reference-sealed', { digest: 'sha256:' + 'd'.repeat(64) }],
] as const)('names the %s currentness cause of an open refusal', async (cause, change) => {
  const f = await fixture(), cold = await openCompilerExecutionUnit(f.app), original = compilerExecutionUnitReference(cold);
  await closeCompilerExecutionUnit(cold);
  const refusal = await openCompilerExecutionUnit(f.app, { ...original, ...change }).catch((error: unknown) => error);
  expect(String(refusal)).toContain('check=currentness');
  expect(compilerExecutionUnitCurrentnessCause(refusal)).toBe(cause);
});

it('names a sealed file read failure at open as the seal-read cause', async () => {
  const f = await fixture(), cold = await openCompilerExecutionUnit(f.app), original = compilerExecutionUnitReference(cold);
  await closeCompilerExecutionUnit(cold);
  await writeFile(f.entry, 'export const changed=1;');
  const refusal = await openCompilerExecutionUnit(f.app, original).catch((error: unknown) => error);
  expect(String(refusal)).toContain('check=currentness');
  expect(compilerExecutionUnitCurrentnessCause(refusal)).toBe('seal-read');
});

it('skips only the exact sealed owned-toolchain API-to-executable resolve edge while keeping loads and non-matching edges fail-closed', async () => {
  const f = await fixture();
  const ownedPort = Object.freeze({ kind: 'compiler-owned-api-port' as const });
  const ownedApiPath = join(f.root, 'owned-api-main.js'), ownedExecPath = join(f.root, 'owned-native-bin');
  const ownedApiUrl = pathToFileURL(ownedApiPath).href, ownedExecUrl = pathToFileURL(ownedExecPath).href;
  await writeFile(ownedApiPath, 'module.exports = {};', { mode: 0o600 });
  await writeFile(ownedExecPath, 'neutral-owned-binary', { mode: 0o600 });
  vi.spyOn(ownedApi, 'currentCompilerOwnedApiPort').mockReturnValue(ownedPort);
  vi.spyOn(ownedApi, 'compilerOwnedApiCheckpointAssets').mockReturnValue([state.binary]);
  vi.spyOn(ownedApi, 'compilerOwnedApiReference').mockReturnValue({
    apiURL: ownedApiUrl, apiDigest: sha('module.exports = {};'), currentnessDigest: sha('owned-lease'),
  });
  vi.spyOn(ownedApi, 'compilerOwnedApiContains').mockImplementation((port, url) => port === ownedPort && url === ownedApiUrl);
  vi.spyOn(ownedApi, 'compilerOwnedApiContainsToolchainAsset').mockImplementation((port, url) => port === ownedPort && url === ownedExecUrl);

  const owner = await openCompilerExecutionUnit(f.app);
  try {
    expect(compilerExecutionUnitOwnedToolchainResolveEdge(owner, ownedApiUrl, ownedExecUrl, ownedExecUrl)).toBe(true);
    expect(compilerExecutionUnitOwnedToolchainResolveEdge({ ...owner }, ownedApiUrl, ownedExecUrl, ownedExecUrl)).toBe(false);
    expect(compilerExecutionUnitOwnedToolchainResolveEdge(owner, pathToFileURL(f.entry).href, ownedExecUrl, ownedExecUrl)).toBe(false);
    expect(compilerExecutionUnitOwnedToolchainResolveEdge(owner, ownedApiUrl, 'bare-specifier', ownedExecUrl)).toBe(false);
    expect(compilerExecutionUnitOwnedToolchainResolveEdge(owner, ownedApiUrl, `${ownedExecUrl}?q=1`, `${ownedExecUrl}?q=1`)).toBe(false);
    expect(compilerExecutionUnitOwnedToolchainResolveEdge(owner, ownedApiUrl, pathToFileURL(f.app).href, pathToFileURL(f.app).href)).toBe(false);

    // Positive: exact owned API -> owned executable resolve under standard CJS require conditions is unit-covered and omitted from session resolutions.
    const view = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(), [f.root], owner);
    const reqCtx = { conditions: ['require', 'node', 'node-addons', 'module-sync'], importAttributes: undefined, parentURL: ownedApiUrl };
    const resolved = { url: ownedExecUrl, format: undefined };
    expect(Reflect.apply(view.hooks.resolve, undefined, [ownedExecUrl, reqCtx, () => resolved])).toBe(resolved);
    const appUrl = pathToFileURL(f.app).href;
    view.hooks.load(appUrl, { conditions: ['node', 'import'], importAttributes: {}, format: 'module' }, () => ({ format: 'module', source: 'export const result=1;' }));
    expect(view.snapshot().fileWitnesses.resolutions.map(row => JSON.parse(row.query)[0])).toEqual(['node-load']);
    expect(view.snapshot().unobservedFileTargets).toBe(0);
    expect(view.snapshot().fileWitnesses.ineligible).toEqual([]);

    // Negative: unknown condition from owned API MUST still fail closed with resolve-shape.
    const badCondView = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(), [f.root], owner);
    Reflect.apply(badCondView.hooks.resolve, undefined, [ownedExecUrl, { conditions: ['require', 'custom'], importAttributes: undefined, parentURL: ownedApiUrl }, () => resolved]);
    expect(badCondView.snapshot().diagnostics?.checks).toContainEqual({ code: 'resolve-shape', count: 1 });
    expect(badCondView.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');

    // Negative: non-canonical specifier or wrong parent MUST NOT be skipped.
    const bareView = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(), [f.root], owner);
    Reflect.apply(bareView.hooks.resolve, undefined, ['neutral-helper-pkg', reqCtx, () => resolved]);
    expect(bareView.snapshot().fileWitnesses.resolutions).toHaveLength(1);
    const otherParentView = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(), [f.root], owner);
    Reflect.apply(otherParentView.hooks.resolve, undefined, [ownedExecUrl, { ...reqCtx, parentURL: pathToFileURL(f.entry).href }, () => resolved]);
    expect(otherParentView.snapshot().fileWitnesses.resolutions).toHaveLength(1);

    // Negative: attempting to load the owned executable MUST still unconditionally refuse closed.
    const loadView = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(), [f.root], owner);
    const fakeLoad = { format: 'commonjs', source: 'module.exports = 1;' };
    expect(Reflect.apply(loadView.hooks.load, undefined, [ownedExecUrl, { conditions: ['require', 'node'], importAttributes: undefined, format: undefined }, () => fakeLoad])).toBe(fakeLoad);
    expect(loadView.snapshot().fileWitnesses.ineligible).toContain('configuration-unclosed');
    expect(loadView.snapshot().diagnostics?.checks).toContainEqual({ code: 'format-unsupported', count: 1 });
  } finally {
    await closeCompilerExecutionUnit(owner);
  }
  expect(compilerExecutionUnitOwnedToolchainResolveEdge(owner, ownedApiUrl, ownedExecUrl, ownedExecUrl)).toBe(false);
});
