import {compareCapturedMissingResolution,compareCapturedUnitRequire} from './local-dev-runtime-resolver-require.js';
import {compilerModuleMissingResolution} from '../bundling/compiler-module-load-witness-core.js';
import { registerHooks } from 'node:module';
import { Worker } from 'node:worker_threads';
import { createCompilerModuleLoadWitness } from '../bundling/compiler-module-load-witness.js';

// No application/module target is imported. Only Node's own resolve APIs run.
// Unknown conditions, attributes, outcomes or opaque formats refuse closed.
function expand(value:unknown,bundleURL:string):unknown{return typeof value==='string'?(!value.includes('$owned-discovery-bundle')?value:value==='$owned-discovery-bundle'?bundleURL:value.startsWith('[')?(()=>{try{return JSON.stringify(expand(JSON.parse(value),bundleURL));}catch{return value;}})():value):Array.isArray(value)?value.map(row=>expand(row,bundleURL)):value;}
function normalize(value:unknown,bundleURL:string):unknown{return typeof value==='string'?(!value.includes(bundleURL)?value:value===bundleURL?'$owned-discovery-bundle':value.startsWith('[')?(()=>{try{return JSON.stringify(normalize(JSON.parse(value),bundleURL));}catch{return value;}})():value):Array.isArray(value)?value.map(row=>normalize(row,bundleURL)):value;}
process.once('message',async input=>{
  const value:Record<string,unknown>=input&&typeof input==='object'?Object.fromEntries(Object.entries(input)):{};
  let ok=false,nonce='';const watchdog=new Worker(new URL('./local-dev-runtime-resolver-watchdog.js',import.meta.url),{workerData:{processId:process.pid}});
  try{
    await new Promise<void>((resolve,reject)=>{watchdog.once('message',value=>value?.kind==='ready'?resolve():reject(new Error('REFUSED')));watchdog.once('error',reject);});
    if(!value||typeof value!=='object'||Object.keys(value).sort().join(',')!=='bundleURL,nonce,rows'||typeof value.nonce!=='string'||!/^[a-f0-9]{64}$/u.test(value.nonce)
      ||typeof value.bundleURL!=='string'||!value.bundleURL.startsWith('file:')||!Array.isArray(value.rows)||value.rows.length>16384||Buffer.byteLength(JSON.stringify(value))>7864320)throw new Error('REFUSED');
    nonce=value.nonce;
    const observer=createCompilerModuleLoadWitness(),unitRequires=new Set<string>(),jsonImportQueries=new Map<string,string>();
    const unspecifiedAttributes=JSON.stringify(['unspecified']),emptyAttributes=JSON.stringify(['value',[]]),jsonImportAttributes=JSON.stringify(['value',[['type','json']]]),jsonFormat=JSON.stringify(['value','json']);
    const registration=registerHooks({resolve:observer.hooks.resolve});
    try{
      for(const row of value.rows){
        if(!row||typeof row.query!=='string'||typeof row.outcome!=='string')throw new Error('REFUSED');
        const q=JSON.parse(row.query);if(!Array.isArray(q)||q.length!==3||q[0]!=='node-resolve'||typeof q[1]!=='string'||typeof q[2]!=='string')throw new Error('REFUSED');
        const context=JSON.parse(q[2]);if(!Array.isArray(context)||!Array.isArray(context[0])||!Array.isArray(context[1])||typeof context[2]!=='string')throw new Error('REFUSED');
        const parent=expand(context[2],value.bundleURL);if(typeof parent!=='string'||!parent.startsWith('file:'))throw new Error('REFUSED');
        const attributes=JSON.stringify(context[1]),isJsonImport=attributes===jsonImportAttributes;
        if(context[0].some((condition:unknown)=>typeof condition!=='string'||!['node','import','require','module-sync','node-addons'].includes(condition))
          ||!(attributes===unspecifiedAttributes||attributes===emptyAttributes||isJsonImport))throw new Error('REFUSED');
        const parsedOutcome:unknown=JSON.parse(row.outcome);
        const missing=compilerModuleMissingResolution(parsedOutcome);
        if(missing!==undefined){if(isJsonImport||!compareCapturedMissingResolution(q,missing,parent,(specifier,from)=>import.meta.resolve(specifier,from)))throw new Error('REFUSED');unitRequires.add(row.query);}
        // A require from the owned discovery bundle itself is recorded under its
        // placeholder; resolve it from the bundle's actual location.
        else if(context[0].includes('require')){if(isJsonImport||!compareCapturedUnitRequire([q[0],q[1],JSON.stringify([context[0],context[1],parent])],parsedOutcome))throw new Error('REFUSED');unitRequires.add(row.query);}
        else if(context[0].includes('import')){
          // Standard ES2025 JSON import attributes (`with { type: 'json' }`) resolve through
          // import.meta.resolve (which omits attributes from the hook context) while Node still
          // proves the exact target URL and `json` format without evaluating the module.
          if(isJsonImport&&(!Array.isArray(parsedOutcome)||JSON.stringify(parsedOutcome[1])!==jsonFormat))throw new Error('REFUSED');
          import.meta.resolve(q[1],parent);
          if(isJsonImport)jsonImportQueries.set(row.query,JSON.stringify([q[0],q[1],JSON.stringify([context[0],['value',[]],context[2]])]));
        }
        else throw new Error('REFUSED');
      }
      if(observer.observation().witness.incomplete)throw new Error('REFUSED');
      const bundleURL=value.bundleURL;
      const actual=new Map(observer.snapshot().fileWitnesses.resolutions.map(row=>[
        row.query.includes(bundleURL)?JSON.stringify(normalize(JSON.parse(row.query),bundleURL)):row.query,
        row.outcome.includes(bundleURL)?JSON.stringify(normalize(JSON.parse(row.outcome),bundleURL)):row.outcome,
      ]));
      ok=value.rows.every(row=>unitRequires.has(row.query)||actual.get(jsonImportQueries.get(row.query)??row.query)===row.outcome);
    }finally{observer.close();registration.deregister();}
  }catch{ok=false;}
  await watchdog.terminate();
  process.send?.({nonce,ok},()=>{process.exitCode=ok?0:1;process.disconnect();});
});
