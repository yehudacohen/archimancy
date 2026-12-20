// Actual maintained layout reader over finite neutral owned metadata only.
// Package bodies are deliberately poisonous and are never evaluated.
import * as fs from 'node:fs/promises';
import type {Stats} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import {afterEach,expect,it} from 'vitest';
const roots:string[]=[];
const requireBuiltin=createRequire(import.meta.url);
const source=()=>fs.readFile(new URL('../src/bundling/compiler-installation-layout.ts',import.meta.url),'utf8');
const parallelQueue=`await observeMetadataInOrder(resolvedDependencies,row=>canonical(row.path),(row,actual)=>{
    if(packageRows.length>=16384)throw fail('capacity');packageRows.push({path:actual,requested:row.requested,spec:row.spec});
   });`;
function serial(text:string){
 expect(text.split(parallelQueue)).toHaveLength(2);
 return text.replace(parallelQueue,`for(const row of resolvedDependencies){const actual=await canonical(row.path);
    if(packageRows.length>=16384)throw fail('capacity');packageRows.push({path:actual,requested:row.requested,spec:row.spec});
   }`);
}
function evaluate(text:string,lstat:(path:string)=>Promise<Stats>=path=>fs.lstat(path),screen?: (canonical:(path:string)=>Promise<string>,path:string)=>Promise<string>){
 const output=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports:Record<string,unknown>={};vm.runInNewContext(output,{exports,require:(name:string)=>{if(name==='node:fs/promises')return {...fs,lstat};if(!name.startsWith('node:'))throw Error('NON_BUILTIN_IMPORT_REFUSED');return requireBuiltin(name);},process,performance,Buffer,screen},{timeout:1000});
 const observe=exports.observeCompilerInstallationLayout;if(typeof observe!=='function')throw Error('SOURCE_FUNCTION_REQUIRED');return observe;
}
async function fixture(){
 const root=await fs.mkdtemp(join(tmpdir(), 'neutral-layout-dependencies-'));roots.push(root);await fs.chmod(root,0o700);
 const compiler=join(root,'packages/compiler'),store=join(root,'store'),dependencies:Record<string,string>={};
 await fs.mkdir(join(compiler,'dist'),{recursive:true,mode:0o700});await fs.mkdir(join(root,'node_modules'),{mode:0o700});await fs.mkdir(store,{mode:0o700});
 // More than two full batches and a partial tail. Creation order is reversed.
 for(let n=34;n>=0;n--){const name=`neutral-${String(n).padStart(2,'0')}`,dep=join(store,name);dependencies[name]='1';await fs.mkdir(dep,{mode:0o700});await fs.writeFile(join(dep,'package.json'),JSON.stringify({name,version:'1',main:'index.js'}),{mode:0o600});await fs.writeFile(join(dep,'index.js'),'throw Error("MUST_NOT_EVALUATE");',{mode:0o600});await fs.symlink(dep,join(root,'node_modules',name));}
 await fs.writeFile(join(compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies,optionalDependencies:{'neutral-absent':'1'}}),{mode:0o600});
 return {root,compiler,store,input:{installationRoot:root,compilerPackageRoot:compiler,applicationEntrypoint:join(root,'app/entry.ts')}};
}
afterEach(async()=>{for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true});});
it('preserves the complete transcript across wide dependency batches and observes later member and namespace changes',async()=>{
 const f=await fixture(),text=await source(),parallel=evaluate(text),ordered=evaluate(serial(text));
 const before=await parallel(f.input);expect(before).toEqual(await ordered(f.input));expect(before.packages).toHaveLength(36);expect(before.executionClosureQualified).toBe(false);
 await fs.writeFile(join(f.store,'neutral-17/index.js'),'throw Error("CHANGED_MUST_NOT_EVALUATE");',{mode:0o600});
 const changed=await parallel(f.input);expect(changed).toEqual(await ordered(f.input));expect(changed.digest).not.toBe(before.digest);
 await fs.symlink('/neutral/must-not-follow',join(f.root,'node_modules/unselected'));
 const namespace=await parallel(f.input);expect(namespace).toEqual(await ordered(f.input));expect(namespace.digest).not.toBe(changed.digest);
});
it('starts sixteen real canonical screens together and a serial revert loses that overlap',async()=>{
 const f=await fixture(),text=await source();let active=0,peak=0,started=0;
 const screen=async(canonical:(path:string)=>Promise<string>,path:string)=>{
  started++;peak=Math.max(peak,++active);
  try{await Promise.resolve();return await canonical(path);}finally{active--;}
 };
 const instrument=(program:string)=>{
  expect(program.split('canonical(row.path)')).toHaveLength(2);
  return program.replace('canonical(row.path)','screen(canonical,row.path)');
 };
 const parallel=await evaluate(instrument(text),path=>fs.lstat(path),screen)(f.input);
 expect(peak).toBe(16);expect(active).toBe(0);expect(started).toBe(35);
 active=0;peak=0;started=0;
 expect(await evaluate(instrument(serial(text)),path=>fs.lstat(path),screen)(f.input)).toEqual(parallel);
 expect(peak).toBe(1);expect(active).toBe(0);expect(started).toBe(35);
});
it('joins all started dependency screens on refusal and never starts the next batch',async()=>{
 const f=await fixture(),seen:string[]=[];let active=0;
 const observed=async(path:string)=>{
  if(!/^neutral-\d\d$/u.test(path.slice(path.lastIndexOf('/')+1))||!path.startsWith(f.store+'/'))return fs.lstat(path);
  seen.push(path);active++;
  try{if(path===join(f.store,'neutral-07'))throw Error('NEUTRAL_REFUSAL');await new Promise<void>(resolve=>setTimeout(resolve,5));return await fs.lstat(path);}finally{active--;}
 };
 await expect(evaluate(await source(),observed)(f.input)).rejects.toThrow('check=changed');
 expect(active).toBe(0);expect(seen).toContain(join(f.store,'neutral-07'));expect(seen).not.toContain(join(f.store,'neutral-16'));expect(new Set(seen).size).toBe(16);
});
it('still refuses a foreign dependency link and changed ownership without granting a package load',async()=>{
 const f=await fixture(),text=await source(),parallel=evaluate(text),ordered=evaluate(serial(text));
 await fs.rm(join(f.root,'node_modules/neutral-17'));await fs.symlink('/neutral/must-not-follow',join(f.root,'node_modules/neutral-17'));
 await expect(parallel(f.input)).rejects.toThrow();await expect(ordered(f.input)).rejects.toThrow();
 await fs.rm(join(f.root,'node_modules/neutral-17'));await fs.symlink(join(f.store,'neutral-17'),join(f.root,'node_modules/neutral-17'));await fs.chmod(join(f.store,'neutral-17'),0o777);
 await expect(parallel(f.input)).rejects.toThrow('check=ownership');await expect(ordered(f.input)).rejects.toThrow('check=ownership');
});
