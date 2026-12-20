// Actual Node package metadata resolution, inert esbuild callback only.
import {createRequire} from 'node:module';
import type {OnResolveArgs,OnResolveOptions,PluginBuild} from 'esbuild';
import {expect,it,vi} from 'vitest';
import {compilerOwnedDiscoveryDependenciesPlugin} from '../src/pipeline/entrypoint-discovery-plugin.js';
const args=(path:string):OnResolveArgs=>({path,importer:'',namespace:'file',resolveDir:'',kind:'import-statement',pluginData:undefined,with:{}});
function fixture(){
 let callback:Parameters<PluginBuild['onResolve']>[1]|undefined;
 const resolve=vi.fn(async()=>{throw Error('MUST_NOT_DELEGATE_COMPILER_TO_SOURCE_ALIAS');});
 Reflect.apply(compilerOwnedDiscoveryDependenciesPlugin().setup,undefined,[{onResolve(_options:OnResolveOptions,handler:Parameters<PluginBuild['onResolve']>[1]){callback=handler;},resolve}]);
 if(!callback)throw Error('RESOLVER_NOT_REGISTERED');return {callback,resolve};
}
it.each(['@archimancy/compiler','@archimancy/compiler/kubernetes-schema'])('anchors %s to the real published self export before workspace aliases',async specifier=>{
 const f=fixture(),expected=createRequire(import.meta.url).resolve(specifier);expect(expected).toMatch(/\/compiler\/dist\/.*\.js$/u);
 await expect(f.callback(args(specifier))).resolves.toEqual({path:expected,external:true});expect(f.resolve).not.toHaveBeenCalled();
});
it('refuses an unexported compiler helper with a closed diagnostic',async()=>{
 const f=fixture();await expect(f.callback(args('@archimancy/compiler/unpublished-private-helper'))).resolves.toEqual({errors:[{text:'COMPILER_OWNED_DISCOVERY_DEPENDENCY_UNRESOLVED'}]});expect(f.resolve).not.toHaveBeenCalled();
});
