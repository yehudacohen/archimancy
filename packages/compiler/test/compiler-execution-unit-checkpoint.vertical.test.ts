// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Maintained producer with an inert esbuild seam: NO build/helper/hook/process.
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,chmod,symlink,truncate} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import type {BuildOptions,OnResolveOptions,PluginBuild} from 'esbuild';
import {afterEach,expect,it,vi} from 'vitest';
import {build as inertBuild} from '../src/bundling/compiler-esbuild-api.js';
import {prepareCompilerExecutionUnitCheckpointCore} from '../src/bundling/compiler-execution-unit-checkpoint-core.js';
import {readCompilerBootstrapFailurePhase,retainCompilerBootstrapFailurePhase} from '../src/bundling/compiler-bootstrap-failure-phase.js';
import {prepareCompilerExecutionUnitCheckpoint,compilerExecutionUnitCheckpointLayoutFailureObservation,compilerExecutionUnitCheckpointBundleFailureObservation} from '../src/bundling/compiler-execution-unit-checkpoint.js';
import {observeCompilerInstallationLayout,compilerInstallationLayoutFailureObservation,compilerInstallationLayoutFailureOperationObservation} from '../src/bundling/compiler-installation-layout.js';
const bundleFault=vi.hoisted<{cause:unknown;beforeBuild?:((options:BuildOptions)=>void|Promise<void>)}>(()=>({cause:undefined}));
const state=vi.hoisted(()=>({compilerPackageRoot:'',installationRoot:'',manifestFile:'',binary:'',mutateOnRead:'',vendorQualified:false,unusedQualified:false,envOpens:0,discoveryInputs:[] as string[],applicationInputs:[] as string[],applicationEntry:'',external:false,optional:false,native:false,calls:[] as BuildOptions[]}));
const layoutFault=vi.hoisted<{error:unknown;metadataError:unknown;checkpointError:unknown;namespaceError:unknown;findError:unknown;resolveError:unknown}>(()=>({error:undefined,metadataError:undefined,checkpointError:undefined,namespaceError:undefined,findError:undefined,resolveError:undefined}));
vi.mock('../src/bundling/compiler-execution-unit-location.js',()=>({fixedCompilerExecutionUnitLocation:()=>{if(layoutFault.checkpointError!==undefined)throw layoutFault.checkpointError;return {compilerPackageRoot:state.compilerPackageRoot,installationRoot:state.installationRoot,manifestFile:state.manifestFile};}}));
vi.mock('../src/bundling/compiler-esbuild-api.js',()=>({build:async(options:BuildOptions)=>{state.calls.push(options);await bundleFault.beforeBuild?.(options);if(bundleFault.cause!==undefined)throw bundleFault.cause;return {metafile:{inputs:{[join(state.compilerPackageRoot,'dist','entry.js')]:{bytes:1,imports:[]},...((Array.isArray(options.entryPoints)&&options.entryPoints.includes(state.applicationEntry))?Object.fromEntries([state.applicationEntry,...state.applicationInputs].map(p=>[p,{bytes:1,imports:[]}])):{}),...((Array.isArray(options.entryPoints)&&options.entryPoints.some((p:unknown)=>typeof p==='string'&&p.endsWith('/bundling/compiler-discovery-dependencies-entry.js')))?Object.fromEntries(state.discoveryInputs.map(p=>[p,{bytes:1,imports:[]}])):{}),...(state.native?{[join(state.compilerPackageRoot,'dist/fixture.node')]:{bytes:1,imports:[]}}:{}),...(state.vendorQualified?{[join(state.installationRoot,'vendor','index.js')]:{bytes:1,imports:[]}}:{}),...(state.unusedQualified?{[join(state.installationRoot,'packages/neutral-unused/dist/entry.js')]:{bytes:1,imports:[]}}:{})},outputs:{'out.mjs':{bytes:1,inputs:{},imports:state.external?[{path:'unknown-vendor',kind:'import-statement',external:true}]:state.optional?[{path:'neutral-missing-optional',kind:'require-call',external:true}]:[{path:'node:fs',external:true}],exports:[]}}}};}}));
vi.mock('../src/bundling/compiler-execution-toolchain-assets.js',async original=>{const actual=await original<typeof import('../src/bundling/compiler-execution-toolchain-assets.js')>();return {compilerExecutionToolchainAssets:()=>{actual.assertCompilerExecutionToolchainAsset(state.binary);return [state.binary];}};});
vi.mock('node:fs/promises',async original=>{const fs=await original<typeof import('node:fs/promises')>();return {...fs,lstat:async(...args:Parameters<typeof fs.lstat>)=>{if(String(args[0])===state.installationRoot&&layoutFault.error!==undefined)throw layoutFault.error;if(String(args[0])===join(state.installationRoot,'node_modules')&&layoutFault.namespaceError!==undefined)throw layoutFault.namespaceError;return fs.lstat(...args);},open:async(...args:Parameters<typeof fs.open>)=>{if(String(args[0])===join(state.compilerPackageRoot,'package.json')&&layoutFault.metadataError!==undefined)throw layoutFault.metadataError;if(String(args[0]).split('/').at(-1)?.startsWith('.env')){state.envOpens++;throw Error('ENV_CONTENT_MUST_NOT_BE_READ');}const handle=await fs.open(...args),target=String(args[0]);
 if(state.mutateOnRead===target){const read=handle.read.bind(handle);Object.defineProperty(handle,'read',{value:async(buffer:Buffer,offset:number,length:number,position:number)=>{
  const result=await read(buffer,offset,length,position);
  if(state.mutateOnRead===target){state.mutateOnRead='';await fs.writeFile(target,'MUTATED_DURING_DESCRIPTOR_READ',{mode:0o600});}
  return result;
 }});}
 return handle;}};});
vi.mock('node:module',async original=>{
 const actual=await original<typeof import('node:module')>();
 return {...actual,
  findPackageJSON:(...args:Parameters<typeof actual.findPackageJSON>)=>{if(layoutFault.findError!==undefined)throw layoutFault.findError;return actual.findPackageJSON(...args);},
  createRequire:(...args:Parameters<typeof actual.createRequire>)=>{
   const require=actual.createRequire(...args),resolve=require.resolve;
   require.resolve=Object.assign((...values:Parameters<typeof resolve>)=>{if(layoutFault.resolveError!==undefined)throw layoutFault.resolveError;return resolve(...values);},{paths:resolve.paths});
   return require;
  }
 };
});
const roots:string[]=[];

it('retains the timed-out static bundle step under the original 30 second deadline',async()=>{
 await fixture();
 const now=performance.now.bind(performance);
 let expired=false;
 const clock=vi.spyOn(performance,'now').mockImplementation(()=>now()+(expired?30000:0));
 try {
  bundleFault.beforeBuild=()=>{expired=true;};
  const failure=await prepareCompilerExecutionUnitCheckpoint().then(()=>{throw Error('EXPECTED_REFUSAL');},cause=>cause);
  expect(failure.message).toBe('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=timeout');
  expect(readCompilerBootstrapFailurePhase(failure)).toBe('checkpoint-timeout-static-bundle');
  expect(state.calls).toHaveLength(1);
 } finally {clock.mockRestore();}
});

it('bounds each proof by the caller host proof deadline instead of the fixed default',async()=>{
 await fixture();
 const now=performance.now.bind(performance);
 let elapsed=0;
 const clock=vi.spyOn(performance,'now').mockImplementation(()=>now()+elapsed);
 try {
  bundleFault.beforeBuild=()=>{elapsed=45000;};
  await expect(prepareCompilerExecutionUnitCheckpoint(undefined,{proofDeadlineMs:90000})).resolves.toHaveProperty('executionClosureQualified',false);
  elapsed=0;bundleFault.beforeBuild=()=>{elapsed=90000;};
  const failure=await prepareCompilerExecutionUnitCheckpoint(undefined,{proofDeadlineMs:90000}).then(()=>{throw Error('EXPECTED_REFUSAL');},cause=>cause);
  expect(failure.message).toBe('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=timeout');
  await expect(prepareCompilerExecutionUnitCheckpoint(undefined,{proofDeadlineMs:120001})).rejects.toThrow('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE');
 } finally {clock.mockRestore();delete bundleFault.beforeBuild;}
});

it('preserves the original esbuild failure locally without putting it in the checkpoint message',async()=>{
 await fixture();
 const original=Error('NEUTRAL_PRIVATE_PARSE_FAILURE');
 bundleFault.cause=original;
 const failure=await prepareCompilerExecutionUnitCheckpoint().then(()=>{throw Error('EXPECTED_REFUSAL');},cause=>cause);
 expect(failure.message).toBe('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=bundle');
 expect(failure.cause).toBe(original);
 expect(failure.cause.stack).toContain('NEUTRAL_PRIVATE_PARSE_FAILURE');
 expect(JSON.stringify(failure)).toBe('{}');
});
async function fixture(){const root=await mkdtemp(join(tmpdir(), 'neutral-unit-checkpoint-'));roots.push(root);await chmod(root,0o700);const compiler=join(root,'packages/compiler');await mkdir(join(compiler,'dist'),{recursive:true,mode:0o700});await writeFile(join(compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist']}),{mode:0o600});await writeFile(join(compiler,'dist','entry.js'),'export const module=1;',{mode:0o600});await writeFile(join(compiler,'dist','worker.js'),'throw Error("MUST_NOT_EXECUTE");',{mode:0o600});await writeFile(join(compiler,'dist','worker.js.map'),'debug',{mode:0o600});state.binary=join(compiler,'dist','esbuild-neutral.bin');await writeFile(state.binary,'neutral-binary-never-executed',{mode:0o600});Object.assign(state,{compilerPackageRoot:compiler,installationRoot:root,manifestFile:join(compiler,'dist/compiler-execution-unit.json')});return {root,compiler};}
afterEach(async()=>{bundleFault.cause=undefined;delete bundleFault.beforeBuild;layoutFault.error=undefined;layoutFault.metadataError=undefined;layoutFault.checkpointError=undefined;layoutFault.namespaceError=undefined;layoutFault.findError=undefined;layoutFault.resolveError=undefined;state.external=false;state.optional=false;state.native=false;state.vendorQualified=false;state.unusedQualified=false;state.envOpens=0;state.mutateOnRead='';state.discoveryInputs=[];state.applicationInputs=[];state.applicationEntry='';state.calls=[];for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
it('fixes entry selection, emits an exact bounded byte manifest, includes workspace helpers, omits debug and never executes code',async()=>{const f=await fixture(),result=await prepareCompilerExecutionUnitCheckpoint();expect(result.executionClosureQualified).toBe(false);expect(result.manifest.files.map(row=>row.path)).toEqual(['packages/compiler/dist/entry.js','packages/compiler/dist/esbuild-neutral.bin','packages/compiler/dist/worker.js','packages/compiler/package.json']);expect(result.files).toBe(4);expect(state.calls).toEqual([{absWorkingDir:f.root,entryPoints:[join(f.compiler,'dist/pipeline/local-runtime-compiler-footprint-entry.js'),join(f.compiler,'dist/pipeline/local-dev-query-footprint-entry.js'),join(f.compiler,'dist/bundling/compiler-discovery-dependencies-entry.js')],outdir:join(f.compiler,'dist','.compiler-unit-checkpoint-unused'),bundle:true,platform:'node',tsconfigRaw:{compilerOptions:{}},conditions:[],mainFields:['main'],format:'esm',write:false,metafile:true,logLevel:'silent',loader:{'.node':'file'},plugins:[{name:'compiler-unit-no-undeclared-alias',setup:expect.any(Function)},{name:'compiler-unit-read-boundary',setup:expect.any(Function)}]}]);});
it('refuses a non-builtin external instead of trusting an incomplete bundle graph',async()=>{await fixture();state.external=true;await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('check=external');});
it('does not include its own previously published control manifest',async()=>{await fixture();await writeFile(state.manifestFile,'not read as a runtime member',{mode:0o600});const result=await prepareCompilerExecutionUnitCheckpoint();expect(result.manifest.files.some(row=>row.path.endsWith('compiler-execution-unit.json'))).toBe(false);});
it('retains real literal worker/wasm assets and rejects missing/foreign literal assets without path causes',async()=>{const f=await fixture();await writeFile(join(f.compiler,'dist','entry.js'),"export const w=new URL('./asset.wasm',import.meta.url);",{mode:0o600});await writeFile(join(f.compiler,'dist','asset.wasm'),new Uint8Array([0,1,2]),{mode:0o600});expect((await prepareCompilerExecutionUnitCheckpoint()).manifest.files.some(row=>row.path.endsWith('/asset.wasm'))).toBe(true);await writeFile(join(f.compiler,'dist','entry.js'),"export const w=new URL('../../../../outside',import.meta.url);");await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('check=member');});

it('withholds module qualification for opaque vendor URL assets',async()=>{const f=await fixture(),vendor=join(f.root,'vendor');state.vendorQualified=true;await mkdir(vendor,{mode:0o700});await mkdir(join(f.root,'node_modules'),{mode:0o700});await writeFile(join(vendor,'package.json'),JSON.stringify({name:'neutral-vendor',version:'1',main:'index.js'}),{mode:0o600});await writeFile(join(vendor,'index.js'),"const name=globalThis.name;export const worker=new URL(name,import.meta.url);export const uncertain=new URL('./not-an-admitted-asset.wasm',import.meta.url);",{mode:0o600});await symlink(vendor,join(f.root,'node_modules/neutral-vendor'));await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-vendor':'1'}}));const result=await prepareCompilerExecutionUnitCheckpoint();expect(result.unqualifiedAssetModules).toBe(1);expect(result.manifest.files.some(row=>row.path.includes('not-an-admitted-asset'))).toBe(false);expect(result.manifest.files.find(row=>row.path==='vendor/index.js')?.module).toBe(false);});

it('registers a denial-only guard before esbuild can follow the undeclared namespace alias',async()=>{await fixture();await prepareCompilerExecutionUnitCheckpoint();const plugin=state.calls[0]?.plugins?.[0];if(!plugin)throw Error('GUARD_MISSING');const registrations:{filter:RegExp;callback:Parameters<PluginBuild['onResolve']>[1]}[]=[];Reflect.apply(plugin.setup,undefined,[{onResolve(options:OnResolveOptions,callback:Parameters<PluginBuild['onResolve']>[1]){registrations.push({filter:options.filter,callback});}}]);expect(registrations).toHaveLength(1);const row=registrations[0];if(!row)throw Error('GUARD_MISSING');for(const path of ['node_modules','node_modules/foreign','../node_modules/node_modules/foreign','/neutral/node_modules/node_modules/foreign'])expect(row.filter.test(path)).toBe(true);expect(row.filter.test('/neutral/node_modules/.bun/pkg/node_modules/dep')).toBe(false);expect(Reflect.apply(row.callback,undefined,[{path:'node_modules'}])).toEqual({errors:[{text:'COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=member'}]});});

it.each([false,true])('package metadata alone does not admit unrelated assets; module selected=%s retains env refusal',async selected=>{
 const f=await fixture(),unused=join(f.root,'packages/neutral-unused');await mkdir(join(unused,'dist'),{recursive:true,mode:0o700});
 await writeFile(join(unused,'package.json'),JSON.stringify({name:'@archimancy/neutral-unused',version:'1',files:['dist']}),{mode:0o600});
 await writeFile(join(unused,'dist/entry.js'),'throw Error("MUST_NOT_EXECUTE");',{mode:0o600});
 await writeFile(join(unused,'dist/.env.example'),'NEUTRAL_TEMPLATE_NOT_READ',{mode:0o600});
 await mkdir(join(f.root,'node_modules/@archimancy'),{recursive:true,mode:0o700});await symlink(unused,join(f.root,'node_modules/@archimancy/neutral-unused'));
 await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'@archimancy/neutral-unused':'1'}}));
 state.unusedQualified=selected;
 if(selected)await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('check=member');
 else{const pending=prepareCompilerExecutionUnitCheckpoint();await expect(pending).resolves.toHaveProperty('executionClosureQualified',false);const result=await pending;expect(result.manifest.files.some(row=>row.path==='packages/neutral-unused/package.json')).toBe(true);expect(result.manifest.files.some(row=>row.path.startsWith('packages/neutral-unused/dist/'))).toBe(false);}
 expect(state.envOpens).toBe(0);
});

// Read the real emitted module text: the prior synthetic-only fixture missed
// package-root URL calculations in both fixed footprint entry closures.
// The installed-aware location helper derives its root from its canonical own
// URL; the footprint helper still has a directory-valued URL. Keep BOTH real
// emitted fixtures and their membership assertions without requiring old syntax.
it.each([
 {member:'bundling/compiler-execution-unit-location.js',locationUse:'deriveOwnCompilerUnitLocation(import.meta.url)'},
 {member:'pipeline/local-dev-runtime-footprint-roots.js',locationUse:'fixedCompilerExecutionUnitLocation()'},
])('classifies maintained location readers without granting directory membership: $member',async ({member,locationUse})=>{
 const f=await fixture(),text=member==='pipeline/local-dev-runtime-footprint-roots.js'
  ?ts.transpileModule(await readFile(new URL('../src/pipeline/local-dev-runtime-footprint-roots.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
  :await readFile(new URL(`../dist/${member}`,import.meta.url),'utf8');
 expect(text).toContain(locationUse);
 await writeFile(join(f.compiler,'dist/entry.js'),text);
 const pending=prepareCompilerExecutionUnitCheckpoint();await expect(pending).resolves.toHaveProperty('executionClosureQualified',false);const result=await pending;
 expect(result.manifest.files.every(row=>!row.path.endsWith('/compiler'))).toBe(true);
 expect(result.manifest.files.some(row=>row.path==='packages/compiler/dist/entry.js'&&row.module)).toBe(true);
});
it.each(['../../../..','./context/'])('location-only URL %s is not a file grant',async literal=>{
 const f=await fixture();await writeFile(join(f.compiler,'dist/entry.js'),`export const location=new URL(${JSON.stringify(literal)},import.meta.url);`);
 const result=await prepareCompilerExecutionUnitCheckpoint();expect(result.files).toBe(4);
});
it('keeps file URLs outside published runtime roots closed',async()=>{
 const f=await fixture();await mkdir(join(f.compiler,'src'),{mode:0o700});await writeFile(join(f.compiler,'src/worker.js'),'throw Error("NEVER_EVALUATE");',{mode:0o600});
 await writeFile(join(f.compiler,'dist/entry.js'),"export const location=new URL('../src/worker.js',import.meta.url);");
 await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('check=member');
});

it('seals resolved static native bytes as assets without issuing native-load membership',async()=>{
 const f=await fixture();state.native=true;await writeFile(join(f.compiler,'dist/fixture.node'),'NEVER_LOAD_NATIVE',{mode:0o600});
 const result=await prepareCompilerExecutionUnitCheckpoint();expect(result.manifest.files.find(row=>row.path.endsWith('/fixture.node'))).toEqual({path:'packages/compiler/dist/fixture.node',bytes:17,sha256:expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),module:false});
 expect(state.calls[0]?.loader).toEqual({'.node':'file'});
});

it('leaves missing optional requires outside unit membership for the real cold witness',async()=>{
 await fixture();state.optional=true;const result=await prepareCompilerExecutionUnitCheckpoint();
 expect(result.unresolvedRequireCount).toBe(1);expect(result.executionClosureQualified).toBe(false);
 expect(result.manifest.files.some(row=>row.path.includes('neutral-missing-optional'))).toBe(false);
});

it('reports closed phase/count data and isolates a failing observer',async()=>{
 await fixture();const observations:unknown[]=[];const observed=await prepareCompilerExecutionUnitCheckpoint(row=>{observations.push(row);expect(Object.isFrozen(row)).toBe(true);throw Error('IGNORED_OBSERVER');});
 expect(observed.files).toBe(4);expect(observations[0]).toEqual({phase:'layout',elapsedMs:expect.any(Number),modules:0,files:0,parsed:0,sourceClass:'none'});
 expect(observations.at(-1)).toEqual({phase:'complete',elapsedMs:expect.any(Number),modules:2,files:4,parsed:0,sourceClass:'none'});
});

it('does not duplicate layout-sealed top-level assets in the execution-file budget',async()=>{
 const f=await fixture(),vendor=join(f.root,'vendor');state.vendorQualified=true;await mkdir(vendor,{mode:0o700});await mkdir(join(f.root,'node_modules'),{mode:0o700});
 await writeFile(join(vendor,'package.json'),JSON.stringify({name:'neutral-vendor',version:'1',main:'index.js'}),{mode:0o600});await writeFile(join(vendor,'index.js'),'export const value=1;',{mode:0o600});await writeFile(join(vendor,'unused.bin'),'DATA_STILL_BOUND_BY_LAYOUT',{mode:0o600});
 await symlink(vendor,join(f.root,'node_modules/neutral-vendor'));await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-vendor':'1'}}));
 const before=await prepareCompilerExecutionUnitCheckpoint();expect(before.manifest.files.some(row=>row.path.endsWith('/unused.bin'))).toBe(false);
 await writeFile(join(vendor,'unused.bin'),'CHANGED');const after=await prepareCompilerExecutionUnitCheckpoint();expect(after.manifest.layoutDigest).not.toBe(before.manifest.layoutDigest);
});

it('includes real Node-resolved shadowed UMD require children without evaluating them',async()=>{
 const f=await fixture(),vendor=join(f.root,'vendor');state.vendorQualified=true;await mkdir(vendor,{mode:0o700});await mkdir(join(f.root,'node_modules'),{mode:0o700});
 await writeFile(join(vendor,'package.json'),JSON.stringify({name:'neutral-vendor',version:'1',main:'index.js'}),{mode:0o600});
 await writeFile(join(vendor,'index.js'),"(function(require){require('./child');})(()=>{throw Error('MUST_NOT_EVALUATE');});",{mode:0o600});
 await writeFile(join(vendor,'child.js'),"const nested=require('./nested');throw Error('MUST_NOT_EVALUATE');",{mode:0o600});await writeFile(join(vendor,'nested.js'),"throw Error('MUST_NOT_EVALUATE');",{mode:0o600});
 await symlink(vendor,join(f.root,'node_modules/neutral-vendor'));await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-vendor':'1'}}));
 const result=await prepareCompilerExecutionUnitCheckpoint();expect(result.manifest.files.filter(row=>row.path==='vendor/child.js'||row.path==='vendor/nested.js').map(row=>({path:row.path,module:row.module}))).toEqual([{path:'vendor/child.js',module:true},{path:'vendor/nested.js',module:true}]);
});


it('omits only exact own compiler publication data and rejects a runtime import of it',async()=>{
 const f=await fixture(),portable=join(f.compiler,'dist/compiler-execution-unit-portable.json'),provenance=join(f.compiler,'dist/.archimancy-build-provenance.json'),ordinary=join(f.compiler,'dist/ordinary.json');
 for(const path of [state.manifestFile,portable,provenance,ordinary])await writeFile(path,'{}',{mode:0o600});
 const result=await prepareCompilerExecutionUnitCheckpoint();expect(result.manifest.files.some(row=>row.path.endsWith('/ordinary.json'))).toBe(true);
 for(const path of ['compiler-execution-unit.json','compiler-execution-unit-portable.json','.archimancy-build-provenance.json'])expect(result.manifest.files.some(row=>row.path.endsWith('/'+path))).toBe(false);
 await writeFile(join(f.compiler,'dist/entry.js'),"const data=require('./compiler-execution-unit-portable.json');");await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('check=member');
});

// Real descriptor/mode check, inert esbuild seam: no native process starts.
it('refuses group/world-writable helper modes before the FIRST checkpoint build',async()=>{
 for(const mode of [0o666,0o777]){await fixture();await chmod(state.binary,mode);state.calls=[];await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('check=asset');expect(state.calls).toEqual([]);}
});

// Real maintained source is erased by TypeScript without evaluation. The
// producer's native esbuild seam remains inert: this checks its actual asset
// parser and seals, not an installed loader, Worker or application journey.
it.each([
 {source:'local-dev-runtime-footprint.ts',assets:['local-dev-query-process-entry.js','local-dev-query-footprint-entry.js','local-runtime-compiler-watchdog.js','local-dev-query-parent-watchdog.js','local-dev-runtime-footprint-boot-watchdog.js']},
 {source:'local-dev-query-process-entry.ts',assets:['local-runtime-compiler-watchdog.js','local-dev-query-parent-watchdog.js','local-dev-runtime-footprint-boot-watchdog.js']},
])('closes literal installed compiler worker assets from maintained $source',async ({source,assets})=>{
 const f=await fixture(),vendor=join(f.root,'vendor');state.vendorQualified=true;
 await mkdir(vendor,{mode:0o700});await mkdir(join(f.root,'node_modules'),{mode:0o700});
 await writeFile(join(vendor,'package.json'),JSON.stringify({name:'neutral-vendor',version:'1',main:'index.js'}),{mode:0o600});
 await symlink(vendor,join(f.root,'node_modules/neutral-vendor'));
 await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-vendor':'1'}}));
 const emitted=async(member:string)=>ts.transpileModule(await readFile(new URL(`../src/pipeline/${member}`,import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 await writeFile(join(vendor,'index.js'),await emitted(source),{mode:0o600});
 for(const asset of assets)await writeFile(join(vendor,asset),await emitted(asset.slice(0,-3)+'.ts'),{mode:0o600});
 const result=await prepareCompilerExecutionUnitCheckpoint();
 expect(result.executionClosureQualified).toBe(false);
 expect(result.unqualifiedAssetModules).toBe(0);
 expect(result.manifest.files.find(row=>row.path==='vendor/index.js')?.module).toBe(true);
 for(const asset of assets)expect(result.manifest.files.find(row=>row.path===`vendor/${asset}`)?.module).toBe(true);
 // Unknown computed vendor assets still withhold qualification. Reverting the
 // source literals must make the positive assertions above fail.
 await writeFile(join(vendor,'index.js'),"export const worker=new URL(globalThis.unknown,import.meta.url);",{mode:0o600});
 const refused=await prepareCompilerExecutionUnitCheckpoint();
 expect(refused.unqualifiedAssetModules).toBe(1);
 expect(refused.manifest.files.find(row=>row.path==='vendor/index.js')?.module).toBe(false);
});


// Read the owning authoring SDK declarations, not an initiative import list.
// TypeScript is the ordinary source-test operator; neither the bridge nor any
// TypeKro/SDK runtime is imported by these static contract checks.
it('keeps the static discovery dependency entry aligned with every maintained SDK TypeKro declaration',async()=>{
 const entry=await readFile(new URL('../src/bundling/compiler-discovery-dependencies-entry.ts',import.meta.url),'utf8');
 const declaration=ts.createSourceFile('compiler-discovery-dependencies-entry.ts',entry,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const selected=new Set<string>();
 for(const statement of declaration.statements){
  if(!ts.isExportDeclaration(statement)||!statement.moduleSpecifier||!ts.isStringLiteralLike(statement.moduleSpecifier)||!statement.exportClause||!ts.isNamespaceExport(statement.exportClause))throw Error('STATIC_DEPENDENCY_ENTRY_MUST_ONLY_REEXPORT_NAMESPACES');
  selected.add(statement.moduleSpecifier.text);
 }
 const declared=new Set<string>();
 const scan=async(directory:string):Promise<void>=>{for(const file of await readdir(directory,{withFileTypes:true})){
  const path=join(directory,file.name);if(file.isDirectory()){await scan(path);continue;}if(!file.isFile()||!file.name.endsWith('.ts'))continue;
  const source=ts.createSourceFile(path,await readFile(path,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  for(const statement of source.statements){if(!ts.isImportDeclaration(statement)&&!ts.isExportDeclaration(statement))continue;const module=statement.moduleSpecifier;if(module&&ts.isStringLiteralLike(module)&&/^typekro(?:\/|$)/u.test(module.text))declared.add(module.text);}
 }};
 await scan(fileURLToPath(new URL('../../archimancy/src/',import.meta.url)));
 const selectedTypeKro = [...selected].filter(name => /^typekro(?:\/|$)/u.test(name));
 expect([...declared].sort()).toEqual(selectedTypeKro.sort());expect(selectedTypeKro.length).toBeGreaterThan(1);
});

it('traces the maintained discovery dependency entry so public supplier facades get byte-backed qualification',async()=>{
 const f=await fixture(),vendor=join(f.root,'neutral-surface');await mkdir(vendor,{mode:0o700});await mkdir(join(f.root,'node_modules'),{mode:0o700});
 await writeFile(join(vendor,'package.json'),JSON.stringify({name:'neutral-surface',version:'1',main:'planning.js'}),{mode:0o600});
 const publicFile=join(vendor,'public.js'),opaqueFile=join(vendor,'opaque.js'),unknown=join(vendor,'not-selected.js');
 await writeFile(publicFile,'throw Error("STATIC_SURFACE_MUST_NOT_EXECUTE");export const publicValue=1;',{mode:0o600});
 await writeFile(opaqueFile,'const name=globalThis.unknown;export const asset=new URL(name,import.meta.url);',{mode:0o600});
 await writeFile(unknown,'throw Error("UNKNOWN_MUST_NOT_EXECUTE");',{mode:0o600});
 await symlink(vendor,join(f.root,'node_modules/neutral-surface'));
 await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-surface':'1'}}),{mode:0o600});
 const bridge=join(f.compiler,'dist/bundling/compiler-discovery-dependencies-entry.js');await mkdir(join(f.compiler,'dist/bundling'),{mode:0o700});
 const actual=await readFile(new URL('../src/bundling/compiler-discovery-dependencies-entry.ts',import.meta.url),'utf8');
 await writeFile(bridge,ts.transpileModule(actual,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText,{mode:0o600});
 // This is the inert canonical build's returned input graph. The fixture does
 // not replace the real installed TypeKro checkpoint or execute these files.
 state.discoveryInputs=[bridge,publicFile,opaqueFile];
 const result=await prepareCompilerExecutionUnitCheckpoint();
 expect(result.manifest.files.find(row=>row.path==='neutral-surface/public.js')?.module).toBe(true);
 expect(result.manifest.files.find(row=>row.path==='neutral-surface/public.js')?.sha256).toMatch(/^sha256:[a-f0-9]{64}$/u);
 expect(result.manifest.files.find(row=>row.path==='neutral-surface/opaque.js')?.module).toBe(false);
 expect(result.manifest.files.some(row=>row.path==='neutral-surface/not-selected.js')).toBe(false);
 expect(result.unqualifiedAssetModules).toBe(1);expect(result.executionClosureQualified).toBe(false);
});

// Actual layout→checkpoint failures, inert compiler seam. No native or app work.
async function rejectedCheckpoint(){return prepareCompilerExecutionUnitCheckpoint().then(()=>{throw Error('EXPECTED_CHECKPOINT_REFUSAL');},cause=>cause);}
it('retains a nominal known layout refusal without changing the checkpoint error or granting a layout',async()=>{
 await fixture();state.installationRoot='relative';const cause=await rejectedCheckpoint();
 expect(String(cause)).toBe('Error: COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=changed');
 const observation=compilerExecutionUnitCheckpointLayoutFailureObservation(cause);
 expect(observation).toEqual({check:'root',phase:'input',osCode:null,diagnosticOnly:true,classificationAuthoritative:false});expect(Object.isFrozen(observation)).toBe(true);expect(state.calls).toEqual([]);
 expect(compilerExecutionUnitCheckpointLayoutFailureObservation(new Error(String(cause)))).toBeUndefined();
});
it.each(['EACCES','EPERM','ENOENT','ENOTDIR','ELOOP','EIO','EBADF','EMFILE','ENFILE','ENOMEM','EINVAL','ENAMETOOLONG','EISDIR'])('retains only the finite native code %s through both real catches',async code=>{
 await fixture();layoutFault.error=Object.assign(new Error('PRIVATE_LAYOUT_PATH_MUST_NOT_ESCAPE'),{code});
 const cause=await rejectedCheckpoint(),observation=compilerExecutionUnitCheckpointLayoutFailureObservation(cause);
 expect(String(cause)).toBe('Error: COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=changed');
 expect(observation).toEqual({check:'changed',phase:'root',osCode:code,diagnosticOnly:true,classificationAuthoritative:false});
 expect(Object.keys(observation??{}).sort()).toEqual(['check','classificationAuthoritative','diagnosticOnly','osCode','phase']);expect(JSON.stringify(observation)).not.toContain('PRIVATE_');expect(JSON.parse(JSON.stringify(observation))).toEqual(observation);expect(state.calls).toEqual([]);
});
it('distinguishes metadata-read refusal while preserving the same closed checkpoint failure',async()=>{
 await fixture();layoutFault.metadataError=Object.assign(new Error('PRIVATE_METADATA_BODY_MUST_NOT_ESCAPE'),{code:'EIO'});
 const cause=await rejectedCheckpoint();expect(compilerExecutionUnitCheckpointLayoutFailureObservation(cause)).toEqual({check:'changed',phase:'package-metadata',osCode:'EIO',diagnosticOnly:true,classificationAuthoritative:false});expect(state.calls).toEqual([]);
});
it('omits unknown codes and never evaluates an error code accessor',async()=>{
 await fixture();layoutFault.error=Object.assign(new Error('PRIVATE_UNKNOWN'),{code:'NOT_AN_ADMITTED_SYSTEM_CODE'});
 expect(compilerExecutionUnitCheckpointLayoutFailureObservation(await rejectedCheckpoint())?.osCode).toBeNull();
 let reads=0;const cause=new Error('PRIVATE_GETTER');Object.defineProperty(cause,'code',{get(){reads++;throw Error('MUST_NOT_READ_CODE');}});layoutFault.error=cause;
 expect(compilerExecutionUnitCheckpointLayoutFailureObservation(await rejectedCheckpoint())?.osCode).toBeNull();expect(reads).toBe(0);expect(state.calls).toEqual([]);
});
it('keeps source-issued identity and its first captured phase, rejecting forged and proxy observations',async()=>{
 const f=await fixture();const first=await observeCompilerInstallationLayout({installationRoot:'relative',compilerPackageRoot:f.compiler,applicationEntrypoint:join(f.root,'app.ts')}).then(()=>{throw Error('EXPECTED_LAYOUT_REFUSAL');},cause=>cause);
 const observation=compilerInstallationLayoutFailureObservation(first);expect(observation?.phase).toBe('input');
 layoutFault.error=first;const wrapped=await rejectedCheckpoint();expect(compilerExecutionUnitCheckpointLayoutFailureObservation(wrapped)).toBe(observation);expect(compilerInstallationLayoutFailureObservation(first)).toBe(observation);
 expect(compilerInstallationLayoutFailureOperationObservation(compilerExecutionUnitCheckpointLayoutFailureObservation(wrapped))).toBe(compilerInstallationLayoutFailureOperationObservation(observation));
 let traps=0;const proxy=new Proxy(new Error('PRIVATE_PROXY'),{get(){traps++;throw Error('MUST_NOT_READ');},getPrototypeOf(){traps++;throw Error('MUST_NOT_READ');}});
 for(const value of [new Error('COMPILER_INSTALLATION_LAYOUT_UNAVAILABLE check=root'),{check:'root',phase:'input'},proxy,undefined,null]){expect(compilerInstallationLayoutFailureObservation(value)).toBeUndefined();expect(compilerExecutionUnitCheckpointLayoutFailureObservation(value)).toBeUndefined();}expect(traps).toBe(0);
});
it('does not attribute unrelated checkpoint failures to layout',async()=>{
 await fixture();state.external=true;const cause=await rejectedCheckpoint();expect(String(cause)).toBe('Error: COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=external');expect(compilerExecutionUnitCheckpointLayoutFailureObservation(cause)).toBeUndefined();
});

it('refuses a foreign Proxy through both genuine catch paths without invoking traps',async()=>{
 await fixture();let traps=0;
 const proxy=new Proxy(new Error('PRIVATE_THROWN_PROXY'),{
  get(){traps++;throw Error('MUST_NOT_GET_PROXY');},
  getPrototypeOf(){traps++;throw Error('MUST_NOT_GET_PROXY_PROTOTYPE');},
  getOwnPropertyDescriptor(){traps++;throw Error('MUST_NOT_INSPECT_PROXY_DESCRIPTOR');}
 });
 layoutFault.error=proxy;const fromLayout=await rejectedCheckpoint();
 expect(String(fromLayout)).toBe('Error: COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=changed');
 expect(compilerExecutionUnitCheckpointLayoutFailureObservation(fromLayout)).toEqual({check:'changed',phase:'root',osCode:null,diagnosticOnly:true,classificationAuthoritative:false});
 expect(traps).toBe(0);expect(state.calls).toEqual([]);
 layoutFault.error=undefined;layoutFault.checkpointError=proxy;
 const direct=await rejectedCheckpoint();
 expect(String(direct)).toBe('Error: COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=changed');
 expect(compilerExecutionUnitCheckpointLayoutFailureObservation(direct)).toBeUndefined();
 expect(traps).toBe(0);expect(state.calls).toEqual([]);
});

it.each(['namespace','dependency','module'].flatMap(route=>['proxy','revoked-proxy','getter','coercion'].map(kind=>({route,kind}))))('keeps nested $route foreign $kind failure closed without property traps or coercion',async({route,kind})=>{
 const f=await fixture();let traps=0;const target=new Error('PRIVATE_NESTED_FAILURE');let cause:unknown;
 if(kind==='proxy'||kind==='revoked-proxy'){
  const revocable=Proxy.revocable(target,{
   get(){traps++;throw Error('MUST_NOT_GET_FOREIGN');},
   has(){traps++;throw Error('MUST_NOT_HAS_FOREIGN');},
   getPrototypeOf(){traps++;throw Error('MUST_NOT_GET_FOREIGN_PROTOTYPE');},
   getOwnPropertyDescriptor(){traps++;throw Error('MUST_NOT_INSPECT_FOREIGN');}
  });cause=revocable.proxy;if(kind==='revoked-proxy')revocable.revoke();
 }else if(kind==='getter'){
  Object.defineProperty(target,'code',{get(){traps++;throw Error('MUST_NOT_READ_FOREIGN_CODE');}});cause=target;
 }else{
  Object.defineProperty(target,'code',{value:{toString(){traps++;throw Error('MUST_NOT_COERCE_FOREIGN_CODE');}}});cause=target;
 }
 if(route==='namespace')layoutFault.namespaceError=cause;
 else if(route==='dependency'){
  await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-required':'1'}}));
  layoutFault.findError=cause;
 }else if(route==='module'){
  await writeFile(join(f.compiler,'dist/entry.js'),"const unused=require('neutral-unresolved-child');");
  layoutFault.resolveError=cause;
 }else throw Error('UNKNOWN_NEUTRAL_ROUTE');
 const failure=await rejectedCheckpoint();
 expect(String(failure)).toBe(route==='module'?'Error: COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=external':'Error: COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=changed');
 const observation=compilerExecutionUnitCheckpointLayoutFailureObservation(failure);
 if(route==='module')expect(observation).toBeUndefined();
 else expect(observation).toEqual({check:'changed',phase:'dependency-resolution',osCode:null,diagnosticOnly:true,classificationAuthoritative:false});
 expect(traps).toBe(0);
 if(route==='module')expect(state.calls.length).toBeGreaterThan(0);else expect(state.calls).toEqual([]);
});

// The actual maintained catch associates only finite DATA with its own new refusal.
it.each(['EPERM','ERR_INVALID_ARG_TYPE'])('keeps bundle refusal unchanged while retaining finite origin code %s',async code=>{
 await fixture();bundleFault.cause=Object.defineProperty(new Error('NEUTRAL_PRIVATE_ORIGIN'),'code',{value:code});
 const caught:unknown=await prepareCompilerExecutionUnitCheckpoint().then(()=>undefined,(cause:unknown)=>cause);
 expect(caught).toBeInstanceOf(Error);expect(caught).not.toBe(bundleFault.cause);
 expect(caught).toHaveProperty('message','COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=bundle');
 const row=compilerExecutionUnitCheckpointBundleFailureObservation(caught);
 expect(row).toEqual({phase:'static-bundle',nativeError:true,runtimeCode:code,ownedBuild:null,diagnosticOnly:true,classificationAuthoritative:false,readBoundary:emptyReadBoundary(),readErrorCorrelation:emptyReadErrorCorrelation()});
 expect(JSON.stringify(row)).not.toContain('NEUTRAL_PRIVATE_ORIGIN');
 expect(compilerExecutionUnitCheckpointBundleFailureObservation(new Error('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=bundle'))).toBeUndefined();
 expect(compilerExecutionUnitCheckpointBundleFailureObservation({...row})).toBeUndefined();
});
it('keeps an opaque bundle rejection private and non-authoritative',async()=>{
 await fixture();bundleFault.cause={code:'EPERM',message:'NEUTRAL_PRIVATE_ORIGIN'};
 const caught:unknown=await prepareCompilerExecutionUnitCheckpoint().then(()=>undefined,(cause:unknown)=>cause);
 expect(compilerExecutionUnitCheckpointBundleFailureObservation(caught)).toEqual({phase:'static-bundle',nativeError:false,runtimeCode:null,ownedBuild:null,diagnosticOnly:true,classificationAuthoritative:false,readBoundary:emptyReadBoundary(),readErrorCorrelation:emptyReadErrorCorrelation()});
});


it('retains the closed checkpoint refusal and issued build role when the bundler throws a currentness aggregate',async()=>{
 // static-import-exception: loaded after this test's mocks and module state are in place.
 await fixture();const {rememberCompilerOwnedBuildFailure,rememberCompilerOwnedBuildCurrentnessFailure}=await import('../src/bundling/compiler-bundle-failure-observation.js');
 const operation=Object.assign(new Error(['Build failed with 1 error:','error: Could not read from file: /PRIVATE'].join(String.fromCharCode(10))),{code:'EPERM'});
 rememberCompilerOwnedBuildFailure(operation,'/neutral/issued/esbuild');
 const aggregate=new AggregateError([operation,Error('COMPILER_OWNED_API_UNAVAILABLE check=currentness')],'COMPILER_OWNED_API_UNAVAILABLE check=currentness');
 rememberCompilerOwnedBuildCurrentnessFailure(aggregate,operation);bundleFault.cause=aggregate;let caught:unknown;
 try{await prepareCompilerExecutionUnitCheckpoint();}catch(cause){caught=cause;}
 expect(caught).toHaveProperty('message','COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=bundle');
 const row=compilerExecutionUnitCheckpointBundleFailureObservation(caught);expect(row?.phase).toBe('static-bundle');expect(row?.runtimeCode).toBeNull();
 expect(row?.ownedBuild?.envelope).toBe('operation-and-currentness');expect(row?.ownedBuild?.operationRuntimeCode).toBe('EPERM');expect(row?.ownedBuild?.messageCategory).toBe('file-read');
 expect(state.calls).toHaveLength(1);expect(state.calls[0]?.plugins?.[0]?.name).toBe('compiler-unit-no-undeclared-alias');
 expect(JSON.stringify(row)).not.toContain('PRIVATE');expect(row?.classificationAuthoritative).toBe(false);
});


function emptyReadBoundary(){return {schema:'compiler-checkpoint-read-boundary/v1',pass:'initial',invocation:1,registered:{resolve:false,load:false},resolveRequests:0,loadRequests:0,resolveRoles:{coldEntry:0,warmEntry:0,discoveryEntry:0,literalAsset:0,other:0},loadRoles:{coldEntry:0,warmEntry:0,discoveryEntry:0,literalAsset:0,other:0},truncated:false,observationLost:false,snapshotAtFailure:true,requestRolesOnly:true,failedFileIdentified:false,diagnosticOnly:true,classificationAuthoritative:false};}
it('carries actual plugin-boundary request roles on the original checkpoint refusal without supplying a module',async()=>{
 const f=await fixture();bundleFault.cause=Error('PRIVATE_READ_FAILED');
 const returns:unknown[]=[];bundleFault.beforeBuild=options=>{
  const plugin=options.plugins?.[1];if(!plugin)throw Error('NEUTRAL_READ_PLUGIN_REQUIRED');
  Reflect.apply(plugin.setup,undefined,[{onResolve(_options:unknown,callback:(value:unknown)=>unknown){for(const path of [join(f.compiler,'dist/pipeline/local-runtime-compiler-footprint-entry.js'),join(f.compiler,'dist/pipeline/local-dev-query-footprint-entry.js'),join(f.compiler,'dist/bundling/compiler-discovery-dependencies-entry.js')])returns.push(callback({path,namespace:'file'}));},onLoad(_options:unknown,callback:(value:unknown)=>unknown){returns.push(callback({path:join(f.compiler,'dist/pipeline/local-runtime-compiler-footprint-entry.js'),namespace:'file'}));returns.push(callback({path:'/PRIVATE/transitive.js',namespace:'file'}));}}]);
 };
 const caught:unknown=await prepareCompilerExecutionUnitCheckpoint().then(()=>undefined,(cause:unknown)=>cause);
 expect(caught).toHaveProperty('message','COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=bundle');expect(returns).toEqual([undefined,undefined,undefined,undefined,undefined]);
 const row=compilerExecutionUnitCheckpointBundleFailureObservation(caught);expect(row?.readBoundary).toMatchObject({pass:'initial',invocation:1,registered:{resolve:true,load:true},resolveRequests:3,loadRequests:2,failedFileIdentified:false});
 expect(row?.readBoundary?.resolveRoles).toEqual({coldEntry:1,warmEntry:1,discoveryEntry:1,literalAsset:0,other:0});expect(row?.readBoundary?.loadRoles).toEqual({coldEntry:1,warmEntry:0,discoveryEntry:0,literalAsset:0,other:1});expect(JSON.stringify(row)).not.toContain('PRIVATE');
 expect(state.calls[0]?.plugins?.[0]?.name).toBe('compiler-unit-no-undeclared-alias');
});
it('does not replace a checkpoint rejection when causal observation registration is unavailable',async()=>{
 await fixture();bundleFault.cause=Error('PRIVATE_ORIGINAL');bundleFault.beforeBuild=options=>{const plugin=options.plugins?.[1];if(!plugin)throw Error('NEUTRAL_READ_PLUGIN_REQUIRED');Reflect.apply(plugin.setup,undefined,[{onResolve(){throw Error('PRIVATE_OBSERVER');},onLoad(){throw Error('PRIVATE_OBSERVER');}}]);};
 const caught:unknown=await prepareCompilerExecutionUnitCheckpoint().then(()=>undefined,(cause:unknown)=>cause);
 expect(caught).toHaveProperty('message','COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=bundle');
 expect(compilerExecutionUnitCheckpointBundleFailureObservation(caught)?.readBoundary).toMatchObject({observationLost:true,registered:{resolve:false,load:false},resolveRequests:0,loadRequests:0,failedFileIdentified:false});
});


function emptyReadErrorCorrelation(){return {schema:'compiler-checkpoint-read-error-correlation/v1',registered:false,observed:false,errorCount:null,scanned:0,truncated:false,observationLost:false,fileLoadPathsComplete:false,trackedFileLoadPaths:0,trackedPathChars:0,firstReadError:null,reportedOnly:true,failedFileIdentified:false,textOrPathEmitted:false,diagnosticOnly:true,classificationAuthoritative:false};}
it.each(['content','metadata','protected','outside'])('correlates reported %s errors through the actual checkpoint layout without reading target bytes',async kind=>{
 const f=await fixture(),target=kind==='content'?join(f.compiler,'dist/entry.js'):kind==='metadata'?join(f.compiler,'package.json'):kind==='protected'?join(f.compiler,'dist/.env.neutral'):'/PRIVATE/foreign.js';
 bundleFault.cause=Error('PRIVATE_ORIGINAL');
 bundleFault.beforeBuild=options=>{
  const plugin=options.plugins?.[1];if(!plugin)throw Error('READ_PLUGIN_REQUIRED');
  Reflect.apply(plugin.setup,undefined,[{onResolve(){},onLoad(_options:unknown,callback:(value:unknown)=>unknown){expect(callback({path:target,namespace:'file'})).toBeUndefined();},onEnd(callback:(value:unknown)=>unknown){expect(callback({errors:[{pluginName:'',text:'Cannot read file '+JSON.stringify(target)+': PRIVATE_DENIED',location:null}]})).toBeUndefined();}}]);
 };
 let caught:unknown;try{await prepareCompilerExecutionUnitCheckpoint();}catch(error){caught=error;}
 expect(caught).toEqual(expect.objectContaining({message:expect.stringContaining('check=bundle')}));
 const row=compilerExecutionUnitCheckpointBundleFailureObservation(caught)?.readErrorCorrelation;
 const role=kind==='content'?'package-content':kind==='metadata'?'package-metadata':kind;
 expect(row).toMatchObject({registered:true,observed:true,errorCount:1,firstReadError:{reportedTargetRole:role,reportedTargetWasRequested:true,importerRole:'absent'},failedFileIdentified:false,textOrPathEmitted:false});
 if(kind==='content'||kind==='metadata')expect(row?.firstReadError?.reportedPackageMetadataSha256).toMatch(/^sha256:[a-f0-9]{64}$/);else expect(row?.firstReadError?.reportedPackageMetadataSha256).toBeNull();
 expect(state.envOpens).toBe(0);expect(JSON.stringify(row)).not.toContain('PRIVATE');expect(JSON.stringify({ ...row, schema: undefined })).not.toContain(target);
});


it.each(['parent','grandparent','relative-parent','root','unrelated'])('labels reported %s location without granting or reading it',async kind=>{
 const f=await fixture(),target=kind==='parent'?dirname(f.root):kind==='grandparent'?dirname(dirname(f.root)):kind==='relative-parent'?'..':kind==='root'?f.root:dirname(f.root)+'-unrelated';
 bundleFault.cause=Error('PRIVATE_ORIGINAL');
 bundleFault.beforeBuild=options=>{
  const plugin=options.plugins?.[1];if(!plugin)throw Error('READ_PLUGIN_REQUIRED');
  Reflect.apply(plugin.setup,undefined,[{onResolve(){},onLoad(){},onEnd(callback:(value:unknown)=>unknown){expect(callback({errors:[{pluginName:'',text:'Cannot read directory '+JSON.stringify(target)+': PRIVATE_DENIED',location:null}]})).toBeUndefined();}}]);
 };
 let caught:unknown;try{await prepareCompilerExecutionUnitCheckpoint();}catch(error){caught=error;}
 expect(caught).toEqual(expect.objectContaining({message:expect.stringContaining('check=bundle')}));
 const row=compilerExecutionUnitCheckpointBundleFailureObservation(caught)?.readErrorCorrelation;
 const role=kind==='root'?'other':kind==='unrelated'?'outside':'installation-ancestor';
 expect(row).toMatchObject({registered:true,observed:true,errorCount:1,truncated:false,fileLoadPathsComplete:true,trackedFileLoadPaths:0,firstReadError:{operation:'directory',reportedTargetRole:role,reportedPackageMetadataSha256:null,reportedTargetWasRequested:false,importerRole:'absent'},failedFileIdentified:false,textOrPathEmitted:false});
 // Negative correlation is against onLoad FILE callbacks, not directory access.
 expect(state.envOpens).toBe(0);expect(JSON.stringify(row)).not.toContain('PRIVATE');expect(JSON.stringify({ ...row, schema: undefined })).not.toContain(target);
});

it('includes the maintained runtime-AI definition surface through its declared public dependency, never a vendor whitelist', async () => {
 const entry = await readFile(new URL('../src/bundling/compiler-discovery-dependencies-entry.ts', import.meta.url), 'utf8');
 const source = ts.createSourceFile('compiler-discovery-dependencies-entry.ts', entry, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
 const roots = source.statements.flatMap(statement => ts.isExportDeclaration(statement) && statement.moduleSpecifier
   && ts.isStringLiteralLike(statement.moduleSpecifier) && statement.exportClause && ts.isNamespaceExport(statement.exportClause)
   ? [statement.moduleSpecifier.text] : []);
 const compiler = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
 const runtime = JSON.parse(await readFile(new URL('../../runtime-ai/package.json', import.meta.url), 'utf8'));
 expect(compiler.dependencies[runtime.name]).toBe(runtime.version);
 expect(runtime.exports['.'].import).toBe('./dist/index.js');
 expect(roots).toContain(runtime.name);
 // The actual canonical builder must discover and seal transitive vendor files;
 // a vendor name/path cannot itself authorize a module or skip a byte proof.
 expect(roots.filter(root => !root.startsWith('typekro'))).toEqual([runtime.name]);
});

// The builder stays inert; real neutral files and full seals exercise the
// ownership boundary without evaluating the application or vendor modules.
it('seals application-selected published dependency instances without sealing editable application Source', async () => {
 const f=await fixture(),vendor=join(f.root,'vendor'),app=join(f.root,'authored-app');
 await mkdir(vendor,{mode:0o700});await mkdir(app,{mode:0o700});await mkdir(join(f.root,'node_modules'),{mode:0o700});
 await writeFile(join(vendor,'package.json'),JSON.stringify({name:'neutral-vendor',version:'1',main:'index.js'}),{mode:0o600});
 await writeFile(join(vendor,'index.js'),"const child=require('./child');throw Error('NEVER_EVALUATE_VENDOR');",{mode:0o600});
 await writeFile(join(vendor,'child.js'),"throw Error('NEVER_EVALUATE_CHILD');",{mode:0o600});
 await symlink(vendor,join(f.root,'node_modules/neutral-vendor'));
 await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-vendor':'1'}}));
 state.applicationEntry=join(app,'entry.ts');await writeFile(state.applicationEntry,"import 'neutral-vendor';throw Error('NEVER_EVALUATE_APP');",{mode:0o600});
 state.applicationInputs=[join(vendor,'index.js')];
 const before=await prepareCompilerExecutionUnitCheckpoint();expect(before.manifest.files.some(row=>row.path==='vendor/index.js')).toBe(false);
 const selected=await prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>[state.binary],undefined,state.applicationEntry);
 expect(selected.manifest.files.filter(row=>row.path.startsWith('vendor/')&&row.path.endsWith('.js')).map(row=>[row.path,row.module])).toEqual([['vendor/child.js',true],['vendor/index.js',true]]);
 expect(selected.manifest.files.some(row=>row.path.startsWith('authored-app/'))).toBe(false);
 await writeFile(state.applicationEntry,"import 'neutral-vendor';const editedBody=2;",{mode:0o600});
 const changed=await prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>[state.binary],undefined,state.applicationEntry);
 expect(changed.manifest).toEqual(selected.manifest);
 expect(state.calls.at(-1)?.entryPoints).toContain(state.applicationEntry);
 expect(state.calls.at(-1)?.write).toBe(false);
});
it('does not relabel unpublished supplier code as editable application Source', async () => {
 const f=await fixture();state.applicationEntry=join(f.root,'entry.ts');await writeFile(state.applicationEntry,'export const app=1;',{mode:0o600});
 await mkdir(join(f.compiler,'src'),{mode:0o700});state.applicationInputs=[join(f.compiler,'src/unpublished.js')];
 await writeFile(state.applicationInputs[0]??'','throw Error("NEVER_EVALUATE");',{mode:0o600});
 await expect(prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>[state.binary],undefined,state.applicationEntry)).rejects.toThrow('check=member');
});

it('refuses protected application inputs without reading their bodies and keeps the denial before the ordinary loader', async () => {
 const f=await fixture();state.applicationEntry=join(f.root,'entry.ts');await writeFile(state.applicationEntry,'export const app=1;',{mode:0o600});
 state.applicationInputs=[join(f.root,'.env.local')];
 await expect(prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>[state.binary],undefined,state.applicationEntry)).rejects.toThrow('check=member');
 expect(state.envOpens).toBe(0);
 const plugin=state.calls[0]?.plugins?.find(row=>row.name==='compiler-unit-no-private-application-input');if(!plugin)throw Error('PRIVATE_INPUT_DENIAL_REQUIRED');
 const rows:{filter:RegExp;callback:Parameters<PluginBuild['onLoad']>[1]}[]=[];
 Reflect.apply(plugin.setup,undefined,[{onLoad(options:{filter:RegExp},callback:Parameters<PluginBuild['onLoad']>[1]){rows.push({filter:options.filter,callback});}}]);
 const denial=rows.find(row=>row.filter.test('/neutral/.env.local'));if(!denial)throw Error('PRIVATE_INPUT_DENIAL_REQUIRED');
 for(const path of ['/neutral/.env.local','/another-source/packages/start-agentic/src/account.tsx'])expect(await Reflect.apply(denial.callback,undefined,[{path}])).toEqual({errors:[{text:'COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=member'}]});
});
it('refuses a copied/symlinked or writable application entry before any static builder invocation', async () => {
 const f=await fixture(),source=join(f.root,'entry.ts'),link=join(f.root,'entry-link.ts');await writeFile(source,'export const app=1;',{mode:0o600});await symlink(source,link);
 await expect(prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>[state.binary],undefined,link)).rejects.toThrow('check=ownership');
 expect(state.calls).toEqual([]);await chmod(source,0o666);
 await expect(prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>[state.binary],undefined,source)).rejects.toThrow('check=ownership');expect(state.calls).toEqual([]);
});

it('bounds excluded editable parse inputs before a native loader can read a large transitive file', async () => {
 const f=await fixture();state.applicationEntry=join(f.root,'entry.ts');await writeFile(state.applicationEntry,'export const app=1;',{mode:0o600});
 await prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>[state.binary],undefined,state.applicationEntry);
 const plugin=state.calls[0]?.plugins?.find(row=>row.name==='compiler-unit-no-private-application-input');if(!plugin)throw Error('PARSE_BOUND_REQUIRED');
 const callbacks:Parameters<PluginBuild['onLoad']>[1][]=[];
 Reflect.apply(plugin.setup,undefined,[{onLoad(_options:unknown,callback:Parameters<PluginBuild['onLoad']>[1]){callbacks.push(callback);}}]);
 const callback=callbacks[0];if(!callback)throw Error('PARSE_BOUND_REQUIRED');
 const sparse=join(f.root,'large-source.ts');await writeFile(sparse,'',{mode:0o600});await truncate(sparse,256*1024*1024+1);
 // A sparse neutral file: no large body allocation or native build is performed.
 await expect(Reflect.apply(callback,undefined,[{path:sparse,namespace:'file'}])).rejects.toThrow('check=capacity');
});

it('never accepts static output after a protected-input denial even when an inert builder swallows its error result',async()=>{
 const f=await fixture();state.applicationEntry=join(f.root,'entry.ts');await writeFile(state.applicationEntry,'export const app=1;',{mode:0o600});
 bundleFault.beforeBuild=async options=>{
  const plugin=options.plugins?.find(row=>row.name==='compiler-unit-no-private-application-input');if(!plugin)throw Error('PRIVATE_DENIAL_REQUIRED');
  let load:Parameters<PluginBuild['onLoad']>[1]|undefined;
  Reflect.apply(plugin.setup,undefined,[{onLoad(_options:unknown,callback:Parameters<PluginBuild['onLoad']>[1]){load=callback;}}]);
  if(!load)throw Error('PRIVATE_DENIAL_REQUIRED');
  // Deliberately ignore the error result and return otherwise valid output.
  await Reflect.apply(load,undefined,[{path:join(f.root,'.env.private'),namespace:'file'}]);
 };
 await expect(prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>[state.binary],undefined,state.applicationEntry)).rejects.toThrow('check=member');
 expect(state.envOpens).toBe(0);
});

it('rechecks a repeated parse input instead of trusting its first size or ownership admission',async()=>{
 const f=await fixture();state.applicationEntry=join(f.root,'entry.ts');await writeFile(state.applicationEntry,'export const app=1;',{mode:0o600});
 await prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>[state.binary],undefined,state.applicationEntry);
 const plugin=state.calls[0]?.plugins?.find(row=>row.name==='compiler-unit-no-private-application-input');if(!plugin)throw Error('PARSE_REPROOF_REQUIRED');
 let load:Parameters<PluginBuild['onLoad']>[1]|undefined;
 Reflect.apply(plugin.setup,undefined,[{onLoad(_options:unknown,callback:Parameters<PluginBuild['onLoad']>[1]){load=callback;}}]);
 if(!load)throw Error('PARSE_REPROOF_REQUIRED');
 await expect(Reflect.apply(load,undefined,[{path:state.applicationEntry,namespace:'file'}])).resolves.toBeUndefined();
 await truncate(state.applicationEntry,256*1024*1024+1);
 await expect(Reflect.apply(load,undefined,[{path:state.applicationEntry,namespace:'file'}])).rejects.toThrow('check=changed');
});


it.each(['build','assets'])('labels the actual noncallable %s contract without broadening checkpoint admission',async invalid=>{
 const values=invalid==='build'?[null,()=>[]]:[inertBuild,null];
 const cause=await Promise.resolve().then(()=>Reflect.apply(prepareCompilerExecutionUnitCheckpointCore,undefined,values)).then(()=>{throw Error('EXPECTED_REFUSAL');},error=>error);
 expect(cause.message).toBe('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset');
 expect(readCompilerBootstrapFailurePhase(cause)).toBe('checkpoint-asset-input');
 expect(state.calls).toEqual([]);
 expect(JSON.stringify(cause)).toBe('{}');
});

it('labels the real pre-build toolchain refusal without reading thrown hooks or starting the builder',async()=>{
 await fixture();let hooks=0;
 const denied=new Proxy(Error('NEUTRAL_PRIVATE_TEXT'),{get(){hooks++;throw Error('NEVER_READ');},getOwnPropertyDescriptor(){hooks++;throw Error('NEVER_READ');},getPrototypeOf(){hooks++;throw Error('NEVER_READ');}});
 const cause=await prepareCompilerExecutionUnitCheckpointCore(inertBuild,()=>{throw denied;}).then(()=>{throw Error('EXPECTED_REFUSAL');},error=>error);
 expect(cause.message).toBe('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset');
 expect(readCompilerBootstrapFailurePhase(cause)).toBe('checkpoint-asset-toolchain');
 expect(readCompilerBootstrapFailurePhase(retainCompilerBootstrapFailurePhase(Error('COMPILER_INSTALLED_BOOTSTRAP_UNAVAILABLE check=checkpoint-call'),cause))).toBe('checkpoint-asset-toolchain');
 expect(state.calls).toEqual([]);expect(hooks).toBe(0);expect(JSON.stringify(cause)).toBe('{}');
});

it.each([
 {literal:'file:///neutral-not-authorized.bin',phase:'checkpoint-asset-url-literal-file'},
 {literal:'',phase:'checkpoint-asset-url-literal-empty'},
 {literal:'/neutral-not-authorized.bin',phase:'checkpoint-asset-url-literal-rooted'},
 {literal:'unknown-scheme:neutral',phase:'checkpoint-asset-url-literal-other-scheme'},
 {literal:'HTTPS://neutral.invalid',phase:'checkpoint-asset-url-literal-other-scheme'},
 {literal:'neutral-asset.bin?download',phase:'checkpoint-asset-url-literal-relative-query'},
 {literal:'neutral-asset.bin#fragment',phase:'checkpoint-asset-url-literal-relative-fragment'},
 {literal:'neutral%20asset.bin',phase:'checkpoint-asset-url-literal-relative-encoding'},
 {literal:'neutral asset.bin',phase:'checkpoint-asset-url-literal-relative-whitespace'},
 {literal:' neutral-asset.bin',phase:'checkpoint-asset-url-literal-relative-whitespace'},
 {literal:'neutral-asset.bin ',phase:'checkpoint-asset-url-literal-relative-whitespace'},
 {literal:'neutral\tasset.bin',phase:'checkpoint-asset-url-literal-relative-control'},
 {literal:'neutral\u0000asset.bin',phase:'checkpoint-asset-url-literal-relative-control'},
 {literal:'neutral\u007fasset.bin',phase:'checkpoint-asset-url-literal-relative-control'},
 {literal:'neutral\nasset.bin',phase:'checkpoint-asset-url-literal-relative-control'},
 {literal:'a'.repeat(32769),phase:'checkpoint-asset-url-literal-relative-form'},
 {literal:'assets\\neutral.bin',phase:'checkpoint-asset-url-literal-relative-backslash'},
 {literal:'assets/',phase:'checkpoint-asset-url-literal-relative-directory'},
 {literal:'assets/../neutral.bin',phase:'checkpoint-asset-url-literal-relative-form'},
 {literal:'assets/./neutral.bin',phase:'checkpoint-asset-url-literal-relative-form'},
 {literal:'assets/.env.neutral',phase:'checkpoint-asset-url-literal-relative-form'},
 {literal:'neutral%2fasset.bin',phase:'checkpoint-asset-url-literal-relative-encoding'},
 {literal:'neutral%2e%2e/asset.bin',phase:'checkpoint-asset-url-literal-relative-encoding'},
 {literal:'neutral:.bin',phase:'checkpoint-asset-url-literal-other-scheme'},

])('labels the actual unsupported literal URL lexical form without exporting its operand: $phase',async ({literal,phase})=>{
 const f=await fixture();await writeFile(join(f.compiler,'dist/entry.js'),`export const location=new URL(${JSON.stringify(literal)},import.meta.url);`);
 const cause=await prepareCompilerExecutionUnitCheckpoint().then(()=>{throw Error('EXPECTED_REFUSAL');},error=>error);
 expect(cause.message).toBe('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset');
 expect(readCompilerBootstrapFailurePhase(cause)).toBe(phase);
 const carried=retainCompilerBootstrapFailurePhase(Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=currentness'),cause);
 expect(readCompilerBootstrapFailurePhase(carried)).toBe(phase);
 expect(state.calls).toHaveLength(1); // Original rejection still precedes any literal-asset bundle.
 expect(JSON.stringify(carried)).toBe('{}');
 expect(Object.values(Object.getOwnPropertyDescriptors(carried)).filter(row=>row.enumerable).map(row=>row.value)).not.toContain(literal);
});


it.each([
 {literal:'neutral-asset.bin',member:'neutral-asset.bin'},
 {literal:'assets/neutral_1@v2.bin',member:'assets/neutral_1@v2.bin'},
 {literal:'asset-v1.2.bin',member:'asset-v1.2.bin'},
])('seals an ordinary relative file URL by exact published target bytes: $literal',async({literal,member})=>{
 const f=await fixture(),target=join(f.compiler,'dist',member),body='NEUTRAL_STATIC_ASSET_BYTES';
 await mkdir(dirname(target),{recursive:true,mode:0o700});await writeFile(target,body,{mode:0o600});
 await writeFile(join(f.compiler,'dist/entry.js'),`export const asset=new URL(${JSON.stringify(literal)},import.meta.url);`);
 const result=await prepareCompilerExecutionUnitCheckpoint();
 expect(result.manifest.files.find(row=>row.path===`packages/compiler/dist/${member}`)).toMatchObject({bytes:Buffer.byteLength(body),sha256:`sha256:${createHash('sha256').update(body).digest('hex')}`,module:false});
 expect(state.calls).toHaveLength(1);expect(result.executionClosureQualified).toBe(false);
});
it('closes ordinary relative worker dependency qualification without executing its body',async()=>{
 const f=await fixture();await writeFile(join(f.compiler,'dist/entry.js'),"export const worker=new URL('worker.js',import.meta.url);");
 const result=await prepareCompilerExecutionUnitCheckpoint();
 expect(result.manifest.files.find(row=>row.path==='packages/compiler/dist/worker.js')?.module).toBe(true);
 expect(state.calls).toHaveLength(2);expect(state.calls[1]?.entryPoints).toEqual([join(f.compiler,'dist/worker.js')]);
});
it('refuses a missing ordinary relative target instead of searching another source root',async()=>{
 const f=await fixture();await mkdir(join(f.compiler,'src'),{mode:0o700});await writeFile(join(f.compiler,'src/neutral-missing.bin'),'NEUTRAL_NONPUBLISHED',{mode:0o600});
 await writeFile(join(f.compiler,'dist/entry.js'),"export const asset=new URL('neutral-missing.bin',import.meta.url);");
 await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=changed');
});
it('refuses a symlinked ordinary target before reading an outside member',async()=>{
 const f=await fixture(),outside=join(f.root,'neutral-outside.bin');await writeFile(outside,'NEUTRAL_OUTSIDE',{mode:0o600});
 await symlink(outside,join(f.compiler,'dist/neutral-linked.bin'));
 await writeFile(join(f.compiler,'dist/entry.js'),"export const asset=new URL('neutral-linked.bin',import.meta.url);");
 await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('check=link');
});
it('keeps private-member refusal before reading a neutral env body',async()=>{
 const f=await fixture();await writeFile(join(f.compiler,'dist/.env.neutral'),'NEUTRAL_MUST_NOT_BE_READ',{mode:0o600});
 await writeFile(join(f.compiler,'dist/entry.js'),"export const asset=new URL('assets/.env.neutral',import.meta.url);");
 await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE');
 expect(state.envOpens).toBe(0);
});
it('refuses ordinary asset mutation during its actual descriptor read',async()=>{
 const f=await fixture(),target=join(f.compiler,'dist/neutral-changing.bin');await writeFile(target,'BEFORE',{mode:0o600});
 await writeFile(join(f.compiler,'dist/entry.js'),"export const asset=new URL('neutral-changing.bin',import.meta.url);");
 state.mutateOnRead=target;
 await expect(prepareCompilerExecutionUnitCheckpoint()).rejects.toThrow('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=changed');
 expect(state.mutateOnRead).toBe('');
});
