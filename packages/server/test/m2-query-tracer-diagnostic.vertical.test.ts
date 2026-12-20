import { expect, it } from 'vitest';
import { readM2TracerCloseBoundary, readM2TracerFailure, readM2TracerUpdateBoundary } from './fixtures/m2-query-tracer-diagnostic.js';

const codes=new Set(['LOCAL_APPLICATION_PROCESS_NOT_READY']);
it('preserves the closed priming check and supplier-owned child frontier',()=>{
  const cause=Object.assign(Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize'),{
    queryCompilerDiagnostic:{check:'transport',compilerPhase:'source-boot',privatePath:'/private/NEVER'}});
  expect(readM2TracerFailure(cause,codes)).toEqual({code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize',compilerPhase:'source-boot',compilerCheck:'transport'});
  expect(readM2TracerFailure(Error('LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=exchange'),codes)).toEqual({code:'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED',check:'exchange'});
  expect(readM2TracerFailure(Error('LOCAL_NATIVE_WORKFLOW_QUALIFICATION_CHECKPOINT_REQUIRED check=ready'),codes)).toEqual({code:'LOCAL_NATIVE_WORKFLOW_QUALIFICATION_CHECKPOINT_REQUIRED',check:'ready'});
});
it('refuses unknown checks, suffix text and unqualified diagnostic payloads',()=>{
  for(const message of ['PRIVATE_SECRET','LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=secret','LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize PRIVATE_PATH'])expect(readM2TracerFailure(Error(message),codes)).toEqual({code:'M2_TRACER_STEP_REFUSED'});
  expect(readM2TracerFailure(Error('LOCAL_APPLICATION_PROCESS_NOT_READY check=private-secret'),codes)).toEqual({code:'LOCAL_APPLICATION_PROCESS_NOT_READY'});
  const cause=Object.assign(Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize'),{queryCompilerDiagnostic:{check:'PRIVATE_SECRET',compilerPhase:'PRIVATE_PATH'}});
  expect(readM2TracerFailure(cause,codes)).toEqual({code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize'});
  expect(readM2TracerFailure(Object.assign(Error('LOCAL_APPLICATION_PROCESS_NOT_READY'),{queryCompilerDiagnostic:{check:'transport',compilerPhase:'source-boot'}}),codes)).toEqual({code:'LOCAL_APPLICATION_PROCESS_NOT_READY'});
});
it('never invokes error or nested observation accessors and proxy traps',()=>{
  let reads=0;const deny=()=>{reads++;throw Error('PRIVATE');};
  const proxy=new Proxy({},{get:deny,getOwnPropertyDescriptor:deny,getPrototypeOf:deny});
  const accessor=Object.defineProperty({},'message',{get:deny});
  for(const cause of [proxy,accessor,null,undefined])expect(readM2TracerFailure(cause,codes)).toEqual({code:'M2_TRACER_STEP_REFUSED'});
  const cause=Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize');Object.defineProperty(cause,'queryCompilerDiagnostic',{get:deny});
  expect(readM2TracerFailure(cause,codes)).toEqual({code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize'});
  const nested=Object.assign(Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize'),{queryCompilerDiagnostic:proxy});
  expect(readM2TracerFailure(nested,codes)).toEqual({code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize'});
  Object.defineProperty(cause,'unused',{get:deny});expect(reads).toBe(0);
});

it('keeps only closed source-closure subchecks from the shared no-import phase contract', () => {
  for (const compilerPhase of ['source-closure-external','source-closure-resolver','source-closure-witness','source-closure-build']) {
    const cause = Object.assign(Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize'),
      { queryCompilerDiagnostic: { check:'transport',compilerPhase,privateCause:'NEVER_FORWARD' } });
    expect(readM2TracerFailure(cause,codes)).toEqual({ code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize',compilerCheck:'transport',compilerPhase });
  }
});

it('forwards only bounded startup/watchdog fields and omits malformed private data without invoking hooks',()=>{
 const notice={kind:'termination-notice',stage:'imminent',reason:'proof-deadline',index:7};
 const cause=Object.assign(Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize'),{queryCompilerDiagnostic:{compilerStartupPhase:'warm-proof-resolver',compilerWatchdog:notice,private:'MUST_NOT_FORWARD'}});
 expect(readM2TracerFailure(cause,codes)).toEqual({code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize',compilerStartupPhase:'warm-proof-resolver',compilerWatchdog:notice});
 let reads=0;const blocked=()=>{reads++;throw new Error('PRIVATE');};
 for(const compilerWatchdog of [{...notice,index:8193},{...notice,private:'SECRET'},Object.defineProperty({},'kind',{get:blocked}),new Proxy({},{get:blocked,ownKeys:blocked,getPrototypeOf:blocked})]){
  const invalid=Object.assign(Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize'),{queryCompilerDiagnostic:{compilerStartupPhase:'PRIVATE_PATH',compilerWatchdog}});
  expect(readM2TracerFailure(invalid,codes)).toEqual({code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize'});
 }expect(reads).toBe(0);
});

it('names only the closed output-composition and native-lowering checks after publication',()=>{
 for(const [code,checks] of [['LOCAL_DEV_QUERY_OUTPUT_SET_CHECKPOINT_REQUIRED',['envelope','placement','private-input']],['LOCAL_DEV_QUERY_NATIVE_RUNTIME_CHECKPOINT_REQUIRED',['resolver','topology','unchanged-process']]] as const){
  for(const check of checks)expect(readM2TracerFailure(Error(`${code} check=${check}`),codes)).toEqual({code,check});
  for(const suffix of ['check=secret','check=envelope /private/secret','check=resolver extra'])expect(readM2TracerFailure(Error(`${code} ${suffix}`),codes)).toEqual({code:'M2_TRACER_STEP_REFUSED'});
 }
});

it('distinguishes the owned HTTP and incarnation failures from unknown exception text',()=>{
 for(const code of ['M2_TRACER_QUERY_READ_FAILED','M2_TRACER_QUERY_RESULT_INVALID','M2_TRACER_QUERY_DEADLINE','M2_TRACER_QUERY_TRANSPORT_UNAVAILABLE','M2_UNCHANGED_PROCESS_REPLACED','M2_CHANGED_PROCESS_NOT_REPLACED'])expect(readM2TracerFailure(Error(code),codes)).toEqual({code});
 for(const code of ['M2_TRACER_QUERY_PRIVATE','M2_TRACER_QUERY_DEADLINE private','M2_UNCHANGED_PROCESS_REPLACED check=private'])expect(readM2TracerFailure(Error(code),codes)).toEqual({code:'M2_TRACER_STEP_REFUSED'});
});
it('projects only closed preparation/apply state without invoking observation hooks',()=>{
 expect(readM2TracerUpdateBoundary({phase:'preparation',state:'failed',private:'SECRET'})).toEqual({phase:'preparation',state:'failed'});
 for(const phase of ['apply','ready-commit'])expect(readM2TracerUpdateBoundary({phase,state:'active'})).toEqual({phase,state:'active'});
 let reads=0;const deny=()=>{reads++;throw Error('PRIVATE');};
 for(const value of [undefined,{phase:'/private',state:'SECRET'},Object.defineProperty({},'phase',{get:deny}),new Proxy({},{get:deny,getOwnPropertyDescriptor:deny})])expect(readM2TracerUpdateBoundary(value)).toEqual({phase:'not-observed',state:'not-observed'});
 expect(reads).toBe(0);
});

it('names the closed repeated-edit compiler/timing/profile failures without arbitrary suffix data',()=>{
 for(const code of ['M2_TRACER_PROFILE_OFF_REQUIRED','M2_TRACER_COMPILER_RESTARTED','M2_TRACER_CHILD_TIMING_UNOBSERVED']){
  expect(readM2TracerFailure(Error(code),codes)).toEqual({code});
  for(const suffix of [' /private/secret',' check=private',' extra'])expect(readM2TracerFailure(Error(code+suffix),codes)).toEqual({code:'M2_TRACER_STEP_REFUSED'});
 }
});

it('preserves only exact closed automatic-root fixture failure codes',()=>{
 for(const code of ["M2_TRACER_AUTOMATIC_WARM_PATH_UNOBSERVED", "M2_TRACER_CLOSE_UNCONFIRMED", "M2_TRACER_COLD_FALLBACK_UNOBSERVED", "M2_TRACER_CURRENTNESS_UNCONFIRMED", "M2_TRACER_EDIT_SEAM_MISSING", "M2_TRACER_HEAVY_CLAIM_NOT_CURRENT", "M2_TRACER_HOST_INPUT_INVALID", "M2_TRACER_HOST_INPUT_MISSING", "M2_TRACER_MATCHING_BUILD_REQUIRED", "M2_TRACER_PORT_UNAVAILABLE", "M2_TRACER_QUALIFIED_POSTGRES_IMAGE_MISSING", "M2_TRACER_QUERY_PAIR_MISSING", "M2_TRACER_READY_REQUIRED", "M2_TRACER_RETIREMENT_PROBE_INVALID", "M2_TRACER_RETIREMENT_UNCONFIRMED", "M2_TRACER_SOURCE_CHANGED", "M2_TRACER_TOOLCHAIN_UNQUALIFIED", "M2_TRACER_UNEXPECTED_UPDATE_COUNT", "M2_TRACER_WATCHER_BUSY", "M2_TRACER_WATCHER_CLOSE_UNCONFIRMED", "M2_TRACER_WATCHER_READY_DEADLINE"]) {
  expect(readM2TracerFailure(Error(code),codes)).toEqual({code});
  for(const suffix of [' /private/secret',' check=source',' extra'])expect(readM2TracerFailure(Error(code+suffix),codes)).toEqual({code:'M2_TRACER_STEP_REFUSED'});
 }
});


it('records rejected close progress as closed data without asserting a successful join',()=>{
 expect(readM2TracerCloseBoundary({state:'failed',stage:'complete',pendingOperations:0,pendingOwnerObservations:0,private:'NEVER_FORWARD'})).toEqual({state:'failed',stage:'complete',pendingOperations:0,pendingOwnerObservations:0});
 let reads=0;const blocked=()=>{reads++;throw Error('PRIVATE');};
 for(const value of [undefined,{state:'SECRET',stage:'/private',pendingOperations:-1,pendingOwnerObservations:Infinity},Object.defineProperty({},'state',{get:blocked}),new Proxy({},{getOwnPropertyDescriptor:blocked,get:blocked})])expect(readM2TracerCloseBoundary(value)).toEqual({state:'not-observed',stage:'not-observed'});
 expect(reads).toBe(0);expect(readM2TracerCloseBoundary({state:'closing',stage:'pending-operations',pendingOperations:1.5})).toEqual({state:'closing',stage:'pending-operations'});
});

it('retains only the cold compiler startup frontier and bounded actual exit metadata',()=>{
 const codes=new Set(['LOCAL_RUNTIME_COMPILER_PROCESS_EXITED','LOCAL_RUNTIME_COMPILER_EMISSION_FAILED']);
 const cause=Object.assign(Error('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'),{exitCode:137,signal:null,compilerStartupPhase:'cold-watchdog-handoff',stderr:'NEVER_FORWARD'});
 expect(readM2TracerFailure(cause,codes)).toEqual({code:'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED',compilerStartupPhase:'cold-watchdog-handoff',compilerExitCode:137,compilerSignal:null});
 for(const signal of ['SIGKILL','SIGABRT'])expect(readM2TracerFailure(Object.assign(Error('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'),{signal}),codes)).toEqual({code:'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED',compilerSignal:signal});
 expect(readM2TracerFailure(Object.assign(Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'),{exitCode:137,signal:'SIGKILL',compilerStartupPhase:'compiler-unit-open'}),codes)).toEqual({code:'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED',compilerStartupPhase:'compiler-unit-open'});
 for(const fields of [{exitCode:-1,signal:'SECRET',compilerStartupPhase:'/private'},{exitCode:256},{exitCode:1.5},{exitCode:NaN}])expect(readM2TracerFailure(Object.assign(Error('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'),fields),codes)).toEqual({code:'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'});
 let reads=0;const deny=()=>{reads++;throw Error('PRIVATE');};const accessor=Error('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED');
 for(const name of ['exitCode','signal','compilerStartupPhase'])Object.defineProperty(accessor,name,{get:deny});
 expect(readM2TracerFailure(accessor,codes)).toEqual({code:'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'});expect(reads).toBe(0);
});


it('projects only an observed true bootstrap advisory independently of phase and exit cause',()=>{
 const admittedCodes=new Set([...codes,'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED','LOCAL_RUNTIME_COMPILER_EMISSION_FAILED']);
 for(const outer of ['LOCAL_RUNTIME_COMPILER_PROCESS_EXITED','LOCAL_RUNTIME_COMPILER_EMISSION_FAILED']){
  const cause=Object.assign(Error(outer),{compilerStartupPhase:'cold-entry-import',compilerBootstrapWallImminent:true});
  expect(readM2TracerFailure(cause,admittedCodes)).toEqual({code:outer,compilerStartupPhase:'cold-entry-import',compilerBootstrapWallImminent:true});
 }
 const warm=Object.assign(Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=initialize'),{queryCompilerDiagnostic:{compilerStartupPhase:'warm-entry-import',compilerBootstrapWallImminent:true}});
 expect(readM2TracerFailure(warm,admittedCodes)).toEqual({code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize',compilerStartupPhase:'warm-entry-import',compilerBootstrapWallImminent:true});
 for(const value of [false,'true',1,undefined])expect(readM2TracerFailure(Object.assign(Error('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'),{compilerBootstrapWallImminent:value}),admittedCodes)).toEqual({code:'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'});
 let reads=0;const accessor=Error('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED');Object.defineProperty(accessor,'compilerBootstrapWallImminent',{get:()=>{reads++;throw Error('PRIVATE');}});
 expect(readM2TracerFailure(accessor,admittedCodes)).toEqual({code:'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'});expect(reads).toBe(0);
});


it('retains only the closed compiler emission phase/category/check on the matching generic refusal', () => {
  const admitted = new Set(['LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED']);
  const emissionFailure = { phase: 'emit-reactive', category: 'unknown', check: 'unknown' };
  const cause = Object.assign(Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'), { emissionFailure, private: '/private/NEVER' });
  expect(readM2TracerFailure(cause, admitted)).toEqual({ code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', emissionFailure });
  expect(readM2TracerFailure(Object.assign(Error('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'), { emissionFailure }), admitted))
    .toEqual({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED' });
  let reads = 0; const deny = () => { reads++; throw Error('PRIVATE'); };
  for (const value of [{ ...emissionFailure, phase: '/private/NEVER' }, { ...emissionFailure, check: 'file-read' },
    { ...emissionFailure, private: 'NEVER' }, Object.defineProperty({ ...emissionFailure }, 'phase', { get: deny }),
    new Proxy({}, { get: deny, ownKeys: deny, getOwnPropertyDescriptor: deny, getPrototypeOf: deny })]) {
    expect(readM2TracerFailure(Object.assign(Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'), { emissionFailure: value }), admitted))
      .toEqual({ code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED' });
  }
  const accessor = Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'); Object.defineProperty(accessor, 'emissionFailure', { get: deny });
  expect(readM2TracerFailure(accessor, admitted)).toEqual({ code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED' });
  expect(reads).toBe(0);
});
