import { inspect } from 'node:util';
import { expect, it } from 'vitest';
import {
  type CompilerDiscoveryFailureStage, issuedCompilerDiscoveryResultFailure,
  localRuntimeCompilerDiscoveryFailure, readCompilerDiscoveryFailure,
  recordCompilerDiscoveryFailureError, recordCompilerDiscoveryResultFailure, recordCompilerDiscoveryResultFailureData,
} from '../src/pipeline/compiler-discovery-failure.js';
import { assertLocalRuntimeCompilerDiscoveryReproof } from '../src/pipeline/local-runtime-source-reproof.js';
import { localRuntimeCompilerFailureReply } from '../src/pipeline/local-runtime-compiler-failure-reply.js';
import {
  LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, localRuntimeCompilerBinding,
  readLocalRuntimeCompilerProcessReply, localRuntimeCompilerFailureReplyError, type LocalRuntimeCompilerProcessRequest,
} from '../src/pipeline/local-runtime-compiler-process.js';

const stages: readonly CompilerDiscoveryFailureStage[] = [
  'entrypoint-setup','entrypoint-bundle','entrypoint-digest','entrypoint-evaluation',
  'entrypoint-footprint','entrypoint-exports','composition-selection','profile-plan',
  'profile-materialization','application-graph',
];
const hash='sha256:'+'a'.repeat(64);
const expected={sourceBundleDigest:hash,graphDigest:hash,sourcePlanDigest:hash};
const input={entrypoint:'/neutral/app.ts',compositionName:'composition',profile:'local',outDir:'/neutral/output',
  ...expected,requirementsDigest:hash,expectedRuntimeSourceIdentity:hash,retainedOutputBudgetBytes:1024,
  configurationEnvironment:{},privateConfiguration:[],privateCredentialMetadata:[]};
const request: LocalRuntimeCompilerProcessRequest={apiVersion:LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,
  nonce:'b'.repeat(64),binding:localRuntimeCompilerBinding(input),input,timeBudgetMs:1000,maximumGroupRssBytes:1024*1024};
function failed(stage: CompilerDiscoveryFailureStage) {
  const result={ok:false,error:{code:'BUNDLE_INVALID',message:'PRIVATE_DISCOVERY_SENTINEL /private/source TOKEN_SENTINEL'}};
  expect(recordCompilerDiscoveryResultFailure(result,stage)).toBe(result);
  let caught: unknown;
  try {assertLocalRuntimeCompilerDiscoveryReproof({ok:false,selectedPlanPresent:false},expected,undefined,result);}
  catch(cause){caught=cause;}
  expect(caught).toBeInstanceOf(Error);
  return {result,caught};
}

it.each(stages)('carries the exact issued %s Result through the real bridge/projector/strict decoder', stage => {
  const {result,caught}=failed(stage),diagnostic=localRuntimeCompilerDiscoveryFailure(caught);
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual({stage});
  expect(diagnostic).toEqual({stage});expect(Object.isFrozen(diagnostic)).toBe(true);
  expect(caught).toMatchObject({code:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED',message:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED'});
  const reply=localRuntimeCompilerFailureReply(caught,request);
  expect(reply).toMatchObject({kind:'result',ok:false,code:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED',discoveryFailure:{stage}});
  expect(readLocalRuntimeCompilerProcessReply(JSON.parse(JSON.stringify(reply)),request)).toEqual(reply);
  expect(localRuntimeCompilerDiscoveryFailure({...result})).toBeUndefined();
  for(const sentinel of ['PRIVATE_DISCOVERY_SENTINEL','/private/source','TOKEN_SENTINEL'])expect(JSON.stringify(reply)).not.toContain(sentinel);
});

it('preserves false Result identity without reading its private error or changing first stage', () => {
  let reads=0;const result={ok:false};
  Object.defineProperty(result,'error',{get(){reads++;throw Error('PRIVATE_GETTER');}});
  expect(recordCompilerDiscoveryResultFailure(result,'entrypoint-bundle')).toBe(result);
  recordCompilerDiscoveryResultFailure(result,'application-graph');
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual({stage:'entrypoint-bundle'});
  expect(reads).toBe(0);expect(Reflect.ownKeys(result)).toEqual(['ok','error']);
});

it('preserves the first local discovery exception through reproof without projecting its stack', () => {
  const original = new TypeError('NEUTRAL_PRIVATE_DISCOVERY_CAUSE');
  const result = recordCompilerDiscoveryResultFailure({ ok: false }, 'entrypoint-evaluation', original);
  recordCompilerDiscoveryResultFailure(result, 'entrypoint-exports', new Error('NEUTRAL_LATER_CAUSE'));
  const refuse = (value: unknown) => {
    try { assertLocalRuntimeCompilerDiscoveryReproof({ ok: false, selectedPlanPresent: false }, expected, undefined, value); }
    catch (cause) { return cause; }
    throw new Error('NEUTRAL_EXPECTED_DISCOVERY_REFUSAL');
  };
  const caught = refuse(result);
  expect(Object.getOwnPropertyDescriptor(caught, 'cause')?.value).toBe(original);
  const frame = localRuntimeCompilerFailureReply(caught, request);
  expect(frame).toMatchObject({ kind: 'result', ok: false, discoveryFailure: { stage: 'entrypoint-evaluation', nativeKind: 'type-error' } });
  const parent = localRuntimeCompilerFailureReplyError(structuredClone(frame), request);
  for (const value of [inspect(caught), JSON.stringify(caught), JSON.stringify(frame), inspect(parent)]) {
    expect(value).not.toContain(original.message);
  }
  const decoded = { ok: false };
  recordCompilerDiscoveryResultFailureData(decoded, issuedCompilerDiscoveryResultFailure(result));
  for (const value of [refuse({ ...result }), refuse(decoded), parent]) {
    expect(Object.hasOwn(Object(value), 'cause')).toBe(false);
  }
  expect(localRuntimeCompilerDiscoveryFailure(refuse(decoded))).toEqual(issuedCompilerDiscoveryResultFailure(result));
});

it('does not issue success, copy, proxy, inherited/getter status or unknown-stage provenance', () => {
  let reads=0;
  const result=recordCompilerDiscoveryResultFailure({ok:false},'profile-plan');
  expect(issuedCompilerDiscoveryResultFailure({...result})).toBeUndefined();
  const candidates: unknown[]=[{ok:true},Object.create({ok:false}),new Proxy({ok:false},{getOwnPropertyDescriptor(){reads++;throw Error('PROXY_TRAP');}})];
  const accessor={};Object.defineProperty(accessor,'ok',{get(){reads++;throw Error('STATUS_GETTER');}});candidates.push(accessor);
  for(const value of candidates){recordCompilerDiscoveryResultFailure(value,'profile-plan');expect(issuedCompilerDiscoveryResultFailure(value)).toBeUndefined();}
  const unknown={ok:false};Reflect.apply(recordCompilerDiscoveryResultFailure,undefined,[unknown,'PRIVATE_STAGE']);
  expect(issuedCompilerDiscoveryResultFailure(unknown)).toBeUndefined();expect(reads).toBe(0);
});

it('does not promote structurally decoded, forged or copied Results into the reproof Error diagnostic', () => {
  const {result}=failed('entrypoint-exports');
  for(const value of [{...result},{ok:false,discoveryFailure:{stage:'entrypoint-exports'}},readCompilerDiscoveryFailure({stage:'entrypoint-exports'})]){
    let caught:unknown;try{assertLocalRuntimeCompilerDiscoveryReproof({ok:false,selectedPlanPresent:false},expected,undefined,value);}catch(cause){caught=cause;}
    expect(caught).toMatchObject({code:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED'});
    expect(localRuntimeCompilerDiscoveryFailure(caught)).toBeUndefined();
    expect(localRuntimeCompilerFailureReply(caught,request)).not.toHaveProperty('discoveryFailure');
  }
});

it('ignores matching Error fields/getters and preserves legacy code-only behavior without Source issuance', () => {
  let reads=0;const cause=new Error('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED');
  Object.defineProperty(cause,'discoveryFailure',{get(){reads++;throw Error('ERROR_GETTER');}});
  expect(localRuntimeCompilerDiscoveryFailure(cause)).toBeUndefined();
  expect(localRuntimeCompilerFailureReply(cause,request)).toMatchObject({code:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED'});
  expect(localRuntimeCompilerFailureReply(cause,request)).not.toHaveProperty('discoveryFailure');expect(reads).toBe(0);
});

it.each([undefined,null,[],{},true,1,'stage',{stage:'PRIVATE_STAGE'},{stage:'entrypoint-setup',extra:'PRIVATE_VALUE'}])('refuses malformed closed discovery DATA without issuing %j', value => {
  expect(readCompilerDiscoveryFailure(value)).toBeUndefined();
});

it('refuses snapshot accessors/proxies/symbols/custom prototypes without invoking them', () => {
  let reads=0;const accessor={};Object.defineProperty(accessor,'stage',{enumerable:true,get(){reads++;throw Error('GETTER');}});
  const proxy=new Proxy({stage:'entrypoint-setup'},{getPrototypeOf(){reads++;throw Error('PROXY');}});
  const symbol={stage:'entrypoint-setup',[Symbol('private')]:1};
  for(const value of [accessor,proxy,symbol,Object.create({stage:'entrypoint-setup'})])expect(readCompilerDiscoveryFailure(value)).toBeUndefined();
  expect(reads).toBe(0);
});

it('only admits complete discovery DATA on the matching failed code and exact request binding', () => {
  const {caught}=failed('entrypoint-footprint'),reply=localRuntimeCompilerFailureReply(caught,request);
  for(const patch of [
    {code:'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'},
    {discoveryFailure:undefined},
    {discoveryFailure:{stage:'PRIVATE_STAGE'}},
    {discoveryFailure:{stage:'entrypoint-footprint',text:'PRIVATE_VALUE'}},
    {nonce:'c'.repeat(64)},
    {binding:'sha256:'+'d'.repeat(64)},
    {extra:'PRIVATE_VALUE'},
  ])expect(readLocalRuntimeCompilerProcessReply({...reply,...patch},request)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessReply({...reply,discoveryFailure:{stage:'entrypoint-footprint'}},request)).toEqual(reply);
});

it('keeps decoded DATA non-authoritative until the owning negative Error bridge records it', () => {
  const decoded=readCompilerDiscoveryFailure({stage:'profile-materialization'});expect(decoded).toEqual({stage:'profile-materialization'});
  expect(localRuntimeCompilerDiscoveryFailure(decoded)).toBeUndefined();
  const error=new Error('NEUTRAL_OWNING_PARENT_ERROR');
  recordCompilerDiscoveryFailureError(error,decoded);
  expect(localRuntimeCompilerDiscoveryFailure(error)).toEqual(decoded);
  expect(localRuntimeCompilerDiscoveryFailure({...error})).toBeUndefined();
  expect(localRuntimeCompilerDiscoveryFailure(new Proxy(error,{}))).toBeUndefined();
});

it.each<{make:(message:string)=>Error;kind:'error'|'type-error'|'reference-error'|'range-error'|'syntax-error'}>([
  {make:message=>new Error(message),kind:'error'},
  {make:message=>new TypeError(message),kind:'type-error'},
  {make:message=>new ReferenceError(message),kind:'reference-error'},
  {make:message=>new RangeError(message),kind:'range-error'},
  {make:message=>new SyntaxError(message),kind:'syntax-error'},
])('retains only the fixed $kind observation and known public prefix through reply/decoder', ({make,kind}) => {
  const code='LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED';
  const cause=make(code+': PRIVATE_NATIVE_MESSAGE /private/module ENV_SENTINEL');
  const result=recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',cause);
  let caught:unknown;try{assertLocalRuntimeCompilerDiscoveryReproof({ok:false,selectedPlanPresent:false},expected,undefined,result);}catch(value){caught=value;}
  const detail={stage:'entrypoint-evaluation',nativeKind:kind,observedCode:code,observedCodeSource:'message-prefix'};
  expect(localRuntimeCompilerDiscoveryFailure(caught)).toEqual(detail);
  const reply=localRuntimeCompilerFailureReply(caught,request);
  expect(reply).toHaveProperty('discoveryFailure',detail);
  expect(readLocalRuntimeCompilerProcessReply(JSON.parse(JSON.stringify(reply)),request)).toEqual(reply);
  for(const sentinel of ['PRIVATE_NATIVE_MESSAGE','/private/module','ENV_SENTINEL'])expect(JSON.stringify(reply)).not.toContain(sentinel);
});

it.each(['PRIVATE_APPLICATION_CODE: PRIVATE_VALUE','LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED_UNLISTED: PRIVATE_VALUE'])('omits unregistered native prefix %s', message => {
  const result=recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',new Error(message));
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual({stage:'entrypoint-evaluation',nativeKind:'error'});
});

it('does not read native name/constructor/message accessors or stringify nonnative causes', () => {
  let reads=0;const cause=new Error();
  for(const key of ['name','constructor','message'])Object.defineProperty(cause,key,{get(){reads++;throw Error('NATIVE_GETTER');}});
  const result=recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',cause);
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual({stage:'entrypoint-evaluation',nativeKind:'error'});
  const opaque={get message(){reads++;throw Error('OBJECT_GETTER');},toString(){reads++;throw Error('OBJECT_STRING');}};
  const unrecognized=recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',opaque);
  expect(issuedCompilerDiscoveryResultFailure(unrecognized)).toEqual({stage:'entrypoint-evaluation'});
  const proxy=new Proxy(new Error('PRIVATE'),{get(){reads++;throw Error('PROXY_GET');}});
  expect(issuedCompilerDiscoveryResultFailure(recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',proxy))).toEqual({stage:'entrypoint-evaluation'});
  expect(reads).toBe(0);
});

it.each([
  {stage:'entrypoint-evaluation',nativeKind:'PRIVATE_KIND'},
  {stage:'entrypoint-evaluation',nativeKind:undefined},
  {stage:'entrypoint-evaluation',observedCode:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED'},
  {stage:'entrypoint-evaluation',nativeKind:'error',observedCode:'PRIVATE_CODE'},
  {stage:'entrypoint-evaluation',nativeKind:'error',observedCode:undefined},
  {stage:'entrypoint-evaluation',nativeKind:'error',observedCode:'X'.repeat(129)},
])('refuses malformed native/public-prefix DATA %j', value => {
  expect(readCompilerDiscoveryFailure(value)).toBeUndefined();
  const {caught}=failed('entrypoint-evaluation'),reply=localRuntimeCompilerFailureReply(caught,request);
  expect(readLocalRuntimeCompilerProcessReply({...reply,discoveryFailure:value},request)).toBeUndefined();
});

it('rejects native-kind and public-prefix getters without executing them', () => {
  let reads=0;
  for(const key of ['nativeKind','observedCode']){
    const value={stage:'entrypoint-evaluation'};
    Object.defineProperty(value,key,{enumerable:true,get(){reads++;throw Error('DATA_GETTER');}});
    expect(readCompilerDiscoveryFailure(value)).toBeUndefined();
  }
  expect(reads).toBe(0);
});


it.each(['ERR_MODULE_NOT_FOUND','ERR_DLOPEN_FAILED','LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED'])('projects only the fixed own-data %s code without its private message', code => {
  const cause=Object.assign(new Error('PRIVATE_MODULE_LOCATION /private/module'),{code});
  const result=recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',cause);
  const detail={stage:'entrypoint-evaluation',nativeKind:'error',observedCode:code,observedCodeSource:'own-code'};
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual(detail);
  expect(readCompilerDiscoveryFailure(detail)).toEqual(detail);
  expect(JSON.stringify(detail)).not.toContain('PRIVATE_MODULE_LOCATION');expect(JSON.stringify(detail)).not.toContain('/private/module');
});

it('does not read own code accessors or admit private code values', () => {
  let reads=0;const cause=new Error('PRIVATE_TEXT');
  Object.defineProperty(cause,'code',{get(){reads++;throw Error('CODE_GETTER');}});
  const result=recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',cause);
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual({stage:'entrypoint-evaluation',nativeKind:'error'});
  const privateCode=Object.assign(new Error('PRIVATE_TEXT'),{code:'PRIVATE_CUSTOM_CODE'});
  expect(issuedCompilerDiscoveryResultFailure(recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',privateCode))).toEqual({stage:'entrypoint-evaluation',nativeKind:'error'});
  expect(reads).toBe(0);
});

it('rejects absent/unknown code-source correlation and source accessors', () => {
  for(const value of [
    {stage:'entrypoint-evaluation',nativeKind:'error',observedCode:'ERR_MODULE_NOT_FOUND'},
    {stage:'entrypoint-evaluation',nativeKind:'error',observedCodeSource:'own-code'},
    {stage:'entrypoint-evaluation',nativeKind:'error',observedCode:'ERR_MODULE_NOT_FOUND',observedCodeSource:'PRIVATE_SOURCE'},
  ])expect(readCompilerDiscoveryFailure(value)).toBeUndefined();
  let reads=0;const value={stage:'entrypoint-evaluation',nativeKind:'error',observedCode:'ERR_MODULE_NOT_FOUND'};
  Object.defineProperty(value,'observedCodeSource',{enumerable:true,get(){reads++;throw Error('CODE_SOURCE_GETTER');}});
  expect(readCompilerDiscoveryFailure(value)).toBeUndefined();expect(reads).toBe(0);
});


it.each(stages)('uses the actual parent negative bridge to retain %s on its own Error after strict wire decoding', stage => {
  const {caught}=failed(stage),frame=localRuntimeCompilerFailureReply(caught,request);
  const parent=localRuntimeCompilerFailureReplyError(JSON.parse(JSON.stringify(frame)),request);
  expect(parent).toMatchObject({code:'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED'});
  expect(localRuntimeCompilerDiscoveryFailure(parent)).toEqual({stage});
  expect(localRuntimeCompilerDiscoveryFailure({...parent})).toBeUndefined();
  const invalid=localRuntimeCompilerFailureReplyError({...frame,nonce:'c'.repeat(64)},request);
  expect(invalid).toMatchObject({code:'LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID'});
  expect(localRuntimeCompilerDiscoveryFailure(invalid)).toBeUndefined();
});

it.each(['own-code','message-prefix'])('retains the fixed callback-source parse label (%s) without reading its private diagnostic', origin => {
  const code='APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED';
  const cause=new SyntaxError(origin==='message-prefix' ? code+': PRIVATE_PARSE_DETAIL /private/source' : 'PRIVATE_PARSE_DETAIL /private/source');
  if(origin==='own-code')Object.defineProperty(cause,'code',{value:code});
  let reads=0;Object.defineProperty(cause,'diagnostic',{get(){reads++;throw Error('PRIVATE_DIAGNOSTIC_GETTER');}});
  const result=recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',cause);
  let caught:unknown;try{assertLocalRuntimeCompilerDiscoveryReproof({ok:false,selectedPlanPresent:false},expected,undefined,result);}catch(value){caught=value;}
  const detail={stage:'entrypoint-evaluation',nativeKind:'syntax-error',observedCode:code,observedCodeSource:origin};
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual(detail);
  const reply=localRuntimeCompilerFailureReply(caught,request);
  expect(readLocalRuntimeCompilerProcessReply(JSON.parse(JSON.stringify(reply)),request)).toEqual(reply);
  const parent=localRuntimeCompilerFailureReplyError(JSON.parse(JSON.stringify(reply)),request);
  expect(localRuntimeCompilerDiscoveryFailure(parent)).toEqual(detail);
  expect(reads).toBe(0);
  for(const sentinel of ['PRIVATE_PARSE_DETAIL','/private/source','PRIVATE_DIAGNOSTIC_GETTER'])expect(JSON.stringify(reply)).not.toContain(sentinel);
});

it('does not infer a parser or source-code label from the SyntaxError prototype alone', () => {
  const result=recordCompilerDiscoveryResultFailure({ok:false},'entrypoint-evaluation',new SyntaxError('PRIVATE_ARBITRARY_INITIALIZER'));
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual({stage:'entrypoint-evaluation',nativeKind:'syntax-error'});
  expect(readCompilerDiscoveryFailure({stage:'entrypoint-evaluation',nativeKind:'syntax-error',observedCode:'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED_PRIVATE',observedCodeSource:'own-code'})).toBeUndefined();
});

const routeTransforms: readonly NonNullable<import('../src/pipeline/compiler-discovery-failure.js').LocalRuntimeCompilerDiscoveryFailure['routeTransform']>[] = [
  'js:javascript:complete',
  'ts:node-typescript:complete',
  'ts:node-typescript:fallback',
  'ts:esbuild:complete',
  'ts:esbuild:fallback',
  'tsx:esbuild:complete',
  'tsx:esbuild:fallback',
  'jsx:esbuild:complete',
  'jsx:esbuild:fallback',
];
it.each(routeTransforms)('retains closed route-transform %s through the actual negative wire and parent Error', routeTransform => {
  const cause = new SyntaxError('PRIVATE_PARSE /private/module');
  Object.defineProperties(cause, {
    code: { value: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED' },
    routeTransform: { value: routeTransform },
    diagnostic: { get() { throw Error('PRIVATE_DIAGNOSTIC_MUST_NOT_BE_READ'); } },
  });
  const result = recordCompilerDiscoveryResultFailure({ ok: false }, 'entrypoint-evaluation', cause);
  let caught: unknown;
  try { assertLocalRuntimeCompilerDiscoveryReproof({ ok: false, selectedPlanPresent: false }, expected, undefined, result); }
  catch (value) { caught = value; }
  const detail = { stage: 'entrypoint-evaluation', nativeKind: 'syntax-error',
    observedCode: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED', observedCodeSource: 'own-code', routeTransform };
  expect(issuedCompilerDiscoveryResultFailure(result)).toEqual(detail);
  const reply = localRuntimeCompilerFailureReply(caught, request);
  expect(readLocalRuntimeCompilerProcessReply(JSON.parse(JSON.stringify(reply)), request)).toEqual(reply);
  const parent = localRuntimeCompilerFailureReplyError(JSON.parse(JSON.stringify(reply)), request);
  expect(localRuntimeCompilerDiscoveryFailure(parent)).toEqual(detail);
  expect(localRuntimeCompilerDiscoveryFailure({ ...parent })).toBeUndefined();
  expect(localRuntimeCompilerDiscoveryFailure(localRuntimeCompilerFailureReplyError({ ...reply, nonce: 'c'.repeat(64) }, request))).toBeUndefined();
  for (const sentinel of ['PRIVATE_PARSE', '/private/module', 'PRIVATE_DIAGNOSTIC', 'Sha256', 'Bytes']) expect(JSON.stringify(reply)).not.toContain(sentinel);
});

it('ignores route-transform getters and unrelated or message-prefix errors without touching private data', () => {
  let reads = 0;
  const own = new SyntaxError('PRIVATE');
  Object.defineProperties(own, {
    code: { value: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED' },
    routeTransform: { get() { reads++; throw Error('PRIVATE_TRANSFORM_GETTER'); } },
    diagnostic: { get() { reads++; throw Error('PRIVATE_DIAGNOSTIC_GETTER'); } },
  });
  expect(issuedCompilerDiscoveryResultFailure(recordCompilerDiscoveryResultFailure({ ok: false }, 'entrypoint-evaluation', own))).not.toHaveProperty('routeTransform');
  for (const code of [undefined, 'ERR_MODULE_NOT_FOUND']) {
    const cause = new SyntaxError('APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED: PRIVATE');
    if (code) Object.defineProperty(cause, 'code', { value: code });
    Object.defineProperty(cause, 'routeTransform', { get() { reads++; throw Error('UNRELATED_GETTER'); } });
    expect(issuedCompilerDiscoveryResultFailure(recordCompilerDiscoveryResultFailure({ ok: false }, 'entrypoint-evaluation', cause))).not.toHaveProperty('routeTransform');
  }
  expect(reads).toBe(0);
});

it('rejects malformed or uncorrelated route-transform DATA and keeps legacy frames valid', () => {
  const base = { stage: 'entrypoint-evaluation', nativeKind: 'syntax-error',
    observedCode: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED', observedCodeSource: 'own-code' };
  expect(readCompilerDiscoveryFailure(base)).toEqual(base);
  for (const routeTransform of [undefined, null, {}, 'PRIVATE_TRANSFORM', 'js:node-typescript:complete', 'js:javascript:fallback', 'ts:javascript:complete']) {
    expect(readCompilerDiscoveryFailure({ ...base, routeTransform })).toBeUndefined();
  }
  for (const patch of [{ observedCode: 'ERR_MODULE_NOT_FOUND' }, { observedCodeSource: 'message-prefix' }, { observedCode: undefined }, { nativeKind: undefined }]) {
    expect(readCompilerDiscoveryFailure({ ...base, ...patch, routeTransform: 'ts:node-typescript:fallback' })).toBeUndefined();
  }
  let reads = 0; const accessor = { ...base };
  Object.defineProperty(accessor, 'routeTransform', { enumerable: true, get() { reads++; throw Error('PRIVATE_DATA_GETTER'); } });
  expect(readCompilerDiscoveryFailure(accessor)).toBeUndefined();
  expect(reads).toBe(0);
});


it.each(['module-load', 'api-shape', 'transform-call'] as const)('retains only the genuine correlated esbuild %s frontier through Result/reply/parent', phase => {
  const cause = new SyntaxError('NEUTRAL_PRIVATE_TOOL_EXCEPTION');
  Object.defineProperties(cause, {
    code: { value: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED' },
    routeTransform: { value: 'tsx:esbuild:fallback' },
    routeTransformFailure: { value: phase },
    diagnostic: { get() { throw new Error('NEUTRAL_PRIVATE_DIAGNOSTIC'); } },
  });
  const result = recordCompilerDiscoveryResultFailure({ ok: false }, 'entrypoint-evaluation', cause);
  let caught: unknown;
  try { assertLocalRuntimeCompilerDiscoveryReproof({ ok: false, selectedPlanPresent: false }, expected, undefined, result); }
  catch (value) { caught = value; }
  const reply = localRuntimeCompilerFailureReply(caught, request);
  const parent = localRuntimeCompilerFailureReplyError(structuredClone(reply), request);
  expect(localRuntimeCompilerDiscoveryFailure(parent)).toEqual({
    stage: 'entrypoint-evaluation', nativeKind: 'syntax-error',
    observedCode: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED', observedCodeSource: 'own-code',
    routeTransform: 'tsx:esbuild:fallback', routeTransformFailure: phase,
  });
  expect(JSON.stringify(localRuntimeCompilerDiscoveryFailure(parent))).not.toContain('NEUTRAL_PRIVATE');
});

it.each(['js:javascript:complete', 'ts:node-typescript:fallback', 'tsx:esbuild:complete'] as const)(
  'rejects an esbuild failure frontier on incompatible %s DATA', routeTransform => {
    expect(readCompilerDiscoveryFailure({
      stage: 'entrypoint-evaluation', nativeKind: 'syntax-error',
      observedCode: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED', observedCodeSource: 'own-code',
      routeTransform, routeTransformFailure: 'module-load',
    })).toBeUndefined();
  },
);

it('refuses unknown/getter frontier fields without invoking them', () => {
  const value = { stage: 'entrypoint-evaluation', nativeKind: 'syntax-error',
    observedCode: 'APPLICATION_ROUTE_DEPENDENCY_SOURCE_PARSE_FAILED', observedCodeSource: 'own-code',
    routeTransform: 'tsx:esbuild:fallback' };
  expect(readCompilerDiscoveryFailure({ ...value, routeTransformFailure: 'NEUTRAL_UNKNOWN' })).toBeUndefined();
  let reads = 0;
  Object.defineProperty(value, 'routeTransformFailure', { enumerable: true, get() { reads++; throw Error('NEUTRAL_GETTER'); } });
  expect(readCompilerDiscoveryFailure(value)).toBeUndefined(); expect(reads).toBe(0);
});
