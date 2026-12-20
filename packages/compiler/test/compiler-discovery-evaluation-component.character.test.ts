import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { type NeutralDiscoveryScenarioId, retainNeutralDiscoveryObservation } from './fixtures/neutral-discovery-observation.js';
import { withDiscoveryTemporaryRoot } from '../src/pipeline/entrypoint-discovery-cleanup.js';
import { discoverEntrypointExports } from '../src/pipeline/entrypoint-discovery.js';
import { withReprovedLocalRuntimeCompilerSource } from '../src/pipeline/local-runtime-compiler-emission.js';
import { type LocalRuntimeCompilerDiscoveryFailure, localRuntimeCompilerDiscoveryFailure } from '../src/pipeline/compiler-discovery-failure.js';
import { localRuntimeCompilerFailureReply } from '../src/pipeline/local-runtime-compiler-failure-reply.js';
import { LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,localRuntimeCompilerBinding,readLocalRuntimeCompilerProcessReply,type LocalRuntimeCompilerEmissionDescriptor,type LocalRuntimeCompilerProcessRequest } from '../src/pipeline/local-runtime-compiler-process.js';

// PREPARED FIRST-SELECTION component: neutral module evaluation through the
// actual discovery/reproof/reply path. SDK bundling is an explicit inert seam;
// no private or consumer module is read. Syntax class does not identify cause.
const seam=vi.hoisted<{bundleFailure:boolean;moduleText:string}>(()=>({bundleFailure:false,moduleText:''}));
vi.mock('../src/bundling/observed-esbuild.js',async original=>{
  const actual=await original<typeof import('../src/bundling/observed-esbuild.js')>();
  return {...actual,build:vi.fn(async(options:Parameters<typeof actual.build>[0])=>{
    if(seam.bundleFailure)throw Object.assign(new Error('PRIVATE_BUNDLE_SENTINEL'),{code:'ERR_MODULE_NOT_FOUND'});
    if(typeof options.outfile!=='string')throw Error('NEUTRAL_OUTFILE_REQUIRED');
    await writeFile(options.outfile,seam.moduleText,{mode:0o600});
    return {errors:[],warnings:[]};
  })};
});
vi.mock('../src/pipeline/entrypoint-discovery-cleanup.js',async original=>{
  const actual=await original<typeof import('../src/pipeline/entrypoint-discovery-cleanup.js')>();
  return {...actual,deferTemporaryDirectoryCleanup:vi.fn()};
});
vi.mock('../src/pipeline/index.js',async original=>{
  const actual=await original<typeof import('../src/pipeline/index.js')>();
  return {...actual,discoverApplicationGraphWithExports:vi.fn(async(entrypoint:string)=>{
    const result=await discoverEntrypointExports(entrypoint);
    if(result.ok)throw Error('NEUTRAL_FAILURE_REQUIRED');
    return result;
  })};
});
afterEach(()=>{seam.bundleFailure=false;seam.moduleText='';});

interface Scenario {
  readonly id:NeutralDiscoveryScenarioId;
  readonly label:string;
  readonly moduleText:string;
  readonly bundleFailure?:true;
  readonly diagnostic:Readonly<LocalRuntimeCompilerDiscoveryFailure>;
}
const scenarios:readonly Scenario[]=[
  {id:'bundle',label:'bundle refusal',moduleText:'export const unused = 1;\n',bundleFailure:true,
    diagnostic:{stage:'entrypoint-bundle',nativeKind:'error',observedCode:'ERR_MODULE_NOT_FOUND',observedCodeSource:'own-code'}},
  {id:'reference',label:'reference initializer',moduleText:'throw new ReferenceError("LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED: PRIVATE_NEUTRAL_MODULE_SENTINEL");\n',
    diagnostic:{stage:'entrypoint-evaluation',nativeKind:'reference-error',observedCode:'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED',observedCodeSource:'message-prefix'}},
  {id:'malformed',label:'malformed neutral ESM',moduleText:'export const broken = ;\n',
    diagnostic:{stage:'entrypoint-evaluation',nativeKind:'syntax-error'}},
  {id:'linkage',label:'missing named builtin export',moduleText:'import { NEUTRAL_ABSENT_EXPORT } from "node:module"; export const value = NEUTRAL_ABSENT_EXPORT;\n',
    diagnostic:{stage:'entrypoint-evaluation',nativeKind:'syntax-error'}},
  {id:'explicit-syntax',label:'explicit SyntaxError initializer',moduleText:'throw new SyntaxError("PRIVATE_NEUTRAL_INITIALIZER");\n',
    diagnostic:{stage:'entrypoint-evaluation',nativeKind:'syntax-error'}},
  {id:'fixed-syntax',label:'fixed source-code SyntaxError initializer',moduleText:'const cause = new SyntaxError("PRIVATE_NEUTRAL_INITIALIZER"); Object.defineProperty(cause, "code", {value:"APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED"}); throw cause;\n',
    diagnostic:{stage:'entrypoint-evaluation',nativeKind:'syntax-error',observedCode:'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED',observedCodeSource:'own-code'}},
];


it.each(scenarios)('retains only the closed observation across the real negative bridge: $label',async scenario=>{
  const root=await mkdtemp(join(tmpdir(),'neutral-discovery-negative-component-'));
  seam.bundleFailure=scenario.bundleFailure===true;seam.moduleText=scenario.moduleText;
  const hash='sha256:'+createHash('sha256').update(scenario.moduleText).digest('hex');
  const input:LocalRuntimeCompilerEmissionDescriptor={entrypoint:join(root,'app.ts'),compositionName:'composition',profile:'local',outDir:root,
    sourceBundleDigest:hash,graphDigest:hash,sourcePlanDigest:hash,requirementsDigest:hash,expectedRuntimeSourceIdentity:hash,
    retainedOutputBudgetBytes:1024,configurationEnvironment:{},privateConfiguration:[],privateCredentialMetadata:[]};
  const request:LocalRuntimeCompilerProcessRequest={apiVersion:LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,nonce:'b'.repeat(64),binding:localRuntimeCompilerBinding(input),input,timeBudgetMs:1000,maximumGroupRssBytes:1024*1024};
  let caught:unknown;
  try{
    await withDiscoveryTemporaryRoot(root,async()=>{
      try{await withReprovedLocalRuntimeCompilerSource(input,async()=>{throw Error('CALLBACK_MUST_NOT_RUN');});}catch(cause){caught=cause;}
    });
    await retainNeutralDiscoveryObservation(scenario,caught);
    expect(caught).toMatchObject({code:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED'});
    expect(localRuntimeCompilerDiscoveryFailure(caught)).toEqual(scenario.diagnostic);
    const reply=localRuntimeCompilerFailureReply(caught,request);
    expect(readLocalRuntimeCompilerProcessReply(JSON.parse(JSON.stringify(reply)),request)).toEqual(reply);
    for(const sentinel of ['PRIVATE_NEUTRAL_MODULE_SENTINEL','PRIVATE_NEUTRAL_INITIALIZER','PRIVATE_BUNDLE_SENTINEL','NEUTRAL_ABSENT_EXPORT',root])expect(JSON.stringify(reply)).not.toContain(sentinel);
  }finally{await rm(root,{recursive:true,force:true});}
});
