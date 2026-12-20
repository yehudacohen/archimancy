// Actual public nominal callback capture controls. No callback authentication, provider effects or listeners.
import { app, applicationGraphFor, config, defineApplicationCapabilityImplementation, defineApplicationProviderRuntime,
  IdentityProvider, type ApplicationCapabilityImplementation, type ApplicationIdentityProvider,
  type ApplicationIdentityAuthenticationResult } from '@archimancy/archimancy';
import { applicationCapabilityImplementationSource, type ApplicationGraph, type ApplicationImplementationPlan } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { AgenticStarter } from '@archimancy/start-agentic';
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serializeApplicationCallback } from '../../archimancy/src/application-callback.js';
import { inspectApplicationCallbackDependencyPreparation, verifyApplicationCallbackDependencyPreparation } from '../../archimancy/src/application-route-source.js';
import { applicationCapabilityImplementationValue } from '../../archimancy/src/application-capability-implementation.js';
import { applicationImplementationGraphSelection } from '../src/implementation-plan-graph.js';
import { compileApplicationImplementationExecutionRequirements } from '../src/implementation-contributions.js';
import { issueSelectedApplicationImplementationExecution } from '../src/selected-implementation-execution.js';
import { applicationExternalIdentityCallbackRuntime, applicationProviderCallbackRuntimeDigest } from '../src/external-identity-callback-runtime.js';

const Browser = IdentityProvider.named('neutral-browser');
const browser = AgenticStarter.identity({ identitySchema: '{"type":"object"}', issuer: config.env('NEUTRAL_BROWSER_ISSUER'),
  connection: { publicUrl: config.env('NEUTRAL_BROWSER_PUBLIC'), adminUrl: config.env('NEUTRAL_BROWSER_ADMIN') } },
{ application: 'neutral-callback-ownership', namespace: 'neutral-callback-system' }, Browser);

type BrowserCallbacks = Required<Pick<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>,
  'authenticate' | 'authenticateOptional' | 'handle' | 'ready'>> & { readonly kind: 'identity-provider' };

function fixture(input: ApplicationCapabilityImplementation<BrowserCallbacks> = browser,
  topLevel = false) {
  const application = app('neutral-callback-ownership');
  const accepts = IdentityProvider.accepts;
  if (!accepts) throw new Error('Missing actual identity guard');
  const value = defineApplicationProviderRuntime(IdentityProvider, { implementation: 'neutral-browser-composition',
    providers: { browser: { input, operations: ['authenticate','authenticateOptional','handle','ready'] } }, validate: accepts,
    construct: async () => { throw new Error('Source-only constructor must not execute'); } });
  const root = defineApplicationCapabilityImplementation(IdentityProvider, {
    provider: { package: '@neutral/application', export: 'identity', version: '1' }, configuration: { kind: 'neutral-browser-composition' },
    runtimeAdapter: '@archimancy/identity/server', lifecycle: 'external', readiness: 'neutral.identity.ready.v1',
    migration: 'neutral.identity.migration.v1', maturity: 'beta', value });
  application.profile('local', profile => {
    profile.provide(IdentityProvider, root);
    if (topLevel) profile.provide(Browser, input);
  });
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing actual public graph');
  const plan = application.implementationPlan('local');
  const graph = applicationImplementationGraphSelection(authored, plan).graph;
  const leaf = plan.implementations.find(member => member.identity.capability.qualifier === 'neutral-browser');
  if (!leaf) throw new Error('Missing actual inline callback leaf');
  const selected = plan.bindings.map(binding => {
    const node = graph.nodes.find(node => node.kind === 'provider' && node.config?.assemblyBinding
      && typeof node.config.assemblyBinding === 'object' && Reflect.get(node.config.assemblyBinding, 'bindingId') === binding.id);
    const implementation = plan.implementations.find(member => member.id === binding.implementation);
    if (!node || !implementation) throw new Error('Missing exact selected root');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest };
  });
  const issue = (candidate: ApplicationImplementationPlan = plan, candidateGraph: ApplicationGraph = graph) => {
    const compiled = compileApplicationImplementationExecutionRequirements(candidate, []);
    return issueSelectedApplicationImplementationExecution({ graph: candidateGraph, profile: 'local', selectedPlan: candidate,
      requirements: compiled.artifact, requirementsDigest: compiled.digest, selected });
  };
  return { plan, graph, leaf, issue };
}

it('captures original unbound nominal methods and guard through the maintained Agentic wrapper', () => {
  const original = applicationCapabilityImplementationValue(browser);
  if (!original) throw new Error('Missing nominal constructor value');
  expect(Object.getOwnPropertyDescriptor(original, 'authenticate')?.value).toBe(browser.authenticate);
  expect(applicationCapabilityImplementationValue({ ...browser })).toBeUndefined();
  const f = fixture();
  const runtime = applicationExternalIdentityCallbackRuntime(f.leaf, f.plan);
  expect(runtime?.callbacks.map(callback => callback.operation)).toEqual(['authenticate','authenticateOptional','handle','ready']);
  if (!runtime) throw new Error('Missing captured callback runtime');
  expect(applicationProviderCallbackRuntimeDigest(runtime, f.leaf.id)).toBe(runtime.digest);
  expect(f.plan.bindings.some(binding => binding.implementation === f.leaf.id)).toBe(false);
  expect(() => f.issue()).not.toThrow();
});

it('ignores copied configuration callback JSON and captures the actual replacement method', () => {
  const source = applicationCapabilityImplementationSource(browser);
  if (!source) throw new Error('Missing genuine source metadata');
  const replacement = defineApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>, BrowserCallbacks>(Browser, {
    provider: source.provider, configuration: JSON.parse(JSON.stringify(source.configuration)),
    runtimeAdapter: source.runtimeAdapter, lifecycle: source.lifecycle, readiness: source.readiness,
    migration: source.migration, maturity: source.maturity,
    value: { kind: 'identity-provider', authenticate: async () => undefined,
      authenticateOptional: browser.authenticateOptional, handle: browser.handle, ready: browser.ready },
  });
  const initial = fixture(), changed = fixture(replacement);
  expect(changed.leaf.identity.configurationDigest).toBe(initial.leaf.identity.configurationDigest);
  expect(changed.leaf.callbackRuntime?.digest).not.toBe(initial.leaf.callbackRuntime?.digest);
  const replacementRuntime = changed.leaf.callbackRuntime;
  if (!replacementRuntime) throw new Error('Missing actual replacement capture');
  const actual = replacementRuntime.callbacks.find(callback => callback.operation === 'authenticate');
  expect(actual?.callback.source).toContain('undefined');
  expect(() => initial.issue({ ...initial.plan, implementations: initial.plan.implementations.map(member => member.id === initial.leaf.id
    ? { ...member, callbackRuntime: replacementRuntime } : member) })).toThrow('GRAPH_BINDINGS_INVALID');
});

it('refuses a capsule missing from the plan even when configuration JSON is copied intact', () => {
  const f = fixture();
  const { callbackRuntime: omitted, ...withoutCapture } = f.leaf;
  const candidate: ApplicationImplementationPlan = { ...f.plan, implementations: f.plan.implementations.map(member =>
    member.id === f.leaf.id ? withoutCapture : member) };
  expect(applicationExternalIdentityCallbackRuntime(withoutCapture, candidate)).toBeUndefined();
  expect(() => f.issue(candidate)).toThrow('GRAPH_BINDINGS_INVALID');
  void omitted;
});

it('recomputes nested and top-level callback stamps before issuing against an old graph', () => {
  for (const topLevel of [false, true]) {
    const f = fixture(browser, topLevel), runtime = f.leaf.callbackRuntime;
    if (!runtime) throw new Error('Missing real callback capture');
    const invalid = { ...runtime, callbacks: runtime.callbacks.map((entry, index) => index === 0
      ? { ...entry, callback: { ...entry.callback, source: 'async () => undefined' } } : entry) };
    expect(() => applicationProviderCallbackRuntimeDigest(invalid, f.leaf.id)).toThrow('digest');
    expect(() => f.issue({ ...f.plan, implementations: f.plan.implementations.map(member => member.id === f.leaf.id
      ? { ...member, callbackRuntime: invalid } : member) })).toThrow('CALLBACK_RUNTIME_INVALID');
    const replacement = fixture(defineApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>, BrowserCallbacks>(Browser, {
      provider: { package: '@neutral/application', export: 'replacement', version: '1' }, configuration: { kind: 'identity-provider' },
      runtimeAdapter: '@archimancy/identity/server', lifecycle: 'external', readiness: 'neutral.identity.ready.v1',
      migration: 'neutral.identity.migration.v1', maturity: 'beta',
      value: { kind: 'identity-provider', authenticate: async () => undefined,
        authenticateOptional: browser.authenticateOptional, handle: browser.handle, ready: browser.ready },
    })).leaf.callbackRuntime;
    if (!replacement) throw new Error('Missing independently captured replacement');
    const candidate: ApplicationImplementationPlan = { ...f.plan, implementations: f.plan.implementations.map(member => member.id === f.leaf.id
      ? { ...member, callbackRuntime: replacement } : member) };
    expect(() => f.issue(candidate)).toThrow('GRAPH_BINDINGS_INVALID');
  }
});

it('refuses receiver-state callbacks rather than silently dropping their instance data', () => {
  const source = applicationCapabilityImplementationSource(browser);
  if (!source || source.configuration === undefined) throw new Error('Missing genuine source configuration metadata');
  // typecast: the neutral fixture preserves its literal identity discriminant while exposing receiver state.
  const value = { kind: 'identity-provider' as const, online: true, authenticate: browser.authenticate,
    authenticateOptional: browser.authenticateOptional, handle: browser.handle, ready() { if (!this.online) throw new Error('Neutral receiver is not ready'); } };
  const replacement = defineApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>, typeof value>(Browser, {
    provider: source.provider, configuration: source.configuration, runtimeAdapter: source.runtimeAdapter,
    lifecycle: source.lifecycle, readiness: source.readiness, migration: source.migration, maturity: source.maturity, value,
  });
  const selected = fixture(replacement);
  expect(selected.leaf.callbackRuntime).toBeUndefined();
  expect(applicationExternalIdentityCallbackRuntime(selected.leaf, selected.plan)).toBeUndefined();
});


// Real callback serializer/resolver output is DATA here. It is deliberately not
// the captured IdentityProvider.accepts origin, which the selected graph retains.
const preparationRoots:string[]=[];
afterEach(()=>{for(const root of preparationRoots.splice(0))rmSync(root,{recursive:true,force:true});});
function neutralAccepts(value:unknown):boolean{return value!==undefined;}
function preparedFixture(){
  const f=fixture(),captured=f.leaf.callbackRuntime;
  if(!captured)throw Error('Missing original nominal capture');
  const root=mkdtempSync(join(tmpdir(),'neutral-callback-preparation-'));preparationRoots.push(root);
  const file=join(root,'helpers.ts');
  writeFileSync(file,'function neutralAccepts(value:unknown):boolean{return value!==undefined;}');
  const callback=(value:unknown)=>neutralAccepts(value);
  Object.defineProperty(callback,Symbol.for('archimancy.applicationCallbackSource'),{value:{
    file,line:1,column:1,source:'(value) => neutralAccepts(value)',registrar:'IdentityProvider',argumentIndex:1,property:'validate'}});
  const validate=serializeApplicationCallback({registrar:'IdentityProvider',argumentIndex:1,property:'validate',
    label:'Neutral prepared identity guard DATA',callback});
  if(!validate.dependencies)throw Error('Real serializer did not resolve neutral helper');
  const {digest:ignored,...original}=captured;void ignored;
  const body={...original,validate};
  return {...f,runtime:{...body,digest:digestApplicationDeploymentValue(body)}};
}

it('accepts real serializer preparation metadata as content while retaining the selected original guard',()=>{
  const f=preparedFixture(),runtime=f.runtime;
  expect(runtime.validate.dependencies?.preparationKey).toMatch(/^[a-f0-9]{64}$/u);
  expect(runtime.validate.dependencies?.preparationInput).toEqual({bindingNames:[],providerNodeIds:[]});
  expect(Object.keys(runtime.validate.dependencies??{}).sort()).toEqual(['analysisSource','preparationInput','preparationKey','resolveDir','source']);
  expect(applicationProviderCallbackRuntimeDigest(runtime,f.leaf.id)).toBe(runtime.digest);
  expect(()=>f.issue({...f.plan,implementations:f.plan.implementations.map(member=>member.id===f.leaf.id?{...member,callbackRuntime:runtime}:member)})).toThrow('GRAPH_BINDINGS_INVALID');
});

it('binds preparation metadata in the full content stamp without treating it as captured origin',()=>{
  const f=preparedFixture(),runtime=f.runtime;
  if(!runtime.validate.dependencies)throw Error('Missing genuine preparation capture');
  const dependencies={...runtime.validate.dependencies,preparationKey:'0'.repeat(64)};
  const changed={...runtime,validate:{...runtime.validate,dependencies}};
  expect(()=>applicationProviderCallbackRuntimeDigest(changed,f.leaf.id)).toThrow('digest');
  const{digest:old,...body}=changed;const restamped={...body,digest:digestApplicationDeploymentValue(body)};
  expect(applicationProviderCallbackRuntimeDigest(restamped,f.leaf.id)).toBe(restamped.digest);
  expect(restamped.digest).not.toBe(old);
  expect(()=>f.issue({...f.plan,implementations:f.plan.implementations.map(member=>member.id===f.leaf.id?{...member,callbackRuntime:restamped}:member)})).toThrow('GRAPH_BINDINGS_INVALID');
});

it('retains optional legacy metadata and ordered resolver inputs without issuing a new origin',()=>{
  const f=preparedFixture(),runtime=f.runtime;
  if(!runtime.validate.dependencies)throw Error('Missing genuine preparation capture');
  const {preparationKey,preparationInput,...legacy}=runtime.validate.dependencies;
  const ordered={bindingNames:['second','first'],providerNodeIds:['provider-b','provider-a']};
  for(const dependencies of [legacy,{...legacy,preparationKey},{...legacy,preparationInput},
    {...legacy,preparationKey:undefined,preparationInput:undefined},{...legacy,preparationKey,preparationInput:ordered}]) {
    // Explicit undefined fields are decoded DATA compatibility, not a widening
    // of the public exact-optional TypeScript authoring contract.
    const candidate:typeof runtime=JSON.parse(JSON.stringify(runtime));
    Reflect.set(candidate.validate,'dependencies',dependencies);
    const {digest:ignored,...body}=candidate;void ignored;
    Reflect.set(candidate,'digest',digestApplicationDeploymentValue(body));
    expect(applicationProviderCallbackRuntimeDigest(candidate,f.leaf.id)).toBe(candidate.digest);
  }
  const changed={...runtime,validate:{...runtime.validate,dependencies:{...runtime.validate.dependencies,preparationInput:ordered}}};
  expect(()=>applicationProviderCallbackRuntimeDigest(changed,f.leaf.id)).toThrow('digest');
  expect(ordered).toEqual({bindingNames:['second','first'],providerNodeIds:['provider-b','provider-a']});
});

it('rejects malformed preparation keys, ordered input shapes and unknown fields even with a recomputed stamp',()=>{
  const f=preparedFixture(),runtime=f.runtime;
  if(!runtime.validate.dependencies)throw Error('Missing genuine preparation capture');
  const sparse:string[]=[];sparse.length=1;
  const invalidInputs:unknown[]=[null,[],{}, {bindingNames:[],providerNodeIds:[],extra:true},
    {bindingNames:[''],providerNodeIds:[]},{bindingNames:[1],providerNodeIds:[]},
    {bindingNames:['same','same'],providerNodeIds:[]},{bindingNames:[],providerNodeIds:['same','same']},
    {bindingNames:sparse,providerNodeIds:[]},{bindingNames:[],providerNodeIds:'not-array'}];
  const cases=[...invalidInputs.map(preparationInput=>({preparationInput})),
    ...['short','A'.repeat(64),'sha256:'+'a'.repeat(64),42].map(preparationKey=>({preparationKey})),{unknownPreparation:true}];
  for(const patch of cases) {
    // Deliberately malformed copied DATA fixture, never a nominal capture.
    const candidate:typeof runtime=JSON.parse(JSON.stringify(runtime));
    const dependencies=candidate.validate.dependencies;
    if(!dependencies)throw Error('Missing copied dependencies');
    for(const[key,value]of Object.entries(patch))Reflect.set(dependencies,key,value);
    const{digest:ignored,...body}=candidate;void ignored;
    Reflect.set(candidate,'digest',digestApplicationDeploymentValue(body));
    expect(()=>applicationProviderCallbackRuntimeDigest(candidate,f.leaf.id)).toThrow('dependencies');
  }
});

it('does not invoke accessors introduced in preparation metadata',()=>{
  const f=preparedFixture(),runtime=f.runtime;
  if(!runtime.validate.dependencies)throw Error('Missing genuine preparation capture');
  let reads=0;
  for(const dependencies of [{...runtime.validate.dependencies,get preparationKey(){reads++;return 'a'.repeat(64);}},
    {...runtime.validate.dependencies,preparationInput:{get bindingNames(){reads++;return [];},providerNodeIds:[]}}]) {
    expect(()=>applicationProviderCallbackRuntimeDigest({...runtime,validate:{...runtime.validate,dependencies}},f.leaf.id)).toThrow('dependencies');
  }
  expect(reads).toBe(0);
});

it('refuses preparation metadata hidden from the canonical JSON content stamp',()=>{
  const f=preparedFixture(),runtime=f.runtime;
  if(!runtime.validate.dependencies)throw Error('Missing genuine preparation capture');
  for(const key of ['preparationKey','preparationInput']) {
    const candidate:typeof runtime=JSON.parse(JSON.stringify(runtime));
    const dependencies=candidate.validate.dependencies;
    if(!dependencies)throw Error('Missing copied dependencies');
    Object.defineProperty(dependencies,key,{value:Reflect.get(dependencies,key),enumerable:false});
    const{digest:ignored,...body}=candidate;void ignored;
    Reflect.set(candidate,'digest',digestApplicationDeploymentValue(body));
    expect(()=>applicationProviderCallbackRuntimeDigest(candidate,f.leaf.id)).toThrow('dependencies');
  }
});


it('keeps proxy rejection at the Node Source-reproof owner before traps or Source reads',()=>{
  const {runtime}=preparedFixture(),callback=runtime.validate,dependencies=callback.dependencies;
  if(!dependencies?.preparationInput)throw Error('Missing actual serializer resolver input');
  expect(verifyApplicationCallbackDependencyPreparation(callback)).toEqual(dependencies);
  let traps=0,sourceReads=0;
  const trap=()=>{traps++;throw Error('MUST_NOT_INVOKE_PROXY_TRAP');};
  const handler={get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap};
  const rootProxy=new Proxy({bindingNames:[],providerNodeIds:[]},handler);
  const bindingProxy=new Proxy([],handler),providerProxy=new Proxy([],handler);
  const revokedRoot=Proxy.revocable({bindingNames:[],providerNodeIds:[]},handler);revokedRoot.revoke();
  const revokedArray=Proxy.revocable([],handler);revokedArray.revoke();
  const inputs:unknown[]=[rootProxy,{bindingNames:bindingProxy,providerNodeIds:[]},
    {bindingNames:[],providerNodeIds:providerProxy},revokedRoot.proxy];
  const location={get file(){sourceReads++;return '/neutral/must-not-read.ts';},line:1,column:1};
  for(const preparationInput of inputs) {
    expect(Reflect.apply(verifyApplicationCallbackDependencyPreparation,undefined,[{...callback,location,
      dependencies:{...dependencies,preparationInput}}])).toBeUndefined();
    expect(Reflect.apply(inspectApplicationCallbackDependencyPreparation,undefined,
      [callback.source,'/neutral/must-not-read.ts',preparationInput])).toEqual({kind:'unresolved'});
  }
  // Existing Array.isArray on a revoked array throws before any proxy trap or
  // Source read. It is a closed refusal, not a new promise of an outcome code.
  const revoked={bindingNames:revokedArray.proxy,providerNodeIds:[]};
  expect(()=>Reflect.apply(verifyApplicationCallbackDependencyPreparation,undefined,[{...callback,location,
    dependencies:{...dependencies,preparationInput:revoked}}])).toThrow(TypeError);
  expect(()=>Reflect.apply(inspectApplicationCallbackDependencyPreparation,undefined,
    [callback.source,'/neutral/must-not-read.ts',revoked])).toThrow(TypeError);
  expect(traps).toBe(0);expect(sourceReads).toBe(0);
});
