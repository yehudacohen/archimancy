// Selected-graph generated source and a neutral esbuild resolution probe.
// No application, provider, credential, SQL connection or HTTP is started.
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationProviderPrivateRuntimeContract,ApplicationQueryNode } from '@archimancy/core';
import type { ApplicationPrivateIdentityRuntime } from '../src/application-private-identity.js';
import { generatedWorkflowPrivateProviderRuntime,privateProviderEffectsUseOnlyCapturedCallbacks } from '../src/application-workflows/source.js';
import { expect,it } from 'vitest';
import { composition } from '../../server/test/fixtures/m2-authenticated-query-application.js';
import { applicationImplementationConfigurationValues,applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { applicationGraphForComposition,applicationImplementationPlansForComposition } from '../src/pipeline/application-artifacts.js';
import { captureDiscoveredApplicationProfileAuthority,inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { applicationPrivateIdentityRuntime } from '../src/application-private-identity.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { generatedGatewaySource, nativeQueryPrivateProviderFilesPlugin } from '../src/application-reactive/index.js';
import { build, transform } from '../src/bundling/compiler-esbuild-api.js';
import { localQueryCallbackModuleName, localQueryMemberStartup } from '../src/application-reactive/local-query-members.js';
import { nativeQueryPrivateProviderFilesImport } from '../src/pipeline/generated-native-private-credential-reader.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';

function fixture(){
 const graph=applicationGraphForComposition(composition),plans=applicationImplementationPlansForComposition(composition),plan=plans?.plans.find(value=>value.profile.id==='local');
 if(!graph||!plan||!plans)throw Error('NEUTRAL_PLAN_REQUIRED');captureDiscoveredApplicationProfileAuthority(graph);
 const configuration=applicationImplementationConfigurationValues(plan,()=>undefined),selected=applicationImplementationGraphSelection(graph,plan,{configuration,materializeRuntimeConnections:true});
 inheritSelectedApplicationAssemblyProfileAuthority(graph,selected.graph,plan.profile.id,plans.plans.map(value=>value.profile.id),selected.bindings.map(binding=>{
  const member=plan.implementations.find(value=>value.id===binding.implementationId);if(!member)throw Error('NEUTRAL_MEMBER_REQUIRED');
  return {providerNodeId:binding.providerNodeId,bindingId:binding.bindingId,implementationId:binding.implementationId,profileDigest:plan.profile.digest,configurationDigest:member.identity.configurationDigest};
 }),plan);
 const identity=selected.graph.nodes.find(node=>node.kind==='provider'&&node.interface==='IdentityProvider'),gateway=selected.graph.nodes.find(node=>node.kind==='gateway'&&node.name==='alpha');
 if(identity?.kind!=='provider'||gateway?.kind!=='gateway')throw Error('NEUTRAL_SELECTED_NODES_REQUIRED');
 const runtime=applicationPrivateIdentityRuntime(selected.graph,identity,selected.graph.metadata.namespace??'default',gateway.id);if(!runtime)throw Error('NEUTRAL_CALLBACK_RUNTIME_REQUIRED');
 const queries=selected.graph.nodes.filter((node):node is ApplicationQueryNode=>node.kind==='query'&&gateway.queries.some(ref=>ref.nodeId===node.id));
 return {graph:selected.graph,gateway,queries,runtime,catalog:compileApplicationOperationCatalog(selected.graph)};
}
it('uses the maintained closed SQL factory for the actual selected callback-only identity leaf',()=>{
 const f=fixture();expect(f.runtime.effects.providers.length).toBeGreaterThan(0);
 expect(f.runtime.effects.providers.every(provider=>provider.branches.every(branch=>Boolean(branch.callbackRuntime)&&!branch.runtime&&!branch.postgres.length))).toBe(true);
 const source=generatedGatewaySource(f.graph,f.gateway,f.queries,[],[],f.catalog,undefined,[],'local',createApplicationRequiredNativeEnvironment(),f.runtime);
 expect(source).toContain("import { createApplicationPostgresQueryRuntime } from '@archimancy/runtime-postgres/query-runtime'");
 expect(source).not.toContain("import postgres from 'postgres'");
 expect(source).not.toContain("from 'node:fs/promises'");
 expect(source).not.toContain('requiredPrivateProviderFile(');
 expect(source).not.toContain('createPrivateProviderPostgresClient(');
 expect(source).toContain('const authenticateRequest = ');
 expect(source).toContain('captured identity callbacks violate the selected contract.');
});

function constructorBacked(f:ReturnType<typeof fixture>):ApplicationPrivateIdentityRuntime {
 const first=f.runtime.effects.providers[0],callback=first?.branches[0]?.callbackRuntime;if(!first||!callback)throw Error('NEUTRAL_CAPTURE_REQUIRED');
 const runtime:ApplicationProviderPrivateRuntimeContract={apiVersion:'archimancy.providerRuntime/v1alpha1',implementation:'neutral-private-constructor',
  construct:callback.validate,validate:callback.validate,credentials:[{alias:'token',secret:{apiVersion:'v1',kind:'Secret',name:'neutral-token'},key:'key'}],
  configuration:[],postgres:[],isolation:{secretDelivery:'readOnlyVolume',construction:'selectedWorkloadOnly',publicContractExposure:'none'}};
 // Deliberate metadata-only constructor branch, never executed or issued as a
 // plan. It tests retention of obligations, not validity of its callback body.
 return {...f.runtime,effects:{providers:[{...first,branches:[{variant:'local',runtime,postgres:[]}]}]}};
}
it('keeps constructor-backed credential/file identities on their existing SQL and file runtime',()=>{
 const f=fixture(),runtime=constructorBacked(f);expect(privateProviderEffectsUseOnlyCapturedCallbacks(runtime.effects)).toBe(false);
 const source=generatedGatewaySource(f.graph,f.gateway,f.queries,[],[],f.catalog,undefined,[],'local',createApplicationRequiredNativeEnvironment(),runtime);
 expect(source).toContain("import postgres from 'postgres'");expect(source).toContain("from 'node:fs/promises'");
 expect(source).toContain('requiredPrivateProviderFile(');expect(source).not.toContain('createPrivateProviderPostgresClient(');
 expect(source).not.toContain("import { createApplicationPostgresQueryRuntime }");
});
it('keeps the selected private-file imports in the callback module and defers gateway startup', async () => {
 const f=fixture();
 const members = new Set(f.queries.map(query => localQueryCallbackModuleName(query.id)));
 const source=generatedGatewaySource(f.graph,f.gateway,f.queries,[],[],f.catalog,undefined,[],'local',
   createApplicationRequiredNativeEnvironment(),constructorBacked(f),true,members);
 const output = await transform(source, { loader: 'ts', format: 'esm' });
 const startup = output.code.indexOf('async function ' + localQueryMemberStartup);
 expect(startup).toBeGreaterThan(0);
 expect(output.code.slice(0, startup)).toContain(nativeQueryPrivateProviderFilesImport);
 expect(output.code.slice(0, startup)).not.toContain('server.listen(');
 expect(output.code.slice(startup)).toContain('server.listen(');
});
it('links the fixed private file reader through the real esbuild resolver only from its generated gateway entry', async () => {
 const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-private-files-resolver-')));
 const entry = join(root, 'gateway.generated.ts'), other = join(root, 'authored.ts');
 try {
   const source = `import ${JSON.stringify(nativeQueryPrivateProviderFilesImport)};\n`;
   await writeFile(entry, source, { mode: 0o600 });
   await writeFile(other, source, { mode: 0o600 });
   const options = { outfile: join(root, 'runtime.mjs'), format: 'esm' as const, bundle: true, write: false,
     metafile: true, logLevel: 'silent' as const, plugins: [nativeQueryPrivateProviderFilesPlugin(entry)] }; // typecast: fixed esbuild options.
   const generated = await build({ ...options, entryPoints: [entry] });
   expect(Object.values(generated.metafile?.outputs ?? {}).flatMap(output => output.imports)).toEqual([
     { path: nativeQueryPrivateProviderFilesImport, kind: 'import-statement', external: true },
   ]);
   await expect(build({ ...options, entryPoints: [other] })).rejects.toThrow('Could not resolve');
 } finally {
   await rm(root, { recursive: true, force: true });
 }
});
it.each(['empty-providers','empty-branches','missing-capture','postgres','dependency','mixed-constructor','callback-and-constructor'] as const)('does not select the callback leaf branch for %s obligations',mode=>{
 const f=fixture(),provider=f.runtime.effects.providers[0],branch=provider?.branches[0];if(!provider||!branch)throw Error('NEUTRAL_CAPTURE_REQUIRED');
 const {callbackRuntime:_callback,...withoutCapture}=branch;void _callback;
 const constructorRuntime=constructorBacked(f).effects.providers[0]?.branches[0]?.runtime;if(!constructorRuntime)throw Error('NEUTRAL_CONSTRUCTOR_REQUIRED');
 const effects=mode==='empty-providers'?{providers:[]}:mode==='empty-branches'?{providers:[{...provider,branches:[]}]}:
  mode==='missing-capture'?{providers:[{...provider,branches:[withoutCapture]}]}:
  mode==='postgres'?{providers:[{...provider,branches:[{...branch,postgres:[{alias:'neutral',provider:provider.provider,database:'neutral'}]}]}]}:
  mode==='dependency'?{providers:[{...provider,dependencies:[{edgeId:'neutral',slot:'dependency',implementationId:'neutral',operations:['read']}]}]}:
  mode==='callback-and-constructor'?{providers:[{...provider,branches:[{...branch,runtime:constructorRuntime}]}]}:
  {providers:[{...provider,branches:[branch,...constructorBacked(f).effects.providers.flatMap(row=>row.branches)]}]};
 expect(privateProviderEffectsUseOnlyCapturedCallbacks(effects)).toBe(false);
});
it('emits only the unchanged selected callback constructors, validators and variant switch for callback leaves',()=>{
 const f=fixture(),source=generatedWorkflowPrivateProviderRuntime({privateProviderEffects:f.runtime.effects,worker:{deployment:{taskSlots:2}}},{role:'reactive',nodeId:f.gateway.id});
 expect(privateProviderEffectsUseOnlyCapturedCallbacks(f.runtime.effects)).toBe(true);
 expect(source).toContain("requiredEnv('ARCHIMANCY_PROFILE_VARIANT')");expect(source).toContain('case "local":');
 expect(source).toContain("observePrivateProviderStartup('private-constructor'");
 expect(source).toContain('captured identity callbacks violate the selected contract.');
 for(const helper of ['requiredPrivateProviderFile','privateProviderConfigurationFromFile','createPrivateProviderPostgresClient','readFile(','node:fs','node:path'])expect(source).not.toContain(helper);
 expect(source).toContain('const providerPrivateSqlClients = [];');expect(source).toContain('const privateProviderFileWatches = new Map();');
});
it('does not extend the closed query factory to non-Local targets',()=>{
 const f=fixture();
 const source=generatedGatewaySource(f.graph,f.gateway,f.queries,[],[],f.catalog,undefined,[],'kubernetes',createApplicationRequiredNativeEnvironment(),f.runtime);
 expect(source).toContain("import postgres from 'postgres'");expect(source).not.toContain("import { createApplicationPostgresQueryRuntime }");
});
