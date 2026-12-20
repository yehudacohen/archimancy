// typecast-file-boundary: closed inert fixtures deliberately exercise nominal and malformed DATA boundaries; no process, provider, lease or execution authority is created.
// IPC data/state-machine tests only. No child, Worker, process signal, genuine
// discovery, file publication or application/provider execution is performed.

import { createApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { expect, it, vi } from 'vitest';
import { compilationPhaseNames } from '../src/pipeline/compilation-observation.js';
import { createLocalDevQueryChildChannel } from '../src/pipeline/local-dev-query-child-channel.js';
import type { LocalDevQueryCompilerProducer } from '../src/pipeline/local-dev-query-compiler-boot.js';
import { localDevQueryProcessBoot, localDevQueryProcessControl, localDevQueryProcessSession } from '../src/pipeline/local-dev-query-process-protocol.js';
import { localDevQueryBodyRequest, localDevQueryStageExchange } from '../src/pipeline/local-dev-query-protocol.js';
import type { LocalDevQueryStageFrame } from '../src/pipeline/local-dev-query-stage.js';

const digest = `sha256:${'a'.repeat(64)}` as const;
function bootFixture() {
  return localDevQueryProcessBoot({ entrypoint: '/private/tmp/neutral/app.ts', compositionName: 'composition', profile: 'local', outDir: '/private/tmp/neutral/compiler',
    sourceBundleDigest: digest, graphDigest: digest, sourcePlanDigest: digest, requirementsDigest: digest, expectedRuntimeSourceIdentity: digest,
    retainedOutputBudgetBytes: 1024 * 1024, configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] },
  { modulePath: '/private/tmp/neutral/query.ts', baselineSource: 'export const query = () => 1;', queryNodeId: 'query:neutral' }, 'b'.repeat(64),
  { timeBudgetMs: 60_000, maximumGroupRssBytes: 1024 * 1024 * 1024 });
}
function channelFixture(onSend?: (value: unknown) => Promise<void>) {
  const boot = bootFixture(), session = localDevQueryProcessSession(boot), sent: unknown[] = [];
  let onRequest: LocalDevQueryCompilerProducer['request'] = async () => { throw new Error('NEUTRAL_REQUEST_UNSET'); };
  let requestObservation: import('../src/pipeline/compilation-observation.js').CompilationObservation | undefined;
  const request = vi.fn((value: unknown) => onRequest(value)), close = vi.fn(async () => {}), retire = vi.fn(() => {});
  const owner: LocalDevQueryCompilerProducer = { request, close, observation: () => ({ state: 'open', revision: 0, completed: 0,
    waitingForAdvance: false, busy: false, maximumRequests: 1024, ...(requestObservation ? { requestObservation } : {}) }) };
  const channel = createLocalDevQueryChildChannel({ boot, owner, retire, send: async value => { sent.push(value); await onSend?.(value); } });
  const body = localDevQueryBodyRequest(session, 1, 'export const query = () => 2;');
  const staged: LocalDevQueryStageFrame = { apiVersion: 'archimancy.localDevQueryStage/v1alpha1', kind: 'staged', nonce: boot.nonce,
    binding: boot.binding, revision: 1, sourceDigest: body.sourceDigest, planDigest: digest, stageDigest: digest, entries: [{ index: 0, entryDigest: digest, executionFiles: createApplicationRuntimeExecutionFiles([
      { path: 'runtime.mjs', kind: 'entrypoint', bytes: 0, mode: 0o600, digest },
      { path: 'Dockerfile', kind: 'dockerfile', bytes: 0, mode: 0o600, digest },
      { path: '.dockerignore', kind: 'dockerignore', bytes: 0, mode: 0o600, digest },
    ]) }] };
  return { boot, channel, sent, request, close, retire, body, staged, setObservation: (value: typeof requestObservation) => { requestObservation=value; }, setRequest: (use: typeof onRequest) => { onRequest = use; } };
}

const timingSnapshot = {apiVersion:'archimancy.compilationObservation/v1alpha1' as const,state:'complete' as const,elapsedMs:7,process:{mainThread:true,threadId:0},phases:compilationPhaseNames.map(phase=>({phase,calls:2,active:0,failures:0,inclusiveMs:4,firstStartedMs:0,lastFinishedMs:7}))};
it('sends exactly one correlated numeric observation after producer join and before validated data',async()=>{
 let f: ReturnType<typeof channelFixture>;
 f=channelFixture(async value=>{if(value && typeof value==='object' && Reflect.get(value,'kind')==='staged')f.channel.receive(localDevQueryStageExchange('advance-stage',f.staged,digest));});
 f.setObservation(timingSnapshot);f.setRequest(async()=>{const ack=await f.channel.staged(f.staged);return localDevQueryStageExchange('validated-stage',f.staged,ack.outputDigest);});
 f.channel.receive(f.body);await vi.waitFor(()=>expect(f.sent).toHaveLength(3));
 expect(f.sent.map(value=>Reflect.get(value as object,'kind'))).toEqual(['staged','request-observation','validated-stage']);
 expect(f.sent[1]).toEqual({apiVersion:'archimancy.localDevQueryProcess/v1alpha1',kind:'request-observation',nonce:f.body.nonce,binding:f.body.binding,revision:f.body.revision,sourceDigest:f.body.sourceDigest,observation:timingSnapshot});
 await vi.waitFor(()=>expect(f.channel.observation().busy).toBe(false));f.channel.receive(localDevQueryProcessControl(f.boot,'close'));await f.channel.done;expect(f.retire).not.toHaveBeenCalled();
});
it('close joins a blocked diagnostic send and withholds validated data after close starts',async()=>{
 let release=()=>{};const held=new Promise<void>(resolve=>{release=resolve;});let f:ReturnType<typeof channelFixture>;
 f=channelFixture(async value=>{const kind=value&&typeof value==='object'?Reflect.get(value,'kind'):undefined;if(kind==='staged')f.channel.receive(localDevQueryStageExchange('advance-stage',f.staged,digest));if(kind==='request-observation')await held;});
 f.setObservation(timingSnapshot);f.setRequest(async()=>{const ack=await f.channel.staged(f.staged);return localDevQueryStageExchange('validated-stage',f.staged,ack.outputDigest);});
 f.channel.receive(f.body);await vi.waitFor(()=>expect(f.sent).toHaveLength(2));f.channel.receive(localDevQueryProcessControl(f.boot,'close'));expect(f.close).not.toHaveBeenCalled();expect(f.channel.observation().busy).toBe(true);release();await f.channel.done;
 expect(f.sent.map(value=>Reflect.get(value as object,'kind'))).toEqual(['staged','request-observation','closed']);expect(f.close).toHaveBeenCalledTimes(1);expect(f.retire).not.toHaveBeenCalled();
});
// Timing is optional diagnostics: a snapshot that cannot be encoded supplies
// no timing frame and never turns a validated stage into a request failure.
it('omits malformed observed timing and still sends the validated stage',async()=>{
 let f:ReturnType<typeof channelFixture>;f=channelFixture(async value=>{if(value&&typeof value==='object'&&Reflect.get(value,'kind')==='staged')f.channel.receive(localDevQueryStageExchange('advance-stage',f.staged,digest));});
 f.setObservation({...timingSnapshot,state:'failed'});f.setRequest(async()=>{const ack=await f.channel.staged(f.staged);return localDevQueryStageExchange('validated-stage',f.staged,ack.outputDigest);});
 f.channel.receive(f.body);await vi.waitFor(()=>expect(f.channel.observation().busy).toBe(false));
 expect(f.sent.map(value=>Reflect.get(value as object,'kind'))).toEqual(['staged','validated-stage']);
 f.channel.receive(localDevQueryProcessControl(f.boot,'close'));await f.channel.done;expect(f.retire).not.toHaveBeenCalled();
});


it('retains the real request failure as the local channel rejection cause while retiring exactly once', async () => {
  const f = channelFixture();
  const original = new Error('NEUTRAL_REQUEST_EMISSION_FAILURE');
  f.setRequest(async () => { throw original; });
  f.channel.receive(f.body);
  const rejected = await f.channel.done.catch(cause => cause);
  expect(rejected).toBeInstanceOf(Error);
  expect(rejected.message).toContain('check=exchange');
  expect(rejected.cause).toBe(original);
  expect(original.stack).toContain('NEUTRAL_REQUEST_EMISSION_FAILURE');
  expect(f.sent).toEqual([]);
  expect(f.retire).toHaveBeenCalledTimes(1);
  expect(f.channel.observation().state).toBe('failed');
});
