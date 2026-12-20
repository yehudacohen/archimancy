// Real private owned-location DATA fixtures only. No hooks, Worker, compiler
// service, SDK/application/provider module or process is started. The two small
// maintained location readers are type-erased into a neutral layout unchanged.
// Discovery-token currentness is explicitly UNSELECTED in this root-geometry
// family: its dependency is an inert throwing seam, not a token/proof mock.
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {join,relative,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import {afterEach,expect,it} from 'vitest';
const owned:string[]=[];
afterEach(async()=>{for(const root of owned.splice(0)){if(!root.startsWith(join(realpathSync(tmpdir()), 'neutral-footprint-location-')))throw Error('FIXTURE_ROOT_REQUIRED');await rm(root,{recursive:true,force:true});}});
async function fixture(installed:boolean){
 const root=await mkdtemp(join(tmpdir(), 'neutral-footprint-location-'));owned.push(root);
 const installation=installed?join(root,'consumer'):root;
 const compiler=installed?join(installation,'node_modules/.bun/neutral-compiler@1/node_modules/@archimancy/compiler'):join(root,'packages/compiler');
 const source=join(installation,'authoring');await mkdir(source,{recursive:true,mode:0o700});await mkdir(join(installation,'node_modules'),{recursive:true,mode:0o700});
 await mkdir(join(compiler,'dist/bundling'),{recursive:true,mode:0o700});await mkdir(join(compiler,'dist/pipeline'),{mode:0o700});
 await writeFile(join(compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',type:'module'}),{mode:0o600});
 // The current root helper imports the nominal discovery reader even when no
 // reader is supplied. Keep that dependency explicit; accidental selection
 // refuses rather than granting currentness or adopting a fabricated token.
 await writeFile(join(compiler,'dist/pipeline/local-runtime-discovery-root.js'),
  'export async function currentRuntimeDiscoveryRootReader(){throw new Error("NEUTRAL_DISCOVERY_READER_NOT_SELECTED");}\n',{mode:0o600});
 for(const member of ['bundling/compiler-execution-unit-location','pipeline/local-dev-runtime-footprint-roots']){
  const text=await readFile(new URL(`../src/${member}.ts`,import.meta.url),'utf8');
  await writeFile(join(compiler,'dist',member+'.js'),ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText,{mode:0o600});
 }
 return {root,installation,compiler,source,module:pathToFileURL(join(compiler,'dist/pipeline/local-dev-runtime-footprint-roots.js')).href};
}
async function readRoots(moduleURL:string,source:string):Promise<string[]>{
 // static-import-exception: import only type-erased, maintained pure location
 // readers in the test's own neutral filesystem fixture, never SDK/app code.
 // static-import-exception: loads a module generated during this test.
 const loaded:unknown=await import(/* @vite-ignore */ moduleURL);
 if(!loaded||typeof loaded!=='object')throw Error('FIXTURE_MODULE_REQUIRED');
 const read=Reflect.get(loaded,'localDevRuntimeFootprintRoots');if(typeof read!=='function')throw Error('FIXTURE_MODULE_REQUIRED');
 const value:unknown=await Reflect.apply(read,undefined,[source]);if(!Array.isArray(value))throw Error('FIXTURE_ROOTS_REQUIRED');
 const roots=value.filter((root):root is string=>typeof root==='string');if(roots.length!==value.length)throw Error('FIXTURE_ROOTS_REQUIRED');return roots;
}
const inside=(root:string,path:string)=>{const part=relative(root,path);return part!=='..'&&!part.startsWith('../')&&!isAbsolute(part);};
it('selects the canonical outer dependency store in a real isolated installed own-location fixture',async()=>{
 const f=await fixture(true),roots=await readRoots(f.module,f.source),store=join(f.installation,'node_modules');
 expect(roots).toEqual([f.compiler,store,f.source].sort());
 const vendor=join(store,'.bun/neutral-vendor@1/node_modules/neutral-vendor/index.js');
 expect(roots.some(root=>inside(root,vendor))).toBe(true);
 expect(roots).not.toContain(f.installation);expect(roots.some(root=>inside(root,join(f.installation,'unselected-sibling/secret.js')))).toBe(false);
 expect(roots.some(root=>inside(root,join(f.root,'outside.js')))).toBe(false);
});
it('preserves workspace own-location roots and rejects root or relative source hints',async()=>{
 const f=await fixture(false);expect(await readRoots(f.module,f.source)).toEqual([f.compiler,f.root,f.source,join(f.root,'node_modules')].sort());
 await expect(readRoots(f.module,'/')).rejects.toThrow('check=root');await expect(readRoots(f.module,'relative')).rejects.toThrow('check=root');
});


it('labels only the exact producer-selected root vector without adding or disclosing another read root',async()=>{
 const f=await fixture(true);
 // static-import-exception: same two maintained type-erased fixture readers,
 // no compiler/application/SDK import or installed/private target evaluation.
 // static-import-exception: loads a module generated during this test.
 const module:unknown=await import(/* @vite-ignore */ f.module);
 if(!module||typeof module!=='object')throw Error('FIXTURE_MODULE_REQUIRED');
 const read=Reflect.get(module,'localDevRuntimeFootprintRoots'),families=Reflect.get(module,'localDevRuntimeFootprintRootFamilies');
 if(typeof read!=='function'||typeof families!=='function')throw Error('FIXTURE_MODULE_REQUIRED');
 const roots:unknown=await Reflect.apply(read,undefined,[f.source]);if(!Array.isArray(roots))throw Error('FIXTURE_ROOTS_REQUIRED');
 expect(Reflect.apply(families,undefined,[roots])).toEqual([{role:'compiler',root:f.compiler},{role:'dependencies',root:join(f.installation,'node_modules')},{role:'source',root:f.source}]);
 expect(Reflect.apply(families,undefined,[[...roots]])).toEqual([]);
 expect(roots).not.toContain(f.installation);
});


it('refuses an optional dependency-store alias to the filesystem root without changing the selected root policy',async()=>{
 const f=await fixture(true);await symlink('/',join(f.source,'node_modules'));
 await expect(readRoots(f.module,f.source)).rejects.toThrow('check=root');
});
