import { localDevReactiveBuildFailureChecks } from '../src/bundling/local-dev-reactive-build-failure.js';
import { compilerEmissionBoundaries } from '../src/pipeline/compiler-emission-boundary-data.js';
import { localDevQueryBaselineFailurePhase } from '../src/pipeline/local-dev-query-failure-phases.js';
import { localRuntimeQueryCompilerInitializationError, localRuntimeQueryCompilerInitializationFailure } from '../src/pipeline/local-query-compiler-initialization-failure.js';
import {readLocalDevRuntimeWatchdogNotice} from '../src/pipeline/local-dev-runtime-watchdog-notice.js';
import {localDevRuntimeFootprintDiagnostic,reportLocalDevRuntimeFootprintDiagnostic} from '../src/pipeline/local-dev-runtime-footprint-refusal.js';
// Inert sender/timer tests. No process, Worker, signal, file or application code.
import { afterEach, expect, it, vi } from 'vitest';
import { reportLocalDevQueryEntryRefusal } from '../src/pipeline/local-dev-query-entry-refusal.js';
import { localDevQueryProcessWatchdog,readLocalDevQueryProcessWatchdog,localDevQueryProcessBoot,localDevQueryProcessRefusal,readLocalDevQueryProcessRefusal,readLocalDevQueryProcessStartup } from '../src/pipeline/local-dev-query-process-protocol.js';

const boot = { nonce: 'a'.repeat(64), binding: `sha256:${'b'.repeat(64)}` };
afterEach(() => vi.useRealTimers());
it('sends exactly the closed bound phase and tolerates a failed transport without forwarding its cause', async () => {
  const send = vi.fn(async () => { throw Error('PRIVATE_EXCEPTION_AND_PATH'); });
  await expect(reportLocalDevQueryEntryRefusal(boot, 'source-boot', send)).resolves.toBeUndefined();
  expect(send.mock.calls).toEqual([[localDevQueryProcessRefusal(boot, 'source-boot')]]);
});
it('bounds a sender that never calls back and clears its courtesy timer when it settles', async () => {
  vi.useFakeTimers(); const send = vi.fn(() => new Promise<void>(() => {})); let joined = false;
  const work = reportLocalDevQueryEntryRefusal(boot, 'producer-close', send).then(() => { joined = true; });
  expect(send).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(1); expect(joined).toBe(false);
  await vi.advanceTimersByTimeAsync(100); await work; expect(joined).toBe(true); expect(vi.getTimerCount()).toBe(0);
});
it('does not keep a courtesy timer after immediate successful delivery', async () => {
  vi.useFakeTimers(); await reportLocalDevQueryEntryRefusal(boot, 'ready-send', async () => {}); expect(vi.getTimerCount()).toBe(0);
});

it.each(['source-reproof','source-module-baseline','source-closure','baseline-emission','source-currentness'] as const)('decodes only the exact bound closed bootstrap phase %s',phase=>{
  const packet=localDevQueryProcessRefusal(boot,phase);
  expect(readLocalDevQueryProcessRefusal(packet,boot)).toEqual(packet);
  expect(readLocalDevQueryProcessRefusal({...packet,phase:'PRIVATE_PATH'},boot)).toBeUndefined();
  expect(readLocalDevQueryProcessRefusal({...packet,nonce:'c'.repeat(64)},boot)).toBeUndefined();
  expect(readLocalDevQueryProcessRefusal({...packet,error:'PRIVATE'},boot)).toBeUndefined();
});

function realBoot(){const digest=`sha256:${'c'.repeat(64)}`;return localDevQueryProcessBoot({entrypoint:'/private/tmp/neutral/app.ts',compositionName:'composition',profile:'local',outDir:'/private/tmp/neutral/out',sourceBundleDigest:digest,graphDigest:digest,sourcePlanDigest:digest,requirementsDigest:digest,expectedRuntimeSourceIdentity:digest,retainedOutputBudgetBytes:1024*1024,configurationEnvironment:{},privateConfiguration:[],privateCredentialMetadata:[]},{modulePath:'/private/tmp/neutral/app.ts',baselineSource:'export const query=()=>1;',queryNodeId:'query:neutral'},'a'.repeat(64),{timeBudgetMs:60000,maximumGroupRssBytes:128*1024*1024});}
it('correlates pre-bootstrap refusal against a REAL encoded query boot with sha256-prefixed binding',()=>{
  const request=realBoot();expect(request.binding).toMatch(/^sha256:[a-f0-9]{64}$/);
  const packet=localDevRuntimeFootprintDiagnostic(request,'compiler-unit-currentness','refused');
  expect(packet).toEqual(localDevQueryProcessRefusal(request,'compiler-unit-currentness'));
  expect(readLocalDevQueryProcessRefusal(packet,request)).toEqual(packet);
  expect(localDevRuntimeFootprintDiagnostic({...request,binding:request.binding.slice(7)},'compiler-unit-currentness','refused')).toBeUndefined();
});
it.each(['footprint-roots','compiler-unit-open','witness-install','warm-entry-import','warm-watchdog-handoff'] as const)('decodes bound startup %s without turning it into Ready or refusal',phase=>{
  const request=realBoot(),packet=localDevRuntimeFootprintDiagnostic(request,phase,'startup');
  expect(readLocalDevQueryProcessStartup(packet,request)).toEqual(packet);
  expect(readLocalDevQueryProcessRefusal(packet,request)).toBeUndefined();
  expect(readLocalDevQueryProcessStartup({...packet,nonce:'b'.repeat(64)},request)).toBeUndefined();
  expect(readLocalDevQueryProcessStartup({...packet,phase:'PRIVATE_PATH'},request)).toBeUndefined();
  expect(readLocalDevQueryProcessStartup({...packet,extra:'PRIVATE'},request)).toBeUndefined();
});
it('does not touch getters or proxy traps in the early diagnostic context',()=>{
  const request=realBoot();let reads=0;
  for(const value of [null,{...request,nonce:'short'},{...request,get binding(){reads++;return request.binding;}},new Proxy(request,{getPrototypeOf(){reads++;throw Error('PRIVATE');}})])expect(localDevRuntimeFootprintDiagnostic(value,'compiler-unit-open','refused')).toBeUndefined();
  expect(reads).toBe(0);
});
it('bounds prelude diagnostic delivery without forwarding a cause or retaining the timer',async()=>{
  vi.useFakeTimers();const request=realBoot(),send=vi.fn(()=>new Promise<void>(()=>{}));
  const pending=reportLocalDevRuntimeFootprintDiagnostic(request,'warm-entry-import','startup',send);
  expect(send).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(1);await vi.advanceTimersByTimeAsync(100);await pending;expect(vi.getTimerCount()).toBe(0);
  await expect(reportLocalDevRuntimeFootprintDiagnostic(request,'compiler-unit-member','refused',async()=>{throw Error('PRIVATE_PATH');})).resolves.toBeUndefined();expect(vi.getTimerCount()).toBe(0);
});

it('keeps watchdog reason/index/stage closed and correlated, without exception values or hooks',()=>{
 const request=realBoot(),notice={kind:'termination-notice',stage:'retiring',reason:'proof-deadline',index:4} as const;
 const packet=localDevQueryProcessWatchdog(request,notice);expect(readLocalDevQueryProcessWatchdog(packet,request)).toEqual(packet);
 expect(readLocalDevQueryProcessWatchdog({...packet,nonce:'b'.repeat(64)},request)).toBeUndefined();
 let reads=0;for(const value of [{...notice,index:8193},{...notice,index:0},{...notice,reason:'PRIVATE'},{...notice,reason:{toString(){reads++;return 'wall';}}},{...notice,get index(){reads++;return 1;}},new Proxy(notice,{getPrototypeOf(){reads++;throw Error('PRIVATE');}})])expect(readLocalDevRuntimeWatchdogNotice(value)).toBeUndefined();
 expect(reads).toBe(0);expect(readLocalDevRuntimeWatchdogNotice({...notice,stage:'imminent'})).toMatchObject({stage:'imminent',index:4});
 expect(readLocalDevRuntimeWatchdogNotice({...notice,reason:'memory',index:0,stage:'imminent'})).toBeUndefined();
});

it('round-trips every fixed baseline refusal through real bound codecs and the nominal public reader', async () => {
  const request = realBoot();
  const phases = [
    ...localDevReactiveBuildFailureChecks.map(check => localDevQueryBaselineFailurePhase(check, undefined)),
    ...compilerEmissionBoundaries.map(boundary => localDevQueryBaselineFailurePhase(undefined, boundary)),
  ];
  for (const phase of phases) {
    if (!phase) throw Error('Missing baseline failure phase');
    let observed: unknown;
    await reportLocalDevQueryEntryRefusal(request, phase, async packet => { observed = packet; });
    const decoded = readLocalDevQueryProcessRefusal(observed, request);
    expect(decoded?.phase).toBe(phase);
    if (!decoded) throw Error('Missing decoded refusal');
    const cause = localRuntimeQueryCompilerInitializationError({ check: 'transport', compilerFailurePhase: decoded.phase,
      compilerStartupPhase: 'baseline-emission', compilerInitializationStep: 'ready-wait' });
    expect(localRuntimeQueryCompilerInitializationFailure(cause)).toMatchObject({ compilerPhase: phase, check: 'initialize' });
    expect(localRuntimeQueryCompilerInitializationFailure(new Error(cause.message))).toBeUndefined();
    expect(readLocalDevQueryProcessRefusal({ ...decoded, nonce: 'c'.repeat(64) }, request)).toBeUndefined();
    expect(readLocalDevQueryProcessRefusal({ ...decoded, error: 'PRIVATE_BODY' }, request)).toBeUndefined();
  }
  expect(localDevQueryBaselineFailurePhase('PRIVATE_BODY', 'PRIVATE_PATH')).toBeUndefined();
  expect(localDevQueryBaselineFailurePhase('capacity', 'reactive-gateway')).toBe('baseline-reactive-build-capacity');
});
