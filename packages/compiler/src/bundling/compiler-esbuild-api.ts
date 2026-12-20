import {createRequire} from 'node:module';
import type {build as EsbuildBuild,transform as EsbuildTransform,transformSync as EsbuildTransformSync,context as EsbuildContext,BuildOptions,BuildResult,TransformOptions,TransformResult,BuildContext} from 'esbuild';
/** Draft only: the nominal port module must issue every selected binding. */
import {claimOriginalCompilerApi,currentCompilerOwnedApiPort,buildWithCompilerOwnedApi,transformWithCompilerOwnedApi,transformWithCompilerOwnedApiSync,contextWithCompilerOwnedApi} from './compiler-owned-api-port.js';
const lookup=createRequire(import.meta.url);
type Library={readonly build:typeof EsbuildBuild;readonly transform:typeof EsbuildTransform;readonly transformSync:typeof EsbuildTransformSync;readonly context:typeof EsbuildContext};
let fallback:Library|undefined;
function isLibrary(value:unknown):value is Library {
 const own=(key:string)=>value&&typeof value==='object'?Reflect.get(value,key):undefined;
 return ['build','transform','transformSync','context'].every(key=>typeof own(key)==='function');
}
function original():Library {
 // Original workspace/cold behavior only; the v2 entry must select its genuine
 // private port before loading this facade. No caller path or ENV selector.
 claimOriginalCompilerApi();if(fallback)return fallback;
 const value:unknown=lookup('esbuild');
 if(!isLibrary(value))throw new Error('COMPILER_OWNED_API_UNAVAILABLE check=api');
 fallback=value;return value;
}
export function build<T extends BuildOptions>(options:T&{[K in Exclude<keyof T,keyof BuildOptions>]:never}):Promise<BuildResult<T>> {
 const port=currentCompilerOwnedApiPort();return port?buildWithCompilerOwnedApi(port,options):original().build<T>(options);
}
export function transform(input:string|Uint8Array,options?:TransformOptions):Promise<TransformResult> {
 const port=currentCompilerOwnedApiPort();return port?transformWithCompilerOwnedApi(port,input,options):original().transform(input,options);
}
export function transformSync(input:string|Uint8Array,options?:TransformOptions):TransformResult {
 const port=currentCompilerOwnedApiPort();return port?transformWithCompilerOwnedApiSync(port,input,options):original().transformSync(input,options);
}
export function context<T extends BuildOptions>(options:T&{[K in Exclude<keyof T,keyof BuildOptions>]:never}):Promise<BuildContext<T>> {
 const port=currentCompilerOwnedApiPort();return port?contextWithCompilerOwnedApi(port,options):original().context<T>(options);
}

export type {BuildOptions,BuildResult} from 'esbuild';
