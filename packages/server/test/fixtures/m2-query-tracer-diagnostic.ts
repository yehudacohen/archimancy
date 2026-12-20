import { isProxy } from 'node:util/types';
import { readCompilerEmissionFailure } from '../../../compiler/src/pipeline/compiler-emission-failure.js';
import { localDevQueryProcessFailurePhases } from '../../../compiler/src/pipeline/local-dev-query-failure-phases.js';
import { readLocalDevRuntimeWatchdogNotice } from '../../../compiler/src/pipeline/local-dev-runtime-watchdog-notice.js';

// Test-only projection. Closed known checks only; never returns exception text,
// paths, stacks, causes or arbitrary diagnostic fields from authored code.
const families: Readonly<Record<string,readonly string[]>> = Object.freeze({
  LOCAL_DEV_NATIVE_BASELINE_CHECKPOINT_REQUIRED: ['origin','graph','released','lowering'],
  LOCAL_DEV_QUERY_METADATA_CHECKPOINT_REQUIRED: ['layout','contract','entrypoint','container','publication','bytes'],
  LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED: ['policy','private-root','context','capacity','source','storage','released','closed'],
  LOCAL_DEV_QUERY_BYTE_LIFETIME_CHECKPOINT_REQUIRED: ['policy','closed','capacity','busy','origin','state','currentness','selection'],
  LOCAL_DEV_QUERY_OUTPUT_SET_CHECKPOINT_REQUIRED: ['origin','envelope','placement','membership','private-input','entrypoint','released','busy'],
  LOCAL_DEV_QUERY_NATIVE_RUNTIME_CHECKPOINT_REQUIRED: ['origin','membership','unchanged-process','topology','resolver','drift','released'],
  LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED: 'acknowledgement baseline body busy byte-reference byte-reference-busy byte-reference-capacity candidate capture close-incomplete closed exchange generation input module-currentness parent-body parent-body-candidate parent-body-capture parent-body-input parent-body-member policy preparation request revision timeout'.split(' '),
  LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED: ['origin','selection','closed','busy','initialize'],
  LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED: ['origin','coordinates','configuration','selection','private-source','runtime-source','issuer-closed'],
  LOCAL_NATIVE_WORKFLOW_QUALIFICATION_CHECKPOINT_REQUIRED: ['origin','ready','claim'],
});
const field=(value:unknown,key:string):unknown=>{
  if(!value || typeof value!=='object' || isProxy(value))return undefined;
  const d=Object.getOwnPropertyDescriptor(value,key);return d&&Object.hasOwn(d,'value')?d.value:undefined;
};
const fixtureCodes=new Set([
 'M2_TRACER_REFRESH_TRAFFIC_FAILED',
 'M2_TRACER_PROFILE_OFF_REQUIRED','M2_TRACER_COMPILER_RESTARTED','M2_TRACER_CHILD_TIMING_UNOBSERVED',
 'M2_TRACER_PARENT_CPU_PROFILE_INCOMPLETE','M2_TRACER_QUERY_READ_FAILED','M2_TRACER_QUERY_RESULT_INVALID','M2_TRACER_QUERY_BODY_OVERSIZE',
 'M2_TRACER_QUERY_DEADLINE','M2_TRACER_QUERY_TRANSPORT_UNAVAILABLE','M2_TRACER_CAMPAIGN_DEADLINE',
 'M2_TRACER_REFRESH_TRAFFIC_FAILED',
 'M2_READY_OBSERVATION_REQUIRED','M2_PROCESS_MEMBERSHIP_INVALID','M2_READY_OBSERVATION_CHANGED',
 'M2_QUERY_PAIR_REQUIRED','M2_PROCESS_BIRTH_CHANGED','M2_BIRTH_OBSERVATION_INVALID','M2_OBSERVATION_NOT_ISSUED',
 'M2_UPDATE_ROOT_CONTINUITY_INVALID','M2_CHANGED_PROCESS_NOT_REPLACED','M2_UNCHANGED_PROCESS_REPLACED','M2_UNCHANGED_CONFIGURATION_CHANGED',
 // Closed own-fixture failures for the automatic polling/root gate; no causes or values.
 'M2_TRACER_AUTOMATIC_WARM_PATH_UNOBSERVED','M2_TRACER_CLOSE_UNCONFIRMED','M2_TRACER_COLD_FALLBACK_UNOBSERVED','M2_TRACER_CURRENTNESS_UNCONFIRMED','M2_TRACER_EDIT_SEAM_MISSING','M2_TRACER_HEAVY_CLAIM_NOT_CURRENT','M2_TRACER_HOST_INPUT_INVALID','M2_TRACER_HOST_INPUT_MISSING','M2_TRACER_MATCHING_BUILD_REQUIRED','M2_TRACER_PORT_UNAVAILABLE','M2_TRACER_QUALIFIED_POSTGRES_IMAGE_MISSING','M2_TRACER_QUERY_PAIR_MISSING','M2_TRACER_READY_REQUIRED','M2_TRACER_RETIREMENT_PROBE_INVALID','M2_TRACER_RETIREMENT_UNCONFIRMED','M2_TRACER_SOURCE_CHANGED','M2_TRACER_TOOLCHAIN_UNQUALIFIED','M2_TRACER_UNEXPECTED_UPDATE_COUNT','M2_TRACER_WATCHER_BUSY','M2_TRACER_WATCHER_CLOSE_UNCONFIRMED','M2_TRACER_WATCHER_READY_DEADLINE',
]);
/** Only existing public numeric-observation discriminants; no path/stack or
 * arbitrary controller/callback data enters the retained failure receipt. */
export function readM2TracerUpdateBoundary(value:unknown) {
 const phase=['preparation','apply','ready-commit'].find(v=>v===field(value,'phase'))??'not-observed';
 const state=['active','complete','failed'].find(v=>v===field(value,'state'))??'not-observed';
 return Object.freeze({phase,state});
}
export function readM2TracerFailure(cause:unknown,publicCodes:ReadonlySet<string>) {
  const message=field(cause,'message'),match=typeof message==='string'&&message.length<=256?/^([A-Z][A-Z0-9_]+)(?: check=([a-z-]+))?$/u.exec(message):undefined;
  let code='M2_TRACER_STEP_REFUSED',check:string|undefined;
  const knownCheck=match?.[1]&&match[2]&&families[match[1]]?.includes(match[2])?match[2]:undefined;
  if(match?.[1] && (publicCodes.has(match[1]) || knownCheck
    || ((match[1]==='LOCAL_NATIVE_QUERY_DEV_CHECKPOINT_REQUIRED'||fixtureCodes.has(match[1]))&&!match[2]))) {code=match[1];check=knownCheck;}
  const observation=code==='LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED'&&check==='initialize'?field(cause,'queryCompilerDiagnostic'):undefined;
  const compilerPhase=[...localDevQueryProcessFailurePhases,'not-observed'].find(v=>v===field(observation,'compilerPhase'));
  const compilerCheck=['none','transport','preparation','close-incomplete','not-observed'].find(v=>v===field(observation,'check'));
  const startup=code==='LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'||code==='LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'?field(cause,'compilerStartupPhase'):field(observation,'compilerStartupPhase');
  const compilerStartupPhase=[...localDevQueryProcessFailurePhases,'not-observed'].find(v=>v===startup);
  const compilerBootstrapWallImminent=(code==='LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'||code==='LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'?field(cause,'compilerBootstrapWallImminent'):field(observation,'compilerBootstrapWallImminent'))===true;
  const exit=code==='LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'?field(cause,'exitCode'):undefined;
  const compilerExitCode=typeof exit==='number'&&Number.isSafeInteger(exit)&&exit>=0&&exit<=255?exit:undefined;
  const signal=code==='LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'?field(cause,'signal'):undefined;
  const compilerSignal=signal===null?null:['SIGABRT','SIGTERM','SIGKILL','SIGSEGV','SIGINT','SIGHUP','SIGQUIT','SIGBUS','SIGILL','SIGFPE','SIGTRAP','unknown'].find(value=>value===signal);
  const compilerWatchdog=readLocalDevRuntimeWatchdogNotice(field(observation,'compilerWatchdog'));
  const emissionFailure=code==='LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'?readCompilerEmissionFailure(field(cause,'emissionFailure')):undefined;
  return Object.freeze({code,...(check?{check}:{}),...(emissionFailure?{emissionFailure}:{}),...(compilerPhase?{compilerPhase}:{}),...(compilerCheck?{compilerCheck}:{}),...(compilerStartupPhase?{compilerStartupPhase}:{}),...(compilerBootstrapWallImminent?{compilerBootstrapWallImminent:true}:{}),...(compilerWatchdog?{compilerWatchdog}:{}),...(compilerExitCode===undefined?{}:{compilerExitCode}),...(compilerSignal===undefined?{}:{compilerSignal})});
}


/** Passive close progress survives a rejected close; it never converts that
 * rejection into a joined lifecycle or a successful retirement receipt. */
export function readM2TracerCloseBoundary(value:unknown){
 const state=['closing','closed','failed'].find(row=>row===field(value,'state'))??'not-observed';
 const stage=['pending-operations','owner-observations','compiler-retirement','store-close','complete'].find(row=>row===field(value,'stage'))??'not-observed';
 const count=(key:string)=>{const observed=field(value,key);return typeof observed==='number'&&Number.isSafeInteger(observed)&&observed>=0&&observed<=1000000?observed:undefined;};
 const pendingOperations=count('pendingOperations'),pendingOwnerObservations=count('pendingOwnerObservations');
 return Object.freeze({state,stage,...(pendingOperations===undefined?{}:{pendingOperations}),...(pendingOwnerObservations===undefined?{}:{pendingOwnerObservations})});
}
