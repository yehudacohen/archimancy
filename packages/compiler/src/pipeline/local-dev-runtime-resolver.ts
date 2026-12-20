import {compilerModuleMissingResolution} from '../bundling/compiler-module-load-witness-core.js';
import {localDevRequireEdgeCheckable,localDevResolutionParentOwned} from './local-dev-runtime-require-edges.js';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { LocalDevRuntimeFootprintComplete } from './local-dev-runtime-footprint-data.js';
import { localDevRuntimeFootprintScope } from './local-dev-runtime-footprint-scope.js';

/** Fixed fresh Node resolver, no target evaluation or custom resolution rules.
 * It INHERITS the compiler's owned group. Never signal a helper PID/group;
 * unconfirmed join retires the owning compiler group via its borrowed capability.
 * Parent and helper watchdogs bound stalls; completion requires child close. */
export async function checkLocalDevRuntimeResolutions(data:LocalDevRuntimeFootprintComplete):Promise<void>{
  const scope=localDevRuntimeFootprintScope();if(!scope)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=owner');
  const rows:LocalDevRuntimeFootprintComplete['resolutions'][number][]=[];
  // The same edge rule the cold seal applied: unit edges (with the sealed
  // unit present), owned CommonJS edges, and negative rows from owned parents.
  const unit=data.compilerUnit?scope.compilerUnit:undefined;
  const parentOf=(context:unknown[])=>context[2]==='$owned-discovery-bundle'?data.bundleURL:context[2];
  for(const row of data.resolutions){
    if(!row.query.startsWith('["node-resolve",'))continue;
    const query=JSON.parse(row.query);if(query[0]!=='node-resolve')continue;
    rows.push(row);
    const context=JSON.parse(query[2]),outcome=JSON.parse(row.outcome);
    if(compilerModuleMissingResolution(outcome)!==undefined){if(!localDevResolutionParentOwned(unit,data.roots,parentOf(context)))throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=unit-require');continue;}
    if(context[0]?.includes('require')&&!localDevRequireEdgeCheckable(unit,data.roots,parentOf(context),outcome[0]))throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=unit-require');
  }
  const nonce=randomBytes(32).toString('hex');
  const env=Object.fromEntries(['PATH','TMPDIR','TEMP','TMP'].flatMap(key=>process.env[key]===undefined?[]:[[key,process.env[key]]]));
  const child=spawn(process.execPath,['--max-old-space-size=256','--experimental-import-meta-resolve',fileURLToPath(new URL('./local-dev-runtime-resolver-entry.js',import.meta.url))],
    {detached:false,env,stdio:['ignore','ignore','ignore','ipc','pipe']});
  let result=false,invalid=false;
  const closed=new Promise<void>((resolve,reject)=>{
    child.once('error',()=>{invalid=true;});
    child.on('message',input=>{
      const value:Record<string,unknown>=input&&typeof input==='object'?Object.fromEntries(Object.entries(input)):{};
      if(result||invalid||!value||typeof value!=='object'||Object.keys(value).sort().join(',')!=='nonce,ok'||value.nonce!==nonce||typeof value.ok!=='boolean'){
        invalid=true;scope.retire();return;
      }
      result=value.ok;if(!value.ok)invalid=true;
    });
    child.once('close',code=>{if(code!==0||invalid||!result)reject(new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=resolution'));else resolve();});
    child.once('spawn',()=>{try{child.send?.({nonce,bundleURL:data.bundleURL,rows},cause=>{if(cause){invalid=true;scope.retire();}});}catch{invalid=true;scope.retire();}});
  });
  try{await closed;}finally{child.stdio[4]?.destroy();}
}
