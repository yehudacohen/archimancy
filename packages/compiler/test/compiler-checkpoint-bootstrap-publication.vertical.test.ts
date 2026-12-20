import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
// Pure producer-output and builtin-require policy. No esbuild, file publisher,
// Node hooks, installed program, native helper or child is called.
import {expect,it} from 'vitest';
import {isBuiltin} from 'node:module';
import {createHash} from 'node:crypto';
interface Producer {
 compilerCheckpointCommonJsLocation(url:string,convert:(url:string)=>string,parent:(path:string)=>string):{readonly filename:string;readonly dirname:string};
 readonly compilerCheckpointBootstrapGuard:{readonly banner:string;readonly footer:string};
 compilerCheckpointBuiltinRequire(specifier:unknown,load:(name:string)=>unknown,builtin:(name:string)=>boolean,refuse:()=>void):unknown;
 inspectCompilerCheckpointBootstrapOutput(value:unknown,path:string):{readonly bytes:number;readonly inputs:number;readonly guardedOptionalRequires:number};
}
// Trusted test import namespace: Vitest exposes its exports through getters.
// No caller publication or production decoder uses this recognition helper.
const own=(value:unknown,key:string)=>value&&typeof value==='object'?Reflect.get(value,key):undefined;
function isProducer(value:unknown):value is Producer{const guard=own(value,'compilerCheckpointBootstrapGuard');return typeof own(value,'compilerCheckpointCommonJsLocation')==='function'&&typeof own(value,'compilerCheckpointBuiltinRequire')==='function'&&typeof own(value,'inspectCompilerCheckpointBootstrapOutput')==='function'&&typeof own(guard,'banner')==='string'&&typeof own(guard,'footer')==='string';}
// static-import-exception: loaded inside this test's isolated scope.
const value:unknown=await import(new URL('../../../scripts/compiler-checkpoint-bootstrap-publication.mjs',import.meta.url).href);if(!isProducer(value))throw Error('NEUTRAL_PRODUCER_API_REQUIRED');const producer=value;
function result(){const guard=producer.compilerCheckpointBootstrapGuard,contents=new TextEncoder().encode(guard.banner+'\nexport function prepareCompilerExecutionUnitCheckpointCore(){}\n'+guard.footer+'\n');return {outputFiles:[{path:'/neutral/bootstrap.mjs',contents}],metafile:{inputs:{'neutral-core.js':{}},outputs:{'/neutral/bootstrap.mjs':{imports:[{path:'node:fs',kind:'import-statement',external:true}]}}}};}
it('accepts only one bounded guarded program and builtin executable externals',()=>{const output=result();expect(producer.inspectCompilerCheckpointBootstrapOutput(output,'/neutral/bootstrap.mjs')).toEqual({bytes:output.outputFiles[0]?.contents.byteLength,sha256:'sha256:'+createHash('sha256').update(output.outputFiles[0]?.contents??new Uint8Array()).digest('hex'),inputs:1,guardedOptionalRequires:0});});
const guardParts:readonly('banner'|'footer')[]=['banner','footer'];
it.each(guardParts)('guard-removal control refuses a missing %s before publication',kind=>{const output=result(),text=new TextDecoder().decode(output.outputFiles[0]?.contents),guard=producer.compilerCheckpointBootstrapGuard[kind];if(!output.outputFiles[0])throw Error('NEUTRAL_OUTPUT_REQUIRED');output.outputFiles[0].contents=new TextEncoder().encode(text.replace(guard,''));expect(()=>producer.inspectCompilerCheckpointBootstrapOutput(output,'/neutral/bootstrap.mjs')).toThrow('check=guard');});
it.each(['import-statement','dynamic-import'])('refuses an executable nonbuiltin %s external',kind=>{const output=result();output.metafile.outputs['/neutral/bootstrap.mjs'].imports=[{path:'neutral-unknown',kind,external:true}];expect(()=>producer.inspectCompilerCheckpointBootstrapOutput(output,'/neutral/bootstrap.mjs')).toThrow('check=external');});
it('counts optional require branches only under the actual builtin-only generated guard',()=>{const output=result();output.metafile.outputs['/neutral/bootstrap.mjs'].imports=[{path:'neutral-optional',kind:'require-call',external:true}];expect(producer.inspectCompilerCheckpointBootstrapOutput(output,'/neutral/bootstrap.mjs').guardedOptionalRequires).toBe(1);});
it.each([null,'esbuild','neutral-cached-module',{},'./outside.js'])('rejects nonbuiltin %j before native require or its module cache',specifier=>{let calls=0,refused=false;expect(()=>producer.compilerCheckpointBuiltinRequire(specifier,()=>{calls++;return 'UNSAFE';},isBuiltin,()=>{refused=true;})).toThrow('check=external');expect([calls,refused]).toEqual([0,true]);});
it('passes only builtin names to the native require bridge without a refusal',()=>{const calls:string[]=[];let refused=false;expect(producer.compilerCheckpointBuiltinRequire('node:fs',name=>{calls.push(name);return 'NEUTRAL_BUILTIN';},isBuiltin,()=>{refused=true;})).toBe('NEUTRAL_BUILTIN');expect(calls).toEqual(['node:fs']);expect(refused).toBe(false);});
it('refuses a different output path, missing/multiple outputs and a missing metafile',()=>{const output=result();for(const bad of [{...output,outputFiles:[]},{...output,outputFiles:[...output.outputFiles,...output.outputFiles]},{...output,metafile:undefined}])expect(()=>producer.inspectCompilerCheckpointBootstrapOutput(bad,'/neutral/bootstrap.mjs')).toThrow();expect(()=>producer.inspectCompilerCheckpointBootstrapOutput(output,'/neutral/other.mjs')).toThrow('check=capacity');});

it('binds CommonJS filename/dirname to the exact own bootstrap URL without opening it',()=>{const url='file:///private/tmp/neutral%20compiler/bootstrap.mjs',location=producer.compilerCheckpointCommonJsLocation(url,fileURLToPath,dirname);expect(location).toEqual({filename:'/private/tmp/neutral compiler/bootstrap.mjs',dirname:'/private/tmp/neutral compiler'});expect(Object.isFrozen(location)).toBe(true);expect(producer.compilerCheckpointBootstrapGuard.banner).toContain(producer.compilerCheckpointCommonJsLocation.toString());expect(producer.compilerCheckpointBootstrapGuard.banner).toContain('var __filename=__checkpointLocation.filename,__dirname=__checkpointLocation.dirname;');});
