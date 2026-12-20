import { type SpawnOptions, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationHost, app, applicationGraphFor } from '@archimancy/archimancy';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { afterEach, expect, it, vi } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { compileApiLocalApplicationRuntime,localApplicationRuntimeSourceIdentity } from '../src/pipeline/local-application-runtime.js';
import { localRuntimeCompilerDiscoveryFailure } from '../src/pipeline/compiler-discovery-failure.js';

// PREPARED FIRST-SELECTION component: actual existing parent/IPC/retirement,
// fixed builtins-only negative producer; no authoring evaluation or SDK/unit.
const facade=vi.hoisted<{entry:string|undefined;options:SpawnOptions[]}>(()=>({entry:undefined,options:[]}));
vi.mock('node:child_process',async original=>{
  const actual=await original<typeof import('node:child_process')>();
  return {...actual,spawn:(...args:Parameters<typeof spawn>)=>{
    const [executable,argv,options]=args;
    if(!Array.isArray(argv)||!facade.entry)throw Error('NEUTRAL_NEGATIVE_PRODUCER_REQUIRED');
    facade.options.push(options??{});
    return actual.spawn(executable,[argv[0]??'',facade.entry],options);
  }};
});
afterEach(()=>{facade.entry=undefined;facade.options.length=0;});
it('retains the decoded classification on the exact owning parent Error after real child retirement',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'neutral-discovery-parent-component-')));
  const entrypoint=join(root,'app.ts'),producer=join(root,'negative-producer.mjs');
  await writeFile(entrypoint,'// Neutral descriptor only; never evaluated.\n',{mode:0o600});
  await writeFile(producer,`const deadline=setTimeout(()=>process.exit(70),2000);
process.once('disconnect',()=>{clearTimeout(deadline);process.exit(0);});
process.once('message',request=>{
 const reply={apiVersion:request.apiVersion,nonce:request.nonce,binding:request.binding,kind:'result',ok:false,
 code:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED',discoveryFailure:{stage:'entrypoint-evaluation',nativeKind:'error',observedCode:'ERR_MODULE_NOT_FOUND',observedCodeSource:'own-code'}};
 process.send(reply,error=>{clearTimeout(deadline);process.exitCode=error?1:0;process.disconnect();});
});`,{mode:0o600});
  const application=app('neutral-negative-parent'),host=ApplicationHost.managed({name:'neutral-negative-host'});
  application.provide(ApplicationHost,host);application.profile('local',profile=>{profile.provide(ApplicationHost,host);});
  const graph=applicationGraphFor(application.composition);if(!graph)throw Error('NEUTRAL_GRAPH_REQUIRED');
  const plan=application.implementationPlan('local'),unused=localRuntimeWorkloadFixture();
  const runtimeIdentity=await localApplicationRuntimeSourceIdentity(graph,entrypoint),hash='sha256:'+createHash('sha256').update('neutral').digest('hex');
  facade.entry=producer;let caught:unknown;
  try{
    try{await compileApiLocalApplicationRuntime({entrypoint,compositionName:'composition',profile:'local',privateArtifactRoot:root,configurationEnvironment:{},
      graph,plan,requirements:unused.requirements,requirementsDigest:unused.requirementsDigest,sourceBundleDigest:hash,
      sourceGraphDigest:digestApplicationDeploymentValue(graph),sourcePlanDigest:digestApplicationDeploymentValue(plan),
      expectedRuntimeSourceIdentity:runtimeIdentity,localRuntimeCompilerHostPolicy:{heapMiB:64,timeoutMs:5000}});}catch(cause){caught=cause;}
    expect(caught).toMatchObject({code:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED'});
    expect(localRuntimeCompilerDiscoveryFailure(caught)).toEqual({stage:'entrypoint-evaluation',nativeKind:'error',observedCode:'ERR_MODULE_NOT_FOUND',observedCodeSource:'own-code'});
    expect(localRuntimeCompilerDiscoveryFailure({...Object(caught)})).toBeUndefined();
    expect(facade.options).toHaveLength(1);expect(facade.options[0]?.detached).toBe(true);
  }finally{await rm(root,{recursive:true,force:true});}
},15000);
