// Pure actual-source scheduling control: lstat is an inert deferred promise.
// No filesystem, package/runtime evaluation, process, helper or Worker.
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {expect,it} from 'vitest';
async function source(){
 const text=await readFile(new URL('../src/bundling/compiler-installation-layout.ts',import.meta.url),'utf8'),file=ts.createSourceFile('layout.ts',text,ts.ScriptTarget.Latest,true);
 const names=['pendingAncestorStats','statAncestorFresh'],statements:ts.VariableStatement[]=[];
 const visit=(node:ts.Node)=>{if(ts.isVariableStatement(node)&&node.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&names.includes(d.name.text)))statements.push(node);ts.forEachChild(node,visit);};visit(file);
 expect(statements).toHaveLength(2);return statements.map(s=>s.getText(file)).join('\n');
}
function fixture(text:string){
 const waiting:{resolve:(v:object)=>void;reject:(v:Error)=>void}[]=[],started:string[]=[],issued:Promise<unknown>[]=[];
 const box:{read?:(path:string)=>Promise<unknown>}={};
 const erased=ts.transpileModule(text+'\nbox.read=statAncestorFresh;',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 // The walk stats through observedLstat, which records the entry for the Local warm identity.
 const lstat=(path:string)=>{started.push(path);return new Promise<object>((resolve,reject)=>waiting.push({resolve,reject}));};
 vm.runInNewContext(erased,{box,lstat,observedLstat:lstat},{timeout:1000});
 const read=box.read;if(typeof read!=='function')throw Error('SOURCE_FUNCTION_REQUIRED');
 return {started,waiting,read(path:string){const p=read(path);issued.push(p);void p.catch(()=>{});return p;},async close(){for(const row of waiting)row.resolve({closed:true});await Promise.allSettled(issued);}};
}
async function sharing(text:string){const f=fixture(text);try{
 const first=f.read('/neutral/same'),second=f.read('/neutral/same');expect(first).toBe(second);expect(f.started).toEqual(['/neutral/same']);
 const one={revision:1};f.waiting[0]?.resolve(one);expect(await first).toBe(one);expect(await second).toBe(one);
 const next=f.read('/neutral/same');expect(next).not.toBe(first);expect(f.started).toEqual(['/neutral/same','/neutral/same']);
 const two={revision:2};f.waiting[1]?.resolve(two);expect(await next).toBe(two);
 }finally{await f.close();}}
it('shares only a pending same-path read and makes the next settled read fresh',async()=>sharing(await source()));
it('keeps different paths separate and makes rejection cleanup fresh',async()=>{
 const f=fixture(await source());try{
 const a=f.read('/neutral/a'),b=f.read('/neutral/b'),same=f.read('/neutral/a');expect(a).toBe(same);expect(a).not.toBe(b);expect(f.started).toEqual(['/neutral/a','/neutral/b']);
 const error=new Error('NEUTRAL_STAT_FAILURE');f.waiting[0]?.reject(error);f.waiting[1]?.resolve({b:true});
 expect((await Promise.allSettled([a,b,same])).map(x=>x.status)).toEqual(['rejected','fulfilled','rejected']);
 const retry=f.read('/neutral/a');expect(f.started).toEqual(['/neutral/a','/neutral/b','/neutral/a']);f.waiting[2]?.resolve({fresh:true});await expect(retry).resolves.toEqual({fresh:true});
 }finally{await f.close();}
});
it('removing settled deletion fails the fresh-read control',async()=>{
 const text=await source(),removed=text.replace('pendingAncestorStats.delete(path)','void path');expect(removed).not.toBe(text);
 await expect(sharing(removed)).rejects.toThrow();
});
it('removing pending sharing fails the same-promise control',async()=>{
 const text=await source(),removed=text.replace('if(active)return active;','void active;');expect(removed).not.toBe(text);
 await expect(sharing(removed)).rejects.toThrow();
});
