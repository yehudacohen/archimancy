import { expect, it, vi, afterEach } from 'vitest';
import { ApplicationHost, app, applicationGraphFor } from '@archimancy/archimancy';
import type { ApplicationGraph, ApplicationImplementationPlan } from '@archimancy/core';
import type { EntrypointExports } from '../src/pipeline/entrypoint-discovery.js';
import { isExportedTypeKroComposition } from '../src/pipeline/entrypoint-export-inspection.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { issuedCompilerDiscoveryResultFailure, localRuntimeCompilerDiscoveryFailure } from '../src/pipeline/compiler-discovery-failure.js';
import { assertLocalRuntimeCompilerDiscoveryReproof } from '../src/pipeline/local-runtime-source-reproof.js';

// Actual owning negative branches; export/graph/catalog lookup and graph-selection
// seams are explicitly inert. Owned authoring graph/plan fixtures are NOT compiler
// discovery or positive workload/credential/unit proofs.
// No SDK, module evaluation, provider, child, credential or runtime unit is selected.
const seam=vi.hoisted<{exports:EntrypointExports|undefined;graph:ApplicationGraph|undefined;plans:{plans:readonly ApplicationImplementationPlan[]}|undefined;noGraph:boolean;materializationFailure:boolean}>(()=>({exports:undefined,graph:undefined,plans:undefined,noGraph:false,materializationFailure:false}));
vi.mock('../src/pipeline/entrypoint-discovery.js',async original=>{
  const actual=await original<typeof import('../src/pipeline/entrypoint-discovery.js')>();
  return {...actual,discoverEntrypointExports:vi.fn(async()=>{
    if(!seam.exports)throw Error('NEUTRAL_EXPORT_FIXTURE_REQUIRED');
    return {ok:true,value:seam.exports};
  })};
});
vi.mock('../src/pipeline/application-artifacts.js',async original=>{
  const actual=await original<typeof import('../src/pipeline/application-artifacts.js')>();
  return {...actual,applicationGraphForComposition:()=>seam.noGraph?undefined:seam.graph,applicationImplementationPlansForComposition:()=>seam.plans};
});
vi.mock('@archimancy/deployment-compiler',async original=>{
  const actual=await original<typeof import('@archimancy/deployment-compiler')>();
  return {...actual,applicationImplementationGraphSelection:(...args:Parameters<typeof actual.applicationImplementationGraphSelection>)=>{
    if(seam.materializationFailure)throw new TypeError('PRIVATE_PROFILE_SENTINEL');
    return actual.applicationImplementationGraphSelection(...args);
  }};
});
afterEach(()=>{seam.exports=undefined;seam.graph=undefined;seam.plans=undefined;seam.noGraph=false;seam.materializationFailure=false;});
function exportsFor(compositions:EntrypointExports['typeKroCompositions']):EntrypointExports {
  return {sourceBundleDigest:'sha256:'+'a'.repeat(64),operators:[],typeKroCompositions:compositions,
    applicationOperations:[],applicationModels:[],applicationSignals:[],applicationAgents:[],
    applicationObjectStores:[],applicationDurables:[],applicationSchedules:[],applicationFeeds:[],applicationLakehousePublications:[],applicationActors:[]};
}
function compositionExport(value:unknown) {
  if(!isExportedTypeKroComposition(value))throw Error('NEUTRAL_COMPOSITION_REQUIRED');
  return value;
}
function profileFixture(name:string) {
  const application=app(name),host=ApplicationHost.managed({name:'neutral-profile-host'});
  application.provide(ApplicationHost,host);application.profile('local',profile=>profile.provide(ApplicationHost,host));
  const graph=applicationGraphFor(application.composition);if(!graph)throw Error('NEUTRAL_OWNED_GRAPH_REQUIRED');
  seam.graph=graph;
  return application;
}
const hash='sha256:'+'a'.repeat(64);
function bridge(result:unknown){
  let caught:unknown;
  try{assertLocalRuntimeCompilerDiscoveryReproof({ok:false,selectedPlanPresent:false},{sourceBundleDigest:hash,graphDigest:hash,sourcePlanDigest:hash},undefined,result);}catch(cause){caught=cause;}
  return localRuntimeCompilerDiscoveryFailure(caught);
}
it('issues composition-selection only from the real failed selection Result',async()=>{
  seam.exports=exportsFor([]);
  const result=await discoverApplicationGraphWithExports('/neutral/app.ts');
  expect(result.ok).toBe(false);
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual({stage:'composition-selection'});
  expect(bridge(result)).toEqual({stage:'composition-selection'});
});
it('issues profile-plan at the real unavailable-plan return with explicit inert catalog lookup',async()=>{
  const application=profileFixture('neutral-discovery-profile');
  seam.exports=exportsFor([compositionExport(application.composition)]);
  const result=await discoverApplicationGraphWithExports('/neutral/app.ts',undefined,{profile:'absent'});
  expect(result.ok).toBe(false);expect(bridge(result)).toEqual({stage:'profile-plan'});
});
it('issues profile-materialization and fixed native kind from the real catch',async()=>{
  const application=profileFixture('neutral-discovery-materialization');
  seam.plans={plans:[application.implementationPlan('local')]};
  seam.exports=exportsFor([compositionExport(application.composition)]);seam.materializationFailure=true;
  const result=await discoverApplicationGraphWithExports('/neutral/app.ts',undefined,{profile:'local'});
  expect(result.ok).toBe(false);expect(bridge(result)).toEqual({stage:'profile-materialization',nativeKind:'type-error'});
  expect(JSON.stringify(bridge(result))).not.toContain('PRIVATE_PROFILE_SENTINEL');
});
it('issues application-graph at the real no-graph return with the graph lookup explicitly inert',async()=>{
  const application=app('neutral-discovery-no-graph');
  seam.exports=exportsFor([compositionExport(application.composition)]);seam.noGraph=true;
  const result=await discoverApplicationGraphWithExports('/neutral/app.ts');
  expect(result.ok).toBe(false);expect(bridge(result)).toEqual({stage:'application-graph'});
});
