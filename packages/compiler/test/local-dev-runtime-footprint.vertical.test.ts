import {snapshotCompilerModuleRootRefusal} from '../src/bundling/compiler-module-root-refusal.js';
// Actual Node-observed byte witnesses, cold sealing, descriptor reproof and
// production discovery-closure calls. Node hook delegation/esbuild/resolver are
// inert seams: NO registerHooks, Worker, helper or application process executes.

import { createHash } from 'node:crypto';
import { readFileSync as requireSource } from 'node:fs';
import { mkdtemp,readFile,realpath,rm,symlink,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import type { BuildOptions } from 'esbuild';
import { afterEach,expect,it,vi } from 'vitest';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { createDeferredCompilerModuleLoadSession } from '../src/bundling/compiler-module-load-deferred-session.js';
import { createCompilerModuleLoadWitness } from '../src/bundling/compiler-module-load-witness.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { createLocalDevModuleBodyTracker } from '../src/pipeline/local-dev-body-source-tracker.js';
import { createLocalDevDiscoveryClosure,localDevModuleLoads} from '../src/pipeline/local-dev-discovery-closure.js';
import { captureLocalDevExternalFootprint,openLocalDevExternalFootprint } from '../src/pipeline/local-dev-external-footprint.js';
import { localDevQueryProcessRefusal,readLocalDevQueryProcessRefusal } from '../src/pipeline/local-dev-query-process-protocol.js';
import { assertColdLocalDevRuntimeFootprintCurrent,closeColdLocalDevRuntimeFootprint,finalizeColdLocalDevRuntimeFootprint,isColdLocalDevRuntimeFootprintOwner,openColdLocalDevRuntimeFootprint,recordColdLocalDevRuntimeFootprint,verifyWarmLocalDevRuntimeLoads } from '../src/pipeline/local-dev-runtime-footprint.js';
import { snapshotLocalDevRuntimeFootprint } from '../src/pipeline/local-dev-runtime-footprint-data.js';
import { localDevCompilerUnitOpenChecks,readLocalDevCompilerUnitOpenCheck,readLocalDevRuntimeFootprintObservation } from '../src/pipeline/local-dev-runtime-footprint-diagnostics.js';
import { snapshotCompilerExecutionUnitReference } from '../src/bundling/compiler-execution-unit.js';
import { localDevRuntimeFootprintRoots } from '../src/pipeline/local-dev-runtime-footprint-roots.js';
import { localDevRuntimeFootprintScope,setLocalDevRuntimeRootRefusalObservation,reportLocalDevRuntimeRootRefusal,localDevRuntimeWarmFailurePhase,recordLocalDevRuntimeWarmFailure,setLocalDevRuntimeFootprintBudget,withLocalDevRuntimeFootprintScope } from '../src/pipeline/local-dev-runtime-footprint-scope.js';

interface FootprintTestState {checks:number;changedResolution:boolean;hold:undefined|(()=>Promise<void>);builds:number;external:undefined|string;
 proofHook:undefined|((index:number)=>Promise<void>);retainedHook:undefined|(()=>void);extraProofMember:undefined|number;}
const state=vi.hoisted<FootprintTestState>(()=>({checks:0,changedResolution:false,hold:undefined,builds:0,external:undefined,proofHook:undefined,retainedHook:undefined,extraProofMember:undefined}));
vi.mock('../src/pipeline/local-dev-runtime-resolver.js',()=>({checkLocalDevRuntimeResolutions:async()=>{state.checks++;if(state.changedResolution)throw Error('NEUTRAL_RESOLUTION_CHANGED');await state.hold?.();}}));
const bytes='export const stable=true;';
vi.mock('../src/bundling/compiler-esbuild-api.js',()=>({build:async(options:BuildOptions)=>{
 const index=++state.builds;await state.proofHook?.(index);const value=output(options);
 if(state.extraProofMember===index)value.metafile.inputs['/neutral/unexpected.ts']={bytes:1,imports:[]};
 return value;
},context:async(options:BuildOptions)=>({rebuild:async()=>{state.retainedHook?.();return output(options);},dispose:async()=>{}})}));
function output(options:BuildOptions){const entry=Array.isArray(options.entryPoints)?options.entryPoints[0]:undefined;if(typeof entry!=='string'||!options.outfile)throw Error('NEUTRAL_OPTIONS');
 return {metafile:{inputs:{[entry]:{bytes:1,imports:[]}},outputs:{[options.outfile]:{bytes:bytes.length,inputs:{},imports:state.external?[{path:state.external,kind:'import-statement',external:true}]:[],exports:[]}}},outputFiles:[{path:options.outfile,contents:Buffer.from(bytes)}]};}
const roots:string[]=[];const digest=(s:string)=>`sha256:${createHash('sha256').update(s).digest('hex')}`;
// Default: the app module has a non-literal dynamic load, so a warm check can
// never reuse an earlier resolver proof and always runs both fresh builds.
async function fixture(reusableLoads=false){
 const root=await realpath(await mkdtemp(join(tmpdir(), 'neutral-cold-runtime-footprint-')));roots.push(root);
 const bundle=join(root,'bundle.mjs'),entry=join(root,'vendor.mjs'),child=join(root,'child.mjs'),app=join(root,'app.ts');
 await writeFile(bundle,bytes);await writeFile(entry,'export {value} from "./child.mjs";');await writeFile(child,'export const value=1;');const source=reusableLoads?'export const run=()=>1;':'export const run=()=>1;\nexport const load=(path)=>import(path);';await writeFile(app,source);
 const tracker=createLocalDevModuleBodyTracker({sourceName:app,source,callbacks:[{line:1,column:'export const run='.length+1}]});if(tracker.kind!=='captured')throw Error('NEUTRAL_TRACKER');
 const next=source.replace('=>1','=>2'),candidate=tracker.inspect(next);if(candidate.kind!=='body-candidate')throw Error('NEUTRAL_CANDIDATE');
 const allowed=[root,await realpath(fileURLToPath(new URL('../src',import.meta.url)))].sort();
 const view=createCompilerModuleLoadWitness();
 for(const file of [bundle,entry,child]){view.hooks.resolve(pathToFileURL(file).href,{conditions:['node','import'],importAttributes:{},parentURL:pathToFileURL(bundle).href},()=>({url:pathToFileURL(file).href,format:'module'}));const source=await readFile(file,'utf8');view.hooks.load(pathToFileURL(file).href,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({source,format:'module'}));}
 const imports=[{path:pathToFileURL(entry).href,kind:'import-statement',external:true}];
 const data=await withLocalDevRuntimeFootprintScope(view,allowed,()=>{throw Error('NO_SIGNAL');},async()=>{
  setLocalDevRuntimeFootprintBudget(async()=>{});await recordColdLocalDevRuntimeFootprint(bundle,digest(bytes),imports);return finalizeColdLocalDevRuntimeFootprint();
 },'cold');
 expect(data.state).toBe('complete');
 const warm=<T>(use:(view:ReturnType<typeof createCompilerModuleLoadWitness>)=>Promise<T>)=>{const view=createCompilerModuleLoadWitness();return withLocalDevRuntimeFootprintScope(view,allowed,()=>{throw Error('NO_SIGNAL');},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});return use(view);},'warm');};
 return {root,bundle,entry,child,app,source,next,candidate,allowed,imports,data,warm};
}
afterEach(async()=>{vi.restoreAllMocks();state.checks=0;state.changedResolution=false;state.hold=undefined;state.builds=0;state.external=undefined;state.proofHook=undefined;state.retainedHook=undefined;state.extraProofMember=undefined;for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
it('carries cold transitive hashes immutably; an edit made BEFORE warm open cannot become a new baseline',async()=>{
 const f=await fixture(),before=JSON.stringify(f.data);if(f.data.state!=='complete')throw Error('NEUTRAL_COMPLETE');
 expect(f.data.baseline.files.map(row=>row.path)).toContain(f.child);expect(Object.isFrozen(f.data.baseline.files)).toBe(true);
 await writeFile(f.child,'export const value=9;');await f.warm(()=>expect(openColdLocalDevRuntimeFootprint(f.data,digest(bytes))).rejects.toThrow('check=currentness'));
 expect(JSON.stringify(f.data)).toBe(before);expect(state.checks).toBe(0);
});
it('calls descriptor verification and fresh resolver from the PRODUCTION closure, before a rebuild',async()=>{
 const f=await fixture();await f.warm(async()=>{
  const owner=await openColdLocalDevRuntimeFootprint(f.data,digest(bytes));state.external=f.imports[0]?.path;
  const closure=createLocalDevDiscoveryClosure({entrypoint:f.app,modulePath:f.app,baselineSource:await readFile(f.app,'utf8'),sourceBundleDigest:digest(bytes),privateRoot:f.root,runtimeFootprint:owner});
  try{const initial=state.checks;await closure.initialize();expect(state.checks).toBeGreaterThan(initial);expect(state.builds).toBe(1);
   await writeFile(f.app,f.next);await writeFile(f.child,'export const value=9;');const builds=state.builds;await expect(closure.assertCurrent(f.candidate)).rejects.toThrow('CHECKPOINT_REQUIRED');expect(state.builds).toBe(builds);
  }finally{await closure.close();await closeColdLocalDevRuntimeFootprint(owner);}
 });
});
it('refuses a new warm external and cannot replace the original cold row set',async()=>{
 const f=await fixture();await f.warm(async()=>{const owner=await openColdLocalDevRuntimeFootprint(f.data,digest(bytes));
 try{await expect(assertColdLocalDevRuntimeFootprintCurrent(owner,digest(bytes),[{path:pathToFileURL(f.child).href,kind:'import-statement',external:true}])).rejects.toThrow('check=currentness');
  expect(isColdLocalDevRuntimeFootprintOwner({...owner},digest(bytes))).toBe(false);
 }finally{await closeColdLocalDevRuntimeFootprint(owner);}});
});
it('joins the WHOLE accepted proof including a pending resolver before owner close',async()=>{
 const f=await fixture();await f.warm(async()=>{const owner=await openColdLocalDevRuntimeFootprint(f.data,digest(bytes));
 let release=()=>{},entered=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 state.hold=async()=>{entered();await held;};const checking=assertColdLocalDevRuntimeFootprintCurrent(owner,digest(bytes),f.imports);void checking.catch(()=>{});
 await started;let joined=false;const closing=closeColdLocalDevRuntimeFootprint(owner).then(()=>{joined=true;});await Promise.resolve();expect(joined).toBe(false);
 release();await expect(checking).rejects.toThrow('check=currentness');await closing;expect(isColdLocalDevRuntimeFootprintOwner(owner,digest(bytes))).toBe(false);
 });
});
it.each([undefined,{state:'unavailable',check:'unobserved'}] as const)('refuses missing/incomplete baseline without reading fresh warm hashes',async value=>{
 const f=await fixture();await f.warm(()=>expect(openColdLocalDevRuntimeFootprint(value,digest(bytes))).rejects.toThrow('check=cold-baseline'));expect(state.checks).toBe(0);
});
it('binds the cold source digest and allowed roots',async()=>{
 const f=await fixture();await f.warm(()=>expect(openColdLocalDevRuntimeFootprint(f.data,digest('changed'))).rejects.toThrow('check=cold-baseline'));
 await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitness(),[f.root],()=>{},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});await expect(openColdLocalDevRuntimeFootprint(f.data,digest(bytes))).rejects.toThrow('check=cold-baseline');},'warm');
});
it('a warm scope cannot capture a new cold baseline, nor can a cold scope replace one',async()=>{
 const f=await fixture();await f.warm(async()=>{await recordColdLocalDevRuntimeFootprint(f.bundle,digest('new'),f.imports);expect(localDevRuntimeFootprintScope()?.discovery).toBeUndefined();});
 await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitness(),f.allowed,()=>{},async()=>{await recordColdLocalDevRuntimeFootprint(f.bundle,digest(bytes),f.imports);await expect(recordColdLocalDevRuntimeFootprint(f.bundle,digest('new'),[])).rejects.toThrow('baseline-replaced');},'cold');
});
it('keeps unresolved/cached/native loads ineligible instead of granting an empty footprint',async()=>{
 const f=await fixture(),view=createCompilerModuleLoadWitness();view.hooks.load(pathToFileURL(f.entry).href,{conditions:['node','require'],importAttributes:{},format:'commonjs'},()=>({format:'commonjs',source:undefined}));
 await withLocalDevRuntimeFootprintScope(view,f.allowed,()=>{},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});await recordColdLocalDevRuntimeFootprint(f.bundle,digest(bytes),f.imports);expect(await finalizeColdLocalDevRuntimeFootprint()).toMatchObject({state:'unavailable',check:'unobserved',diagnostics:{subphase:'observer',misses:[{code:'resolution-unclosed',count:1}]}});},'cold');
});
it('validates the private DTO without invoking proxy/accessor input',async()=>{
 const f=await fixture();let reads=0;for(const value of [new Proxy({}, {ownKeys(){reads++;throw Error('PRIVATE');}}),{get state(){reads++;return 'complete';}}])expect(()=>snapshotLocalDevRuntimeFootprint(value)).toThrow('FOOTPRINT_INVALID');expect(reads).toBe(0);
 expect(()=>snapshotLocalDevRuntimeFootprint({...f.data,roots:['/']})).toThrow('FOOTPRINT_INVALID');
});
it('refuses named and symlink root escapes; the descriptor policy is independent of the loader policy',async()=>{
 const f=await fixture(),outside=await realpath(await mkdtemp(join(tmpdir(), 'neutral-cold-runtime-footprint-outside-')));roots.push(outside);
 const external=join(outside,'external.mjs');await writeFile(external,'export const value=1;');const link=join(f.root,'linked.mjs');await symlink(external,link);
 for(const file of [external,link])await expect(captureLocalDevExternalFootprint([{path:file,kind:'import-statement',external:true}],{allowedRoots:[f.root],timeoutMs:1000})).rejects.toThrow('check=root');
});
it('has a cooperative read deadline in addition to the independent process budget',async()=>{
 const f=await fixture(),owner=await captureLocalDevExternalFootprint(f.imports,{allowedRoots:[f.root],timeoutMs:30_000});
 try{const base=owner.coldSnapshot(),opened=await openLocalDevExternalFootprint(base,{allowedRoots:[f.root],timeoutMs:1});let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now+=10);
 await expect(opened.assertCurrent(f.imports)).rejects.toThrow('check=timeout');await opened.close();}finally{await owner.close();}
});
it('copies actual startup bytes before reader binding and refuses disk mutation before binding',async()=>{
 const f=await fixture(),deferred=createDeferredCompilerModuleLoadSession(),original=Buffer.from(await readFile(f.child));
 deferred.session.file(f.child,original);original.fill(0);deferred.bind(new ArtifactWitnessSession());expect(deferred.session.snapshot().files.map(row=>row.path)).toContain(f.child);
 expect(()=>deferred.bind(new ArtifactWitnessSession())).toThrow('install-incomplete');
 const changed=createDeferredCompilerModuleLoadSession();changed.session.file(f.child,await readFile(f.child));await writeFile(f.child,'export const value=9;');changed.bind(new ArtifactWitnessSession());expect(changed.session.snapshot().ineligible).toContain('input-changed');
});

it('refuses a changed fresh Node resolution even if every vendor file is unchanged',async()=>{
 const f=await fixture();await f.warm(async()=>{const owner=await openColdLocalDevRuntimeFootprint(f.data,digest(bytes));state.changedResolution=true;
 try{await expect(assertColdLocalDevRuntimeFootprintCurrent(owner,digest(bytes),f.imports)).rejects.toThrow('check=currentness');}
 finally{await closeColdLocalDevRuntimeFootprint(owner);}});
});

// These drive the ACTUAL executed-byte comparison, not only disk reproof. The
// loader itself is manual/inert; the separate Node component uses real hooks.
async function warmLoad(view:ReturnType<typeof createCompilerModuleLoadWitness>,file:string,parent:string,format='module'){
 const url=pathToFileURL(file).href;view.hooks.resolve(url,{conditions:['node','import'],importAttributes:{},parentURL:pathToFileURL(parent).href},()=>({url,format}));
 view.hooks.load(url,{conditions:['node','import'],importAttributes:{},format},()=>({source:requireSource(file),format}));
}

it('verifies actual warm load bytes then calls that verification from production currentness; lazy new loads refuse',async()=>{
 const f=await fixture(),warmBundle=join(f.root,'warm-bundle.mjs');await writeFile(warmBundle,bytes);
 await f.warm(async view=>{const owner=await openColdLocalDevRuntimeFootprint(f.data,digest(bytes));
 try{for(const file of [warmBundle,f.entry,f.child])await warmLoad(view,file,warmBundle);
  await verifyWarmLocalDevRuntimeLoads(warmBundle,digest(bytes));expect(localDevRuntimeFootprintScope()?.warmBundle).toBe(warmBundle);
  await assertColdLocalDevRuntimeFootprintCurrent(owner,digest(bytes),f.imports);
  const lazy=join(f.root,'lazy.mjs');await writeFile(lazy,'export const value=9;');await warmLoad(view,lazy,warmBundle);
  await expect(assertColdLocalDevRuntimeFootprintCurrent(owner,digest(bytes),f.imports)).rejects.toThrow('check=currentness');
 }finally{await closeColdLocalDevRuntimeFootprint(owner);}});
});
it.each(['new-load','load-bytes','load-format','resolution','unobserved'] as const)('actual warm load comparison refuses %s',async check=>{
 const f=await fixture(),warmBundle=join(f.root,'warm-bundle.mjs');await writeFile(warmBundle,check==='load-bytes'?'export const stable=false;':bytes);
 await f.warm(async view=>{const owner=await openColdLocalDevRuntimeFootprint(f.data,digest(bytes));
 try{await warmLoad(view,warmBundle,warmBundle);
  if(check==='new-load'){const added=join(f.root,'added.mjs');await writeFile(added,'export const value=9;');await warmLoad(view,added,warmBundle);}
  if(check==='load-format')await warmLoad(view,f.entry,warmBundle,'commonjs');
  if(check==='resolution'){
   // Same known bytes, different non-fixed parent/condition: no file-set or
   // hash rule alone can reject this. It exercises the exact resolve comparison.
   const url=pathToFileURL(f.entry).href;view.hooks.resolve(url,{conditions:['node','require'],importAttributes:{},parentURL:pathToFileURL(f.app).href},()=>({url,format:'module'}));
   view.hooks.load(url,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({source:requireSource(f.entry),format:'module'}));
  }
  if(check==='unobserved')view.hooks.resolve(pathToFileURL(f.child).href,{conditions:['node','import'],importAttributes:{},parentURL:pathToFileURL(warmBundle).href},()=>({url:pathToFileURL(f.child).href,format:'module'}));
  await expect(verifyWarmLocalDevRuntimeLoads(warmBundle,digest(bytes))).rejects.toThrow(`check=${check}`);
  expect(localDevRuntimeWarmFailurePhase()).toBe(`warm-verify-${check}`);
  const phase=localDevRuntimeWarmFailurePhase();if(!phase)throw Error('NEUTRAL_CLOSED_PHASE');
  const boot={nonce:'b'.repeat(64),binding:digest('neutral')},packet=localDevQueryProcessRefusal(boot,phase);
  expect(readLocalDevQueryProcessRefusal(JSON.parse(JSON.stringify(packet)),boot)).toEqual(packet);
  expect(JSON.stringify(packet)).not.toContain(f.root);
  recordLocalDevRuntimeWarmFailure('currentness');expect(localDevRuntimeWarmFailurePhase()).toBe(`warm-verify-${check}`);
 }finally{await closeColdLocalDevRuntimeFootprint(owner);}});
});

it('does not turn the ambient cwd into a read root',async()=>{
 const f=await fixture(),outside=await realpath(await mkdtemp(join(tmpdir(), 'neutral-cold-runtime-footprint-cwd-')));roots.push(outside);
 vi.spyOn(process,'cwd').mockReturnValue(outside);expect(await localDevRuntimeFootprintRoots(f.root)).not.toContain(outside);
});
it('seals owned CommonJS edges and optional-dependency misses for the warm resolver, and withholds unowned ones',async()=>{
 const cold=async(edit:(view:ReturnType<typeof createCompilerModuleLoadWitness>,f:Awaited<ReturnType<typeof fixture>>)=>void)=>{
  const f=await fixture(),view=createCompilerModuleLoadWitness();
  for(const file of [f.bundle,f.entry,f.child]){
   const url=pathToFileURL(file).href;view.hooks.resolve(url,{conditions:['node','require'],importAttributes:{},parentURL:pathToFileURL(f.bundle).href},()=>({url,format:'commonjs'}));
   view.hooks.load(url,{conditions:['node','require'],importAttributes:{},format:'commonjs'},()=>({format:'commonjs',source:requireSource(file)}));
  }
  edit(view,f);
  return withLocalDevRuntimeFootprintScope(view,f.allowed,()=>{},async()=>{setLocalDevRuntimeFootprintBudget(async()=>{});await recordColdLocalDevRuntimeFootprint(f.bundle,digest(bytes),f.imports);
   return finalizeColdLocalDevRuntimeFootprint();
  },'cold');
 };
 const missing=Object.assign(new Error('NEUTRAL_MISSING'),{code:'MODULE_NOT_FOUND'});
 // Owned edges, plus an optional dependency probed from an owned parent.
 const owned=await cold((view,f)=>{expect(()=>view.hooks.resolve('neutral-optional',{conditions:['node','require'],importAttributes:{},parentURL:pathToFileURL(f.entry).href},()=>{throw missing;})).toThrow(missing);});
 expect(owned).toMatchObject({state:'complete'});
 if(owned.state!=='complete')throw Error('NEUTRAL_COMPLETE');
 expect(owned.resolutions.some(row=>JSON.parse(row.outcome)[1]==='unresolved')).toBe(true);
 expect(owned.resolutions.some(row=>{const query=JSON.parse(row.query);return query[0]==='node-resolve'&&JSON.parse(query[2])[0].includes('require')&&JSON.parse(row.outcome)[0]!==null;})).toBe(true);
 // A probe from a parent outside the owned roots cannot be re-proved there.
 expect(await cold(view=>{expect(()=>view.hooks.resolve('neutral-optional',{conditions:['node','require'],importAttributes:{},parentURL:'file:///private/neutral-outside/probe.cjs'},()=>{throw missing;})).toThrow(missing);}))
  .toMatchObject({state:'unavailable',check:'unsupported',diagnostics:{subphase:'require-resolution'}});
 // A required target outside the owned roots keeps the cold-only path (here
 // it is refused even earlier, as a resolved target that was never observed).
 expect(await cold((view,f)=>{view.hooks.resolve('neutral-outside',{conditions:['node','require'],importAttributes:{},parentURL:pathToFileURL(f.entry).href},()=>({url:'file:///private/neutral-outside/index.js',format:'commonjs'}));}))
  .toMatchObject({state:'unavailable'});
});

it('carries closed cold-unavailability subphases and bounded diagnostic DTOs',async()=>{
 const outside=await finalizeColdLocalDevRuntimeFootprint();expect(outside).toMatchObject({state:'unavailable',diagnostics:{subphase:'scope',files:0}});
 const f=await fixture();
 await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitness(),f.allowed,()=>{},async()=>{
  expect(await finalizeColdLocalDevRuntimeFootprint()).toMatchObject({diagnostics:{subphase:'discovery'}});
  await recordColdLocalDevRuntimeFootprint(f.bundle,digest(bytes),[]);
  const refused=await finalizeColdLocalDevRuntimeFootprint();expect(refused).toMatchObject({state:'unavailable',check:'currentness',diagnostics:{subphase:'budget-arm'}});
  expect(snapshotLocalDevRuntimeFootprint(refused)).toEqual(refused);
  if(refused.state!=='unavailable'||!refused.diagnostics)throw Error('NEUTRAL_DIAGNOSTICS');
  for(const diagnostics of [{...refused.diagnostics,files:65536},{...refused.diagnostics,metadataBytes:4*1024*1024+1},{...refused.diagnostics,witnessCount:16385},{...refused.diagnostics,observedReadBytes:256*1024*1024+1},{...refused.diagnostics,subphase:'PRIVATE_PATH'},{...refused.diagnostics,misses:[{code:'PRIVATE_ERROR',count:1}]},{...refused.diagnostics,targets:[{kind:'javascript',loaded:1.5,unobserved:0}]}]){
   expect(()=>snapshotLocalDevRuntimeFootprint({...refused,diagnostics})).toThrow('FOOTPRINT_INVALID');
  }
 },'cold');
});
it.each(['bundle-member','bundle-digest','direct-members','initial-currentness'] as const)('names the exact cold refusal at %s without paths',async subphase=>{
 const f=await fixture(),view=createCompilerModuleLoadWitness();
 const source=await readFile(f.bundle,'utf8');
 if(subphase!=='bundle-member')view.hooks.load(pathToFileURL(f.bundle).href,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({source,format:'module'}));
 else view.hooks.load(pathToFileURL(f.child).href,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({source:requireSource(f.child,'utf8'),format:'module'}));
 if(subphase==='initial-currentness')await writeFile(f.bundle,`${source}// changed`);
 await withLocalDevRuntimeFootprintScope(view,f.allowed,()=>{},async()=>{
  setLocalDevRuntimeFootprintBudget(async()=>{});await recordColdLocalDevRuntimeFootprint(f.bundle,digest(subphase==='bundle-digest'?'wrong':bytes),subphase==='direct-members'?f.imports:[]);
  const result=await finalizeColdLocalDevRuntimeFootprint();expect(result).toMatchObject({state:'unavailable',check:'unobserved',diagnostics:{subphase,witnessCount:2,...(subphase==='direct-members'?{missingDirect:1}:{})}});
  expect(snapshotLocalDevRuntimeFootprint(result)).toEqual(result);expect(JSON.stringify(result)).not.toContain(f.root);
 },'cold');
});

it('names a failed budget join separately from a completed observer refusal',async()=>{
 const f=await fixture();await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitness(),f.allowed,()=>{},async()=>{
  setLocalDevRuntimeFootprintBudget(async message=>{if(message.kind==='proof-finished')throw Error('PRIVATE_BUDGET_ERROR');});
  await recordColdLocalDevRuntimeFootprint(f.bundle,digest(bytes),[]);
  const result=await finalizeColdLocalDevRuntimeFootprint();expect(result).toMatchObject({state:'unavailable',check:'currentness',diagnostics:{subphase:'budget-join'}});
  expect(JSON.stringify(result)).not.toContain('PRIVATE_BUDGET_ERROR');
 },'cold');
});

it('keeps the first closed warm refusal scope-local without reading unknown payloads',async()=>{
 const f=await fixture();let reads=0;const privatePayload={get check(){reads++;throw Error('PRIVATE');}};
 expect(localDevRuntimeWarmFailurePhase()).toBeUndefined();
 await f.warm(async()=>{
  recordLocalDevRuntimeWarmFailure(privatePayload);recordLocalDevRuntimeWarmFailure('PRIVATE');
  expect(reads).toBe(0);expect(localDevRuntimeWarmFailurePhase()).toBeUndefined();
  recordLocalDevRuntimeWarmFailure('resolution');recordLocalDevRuntimeWarmFailure('unobserved');
  expect(localDevRuntimeWarmFailurePhase()).toBe('warm-verify-resolution');
 });
 expect(localDevRuntimeWarmFailurePhase()).toBeUndefined();
 await f.warm(async()=>{expect(localDevRuntimeWarmFailurePhase()).toBeUndefined();});
});

// Both builds below are inert. Real cold transitive byte owners and descriptor
// reproof still execute; no helper, SDK, hook registration or process launches.
async function proofPairFixture(){
 const f=await fixture();return {...f,run:<T>(use:(closure:ReturnType<typeof createLocalDevDiscoveryClosure>)=>Promise<T>)=>f.warm(async()=>{
  const footprint=await openColdLocalDevRuntimeFootprint(f.data,digest(bytes));state.external=f.imports[0]?.path;
  const closure=createLocalDevDiscoveryClosure({entrypoint:f.app,modulePath:f.app,baselineSource:f.source,sourceBundleDigest:digest(bytes),privateRoot:f.root,runtimeFootprint:footprint});
  try{await closure.initialize();await writeFile(f.app,f.next);return await use(closure);}
  finally{await closure.close();await closeColdLocalDevRuntimeFootprint(footprint);}
 })};
}
it.each([1,2])('joins BOTH fresh discovery builds when proof %s fails and the other remains pending',async failing=>{
 const f=await proofPairFixture();await f.run(async closure=>{
  const baseline=state.builds,started:number[]=[],release:[()=>void,()=>void]=[()=>{},()=>{}];
  let enteredFirst=()=>{};const firstStarted=new Promise<void>(yes=>{enteredFirst=yes;});
  const held=[new Promise<void>(yes=>{release[0]=yes;}),new Promise<void>(yes=>{release[1]=yes;})];
  state.proofHook=async index=>{const selected=index-baseline;started.push(selected);if(selected===1)enteredFirst();await held[selected-1];if(selected===failing)throw Error('PRIVATE_FRESH_BUILD_ERROR');};
  let returned=false;const checking=closure.assertCurrent(f.candidate);void checking.then(()=>{returned=true;},()=>{returned=true;});
  try{
   // Join real descriptor checks up to the FIRST accepted builder, then
   // require the second while the first remains held: serial removal fails.
   await Promise.race([firstStarted,checking.then(()=>{throw Error('NEUTRAL_FIRST_BUILD_MISSING');})]);
   await new Promise<void>(yes=>setTimeout(yes,0));expect(started).toEqual([1,2]);
   let closed=false;const closing=closure.close().then(()=>{closed=true;});
   release[failing-1]?.();await new Promise<void>(yes=>setTimeout(yes,0));
   expect(returned).toBe(false);expect(closed).toBe(false);
   release[2-failing]?.();await expect(checking).rejects.toThrow('check=build');await closing;
   expect(closure.observation()).toMatchObject({state:'closed',checkpointRequired:true});
  }finally{release[0]();release[1]();await checking.catch(()=>{});}
 });
});
it('still rejects changed cold transitive bytes AFTER all joined fresh and retained builds',async()=>{
 const f=await proofPairFixture();await f.run(async closure=>{
  const baseline=state.builds;state.proofHook=async index=>{if(index===baseline+2)await writeFile(f.child,'export const value=999;');};
  await expect(closure.assertCurrent(f.candidate)).rejects.toThrow('CHECKPOINT_REQUIRED');
  expect(state.builds).toBe(baseline+2);expect(closure.observation()).toMatchObject({checkpointRequired:true});
 });
});
it.each([1,2])('keeps differing fresh input membership refused for proof %s after both join',async selected=>{
 const f=await proofPairFixture();await f.run(async closure=>{
  const baseline=state.builds;state.extraProofMember=baseline+selected;
  await expect(closure.assertCurrent(f.candidate)).rejects.toThrow('check=member');
  expect(state.builds).toBe(baseline+2);expect(closure.observation()).toMatchObject({checkpointRequired:true});
 });
});
// Cold error preservation is passive. No unit/loader/Worker/helper is opened.
it.each([...localDevCompilerUnitOpenChecks,undefined])('keeps cold unit-open %s as an unavailable round-trippable result',async check=>{
 const view=createCompilerModuleLoadWitness();let touched=false;
 const result=await withLocalDevRuntimeFootprintScope(view,[],()=>{throw Error('NO_SIGNAL');},async()=>{
  const value=await finalizeColdLocalDevRuntimeFootprint();touched=true;return value;
 },'cold',undefined,true,check);
 expect(touched).toBe(true);expect(result).toMatchObject({state:'unavailable',check:'unsupported',diagnostics:{subphase:'compiler-unit',checks:[{code:check?`compiler-unit-${check}`:'compiler-unit-unavailable',count:1}]}});
 expect(snapshotLocalDevRuntimeFootprint(JSON.parse(JSON.stringify(result)))).toEqual(result);
 expect(readLocalDevRuntimeFootprintObservation(result)).toEqual(result);
 expect(localDevRuntimeFootprintScope()).toBeUndefined();
});
it('preserves the actual unit reference decoder refusal without granting a unit or observing private error data',async()=>{
 let cause:unknown;try{snapshotCompilerExecutionUnitReference(undefined);}catch(error){cause=error;}
 const check=readLocalDevCompilerUnitOpenCheck(cause);expect(check).toBe('manifest');
 const result=await withLocalDevRuntimeFootprintScope(createCompilerModuleLoadWitness(),[],()=>{},()=>finalizeColdLocalDevRuntimeFootprint(),'cold',undefined,true,check);
 expect(result).toMatchObject({state:'unavailable',diagnostics:{checks:[{code:'compiler-unit-manifest',count:1}]}});
 expect(await finalizeColdLocalDevRuntimeFootprint()).toMatchObject({state:'unavailable',check:'unobserved',diagnostics:{subphase:'scope'}});
});


it('reports the exact cold hook rejection at discovery before artifact finalization without signalling or warm eligibility',async()=>{
 const refusal=snapshotCompilerModuleRootRefusal({predicate:'lexical',target:'javascript',format:'module',targetStore:'other',suffix:'none',unitRelation:'other',parent:'selected-root',specifier:'bare',roots:[{role:'source',up:1}]}),view=createCompilerModuleLoadWitness(),observe=vi.fn();
 const source=view.snapshot(),inertView={snapshot:()=>({...source,diagnostics:{checks:[],misses:[],targets:[],rootRefusal:refusal}}),observation:view.observation};
 await withLocalDevRuntimeFootprintScope(inertView,[],()=>{throw Error('NO_SIGNAL');},async()=>{
  setLocalDevRuntimeRootRefusalObservation(observe);
  await recordColdLocalDevRuntimeFootprint('/neutral/bundle.mjs',digest(bytes),[]);
  expect(observe).toHaveBeenCalledExactlyOnceWith(refusal);
  expect(localDevRuntimeFootprintScope()?.footprint).toBeUndefined();
  reportLocalDevRuntimeRootRefusal();expect(observe).toHaveBeenCalledTimes(1);
 },'cold');
 await withLocalDevRuntimeFootprintScope(inertView,[],()=>{throw Error('NO_SIGNAL');},async()=>{
  setLocalDevRuntimeRootRefusalObservation(observe);reportLocalDevRuntimeRootRefusal();
 },'warm');expect(observe).toHaveBeenCalledTimes(1);
});


it.each([{required:false,sinkThrows:false},{required:true,sinkThrows:false},{required:false,sinkThrows:true},{required:true,sinkThrows:true}])('ends discovery only for required-root policy, independently of diagnostic sink failure ($required/$sinkThrows)',async({required,sinkThrows})=>{
 const refusal=snapshotCompilerModuleRootRefusal({predicate:'lexical',target:'javascript',format:'module',targetStore:'other',suffix:'none',unitRelation:'other',parent:'selected-root',specifier:'bare',roots:[{role:'source',up:1}]}),view=createCompilerModuleLoadWitness(),observe=vi.fn();
 const value=view.snapshot(),inertView={snapshot:()=>({...value,diagnostics:{checks:[],misses:[],targets:[],rootRefusal:refusal}}),observation:view.observation};let afterDiscovery=false;
 observe.mockImplementation(()=>{if(sinkThrows)throw Error('PRIVATE_SINK_FAILURE');});
 const work=withLocalDevRuntimeFootprintScope(inertView,[],()=>{throw Error('NO_SIGNAL');},async()=>{
  setLocalDevRuntimeRootRefusalObservation(observe);await recordColdLocalDevRuntimeFootprint('/neutral/bundle.mjs',digest(bytes),[]);afterDiscovery=true;
 },'cold',undefined,false,undefined,required);
 if(required)await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_REQUIRED_WARM_ROOT_UNAVAILABLE');else await work;
 expect(afterDiscovery).toBe(!required);expect(observe).toHaveBeenCalledExactlyOnceWith(refusal);
});

it('reuses the last resolver proof for a body-only edit with unchanged module loads, and falls back when they change', async () => {
 const f = await fixture(true);
 await f.warm(async () => {
  const footprint = await openColdLocalDevRuntimeFootprint(f.data, digest(bytes)); state.external = f.imports[0]?.path;
  const closure = createLocalDevDiscoveryClosure({ entrypoint: f.app, modulePath: f.app, baselineSource: f.source, sourceBundleDigest: digest(bytes), privateRoot: f.root, runtimeFootprint: footprint });
  try {
   await closure.initialize(); const afterCold = state.builds;
   await writeFile(f.app, f.next);
   await closure.assertCurrent(f.candidate);
   expect(state.builds).toBe(afterCold);
   expect(closure.observation()).toMatchObject({ reusedResolutions: 1, checkpointRequired: false });
   // Module text that is not the candidate's (here with a new module load) is
   // a doubt: nothing is reused and the check refuses.
   await writeFile(f.app, f.next + '\nexport const later=()=>import("./child.mjs");');
   await expect(closure.assertCurrent(f.candidate)).rejects.toThrow();
   expect(closure.observation()).toMatchObject({ reusedResolutions: 1 });
  } finally { await closure.close(); await closeColdLocalDevRuntimeFootprint(footprint); }
 });
});

it('signs only literal dynamic module loads and treats anything else as a doubt', () => {
 expect(localDevModuleLoads('export const run=()=>1;')).toBe('[]');
 expect(localDevModuleLoads('const a=()=>import("./a.mjs");')).toBe(localDevModuleLoads('const b = () => import( "./a.mjs" );'));
 expect(localDevModuleLoads('const a=()=>import("./a.mjs");')).not.toBe(localDevModuleLoads('const a=()=>import("./b.mjs");'));
 expect(localDevModuleLoads('const r=require("node:fs");')).toBe('["require:node:fs"]');
 for (const doubt of ['const a=(p)=>import(p);', 'const r=require;', 'const u=import.meta.url;', 'const c=createRequire(x);']) expect(localDevModuleLoads(doubt)).toBeUndefined();
 // Words in comments and strings are not loads.
 expect(localDevModuleLoads('// placement groups require Kubernetes\nconst m="reads require a principal";')).toBe('[]');
});

it('accepts resolution lists up to the 16384 witness ceiling and still refuses overflow fail-closed', async () => {
 const f = await fixture();
 const makeRows = (count: number) => Array.from({ length: count }, (_, index) => ({ query: `q:${index}`, outcome: `o:${index}` }));
 const large = snapshotLocalDevRuntimeFootprint({ ...f.data, resolutions: makeRows(9000) });
 expect(large.state).toBe('complete');
 if (large.state !== 'complete') throw Error('NEUTRAL_COMPLETE_REQUIRED');
 expect(large.resolutions).toHaveLength(9000);
 expect(() => snapshotLocalDevRuntimeFootprint({ ...f.data, resolutions: makeRows(16385) })).toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_INVALID');
});
