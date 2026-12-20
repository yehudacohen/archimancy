import {beforeEach,it,expect,vi} from 'vitest';
import {createHash} from 'node:crypto';
// In-memory hook/import adapters ONLY. These tests will not import a vendor API,
// register real Node hooks, start a Worker/helper or issue a process/loader grant.
interface FixtureState {artifact:object;use:object;hooks:unknown;proofs:number;releases:number;imports:number;loaded:boolean;raw:string;version:string;failCurrent:boolean;retireFails:boolean;retired:number;api:unknown;}
const f=vi.hoisted<FixtureState>(()=>({artifact:Object.freeze({neutral:true}),use:Object.freeze({kind:'compiler-owned-toolchain-use'}),hooks:undefined,proofs:0,releases:0,imports:0,loaded:true,raw:'neutral-api-source',version:'1',failCurrent:false,retireFails:false,retired:0,api:undefined}));
vi.mock('../src/bundling/compiler-owned-toolchain-artifact.js',()=>({
 retainCompilerOwnedToolchain(value:unknown){if(value!==f.artifact)throw Error('UNISSUED');return f.use;},
 reproveCompilerOwnedToolchain:async()=>({apiEntrypoint:'/neutral/private/node_modules/esbuild/lib/main.js',originalApiEntrypoint:'/neutral/install/vendor/esbuild/lib/main.js',originalNativePath:'/neutral/install/vendor/platform/bin/esbuild',executable:'/neutral/private/node_modules/platform/bin/esbuild',apiDigest:'sha256:'+createHash('sha256').update('neutral-api-source').digest('hex'),digest:'sha256:'+'b'.repeat(64),version:'1',currentnessDigest:'sha256:'+'a'.repeat(64)}),
 assertCompilerOwnedToolchainCurrentSync(){f.proofs++;if(f.failCurrent)throw Error('CHANGED');},
 releaseCompilerOwnedToolchain(){f.releases++;},
}));
vi.mock('node:module',()=>({
 createRequire:()=>({cache:{}}),isBuiltin:(url:string)=>url.startsWith('node:'),
 registerHooks(hooks:unknown){f.hooks=hooks;return {deregister(){f.retired++;if(f.retireFails)throw Error('RETIRE_FAILED');}};},
}));
vi.mock('../src/bundling/compiler-owned-api-import.js',()=>({importCompilerOwnedApi:async()=>{f.imports++;if(f.loaded){const hooks=f.hooks;if(!hooks||typeof hooks!=='object')throw Error('NEUTRAL_HOOK_REQUIRED');const load=Reflect.get(hooks,'load');load('file:///neutral/private/node_modules/esbuild/lib/main.js',{},()=>({format:'commonjs',source:f.raw}));}return f.api;}}));
beforeEach(()=>{vi.resetModules();f.hooks=undefined;f.proofs=0;f.releases=0;f.imports=0;f.loaded=true;f.raw='neutral-api-source';f.version='1';f.failCurrent=false;f.retireFails=false;f.retired=0;f.api={version:'1',build:vi.fn(async()=>({errors:[],warnings:[]})),transform:vi.fn(async()=>({code:'ok',map:'',warnings:[]})),transformSync:vi.fn(()=>({code:'ok',map:'',warnings:[]})),context:vi.fn(async()=>({rebuild:async()=>({errors:[],warnings:[]}),cancel:async()=>{},dispose:async()=>{}}))};});
// static-import-exception: loaded after this test's mocks and module state are in place.
async function module(){return import('../src/bundling/compiler-owned-api-port.js');}
it('rejects an unissued artifact before executable import',async()=>{const m=await module();await expect(m.openCompilerOwnedApiPort({})).rejects.toThrow();expect(f.imports).toBe(0);});
it('requires an actual observed source packet instead of treating cached metadata as loaded bytes',async()=>{f.loaded=false;const m=await module();await expect(m.openCompilerOwnedApiPort(f.artifact)).rejects.toThrow('check=cache');expect(f.retired).toBe(1);expect(f.releases).toBe(1);});
it('refuses changed observed API source',async()=>{f.raw='wrong';const m=await module();await expect(m.openCompilerOwnedApiPort(f.artifact)).rejects.toThrow('check=source');expect(f.retired).toBe(1);});
it('refuses uncertain hook retirement and retains its use for process custody',async()=>{f.retireFails=true;const m=await module();await expect(m.openCompilerOwnedApiPort(f.artifact)).rejects.toThrow('check=retirement');expect(f.releases).toBe(0);});
it('proves before and after each owned sync transform',async()=>{const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact),before=f.proofs;m.transformWithCompilerOwnedApiSync(port,'x');expect(f.proofs-before).toBe(2);await m.closeCompilerOwnedApiPort(port);});
it('keeps owned selection sticky after close and never permits original fallback',async()=>{const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);await m.closeCompilerOwnedApiPort(port);expect(()=>m.currentCompilerOwnedApiPort()).toThrow('check=closed');expect(()=>m.claimOriginalCompilerApi()).toThrow('check=closed');});
it('refuses owned initialization after the original API was used',async()=>{const m=await module();m.claimOriginalCompilerApi();await expect(m.openCompilerOwnedApiPort(f.artifact)).rejects.toThrow('check=busy');expect(f.imports).toBe(0);});
it('withholds an API call when original currentness fails',async()=>{const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);f.failCurrent=true;expect(()=>m.transformWithCompilerOwnedApiSync(port,'x')).toThrow('check=currentness');await m.closeCompilerOwnedApiPort(port);});
it('matches a current owned supplier before compilation to the completed build', async () => {
 const m = await module(), port = await m.openCompilerOwnedApiPort(f.artifact), before = f.proofs;
 const supplier = m.reproveCompilerOwnedBuildSupplier(port);
 expect(supplier).toEqual({
  version: '1',
  apiDigest: 'sha256:' + createHash('sha256').update('neutral-api-source').digest('hex'),
  executableDigest: 'sha256:' + 'b'.repeat(64),
 });
 expect(f.proofs - before).toBe(1);
 expect(() => m.reproveCompilerOwnedBuildSupplier({ ...port })).toThrow('check=closed');
 const result = await m.buildWithCompilerOwnedApi(port, {});
 expect(m.compilerOwnedBuildSupplier(result)).toBe(supplier);
 expect(f.proofs - before).toBe(3);
 expect(m.compilerOwnedBuildSupplier({ ...result })).toBeUndefined();
 await m.closeCompilerOwnedApiPort(port);
 expect(m.compilerOwnedBuildSupplier(result)).toBeUndefined();
 expect(() => m.reproveCompilerOwnedBuildSupplier(port)).toThrow('check=closed');
});
it('latches a failed supplier currentness proof even after the input is restored', async () => {
 const m = await module(), port = await m.openCompilerOwnedApiPort(f.artifact);
 const result = await m.buildWithCompilerOwnedApi(port, {});
 f.failCurrent = true;
 expect(() => m.reproveCompilerOwnedBuildSupplier(port)).toThrow('check=currentness');
 f.failCurrent = false;
 expect(m.compilerOwnedBuildSupplier(result)).toBeUndefined();
 expect(() => m.reproveCompilerOwnedBuildSupplier(port)).toThrow('check=closed');
 await m.closeCompilerOwnedApiPort(port);
});
it('joins an accepted async call on close and refuses a new call immediately',async()=>{
 let finish:((value:{errors:never[];warnings:never[]})=>void)|undefined;
 const pending=new Promise<{errors:never[];warnings:never[]}>(resolve=>{finish=resolve;});
 f.api={version:'1',build:()=>pending,transform:async()=>({code:'ok'}),transformSync:()=>({code:'ok'}),context:async()=>({})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact),call=m.buildWithCompilerOwnedApi(port,{});let closed=false;
 const closing=m.closeCompilerOwnedApiPort(port).then(()=>{closed=true;});await Promise.resolve();expect(closed).toBe(false);expect(f.releases).toBe(0);
 await expect(m.buildWithCompilerOwnedApi(port,{})).rejects.toThrow('check=closed');if(!finish)throw Error('NEUTRAL_COMPLETION_REQUIRED');finish({errors:[],warnings:[]});await call;await closing;expect(f.releases).toBe(1);
});
it('holds the port through an owned context and joins rebuild before disposal',async()=>{
 let finish:((value:{errors:never[];warnings:never[]})=>void)|undefined;const pending=new Promise<{errors:never[];warnings:never[]}>(resolve=>{finish=resolve;});const dispose=vi.fn(async()=>{});
 f.api={version:'1',build:async()=>({errors:[],warnings:[]}),transform:async()=>({code:'ok'}),transformSync:()=>({code:'ok'}),context:async()=>({rebuild:()=>pending,cancel:async()=>{},dispose})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact),context=await m.contextWithCompilerOwnedApi(port,{}),call=context.rebuild();
 let closed=false;const closing=m.closeCompilerOwnedApiPort(port).then(()=>{closed=true;}),disposing=context.dispose();await Promise.resolve();expect(dispose).not.toHaveBeenCalled();expect(closed).toBe(false);
 if(!finish)throw Error('NEUTRAL_COMPLETION_REQUIRED');finish({errors:[],warnings:[]});await call;await disposing;await closing;expect(dispose).toHaveBeenCalledTimes(1);expect(f.releases).toBe(1);
});
it('does not enable watch or serving through the owned context',async()=>{
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact),context=await m.contextWithCompilerOwnedApi(port,{});
 await expect(context.watch()).rejects.toThrow('check=unsupported');await expect(context.serve({})).rejects.toThrow('check=unsupported');await context.dispose();await m.closeCompilerOwnedApiPort(port);
});
it('does not hide failure of the after-proof when an operation itself rejects',async()=>{
 f.api={version:'1',build:async()=>{f.failCurrent=true;throw Error('NEUTRAL_BUILD_FAILED');},transform:async()=>({code:'ok'}),transformSync:()=>({code:'ok'}),context:async()=>({})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);await expect(m.buildWithCompilerOwnedApi(port,{})).rejects.toBeInstanceOf(AggregateError);expect(()=>m.currentCompilerOwnedApiPort()).toThrow('check=closed');await m.closeCompilerOwnedApiPort(port);
});

it('asks only the genuine library to stop, disables new work, and leaves release for a separately joined issuer',async()=>{
 const stop=vi.fn();f.api={version:'1',build:async()=>({}),transform:async()=>({}),transformSync:()=>({}),context:async()=>({}),stop};const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);
 await m.stopCompilerOwnedApiService(port);expect(stop).toHaveBeenCalledTimes(1);expect(f.releases).toBe(0);await expect(m.buildWithCompilerOwnedApi(port,{})).rejects.toThrow('check=closed');await m.closeCompilerOwnedApiPort(port);expect(f.releases).toBe(1);
});
it('does not claim a missing stop method is retirement or release',async()=>{const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);await expect(m.stopCompilerOwnedApiService(port)).rejects.toThrow('check=api');expect(f.releases).toBe(0);await m.closeCompilerOwnedApiPort(port);});
it('does not release a use when the genuine stop throws',async()=>{f.api={version:'1',build:async()=>({}),transform:async()=>({}),transformSync:()=>({}),context:async()=>({}),stop(){throw Error('NEUTRAL_STOP_FAILED');}};const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);await expect(m.stopCompilerOwnedApiService(port)).rejects.toThrow('NEUTRAL_STOP_FAILED');expect(f.releases).toBe(0);});

it('awaits asynchronous genuine stop failure and preserves the retained use',async()=>{let reject:((reason:Error)=>void)|undefined;const pending=new Promise<void>((_,fail)=>{reject=fail;});f.api={version:'1',build:async()=>({}),transform:async()=>({}),transformSync:()=>({}),context:async()=>({}),stop:()=>pending};const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);let ended=false;const stopping=m.stopCompilerOwnedApiService(port).finally(()=>{ended=true;});await Promise.resolve();expect(ended).toBe(false);if(!reject)throw Error('NEUTRAL_STOP_REQUIRED');reject(Error('NEUTRAL_ASYNC_STOP_FAILURE'));await expect(stopping).rejects.toThrow('NEUTRAL_ASYNC_STOP_FAILURE');expect(f.releases).toBe(0);});

it('binds failed build context to the already-issued executable without changing the error or proofs',async()=>{
 const cause=Object.assign(new Error('PRIVATE_BUILD'),{code:'EPERM',syscall:'spawn /neutral/private/node_modules/platform/bin/esbuild',path:'/neutral/private/node_modules/platform/bin/esbuild'});
 const build=vi.fn(async()=>{throw cause;});f.api={version:'1',build,transform:async()=>({}),transformSync:()=>({}),context:async()=>({})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact),before=f.proofs;
 await expect(m.buildWithCompilerOwnedApi(port,{})).rejects.toBe(cause);
 expect(build).toHaveBeenCalledTimes(1);expect(f.proofs-before).toBe(2);
 // static-import-exception: loaded after this test's mocks and module state are in place.
 const {projectCompilerBundleFailure}=await import('../src/bundling/compiler-bundle-failure-observation.js');
 expect(projectCompilerBundleFailure(cause).ownedBuild).toEqual({origin:'owned-api-build',syscall:'spawn',nativeTargetMatched:true,messageCategory:'unclassified',messagePrefixTruncated:false,envelope:'operation',operationRuntimeCode:'EPERM',diagnosticOnly:true,classificationAuthoritative:false});
 expect(JSON.stringify(projectCompilerBundleFailure(cause))).not.toContain('PRIVATE');
 await m.closeCompilerOwnedApiPort(port);expect(f.releases).toBe(1);
});
it('records a different build target as diagnostic false without authorizing a fallback',async()=>{
 const cause=Object.assign(new Error('PRIVATE'),{code:'EPERM',syscall:'spawn /PRIVATE_OTHER'});
 f.api={version:'1',build:async()=>{throw cause;},transform:async()=>({}),transformSync:()=>({}),context:async()=>({})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);await expect(m.buildWithCompilerOwnedApi(port,{})).rejects.toBe(cause);
 // static-import-exception: loaded after this test's mocks and module state are in place.
 const {projectCompilerBundleFailure}=await import('../src/bundling/compiler-bundle-failure-observation.js');
 expect(projectCompilerBundleFailure(cause).ownedBuild?.nativeTargetMatched).toBe(false);
 await m.closeCompilerOwnedApiPort(port);expect(()=>m.claimOriginalCompilerApi()).toThrow('check=closed');
});
it('does not tag a call blocked before invocation by currentness',async()=>{
 const cause=Object.assign(new Error('PRIVATE'),{code:'EPERM',syscall:'spawn /neutral/private/node_modules/platform/bin/esbuild'});
 const build=vi.fn(async()=>{f.failCurrent=true;throw cause;});f.api={version:'1',build,transform:async()=>({}),transformSync:()=>({}),context:async()=>({})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);
 // static-import-exception: loaded after this test's mocks and module state are in place.
 const {projectCompilerBundleFailure}=await import('../src/bundling/compiler-bundle-failure-observation.js');
 f.failCurrent=true;await expect(m.buildWithCompilerOwnedApi(port,{})).rejects.toThrow('check=currentness');expect(build).not.toHaveBeenCalled();expect(projectCompilerBundleFailure(cause).ownedBuild).toBeNull();
 await m.closeCompilerOwnedApiPort(port);
});
it('preserves the currentness aggregate while carrying only previously issued operation DATA',async()=>{
 const cause=Object.assign(new Error('PRIVATE'),{code:'EPERM',syscall:'spawn /neutral/private/node_modules/platform/bin/esbuild'});
 f.api={version:'1',build:async()=>{f.failCurrent=true;throw cause;},transform:async()=>({}),transformSync:()=>({}),context:async()=>({})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);
 const failure:unknown=await m.buildWithCompilerOwnedApi(port,{}).then(()=>undefined,(error:unknown)=>error);
 expect(failure).toBeInstanceOf(AggregateError);
 // static-import-exception: loaded after this test's mocks and module state are in place.
 const {projectCompilerBundleFailure}=await import('../src/bundling/compiler-bundle-failure-observation.js');
 expect(projectCompilerBundleFailure(failure).ownedBuild).toMatchObject({origin:'owned-api-build',envelope:'operation-and-currentness',operationRuntimeCode:'EPERM',nativeTargetMatched:true,diagnosticOnly:true,classificationAuthoritative:false});expect(projectCompilerBundleFailure(cause).ownedBuild?.nativeTargetMatched).toBe(true);
 expect(failure).toHaveProperty('message','COMPILER_OWNED_API_UNAVAILABLE check=currentness');if(!(failure instanceof AggregateError))throw Error('NEUTRAL_AGGREGATE_REQUIRED');expect(failure.errors[0]).toBe(cause);expect(failure.errors[1]).toHaveProperty('message','COMPILER_OWNED_API_UNAVAILABLE check=currentness');
 await m.closeCompilerOwnedApiPort(port);
});


it('preserves the actual owned build rejection while attaching only a bounded message category',async()=>{
 const cause=new Error('Build failed with 1 error:\n/PRIVATE/input.js:1:1: ERROR: Could not resolve "PRIVATE_MODULE"');
 const build=vi.fn(async()=>{throw cause;});f.api={version:'1',build,transform:async()=>({}),transformSync:()=>({}),context:async()=>({})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact),before=f.proofs;
 await expect(m.buildWithCompilerOwnedApi(port,{})).rejects.toBe(cause);
 // static-import-exception: loaded after this test's mocks and module state are in place.
 const {projectCompilerBundleFailure}=await import('../src/bundling/compiler-bundle-failure-observation.js');
 const row=projectCompilerBundleFailure(cause);expect(row.ownedBuild?.messageCategory).toBe('resolution');expect(row.ownedBuild?.messagePrefixTruncated).toBe(false);
 expect(JSON.stringify(row)).not.toContain('PRIVATE');expect(f.proofs-before).toBe(2);expect(build).toHaveBeenCalledTimes(1);
 await m.closeCompilerOwnedApiPort(port);expect(f.releases).toBe(1);
});


it('preserves both real owned-build and after-currentness failures with distinct diagnostic envelopes',async()=>{
 const cause=Object.assign(new Error(['Build failed with 1 error:','error: Could not resolve "PRIVATE"'].join(String.fromCharCode(10))),{code:'EPERM'});
 f.api={version:'1',build:async()=>{f.failCurrent=true;throw cause;},transform:async()=>({}),transformSync:()=>({}),context:async()=>({})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact),before=f.proofs;let caught:unknown;
 try{await m.buildWithCompilerOwnedApi(port,{});}catch(error){caught=error;}
 expect(caught).toBeInstanceOf(AggregateError);if(!(caught instanceof AggregateError))throw Error('NEUTRAL_AGGREGATE_REQUIRED');
 expect(caught.errors[0]).toBe(cause);expect(caught.errors[1]).toHaveProperty('message','COMPILER_OWNED_API_UNAVAILABLE check=currentness');
 // static-import-exception: loaded after this test's mocks and module state are in place.
 const {projectCompilerBundleFailure}=await import('../src/bundling/compiler-bundle-failure-observation.js');const row=projectCompilerBundleFailure(caught);
 expect(row.runtimeCode).toBeNull();expect(row.ownedBuild?.operationRuntimeCode).toBe('EPERM');expect(row.ownedBuild?.envelope).toBe('operation-and-currentness');
 expect(row.ownedBuild?.messageCategory).toBe('resolution');expect(f.proofs-before).toBe(2);expect(JSON.stringify(row)).not.toContain('PRIVATE');
 expect(()=>m.currentCompilerOwnedApiPort()).toThrow('check=closed');await m.closeCompilerOwnedApiPort(port);expect(f.releases).toBe(1);
});
it('does not copy a previously tagged build error onto a different transform operation aggregate',async()=>{
 const cause=new Error('PRIVATE');
 f.api={version:'1',build:async()=>{throw cause;},transform:async()=>{f.failCurrent=true;throw cause;},transformSync:()=>({}),context:async()=>({})};
 const m=await module(),port=await m.openCompilerOwnedApiPort(f.artifact);await expect(m.buildWithCompilerOwnedApi(port,{})).rejects.toBe(cause);
 let caught:unknown;try{await m.transformWithCompilerOwnedApi(port,'neutral');}catch(error){caught=error;}
 // static-import-exception: loaded after this test's mocks and module state are in place.
 expect(caught).toBeInstanceOf(AggregateError);const {projectCompilerBundleFailure}=await import('../src/bundling/compiler-bundle-failure-observation.js');
 expect(projectCompilerBundleFailure(caught).ownedBuild).toBeNull();expect(projectCompilerBundleFailure(cause).ownedBuild?.envelope).toBe('operation');
 await m.closeCompilerOwnedApiPort(port);expect(f.releases).toBe(1);
});
