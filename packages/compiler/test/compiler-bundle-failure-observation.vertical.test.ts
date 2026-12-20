import {expect,it} from 'vitest';
import {projectCompilerBundleFailure,rememberCompilerOwnedBuildFailure,rememberCompilerOwnedBuildCurrentnessFailure,createCompilerCheckpointReadWitness} from '../src/bundling/compiler-bundle-failure-observation.js';
it.each(['EPERM','EACCES','ERR_INVALID_ARG_TYPE'])('keeps finite own NativeError code %s as diagnostic DATA only',code=>{
 const error=Object.defineProperty(new Error('NEUTRAL_PRIVATE_MESSAGE'), 'code',{value:code});
 const row=projectCompilerBundleFailure(error);
 expect(row).toEqual({phase:'static-bundle',nativeError:true,runtimeCode:code,ownedBuild:null,diagnosticOnly:true,classificationAuthoritative:false});
 expect(Object.isFrozen(row)).toBe(true);
 expect(JSON.stringify(row)).not.toContain('NEUTRAL_PRIVATE_MESSAGE');
});
it('does not read code/message/stack/cause/errors getters or emit their contents',()=>{
 let reads=0;const error=new Error('PRIVATE');
 for(const key of ['code','message','stack','cause','errors'])Object.defineProperty(error,key,{configurable:true,get(){reads++;throw Error('PRIVATE_GETTER');}});
 expect(projectCompilerBundleFailure(error)).toEqual({phase:'static-bundle',nativeError:true,runtimeCode:null,ownedBuild:null,diagnosticOnly:true,classificationAuthoritative:false});
 expect(reads).toBe(0);
});
it('refuses proxy traps without invoking them',()=>{
 let reads=0;const proxy=new Proxy(new Error('PRIVATE'),{get(){reads++;throw Error('PRIVATE');},getOwnPropertyDescriptor(){reads++;throw Error('PRIVATE');}});
 expect(projectCompilerBundleFailure(proxy)).toEqual({phase:'static-bundle',nativeError:false,runtimeCode:null,ownedBuild:null,diagnosticOnly:true,classificationAuthoritative:false});
 expect(reads).toBe(0);
});
it('ignores inherited, opaque and object-valued codes without coercion',()=>{
 let reads=0;const value={toString(){reads++;throw Error('PRIVATE');}};
 const inherited=Object.setPrototypeOf(new Error('PRIVATE'),Object.create(Error.prototype,{code:{value:'EPERM'}}));
 for(const error of [inherited,Object.defineProperty(new Error('PRIVATE'),'code',{value}),Object.defineProperty(new Error('PRIVATE'),'code',{value:'/PRIVATE/PATH'})])expect(projectCompilerBundleFailure(error).runtimeCode).toBeNull();
 for(const opaque of [null,'PRIVATE',{code:'EPERM'}])expect(projectCompilerBundleFailure(opaque).nativeError).toBe(false);
 expect(reads).toBe(0);
});
it('does not traverse a cause or detail error to guess a direct code',()=>{
 const inner=Object.defineProperty(new Error('PRIVATE'),'code',{value:'EPERM'});
 const outer=Object.assign(new Error('PRIVATE'),{cause:inner,errors:[{detail:inner}]});
 expect(projectCompilerBundleFailure(outer).runtimeCode).toBeNull();
 expect(JSON.stringify(projectCompilerBundleFailure(outer))).not.toContain('PRIVATE');
});

it('does not invoke an inherited value getter on an accessor descriptor',()=>{
 expect(Object.getOwnPropertyDescriptor(Object.prototype,'value')).toBeUndefined();
 let reads=0;const error=new Error('PRIVATE');
 Object.defineProperty(error,'code',Object.assign(Object.create(null),{get(){throw Error('PRIVATE_CODE_GETTER');},configurable:true}));
 const descriptor=Object.assign(Object.create(null),{get(){reads++;throw Error('PRIVATE_DESCRIPTOR_GETTER');},configurable:true});
 let row:ReturnType<typeof projectCompilerBundleFailure>|undefined;
 Object.defineProperty(Object.prototype,'value',descriptor);
 try{row=projectCompilerBundleFailure(error);}finally{Reflect.deleteProperty(Object.prototype,'value');}
 expect(reads).toBe(0);expect(row?.runtimeCode).toBeNull();
});

const ownedBuildCases:readonly (readonly [string,string|undefined,'spawn'|'spawn-sync'|'open'|'stat'|null,boolean|null])[]=[
 ['spawn /neutral/issued/esbuild','/neutral/issued/esbuild','spawn',true],
 ['spawn /PRIVATE_OTHER',undefined,'spawn',false],
 ['spawnSync /neutral/issued/esbuild',undefined,'spawn-sync',true],
 ['open','/neutral/issued/esbuild','open',true],
 ['stat','/PRIVATE_OTHER','stat',false],
 ['PRIVATE_SYSCALL',undefined,null,null],
 ['spawn /neutral/issued/esbuild','/PRIVATE_CONFLICT','spawn',null],
];
it.each(ownedBuildCases)('projects bounded owned build context without emitting its private fields (%s)',(syscall,path,operation,matched)=>{
 const error=Object.assign(new Error('PRIVATE_MESSAGE'),{code:'EPERM',syscall,...(path===undefined?{}:{path})});
 rememberCompilerOwnedBuildFailure(error,'/neutral/issued/esbuild');
 const row=projectCompilerBundleFailure(error);
 expect(row.ownedBuild).toEqual({origin:'owned-api-build',syscall:operation,nativeTargetMatched:matched,messageCategory:'unclassified',messagePrefixTruncated:false,envelope:'operation',operationRuntimeCode:'EPERM',diagnosticOnly:true,classificationAuthoritative:false});
 expect(Object.isFrozen(row.ownedBuild)).toBe(true);
 expect(JSON.stringify(row)).not.toContain('PRIVATE');expect(JSON.stringify(row)).not.toContain('/neutral/');
});
it('does not infer owned build provenance from a lookalike error',()=>{
 const error=Object.assign(new Error('PRIVATE'),{code:'EPERM',syscall:'spawn /neutral/issued/esbuild',path:'/neutral/issued/esbuild'});
 expect(projectCompilerBundleFailure(error).ownedBuild).toBeNull();
});
it('never reads syscall/path/message getters or coerces their values',()=>{
 let reads=0;const error=new Error('PRIVATE');
 for(const key of ['syscall','path','message','stack','cause','errors'])Object.defineProperty(error,key,{configurable:true,get(){reads++;throw Error('PRIVATE_GETTER');}});
 rememberCompilerOwnedBuildFailure(error,'/neutral/issued/esbuild');
 expect(projectCompilerBundleFailure(error).ownedBuild).toEqual({origin:'owned-api-build',syscall:null,nativeTargetMatched:null,messageCategory:'unavailable',messagePrefixTruncated:null,envelope:'operation',operationRuntimeCode:null,diagnosticOnly:true,classificationAuthoritative:false});expect(reads).toBe(0);
 const value={toString(){reads++;throw Error('PRIVATE_COERCION');}};
 const opaque=Object.assign(new Error('PRIVATE'),{syscall:value,path:value});rememberCompilerOwnedBuildFailure(opaque,'/neutral/issued/esbuild');
 expect(projectCompilerBundleFailure(opaque).ownedBuild?.syscall).toBeNull();expect(reads).toBe(0);
});
it('ignores inherited context and foreign/proxy errors without traps',()=>{
 let reads=0;const inherited=Object.setPrototypeOf(new Error('PRIVATE'),Object.create(Error.prototype,{syscall:{value:'spawn /neutral/issued/esbuild'},path:{value:'/neutral/issued/esbuild'}}));
 rememberCompilerOwnedBuildFailure(inherited,'/neutral/issued/esbuild');expect(projectCompilerBundleFailure(inherited).ownedBuild?.nativeTargetMatched).toBeNull();
 const proxy=new Proxy(new Error('PRIVATE'),{get(){reads++;throw Error('PRIVATE');},getOwnPropertyDescriptor(){reads++;throw Error('PRIVATE');}});
 for(const cause of [proxy,{code:'EPERM'},null]){rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');expect(projectCompilerBundleFailure(cause).ownedBuild).toBeNull();}
 expect(reads).toBe(0);
});
it('does not tag a cause through an aggregate or copy its context to another error',()=>{
 const cause=Object.assign(new Error('PRIVATE'),{syscall:'spawn /neutral/issued/esbuild'});rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');
 expect(projectCompilerBundleFailure(new AggregateError([cause],'PRIVATE')).ownedBuild).toBeNull();
 expect(projectCompilerBundleFailure(Object.assign(new Error('PRIVATE'),cause)).ownedBuild).toBeNull();
});


it.each([
 ['Build failed with 1 error:\n/PRIVATE/input.js:1:1: ERROR: Could not resolve "PRIVATE_MODULE"','resolution'],
 ['Build failed with 1 error:\n/PRIVATE/input.js:1:1: ERROR: No matching export in "PRIVATE_DESTINATION" for import "PRIVATE_MEMBER"','missing-export'],
 ['Build failed with 1 error:\nERROR: Could not read from file: /PRIVATE/input.js','file-read'],
 ['Build failed with 1 error:\nERROR: Cannot read directory /PRIVATE','file-read'],
 ['The service was stopped: PRIVATE_SERVICE','service'],
 ['The service is no longer running: PRIVATE_SERVICE','service'],
 ['Cannot start service: PRIVATE_SERVICE','service'],
 ['Invalid option PRIVATE_OPTION','options'],
 ['Invalid build flag: PRIVATE_FLAG','options'],
 ['PRIVATE_MESSAGE','unclassified'],
 ['Build failed with 2 errors:\nERROR: Could not resolve "PRIVATE"\nERROR: Cannot read file /PRIVATE','multiple'],
])('classifies a bounded issued own build message without disclosing it (%s)',(message,category)=>{
 const cause=new Error(message);rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');
 const row=projectCompilerBundleFailure(cause);
 expect(row.ownedBuild?.messageCategory).toBe(category);expect(row.ownedBuild?.messagePrefixTruncated).toBe(false);
 expect(JSON.stringify(row)).not.toContain('PRIVATE');expect(JSON.stringify(row)).not.toContain('/neutral/');
 expect(row.diagnosticOnly).toBe(true);expect(row.classificationAuthoritative).toBe(false);
});
it('does not sample past4096 code units or emit the full message length',()=>{
 const cause=new Error('x'.repeat(4096)+'ERROR: Could not resolve PRIVATE');
 rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');const row=projectCompilerBundleFailure(cause);
 expect(row.ownedBuild?.messageCategory).toBe('unclassified');expect(row.ownedBuild?.messagePrefixTruncated).toBe(true);
 expect(JSON.stringify(row)).not.toContain('PRIVATE');expect(JSON.stringify(row)).not.toContain('4096');
 const boundary=new Error('x'.repeat(4096));rememberCompilerOwnedBuildFailure(boundary,'/neutral/issued/esbuild');
 expect(projectCompilerBundleFailure(boundary).ownedBuild?.messagePrefixTruncated).toBe(false);
});
it('ignores inherited and object-valued message data without coercion',()=>{
 let reads=0;const value={toString(){reads++;throw Error('PRIVATE');}};
 const object=Object.defineProperty(new Error(),'message',{value});
 const inherited=new Error();Reflect.deleteProperty(inherited,'message');
 Object.setPrototypeOf(inherited,Object.create(Error.prototype,{message:{get(){reads++;throw Error('PRIVATE');}}}));
 for(const cause of [object,inherited]){rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');expect(projectCompilerBundleFailure(cause).ownedBuild?.messageCategory).toBe('unavailable');}
 expect(reads).toBe(0);
});
it('does not confer diagnostic provenance to a message-shaped foreign error',()=>{
 const cause=new Error('Build failed with 1 error:\nERROR: Could not resolve PRIVATE');
 expect(projectCompilerBundleFailure(cause).ownedBuild).toBeNull();
});
it('does not traverse errors/detail accessors while classifying the own data message',()=>{
 let reads=0;const cause=new Error('Build failed with 1 error:\nERROR: Could not resolve PRIVATE');
 for(const key of ['errors','detail','cause','stack'])Object.defineProperty(cause,key,{get(){reads++;throw Error('PRIVATE');},configurable:true});
 rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');
 expect(projectCompilerBundleFailure(cause).ownedBuild?.messageCategory).toBe('resolution');expect(reads).toBe(0);
});


const sdkSummary=(body:string)=>['Build failed with 1 error:',body].join(String.fromCharCode(10));
it.each([
 [sdkSummary('error: Could not resolve "PRIVATE"'),'resolution'],
 [sdkSummary('/PRIVATE/input.js:1:2: ERROR: [plugin: PRIVATE_PLUGIN] Could not resolve "PRIVATE"'),'resolution'],
 [sdkSummary('error: Could not read from file: /PRIVATE'),'file-read'],
 [sdkSummary('/PRIVATE/input.js:1:2: ERROR: [plugin: PRIVATE_PLUGIN] Cannot read file /PRIVATE'),'file-read'],
 [sdkSummary('error: Invalid option in build() call: "PRIVATE"'),'options'],
 [sdkSummary('error: "filter" must be a RegExp object'),'options'],
 [sdkSummary('error: PRIVATE_UNKNOWN'),'build-diagnostics'],
 ['[PRIVATE_PLUGIN] "onResolve" filter is not a valid Go regular expression: PRIVATE','plugin-filter'],
])('covers documented locationless/plugin summary shapes without emitting text (%s)',(message,category)=>{
 const cause=new Error(message);rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');
 const row=projectCompilerBundleFailure(cause);expect(row.ownedBuild?.messageCategory).toBe(category);
 expect(row.ownedBuild?.messagePrefixTruncated).toBe(false);expect(JSON.stringify(row)).not.toContain('PRIVATE');
});
it('counts distinct categories rather than repeated same-category diagnostic lines',()=>{
 const cause=new Error(['Build failed with 2 errors:','error: Could not resolve "PRIVATE_A"','error: Could not resolve "PRIVATE_B"'].join(String.fromCharCode(10)));
 rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');expect(projectCompilerBundleFailure(cause).ownedBuild?.messageCategory).toBe('resolution');
});
it('carries only issued operation DATA to an explicit currentness aggregate without traversing it',()=>{
 let reads=0;const cause=Object.assign(new Error(sdkSummary('error: Could not resolve "PRIVATE"')),{code:'EPERM'});
 rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');
 const aggregate=new AggregateError([],'PRIVATE_AGGREGATE');
 for(const key of ['errors','cause','message','stack'])Object.defineProperty(aggregate,key,{get(){reads++;throw Error('PRIVATE_GETTER');},configurable:true});
 rememberCompilerOwnedBuildCurrentnessFailure(aggregate,cause);const row=projectCompilerBundleFailure(aggregate);
 expect(row.runtimeCode).toBeNull();expect(row.ownedBuild?.operationRuntimeCode).toBe('EPERM');
 expect(row.ownedBuild?.envelope).toBe('operation-and-currentness');expect(row.ownedBuild?.messageCategory).toBe('resolution');
 expect(projectCompilerBundleFailure(cause).ownedBuild?.envelope).toBe('operation');expect(reads).toBe(0);
 expect(JSON.stringify(row)).not.toContain('PRIVATE');expect(Object.isFrozen(row.ownedBuild)).toBe(true);
});
it('does not infer operation context from copied fields, unissued causes or proxy targets',()=>{
 const cause=new Error('PRIVATE'),aggregate=new AggregateError([cause],'PRIVATE');
 rememberCompilerOwnedBuildCurrentnessFailure(aggregate,cause);expect(projectCompilerBundleFailure(aggregate).ownedBuild).toBeNull();
 rememberCompilerOwnedBuildFailure(cause,'/neutral/issued/esbuild');
 let traps=0;const proxy=new Proxy(aggregate,{get(){traps++;throw Error('PRIVATE');},getOwnPropertyDescriptor(){traps++;throw Error('PRIVATE');}});
 rememberCompilerOwnedBuildCurrentnessFailure(proxy,cause);expect(projectCompilerBundleFailure(proxy).ownedBuild).toBeNull();expect(traps).toBe(0);
 expect(projectCompilerBundleFailure(Object.assign(new Error('PRIVATE'),cause)).ownedBuild).toBeNull();
});


it('observes fixed checkpoint input requests without resolving, loading or returning bytes',()=>{
 const fixed=['/neutral/cold.js','/neutral/warm.js','/neutral/discovery.js'],reads=createCompilerCheckpointReadWitness(fixed,fixed,'initial',1);
 const callbacks:{resolve?:((value:unknown)=>unknown);load?:((value:unknown)=>unknown)}={};let registrations=0;
 Reflect.apply(reads.plugin.setup,undefined,[{onResolve(options:unknown,callback:(value:unknown)=>unknown){expect(options).toHaveProperty('filter',expect.any(RegExp));callbacks.resolve=callback;registrations++;},onLoad(options:unknown,callback:(value:unknown)=>unknown){expect(options).toHaveProperty('filter',expect.any(RegExp));callbacks.load=callback;registrations++;}}]);
 for(const [index,path]of fixed.entries()){
  expect(callbacks.resolve?.({path,namespace:'file'})).toBeUndefined();expect(callbacks.load?.({path,namespace:'file'})).toBeUndefined();
  expect(index).toBeLessThan(3);
 }
 expect(callbacks.load?.({path:'/PRIVATE/transitive.js',namespace:'file'})).toBeUndefined();
 const row=reads.snapshot();expect(registrations).toBe(2);expect(row.resolveRoles).toEqual({coldEntry:1,warmEntry:1,discoveryEntry:1,literalAsset:0,other:0});
 expect(row.loadRoles).toEqual({coldEntry:1,warmEntry:1,discoveryEntry:1,literalAsset:0,other:1});expect(row.resolveRequests).toBe(3);expect(row.loadRequests).toBe(4);
 expect(row.registered).toEqual({resolve:true,load:true});expect(row.failedFileIdentified).toBe(false);expect(row.snapshotAtFailure).toBe(true);
 expect(JSON.stringify(row)).not.toContain('PRIVATE');expect(JSON.stringify(row)).not.toContain('/neutral');expect(Object.isFrozen(row.loadRoles)).toBe(true);
});
it('uses an independent bounded snapshot for each invocation and does not name a failed file',()=>{
 const fixed=['/neutral/cold.js','/neutral/warm.js','/neutral/discovery.js'],first=createCompilerCheckpointReadWitness(fixed,fixed,'initial',1),next=createCompilerCheckpointReadWitness(fixed,['/neutral/worker.js'],'literal-asset',2);
 const callbacks:((value:unknown)=>unknown)[]=[];Reflect.apply(next.plugin.setup,undefined,[{onResolve(){},onLoad(options:unknown,callback:(value:unknown)=>unknown){callbacks.push(callback);}}]);
 expect(callbacks[0]?.({path:'/neutral/worker.js',namespace:'file'})).toBeUndefined();const captured=next.snapshot();
 expect(captured.pass).toBe('literal-asset');expect(captured.invocation).toBe(2);expect(captured.loadRoles.literalAsset).toBe(1);expect(first.snapshot().loadRequests).toBe(0);
 callbacks[0]?.({path:'/PRIVATE/later.js',namespace:'file'});expect(captured.loadRequests).toBe(1);expect(next.snapshot().loadRequests).toBe(2);expect(captured.failedFileIdentified).toBe(false);
});
it('does not invoke request getters/proxy traps and keeps observation failures nonoperative',()=>{
 let reads=0;const fixed=['/neutral/cold.js','/neutral/warm.js','/neutral/discovery.js'],w=createCompilerCheckpointReadWitness(fixed,fixed,'initial',1);let load:((value:unknown)=>unknown)|undefined;
 Reflect.apply(w.plugin.setup,undefined,[{onResolve(){throw Error('PRIVATE_REGISTER');},onLoad(options:unknown,callback:(value:unknown)=>unknown){load=callback;}}]);
 const getter=Object.defineProperty({namespace:'file'},'path',{get(){reads++;throw Error('PRIVATE_GETTER');}});
 const proxy=new Proxy({},{get(){reads++;throw Error('PRIVATE_PROXY');},getOwnPropertyDescriptor(){reads++;throw Error('PRIVATE_PROXY');}});
 for(const args of [getter,proxy,{path:'/PRIVATE',namespace:'virtual'}])expect(load?.(args)).toBeUndefined();
 const row=w.snapshot();expect(reads).toBe(0);expect(row.observationLost).toBe(true);expect(row.registered).toEqual({resolve:false,load:true});expect(row.loadRoles.other).toBe(3);expect(row.failedFileIdentified).toBe(false);expect(JSON.stringify(row)).not.toContain('PRIVATE');
});
it('bounds request counters without changing a default-loader fallthrough',()=>{
 const fixed=['/neutral/cold.js','/neutral/warm.js','/neutral/discovery.js'],w=createCompilerCheckpointReadWitness(fixed,fixed,'initial',1);let load:((value:unknown)=>unknown)|undefined;
 Reflect.apply(w.plugin.setup,undefined,[{onResolve(){},onLoad(options:unknown,callback:(value:unknown)=>unknown){load=callback;}}]);
 for(let i=0;i<16386;i++)expect(load?.({path:'/PRIVATE/unknown.js',namespace:'file'})).toBeUndefined();
 const row=w.snapshot();expect(row.loadRequests).toBe(16384);expect(row.loadRoles.other).toBe(16384);expect(row.truncated).toBe(true);expect(row.failedFileIdentified).toBe(false);
});


function readErrorHarness(classify?:Parameters<typeof createCompilerCheckpointReadWitness>[4]){
 const fixed=['/neutral/cold.js','/neutral/warm.js','/neutral/discovery.js'],w=createCompilerCheckpointReadWitness(fixed,fixed,'initial',1,classify);
 let load:(value:unknown)=>unknown=()=>undefined,end:(value:unknown)=>unknown=()=>undefined;
 Reflect.apply(w.plugin.setup,undefined,[{onResolve(){},onLoad(_options:unknown,callback:(value:unknown)=>unknown){load=callback;},onEnd(callback:(value:unknown)=>unknown){end=callback;}}]);
 return {w,load:(value:unknown)=>load(value),end:(value:unknown)=>end(value)};
}
it('correlates a reported native read error to an observed request without emitting text or paths',()=>{
 const sha='sha256:'+'a'.repeat(64),h=readErrorHarness(key=>({key,role:'package-content',packageMetadataSha256:sha}));
 expect(h.load({path:'/neutral/PRIVATE-target.js',namespace:'file'})).toBeUndefined();
 let forbiddenReads=0;
 const row={pluginName:'',text:'Cannot read file "/neutral/PRIVATE-target.js": PRIVATE-OS',location:{file:'/neutral/PRIVATE-importer.js',namespace:'file'}};
 Object.defineProperties(row,{detail:{get(){forbiddenReads++;throw Error('PRIVATE');}},notes:{get(){forbiddenReads++;throw Error('PRIVATE');}}});
 expect(h.end({errors:[row]})).toBeUndefined();
 const result=h.w.readErrorSnapshot();expect(result).toMatchObject({registered:true,observed:true,errorCount:1,scanned:1,truncated:false,observationLost:false,fileLoadPathsComplete:true,trackedFileLoadPaths:1,firstReadError:{operation:'file',reportedTargetRole:'package-content',reportedPackageMetadataSha256:sha,reportedTargetWasRequested:true,importerRole:'package-content',importerPackageMetadataSha256:sha,reportedOnly:true},failedFileIdentified:false,textOrPathEmitted:false});
 expect(forbiddenReads).toBe(0);expect(JSON.stringify(result)).not.toContain('PRIVATE');expect(Object.isFrozen(result.firstReadError)).toBe(true);
});
it('distinguishes an unobserved reported read and never upgrades it to a completed read',()=>{
 const h=readErrorHarness();h.end({errors:[{pluginName:'',text:'Cannot read directory "/neutral/absent": denied',location:null}]});
 expect(h.w.readErrorSnapshot()).toMatchObject({firstReadError:{operation:'directory',reportedTargetWasRequested:false,importerRole:'absent'},failedFileIdentified:false});
});
it('rejects getter/proxy diagnostic rows without invoking traps or reading plugin-authored text',()=>{
 let traps=0;const h=readErrorHarness(),getter={pluginName:''};
 Object.defineProperty(getter,'text',{get(){traps++;throw Error('PRIVATE');}});
 const proxy=new Proxy({},{get(){traps++;throw Error('PRIVATE');},getOwnPropertyDescriptor(){traps++;throw Error('PRIVATE');}});
 const plugin={pluginName:'another-plugin'};Object.defineProperty(plugin,'text',{get(){traps++;throw Error('PRIVATE');}});
 h.end({errors:[getter,proxy,plugin]});
 expect(traps).toBe(0);expect(h.w.readErrorSnapshot()).toMatchObject({observationLost:true,firstReadError:null,scanned:3});expect(JSON.stringify(h.w.readErrorSnapshot())).not.toContain('PRIVATE');
});
it('bounds completion rows and excludes long or malformed reported targets',()=>{
 const h=readErrorHarness(),errors=Array.from({length:17},()=>({pluginName:'',text:'not a read error',location:null}));
 Object.defineProperty(errors,'16',{get(){throw Error('PRIVATE_NOT_SCANNED');}});
 h.end({errors});expect(h.w.readErrorSnapshot()).toMatchObject({errorCount:17,scanned:16,truncated:true,firstReadError:null});
 const other=readErrorHarness();other.end({errors:[{pluginName:'',text:'Cannot read file "'+'x'.repeat(4096)+'": denied',location:null}]});
 expect(other.w.readErrorSnapshot()).toMatchObject({truncated:true,firstReadError:null});
});
it('retains first completion and immutable snapshots across duplicate and later callbacks',()=>{
 const h=readErrorHarness(),row={pluginName:'',text:'Cannot read file "/neutral/cold.js": denied',location:null};
 h.end({errors:[row]});const first=h.w.readErrorSnapshot();h.load({path:'/neutral/cold.js',namespace:'file'});h.end({errors:[]});
 expect(first.firstReadError?.reportedTargetWasRequested).toBe(false);expect(first.observationLost).toBe(false);
 expect(h.w.readErrorSnapshot()).toMatchObject({observationLost:true,errorCount:1,firstReadError:{reportedTargetWasRequested:false}});
});
it('keeps a positive observed match but withholds negative claims after the file-path registry cap',()=>{
 const h=readErrorHarness();for(let n=0;n<8193;n++)h.load({path:'/neutral/member-'+n+'.js',namespace:'file'});
 h.end({errors:[{pluginName:'',text:'Cannot read file "/neutral/not-observed.js": denied',location:null}]});
 expect(h.w.readErrorSnapshot()).toMatchObject({trackedFileLoadPaths:8192,fileLoadPathsComplete:false,firstReadError:{reportedTargetWasRequested:null}});
 const positive=readErrorHarness();for(let n=0;n<8193;n++)positive.load({path:'/neutral/member-'+n+'.js',namespace:'file'});
 positive.end({errors:[{pluginName:'',text:'Cannot read file "/neutral/member-0.js": denied',location:null}]});
 expect(positive.w.readErrorSnapshot().firstReadError?.reportedTargetWasRequested).toBe(true);
});
it('keeps completion registration failure independent of request facts and the original build',()=>{
 const fixed=['/neutral/cold.js','/neutral/warm.js','/neutral/discovery.js'],w=createCompilerCheckpointReadWitness(fixed,fixed,'initial',1);
 expect(()=>Reflect.apply(w.plugin.setup,undefined,[{onResolve(){},onLoad(){},onEnd(){throw Error('PRIVATE');}}])).not.toThrow();
 expect(w.snapshot()).toMatchObject({registered:{resolve:true,load:true},observationLost:false});
 expect(w.readErrorSnapshot()).toMatchObject({registered:false,observed:false,observationLost:true,firstReadError:null});
});


it('withholds a negative match when load registration throws and preserves the original fall-through',()=>{
 const fixed=['/neutral/cold.js','/neutral/warm.js','/neutral/discovery.js'],w=createCompilerCheckpointReadWitness(fixed,fixed,'initial',1);
 let end:(value:unknown)=>unknown=()=>undefined;
 expect(w.readErrorSnapshot().fileLoadPathsComplete).toBe(false);
 expect(()=>Reflect.apply(w.plugin.setup,undefined,[{onResolve(){},onLoad(){throw Error('PRIVATE');},onEnd(callback:(value:unknown)=>unknown){end=callback;}}])).not.toThrow();
 expect(end({errors:[{pluginName:'',text:'Cannot read file "/neutral/absent.js": denied',location:null}]})).toBeUndefined();
 expect(w.snapshot()).toMatchObject({registered:{resolve:true,load:false},observationLost:true});
 expect(w.readErrorSnapshot()).toMatchObject({registered:true,observed:true,observationLost:true,fileLoadPathsComplete:false,firstReadError:{reportedTargetWasRequested:null}});
});
it('withholds a negative match after malformed load namespace or path without invoking accessors or proxy traps',()=>{
 let traps=0;
 const getter={path:'/neutral/unobserved.js'};
 Object.defineProperty(getter,'namespace',{get(){traps++;throw Error('PRIVATE');}});
 const pathGetter={namespace:'file'};
 Object.defineProperty(pathGetter,'path',{get(){traps++;throw Error('PRIVATE');}});
 const proxy=new Proxy({},{get(){traps++;throw Error('PRIVATE');},getOwnPropertyDescriptor(){traps++;throw Error('PRIVATE');}});
 for(const args of [getter,pathGetter,proxy,{path:'/neutral/unobserved.js'},{path:'/neutral/unobserved.js',namespace:3},{path:'/neutral/unobserved.js',namespace:'x'.repeat(65)},{path:'',namespace:'file'}]){
  const h=readErrorHarness();expect(h.load(args)).toBeUndefined();
  h.end({errors:[{pluginName:'',text:'Cannot read file "/neutral/unobserved.js": denied',location:null}]});
  expect(h.w.readErrorSnapshot()).toMatchObject({observationLost:true,fileLoadPathsComplete:false,firstReadError:{reportedTargetWasRequested:null}});
 }
 expect(traps).toBe(0);
});
it('preserves positive observed membership after load observation loss and ignores a known nonfile namespace',()=>{
 const h=readErrorHarness();h.load({path:'/neutral/cold.js',namespace:'file'});h.load({path:'/neutral/unknown.js'});
 h.end({errors:[{pluginName:'',text:'Cannot read file "/neutral/cold.js": denied',location:null}]});
 expect(h.w.readErrorSnapshot()).toMatchObject({observationLost:true,fileLoadPathsComplete:false,firstReadError:{reportedTargetWasRequested:true}});
 const other=readErrorHarness();other.load({path:'/neutral/not-a-file.js',namespace:'virtual'});
 other.end({errors:[{pluginName:'',text:'Cannot read file "/neutral/not-a-file.js": denied',location:null}]});
 expect(other.w.readErrorSnapshot()).toMatchObject({observationLost:false,fileLoadPathsComplete:true,trackedFileLoadPaths:0,firstReadError:{reportedTargetWasRequested:false}});
});
it('keeps bounded-text truncation sticky when a later row contains a recognized read error',()=>{
 const h=readErrorHarness();
 h.end({errors:[{pluginName:'',text:'x'.repeat(4097),location:null},{pluginName:'',text:'Cannot read file "/neutral/absent.js": denied',location:null}]});
 expect(h.w.readErrorSnapshot()).toMatchObject({errorCount:2,scanned:2,truncated:true,firstReadError:{reportedTargetWasRequested:false}});
 const first=h.w.readErrorSnapshot();h.end({errors:[]});
 expect(first.truncated).toBe(true);expect(h.w.readErrorSnapshot()).toMatchObject({truncated:true,observationLost:true});
});


it('keeps a reported installation-ancestor path-free and withholds its fingerprint',()=>{
 const h=readErrorHarness(key=>({key,role:'installation-ancestor',packageMetadataSha256:null}));
 h.end({errors:[{pluginName:'',text:'Cannot read directory "/neutral-parent": PRIVATE_DENIED',location:null}]});
 expect(h.w.readErrorSnapshot()).toMatchObject({observationLost:false,firstReadError:{operation:'directory',reportedTargetRole:'installation-ancestor',reportedPackageMetadataSha256:null,reportedTargetWasRequested:false,importerRole:'absent'},failedFileIdentified:false,textOrPathEmitted:false});
 expect(JSON.stringify(h.w.readErrorSnapshot())).not.toContain('neutral-parent');
 const invalid=readErrorHarness(key=>({key,role:'installation-ancestor',packageMetadataSha256:'sha256:'+'a'.repeat(64)}));
 invalid.end({errors:[{pluginName:'',text:'Cannot read directory "/neutral-parent": PRIVATE_DENIED',location:null}]});
 expect(invalid.w.readErrorSnapshot()).toMatchObject({observationLost:true,firstReadError:{reportedTargetRole:'installation-ancestor',reportedPackageMetadataSha256:null}});
});

it('accounts for one optional static application entry without new role names or path disclosure',()=>{
 const fixed=['/neutral/cold.js','/neutral/warm.js','/neutral/discovery.js'],entries=[...fixed,'/PRIVATE/authored.ts'];
 for(const include of [false,true]){
  const w=createCompilerCheckpointReadWitness(fixed,entries,'initial',1,undefined,include);let load:((value:unknown)=>unknown)|undefined;
  Reflect.apply(w.plugin.setup,undefined,[{onResolve(){},onLoad(_options:unknown,callback:(value:unknown)=>unknown){load=callback;}}]);
  load?.({path:entries[3],namespace:'file'});
  expect(w.snapshot().observationLost).toBe(!include);expect(w.snapshot().loadRoles.other).toBe(1);
  expect(JSON.stringify(w.snapshot())).not.toContain('PRIVATE');
 }
 expect(createCompilerCheckpointReadWitness(fixed,[...entries,'/PRIVATE/extra.ts'],'initial',1,undefined,true).snapshot().observationLost).toBe(true);
});
