// Explicit coordinator-requested cheap pre-claim component. ONE Node process,
// no spawn/Worker/IPC/signals/network/compiler build/application/provider code.
// The only authored bodies are fixed export/import literals below. Production
// witness + descriptor-reader TypeScript is transpiled unchanged into owned files.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire,registerHooks } from 'node:module';
import { mkdir,mkdtemp,readFile,realpath,writeFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
assert.equal(process.env.ARCHIMANCY_MODULE_LOAD_PRELOAD_COMPONENT,'1');
const started=performance.now(),repository=resolve(process.argv[2]??''),receipt=resolve(process.argv[3]??'');
assert(/^v22\./.test(process.version));assert.equal(await realpath(repository),repository);assert.equal(JSON.parse(await readFile(join(repository,'packages/compiler/package.json'),'utf8')).name,'@archimancy/compiler');assert.equal(await realpath(resolve(receipt,'..')),resolve(receipt,'..'));
process.umask(0o077);const root=await realpath(await mkdtemp(join(tmpdir(), 'neutral-node-preload-component-')));
const ts=createRequire(join(repository,'package.json'))('typescript');
const files=['bundling/compiler-module-load-witness-core.ts','bundling/compiler-module-load-witness.ts','bundling/artifact-build-witnesses.ts','bundling/artifact-cache-wire.ts','pipeline/local-dev-runtime-footprint-scope.ts','pipeline/local-dev-runtime-footprint-entry.ts','bundling/compiler-module-load-witness-scope.ts','bundling/compiler-module-load-deferred-session.ts','pipeline/local-dev-runtime-footprint-roots.ts'];
const manifest=[];let registration,retired=true,passed=false;
try{
 for(const file of files){const source=await readFile(join(repository,'packages/compiler/src',file),'utf8');assert(Buffer.byteLength(source)<128*1024);manifest.push({file,sha256:createHash('sha256').update(source).digest('hex')});const out=join(root,file.replace(/\.ts$/,'.js'));await mkdir(resolve(out,'..'),{recursive:true,mode:0o700});
  const result=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022,verbatimModuleSyntax:true},reportDiagnostics:true});assert(!result.diagnostics?.length);await writeFile(out,result.outputText,{mode:0o600,flag:'wx'});
 }
 await writeFile(join(root,'package.json'),'{"type":"module"}',{mode:0o600,flag:'wx'});
 // static-import-exception: this fixture exercises runtime module loading itself.
 const {createCompilerModuleLoadWitness}=await import(pathToFileURL(join(root,'bundling/compiler-module-load-witness.js')).href);
 const rows=[];
 for(const kind of ['actual-entry','preloaded','under-hooks','cjs-from-esm','require-resolve']){
  const dir=join(root,kind);await mkdir(dir,{mode:0o700});
  const scope=kind==='actual-entry'?join(root,'pipeline/local-dev-runtime-footprint-scope.js'):join(dir,'scope.js'),parent=join(dir,'parent.mjs'),cjs=join(dir,'leaf.cjs');
  if(kind!=='actual-entry')await writeFile(scope,await readFile(join(root,'pipeline/local-dev-runtime-footprint-scope.js')),{mode:0o600,flag:'wx'});
  await writeFile(cjs,'module.exports = {value: 7};',{mode:0o600,flag:'wx'});
  await writeFile(parent,kind==='actual-entry'?"import {withLocalDevRuntimeFootprintScope} from '../pipeline/local-dev-runtime-footprint-scope.js';export const value=typeof withLocalDevRuntimeFootprintScope;":kind==='cjs-from-esm'?"import leaf from './leaf.cjs';export const value=leaf.value;":"import {withLocalDevRuntimeFootprintScope} from './scope.js';export const value=typeof withLocalDevRuntimeFootprintScope;",{mode:0o600,flag:'wx'});
  // static-import-exception: this fixture exercises runtime module loading itself.
  if(kind==='preloaded')await import(pathToFileURL(scope).href);
  // static-import-exception: this fixture exercises runtime module loading itself.
  if(kind==='actual-entry')await import(pathToFileURL(join(root,'pipeline/local-dev-runtime-footprint-entry.js')).href);
  const observer=createCompilerModuleLoadWitness();registration=registerHooks(observer.hooks);retired=false;
  try{
   // static-import-exception: this fixture exercises runtime module loading itself.
   if(kind==='under-hooks')await import(pathToFileURL(scope).href);
   if(kind==='require-resolve'){assert.equal(createRequire(pathToFileURL(parent)).resolve('./leaf.cjs'),cjs);}
   // static-import-exception: this fixture exercises runtime module loading itself.
   else await import(pathToFileURL(parent).href);
   const snapshot=observer.snapshot(),observation=observer.observation();const targets=snapshot.fileWitnesses.resolutions.map(row=>JSON.parse(row.query));
   if(kind==='preloaded'){assert.equal(observation.unobservedFileTargets,1);assert.equal(observation.incomplete,true);assert(targets.some(row=>row[0]==='node-resolve'&&row[1]==='./scope.js'));}
   if(kind==='actual-entry'||kind==='under-hooks'){assert.equal(observation.unobservedFileTargets,0);assert.equal(observation.incomplete,false);assert(snapshot.fileWitnesses.files.some(row=>row.path===scope));}
   if(kind==='cjs-from-esm'){assert.equal(observation.incomplete,false);assert.equal(observation.fileLoads,2);assert(snapshot.fileWitnesses.files.some(row=>row.path===cjs));}
   if(kind==='require-resolve'){assert.equal(targets.some(row=>row[0]==='node-resolve'&&row[1]==='./leaf.cjs'),false);assert.equal(snapshot.fileWitnesses.files.length,0);assert.equal(observation.incomplete,true);}
   rows.push({kind,observation,scopeLoadObserved:snapshot.fileWitnesses.files.some(row=>row.path===scope),metadata:snapshot.fileWitnesses.resolutions.map(row=>({query:JSON.parse(row.query),outcome:JSON.parse(row.outcome)}))});
  }finally{observer.close();registration.deregister();registration=undefined;retired=true;}
 }
 passed=true;await writeFile(receipt,JSON.stringify({passed,node:process.version,typescriptVersion:ts.version,elapsedMs:performance.now()-started,scriptSha256:createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex'),scope:'real Node hooks + copied exact production witness/reader; not canonical dist/native/serving proof',oneProcessNoChildren:true,registrationRetired:retired,rootRetained:true,root,manifest,rows},null,2)+'\n',{mode:0o600,flag:'wx'});
 console.log(JSON.stringify({passed,node:process.version,rows:rows.map(row=>({kind:row.kind,incomplete:row.observation.incomplete,unobserved:row.observation.unobservedFileTargets,fileLoads:row.observation.fileLoads})),registrationRetired:retired,receipt}));
}finally{if(registration){try{registration.deregister();retired=true;}catch{retired=false;}}if(!passed)console.error(JSON.stringify({passed,registrationRetired:retired,rootRetained:true,root}));}
