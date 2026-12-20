// Actual maintained DATA reader, bounded own fixture metadata and inert batch
// promises only. No package evaluation, compiler helper, child or Worker.
import {readFile,mkdtemp,mkdir,writeFile,symlink,rm,chmod} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import {afterEach,expect,it} from 'vitest';
const roots:string[]=[];
const requireBuiltin=createRequire(import.meta.url);
const source=()=>readFile(new URL('../src/bundling/compiler-installation-layout.ts',import.meta.url),'utf8');
function evaluate(text:string){
 const output=ts.transpileModule(text+'\nexport {observeMetadataInOrder};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports:Record<string,unknown>={};vm.runInNewContext(output,{exports,require:(name:string)=>{if(!name.startsWith('node:'))throw Error('NON_BUILTIN_IMPORT_REFUSED');return requireBuiltin(name);},process,performance,Buffer},{timeout:1000});
 const observe=exports.observeCompilerInstallationLayout,batch=exports.observeMetadataInOrder;
 if(typeof observe!=='function'||typeof batch!=='function')throw Error('SOURCE_FUNCTION_REQUIRED');
 return {observe,batch};
}
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(), 'neutral-layout-batch-'));roots.push(root);await chmod(root,0o700);
 const compiler=join(root,'packages/compiler'),dep=join(root,'store/dep');
 for(const p of [join(compiler,'dist'),join(root,'node_modules/@neutral'),dep])await mkdir(p,{recursive:true,mode:0o700});
 await writeFile(join(compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'@neutral/dep':'1'}}),{mode:0o600});
 await writeFile(join(dep,'package.json'),JSON.stringify({name:'@neutral/dep',version:'1',main:'index.js'}),{mode:0o600});
 for(let n=0;n<13;n++)await writeFile(join(dep,n===0?'index.js':`member-${n}.js`),'throw Error("PACKAGE_MUST_NOT_EVALUATE");',{mode:0o600});
 await symlink(dep,join(root,'node_modules/@neutral/dep'));
 return {root,compiler,dep,input:{installationRoot:root,compilerPackageRoot:compiler,applicationEntrypoint:join(root,'app/entry.ts')}};
}
it('keeps the complete real metadata transcript equal to serial scheduling and still observes later changes',async()=>{
 const text=await source();expect(text.match(/const metadataConcurrency=16;/gu)).toHaveLength(1);
 const parallel=evaluate(text),serial=evaluate(text.replace('const metadataConcurrency=16;','const metadataConcurrency=1;')),f=await fixture();
 const before=await parallel.observe(f.input);expect(before).toEqual(await serial.observe(f.input));
 await writeFile(join(f.dep,'member-5.js'),'changed owned metadata',{mode:0o600});
 const after=await parallel.observe(f.input);expect(after).toEqual(await serial.observe(f.input));expect(after.digest).not.toBe(before.digest);
 await symlink('/neutral/not-followed',join(f.root,'node_modules/unselected'));expect(await parallel.observe(f.input)).toEqual(await serial.observe(f.input));
 await chmod(f.dep,0o777);await expect(parallel.observe(f.input)).rejects.toThrow('check=ownership');await expect(serial.observe(f.input)).rejects.toThrow('check=ownership');
});
it('bounds observation width to sixteen and consumes in input order after out-of-order completions',async()=>{
 const {batch}=evaluate(await source()),pending=new Map<number,(value:number)=>void>(),started:number[]=[],consumed:number[]=[];let active=0,peak=0;
 const members=Array.from({length:18},(_,n)=>n);
 const task=batch(members,async(n:number)=>{started.push(n);peak=Math.max(peak,++active);try{return await new Promise<number>(resolve=>pending.set(n,resolve));}finally{active--;}},async(n:number,value:number)=>{expect(value).toBe(n);consumed.push(n);});
 await Promise.resolve();expect(started).toEqual(members.slice(0,16));expect(consumed).toEqual([]);
 for(const n of members.slice(0,16).reverse())if(n!==7)pending.get(n)?.(n);
 await Promise.resolve();await Promise.resolve();expect(consumed).toEqual([]);
 pending.get(7)?.(7);for(let n=0;n<80&&started.length<18;n++)await Promise.resolve();expect(consumed).toEqual(members.slice(0,16));expect(started).toEqual(members);
 pending.get(17)?.(17);pending.get(16)?.(16);await task;expect(consumed).toEqual(members);expect(peak).toBe(16);expect(active).toBe(0);
});
it('joins the whole started batch on a failure and never starts a later batch',async()=>{
 const {batch}=evaluate(await source()),pending=new Map<number,()=>void>(),started:number[]=[],failure=new Error('NEUTRAL_FAILURE');let completed=false;
 const task=batch(Array.from({length:17},(_,n)=>n),async(n:number)=>{started.push(n);if(n===0)throw failure;await new Promise<void>(resolve=>pending.set(n,resolve));return n;},()=>{throw Error('NO_CONSUME_AFTER_FIRST_FAILURE');}).then(()=>{completed=true;return null;},(cause:unknown)=>{completed=true;return cause;});
 for(let n=0;n<5;n++)await Promise.resolve();expect(completed).toBe(false);expect(started).toEqual(Array.from({length:16},(_,n)=>n));
 for(let n=1;n<16;n++)if(n!==7)pending.get(n)?.();for(let n=0;n<5;n++)await Promise.resolve();expect(completed).toBe(false);
 pending.get(7)?.();expect(await task).toBe(failure);expect(completed).toBe(true);expect(started).toHaveLength(16);
});
