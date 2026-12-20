// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Actual owned discovery/import/scope, inert canonical-build file producer.
// Output imports below are injected metadata, NOT a real resolver claim. No
// esbuild helper, Worker, native/provider app or loader registration starts.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, stat, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import type { BuildOptions, Metafile } from 'esbuild';
import { afterEach, expect, it, vi } from 'vitest';
import { discoverEntrypointExports, withOwnedCompilerDiscoverySnapshot } from '../src/pipeline/entrypoint-discovery.js';
import { localDevRuntimeFootprintScope,setLocalDevRuntimeFootprintBudget,withLocalDevRuntimeFootprintScope } from '../src/pipeline/local-dev-runtime-footprint-scope.js';
import { createCompilerModuleLoadWitness } from '../src/bundling/compiler-module-load-witness.js';
import { createCompilerModuleLoadWitnessWithSession } from '../src/bundling/compiler-module-load-witness-core.js';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { withDiscoveryTemporaryRoot } from '../src/pipeline/entrypoint-discovery-cleanup.js';

import { closeColdLocalDevRuntimeFootprint,finalizeColdLocalDevRuntimeFootprint,openColdLocalDevRuntimeFootprint,recordColdLocalDevRuntimeFootprint } from '../src/pipeline/local-dev-runtime-footprint.js';
vi.mock('../src/pipeline/local-dev-runtime-resolver.js',()=>({checkLocalDevRuntimeResolutions:async()=>{}}));

const count = Symbol.for('neutral.external-baseline.count'), probe = Symbol.for('neutral.external-baseline.inspect');
const source = `const count=Symbol.for('neutral.external-baseline.count'); globalThis[count]=(globalThis[count]??0)+1; globalThis[Symbol.for('neutral.external-baseline.inspect')]?.(); export const value=1;`;
const digest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
const build = vi.hoisted(() => ({ imports: [] as Metafile['outputs'][string]['imports'], missing: false,
  source: undefined as string | undefined, options: [] as BuildOptions[], during: undefined as undefined | (()=>Promise<void>) }));
vi.mock('../src/bundling/observed-esbuild.js', async original => ({
  ...await original<typeof import('../src/bundling/observed-esbuild.js')>(),
  async build(options: BuildOptions) {
    if (!options.outfile) throw Error('NEUTRAL_OUTFILE'); build.options.push(options); await build.during?.();
    await writeFile(options.outfile,build.source??source);
    return { errors:[],warnings:[],...(options.metafile && !build.missing ? {metafile:{inputs:{},outputs:{[options.outfile]:{bytes:1,inputs:{},exports:['value'],imports:build.imports}}}} : {}) };
  },
}));
const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-external-baseline-')); roots.push(root);
  const file = join(root,'vendor.mjs'); await writeFile(file,'throw Error("VENDOR_MUST_NOT_EVALUATE");');
  build.imports = [{path:pathToFileURL(file).href,external:true,kind:'import-statement'}];
  return {root,file};
}
afterEach(async () => {
  build.imports=[];build.options=[];build.source=undefined;build.missing=false;build.during=undefined;
  Reflect.deleteProperty(globalThis,count);Reflect.deleteProperty(globalThis,probe);
  for (const root of roots.splice(0)) await rm(root,{recursive:true,force:true});
});
it('records the COLD source digest and canonical imports once, after actual evaluation',async()=>{
  const f=await fixture(),view=createCompilerModuleLoadWitness();
  await withLocalDevRuntimeFootprintScope(view,[f.root],()=>{throw Error('NO_SIGNAL');},async()=>{
    let atEvaluation:unknown;Reflect.set(globalThis,probe,()=>{atEvaluation=localDevRuntimeFootprintScope()?.discovery;});
    await withDiscoveryTemporaryRoot(f.root,()=>withOwnedCompilerDiscoverySnapshot('/neutral/app.ts',digest,async()=>{
      const results=await Promise.all(Array.from({length:4},()=>discoverEntrypointExports('/neutral/app.ts')));
      expect(results.every(value=>value.ok)).toBe(true);expect(build.options).toHaveLength(1);expect(atEvaluation).toBeUndefined();
      expect(localDevRuntimeFootprintScope()?.discovery).toMatchObject({sourceBundleDigest:digest,imports:build.imports});
      expect(Object.isFrozen(localDevRuntimeFootprintScope()?.discovery)).toBe(true);expect(Reflect.get(globalThis,count)).toBe(1);
    }));
  },'cold');
});
it('checks the parent digest before capture or authored evaluation', async () => {
  const f = await fixture(); build.source=`${source}\n// different`;
  build.imports=[{path:'file:///neutral/does-not-exist.mjs',external:true,kind:'import-statement'}];
  await withDiscoveryTemporaryRoot(f.root,()=>expect(withOwnedCompilerDiscoverySnapshot('/neutral/app.ts',digest,
    ()=>discoverEntrypointExports('/neutral/app.ts'))).rejects.toMatchObject({code:'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH'}));
  expect(Reflect.get(globalThis,count)).toBeUndefined();
});
it('does not manufacture a runtime baseline outside the fixed observed scope',async()=>{
  const f=await fixture();await withDiscoveryTemporaryRoot(f.root,()=>withOwnedCompilerDiscoverySnapshot('/neutral/app.ts',digest,()=>discoverEntrypointExports('/neutral/app.ts')));
  expect(localDevRuntimeFootprintScope()).toBeUndefined();expect(build.options[0]).not.toHaveProperty('metafile');
});
it('keeps ordinary cold discovery free of the optional capture and metadata request', async () => {
  const f=await fixture();build.imports=[{path:'file:///neutral/does-not-exist.mjs',external:true,kind:'import-statement'}];
  const result=await withDiscoveryTemporaryRoot(f.root,()=>withOwnedCompilerDiscoverySnapshot('/neutral/app.ts',digest,
    ()=>discoverEntrypointExports('/neutral/app.ts')));
  expect(result.ok).toBe(true);expect(Reflect.get(globalThis,count)).toBe(1);expect(build.options[0]).not.toHaveProperty('metafile');
});
it('joins an abandoned accepted discovery and prevents late evaluation after scope close', async () => {
  const f=await fixture();let release=()=>{},entered=()=>{};
  const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
  build.during=async()=>{entered();await held;};let joined=false;
  const operation=withDiscoveryTemporaryRoot(f.root,()=>withOwnedCompilerDiscoverySnapshot('/neutral/app.ts',digest,async()=>{
    void discoverEntrypointExports('/neutral/app.ts').catch(()=>{});return 'caller-finished';
  })).then(value=>{joined=true;return value;});
  try {await started;await Promise.resolve();expect(joined).toBe(false);release();expect(await operation).toBe('caller-finished');
    expect(Reflect.get(globalThis,count)).toBeUndefined();
  } finally {release();await operation;}
});

it.each([false,true])('verifies actual WARM discovery loads before exports (unexpected=%s)',async unexpected=>{
  const f=await fixture();build.imports=[];
  const allowed=[f.root,fileURLToPath(new URL('../src',import.meta.url))].sort();
  const coldBundle=join(f.root,'cold.mjs');await writeFile(coldBundle,source);
  const load=(view:ReturnType<typeof createCompilerModuleLoadWitness>,file:string)=>view.hooks.load(pathToFileURL(file).href,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({format:'module',source:readFileSync(file,'utf8')}));
  const coldView=createCompilerModuleLoadWitness();load(coldView,coldBundle);
  const data=await withLocalDevRuntimeFootprintScope(coldView,allowed,()=>{throw Error('NO_SIGNAL');},async()=>{
    setLocalDevRuntimeFootprintBudget(async()=>{});await recordColdLocalDevRuntimeFootprint(coldBundle,digest,[]);return finalizeColdLocalDevRuntimeFootprint();
  },'cold');expect(data.state).toBe('complete');
  const warmView=createCompilerModuleLoadWitness();
  await withLocalDevRuntimeFootprintScope(warmView,allowed,()=>{throw Error('NO_SIGNAL');},async()=>{
    setLocalDevRuntimeFootprintBudget(async()=>{});const owner=await openColdLocalDevRuntimeFootprint(data,digest);
    try{
      Reflect.set(globalThis,probe,()=>{const outfile=build.options[0]?.outfile;if(!outfile)throw Error('NEUTRAL_OUTFILE');load(warmView,outfile);if(unexpected)load(warmView,f.file);});
      const result=await withDiscoveryTemporaryRoot(f.root,()=>withOwnedCompilerDiscoverySnapshot('/neutral/app.ts',digest,()=>discoverEntrypointExports('/neutral/app.ts')));
      expect(localDevRuntimeFootprintScope()?.warmBundle).toBe(build.options[0]?.outfile);
      expect(result.ok).toBe(!unexpected);
      if(!result.ok)expect(result.error.message).toContain('check=new-load');
      expect(Reflect.get(globalThis,count)).toBe(1);
    }finally{await closeColdLocalDevRuntimeFootprint(owner);}
  },'warm');
});

// The real native child inherits a cwd outside a nested authored source root.
// Exercise actual discovery/import and the production root-aware witness core;
// the bundler, resolver and Node hook delegation remain inert seams.
it('places default footprint discovery beneath the existing selected source root even with an outside cwd',async()=>{
 const f=await fixture(),outside=await mkdtemp(join(tmpdir(), 'neutral-discovery-outside-cwd-'));roots.push(outside);
 const app=join(f.root,'app.ts');await writeFile(app,'NEUTRAL_SOURCE_NOT_EVALUATED');build.imports=[];
 const allowed=[f.root,await realpath(fileURLToPath(new URL('../src',import.meta.url)))].sort();
 const view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),allowed);
 const cwd=vi.spyOn(process,'cwd').mockReturnValue(outside);
 try{
  await withLocalDevRuntimeFootprintScope(view,allowed,()=>{throw Error('NO_SIGNAL');},async()=>{
   setLocalDevRuntimeFootprintBudget(async()=>{});
   Reflect.set(globalThis,probe,()=>{const file=build.options[0]?.outfile;if(!file)throw Error('NEUTRAL_OUTFILE');view.hooks.load(pathToFileURL(file).href,{conditions:['node','import'],importAttributes:{},format:'module'},()=>({format:'module',source:readFileSync(file,'utf8')}));});
   await withOwnedCompilerDiscoverySnapshot(app,digest,async()=>{
    const result=await discoverEntrypointExports(app);expect(result.ok).toBe(true);
    const captured=await finalizeColdLocalDevRuntimeFootprint();expect(captured.state).toBe('complete');
    const file=build.options[0]?.outfile;if(!file)throw Error('NEUTRAL_OUTFILE');
    expect(relative(f.root,file)).toMatch(/^\.archimancy-tmp-discovery-[A-Za-z0-9]{6}\/entrypoint\.mjs$/u);
    expect((await stat(dirname(file))).mode&0o777).toBe(0o700);
    expect(localDevRuntimeFootprintScope()?.roots).toEqual(allowed);
    expect(view.snapshot().fileWitnesses.ineligible).toEqual([]);
    expect(Reflect.get(globalThis,count)).toBe(1);
   });
  },'cold');
 }finally{cwd.mockRestore();}
});
it('refuses a default footprint placement outside the already selected source roots before build or evaluation',async()=>{
 const f=await fixture(),outside=await mkdtemp(join(tmpdir(), 'neutral-discovery-unselected-root-'));roots.push(outside);
 const app=join(f.root,'app.ts');await writeFile(app,'NEUTRAL_SOURCE_NOT_EVALUATED');build.imports=[];
 const allowed=[outside],view=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),allowed);
 const cwd=vi.spyOn(process,'cwd').mockReturnValue(outside);
 try{
  await withLocalDevRuntimeFootprintScope(view,allowed,()=>{throw Error('NO_SIGNAL');},async()=>{
   const result=await withOwnedCompilerDiscoverySnapshot(app,digest,()=>discoverEntrypointExports(app));
   expect(result.ok).toBe(false);if(!result.ok)expect(result.error.message).toContain('check=root');
   expect(build.options).toEqual([]);expect(Reflect.get(globalThis,count)).toBeUndefined();
   expect(localDevRuntimeFootprintScope()?.roots).toEqual(allowed);
  },'cold');
 }finally{cwd.mockRestore();}
});
