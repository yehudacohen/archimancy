// Actual Node require.resolve metadata only. Fixture code throws if evaluated.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';import {fileURLToPath,pathToFileURL} from 'node:url';
import { tmpdir } from 'node:os';
import {afterEach,expect,it} from 'vitest';
import {compareCapturedMissingResolution,compareCapturedUnitRequire} from '../src/pipeline/local-dev-runtime-resolver-require.js';
const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture(){const root=await mkdtemp(join(tmpdir(), 'neutral-unit-require-'));roots.push(root);await mkdir(join(root,'entry'),{mode:0o700});const parent=pathToFileURL(join(root,'parent.cjs')).href,target=pathToFileURL(join(root,'a.cjs')).href;await writeFile(join(root,'a.cjs'),'throw Error("MUST_NOT_EVALUATE");',{mode:0o600});await writeFile(join(root,'b.cjs'),'throw Error("MUST_NOT_EVALUATE");',{mode:0o600});await writeFile(join(root,'entry','package.json'),JSON.stringify({main:'../a.cjs'}),{mode:0o600});const query=['node-resolve','./entry',JSON.stringify([['require','node','node-addons','module-sync'],['unspecified'],parent])];return {root,parent,target,query,outcome:[target,['unspecified'],null,null]};}
it('compares an ACTUAL captured require target without evaluating code or inferring format',async()=>{const f=await fixture();expect(compareCapturedUnitRequire(f.query,f.outcome)).toBe(true);});
it('detects changed nested package selection even when both target files already exist',async()=>{const f=await fixture();await writeFile(join(f.root,'entry','package.json'),JSON.stringify({main:'../b.cjs'}));expect(compareCapturedUnitRequire(f.query,f.outcome)).toBe(false);});
it('refuses new conditions/attributes/custom shortCircuit instead of guessing a resolver',async()=>{const f=await fixture();expect(compareCapturedUnitRequire([f.query[0],f.query[1],JSON.stringify([['require','unknown'],['unspecified'],f.parent])],f.outcome)).toBe(false);expect(compareCapturedUnitRequire(f.query,[f.target,['unspecified'],null,true])).toBe(false);expect(compareCapturedUnitRequire([f.query[0],f.query[1],JSON.stringify([['require'],['value',[['unknown','value']]],f.parent])],f.outcome)).toBe(false);});
it('detects an alias changed BEFORE a fresh proof, without executing code',async()=>{const f=await fixture();await symlink(join(f.root,'a.cjs'),join(f.root,'alias.cjs'));const q=[f.query[0],'./alias.cjs',f.query[2]];// Each production proof is a fresh process; do not seed this process's Node path cache.
await rm(join(f.root,'alias.cjs'));await symlink(join(f.root,'b.cjs'),join(f.root,'alias.cjs'));expect(compareCapturedUnitRequire(q,f.outcome)).toBe(false);});
it('re-proves a recorded optional-dependency miss and notices when the dependency appears',async()=>{const f=await fixture();
 const query=['node-resolve','neutral-optional',JSON.stringify([['node','require'],['unspecified'],f.parent])];
 const importQuery=['node-resolve','neutral-optional',JSON.stringify([['node','import'],['unspecified'],f.parent])];
 const resolveImport=(specifier:string,parent:string)=>import.meta.resolve(specifier,parent);
 expect(compareCapturedMissingResolution(query,'MODULE_NOT_FOUND',f.parent,resolveImport)).toBe(true);
 expect(compareCapturedMissingResolution(query,'ERR_PACKAGE_PATH_NOT_EXPORTED',f.parent,resolveImport)).toBe(false);
 expect(compareCapturedMissingResolution(importQuery,'ERR_MODULE_NOT_FOUND',f.parent,resolveImport)).toBe(true);
 await mkdir(join(f.root,'node_modules','neutral-optional'),{recursive:true,mode:0o700});
 await writeFile(join(f.root,'node_modules','neutral-optional','index.js'),'throw Error("MUST_NOT_EVALUATE");',{mode:0o600});
 expect(compareCapturedMissingResolution(query,'MODULE_NOT_FOUND',f.parent,resolveImport)).toBe(false);
 expect(compareCapturedMissingResolution(query,'MODULE_NOT_FOUND','/not-a-url',resolveImport)).toBe(false);});

it('re-proves ESM JSON import attributes (`with { type: "json" }`) in the resolver entry child and refuses unknown or non-JSON attribute rows',async()=>{
  const root=await mkdtemp(join(tmpdir(), 'neutral-json-import-attr-'));roots.push(root);
  const parentPath=join(root,'entry.mjs'),jsonPath=join(root,'data.json'),jsPath=join(root,'code.mjs');
  await writeFile(parentPath,'export const ok=true;\n',{mode:0o600});
  await writeFile(jsonPath,'{"ok":true}\n',{mode:0o600});
  await writeFile(jsPath,'throw Error("MUST_NOT_EVALUATE");\n',{mode:0o600});
  const parentUrl=pathToFileURL(parentPath).href,jsonUrl=pathToFileURL(jsonPath).href,jsUrl=pathToFileURL(jsPath).href,bundleUrl=pathToFileURL(join(root,'bundle.mjs')).href;
  const entry=fileURLToPath(new URL('../dist/pipeline/local-dev-runtime-resolver-entry.js',import.meta.url));
  const runResolver=(rows:readonly {query:string;outcome:string}[])=>new Promise<boolean>((resolve,reject)=>{
    const nonce=randomBytes(32).toString('hex');
    const child=spawn(process.execPath,['--max-old-space-size=256','--experimental-import-meta-resolve',entry],{stdio:['ignore','ignore','ignore','ipc','pipe']});
    let ok=false;
    child.once('error',reject);
    child.on('message',msg=>{if(msg&&typeof msg==='object'&&Reflect.get(msg,'nonce')===nonce)ok=Reflect.get(msg,'ok')===true;});
    child.once('close',code=>{child.stdio[4]?.destroy();resolve(code===0&&ok);});
    child.once('spawn',()=>{child.send?.({nonce,bundleURL:bundleUrl,rows});});
  });
  const conditions=['node','import','module-sync','node-addons'];
  const validJsonRow={
    query:JSON.stringify(['node-resolve','./data.json',JSON.stringify([conditions,['value',[['type','json']]],parentUrl])]),
    outcome:JSON.stringify([jsonUrl,['value','json'],null,null]),
  };
  expect(await runResolver([validJsonRow])).toBe(true);
  // Unknown import attributes still refuse closed.
  const unknownAttrRow={
    query:JSON.stringify(['node-resolve','./data.json',JSON.stringify([conditions,['value',[['type','css']]],parentUrl])]),
    outcome:JSON.stringify([jsonUrl,['value','json'],null,null]),
  };
  expect(await runResolver([unknownAttrRow])).toBe(false);
  // `with { type: 'json' }` claimed against a non-JSON target still refuses closed.
  const nonJsonTargetRow={
    query:JSON.stringify(['node-resolve','./code.mjs',JSON.stringify([conditions,['value',[['type','json']]],parentUrl])]),
    outcome:JSON.stringify([jsUrl,['value','module'],null,null]),
  };
  expect(await runResolver([nonJsonTargetRow])).toBe(false);
});
