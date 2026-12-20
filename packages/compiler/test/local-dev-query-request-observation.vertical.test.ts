// typecast-file-boundary: closed inert fixtures deliberately exercise nominal and malformed DATA boundaries; no process, provider, lease or execution authority is created.

import { expect, it } from 'vitest';
import { compilationPhaseNames, createCompilationObservation, observeCompilationPhase, recordHttpCachePublication } from '../src/pipeline/compilation-observation.js';
import { localDevQueryRequestObservation, readLocalDevQueryRequestObservation as read } from '../src/pipeline/local-dev-query-request-observation.js';

const expected=Object.freeze({nonce:'a'.repeat(64),binding:'sha256:'+'b'.repeat(64),revision:1,sourceDigest:'sha256:'+'c'.repeat(64)});
const observation=Object.freeze({apiVersion:'archimancy.compilationObservation/v1alpha1' as const,state:'complete' as const,elapsedMs:10,process:{mainThread:true,threadId:0},phases:[{phase:'compiler-unit-proof' as const,calls:2,active:0,failures:0,inclusiveMs:6,firstStartedMs:0,lastFinishedMs:9},{phase:'bundling' as const,calls:1,active:0,failures:0,inclusiveMs:3,firstStartedMs:3,lastFinishedMs:6}]});
it('round trips a closed completed numeric observation with unit proof and bundling',()=>{const packet=localDevQueryRequestObservation(expected,observation);expect(read(packet,expected)).toEqual(packet);expect(Object.isFrozen(packet)).toBe(true);expect(packet.observation.phases).toHaveLength(2);});
it.each(['nonce','binding','revision','sourceDigest'] as const)('refuses wrong %s correlation',key=>{const packet=localDevQueryRequestObservation(expected,observation);expect(read({...packet,[key]:key==='revision'?2:'other'},expected)).toBeUndefined();});
it.each([undefined,null,[],{},true,1,'packet'])('refuses malformed outer shapes',value=>{expect(read(value,expected)).toBeUndefined();});
it.each(['active','failed'])('only completed successful requests can produce timing %s',state=>{const packet=localDevQueryRequestObservation(expected,observation);expect(read({...packet,observation:{...observation,state}},expected)).toBeUndefined();});
it.each([{active:1},{failures:1},{inclusiveMs:Infinity},{inclusiveMs:-1},{calls:1.5},{phase:'/private/path'}])('refuses malformed/unfinished phases %j',patch=>{const packet=localDevQueryRequestObservation(expected,observation);expect(read({...packet,observation:{...observation,phases:[{...observation.phases[0],...patch}]}},expected)).toBeUndefined();});
it('refuses extra fields and duplicate phases',()=>{const packet=localDevQueryRequestObservation(expected,observation);expect(read({...packet,authority:true},expected)).toBeUndefined();expect(read({...packet,observation:{...observation,phases:[observation.phases[0],observation.phases[0]]}},expected)).toBeUndefined();});
it('refuses accessors without invoking them',()=>{let calls=0;const packet={...localDevQueryRequestObservation(expected,observation)};Object.defineProperty(packet, 'nonce',{enumerable:true,get(){calls++;throw Error('MUST_NOT_RUN');}});expect(read(packet,expected)).toBeUndefined();expect(calls).toBe(0);});
it('keeps nested compiler/storage views out of the encoder',()=>{const packet=localDevQueryRequestObservation(expected,{...observation,compilerProcess:{bundling:[]}});expect(packet.observation).toEqual(observation);expect('compilerProcess'in packet.observation).toBe(false);});


it('round trips every supplier phase at the closed row bound and keeps the vocabulary immutable',async()=>{
 const measured=createCompilationObservation();
 await measured.run(async()=>{for(const phase of compilationPhaseNames)await observeCompilationPhase(phase,async()=>{});});
 const snapshot=measured.snapshot(),packet=localDevQueryRequestObservation(expected,snapshot);
 expect(packet.observation.phases.map(row=>row.phase)).toEqual(compilationPhaseNames);
 expect(read(JSON.parse(JSON.stringify(packet)),expected)).toEqual(packet);
 expect(Object.isFrozen(compilationPhaseNames)).toBe(true);expect(Reflect.set(compilationPhaseNames,0,'PRIVATE_UNKNOWN_PHASE')).toBe(false);
 const first=packet.observation.phases[0];if(!first)throw Error('NEUTRAL_PHASE_REQUIRED');
 expect(read({...packet,observation:{...snapshot,phases:[...snapshot.phases,first]}},expected)).toBeUndefined();
 for(const phase of ['source-web-capture','source-migration-inventory','source-web-module-analysis','source-web-native-imports'])expect(compilationPhaseNames).toContain(phase);
 for(const phase of ['preflight-integrity','preflight-in-process','preflight-parser-single','preflight-parser-batch'])expect(compilationPhaseNames).toContain(phase);
 expect(compilationPhaseNames).toContain('compiler-unit-layout');expect(compilationPhaseNames).toContain('compiler-unit-files');
 for(const phase of ['query-native-artifact-proof', 'query-output-candidate-proof', 'query-native-artifact-metadata', 'query-native-baseline-proof', 'query-native-workload-lowering', 'query-native-replacement-check', 'query-native-launch-context', 'query-native-launch-proof', 'query-native-value-comparison', 'query-discovery-resolver-pair', 'query-discovery-baseline-build', 'query-discovery-edited-build', 'query-discovery-retained-build', 'query-discovery-witness'])expect(compilationPhaseNames).toContain(phase);
});


it('carries closed cache publication outcomes without turning it into a compile failure', async () => {
  const observed = createCompilationObservation();
  await observed.run(async () => {
    recordHttpCachePublication('input-proof');
    recordHttpCachePublication('storage-refused');
    recordHttpCachePublication('stored');
  });
  const packet = localDevQueryRequestObservation(expected, observed.snapshot());
  expect(read(JSON.parse(JSON.stringify(packet)), expected)).toEqual(packet);
  expect(packet.observation.phases.map(({ phase, calls, failures }) => [phase, calls, failures])).toEqual([
    ['cache-http-input-refused', 1, 0], ['cache-http-storage-refused', 1, 0], ['cache-http-stored', 1, 0],
  ]);
});

it('round trips all bounded child step marks without accepting progress as a completed observation', async () => {
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const { localDevQueryRequestStep, localDevQueryRequestSteps, readLocalDevQueryRequestStep } = await import('../src/pipeline/local-dev-query-request-step.js');
  expect(localDevQueryRequestSteps).toHaveLength(24);
  for (const step of localDevQueryRequestSteps) {
    const frame = localDevQueryRequestStep(expected, step);
    expect(readLocalDevQueryRequestStep(JSON.parse(JSON.stringify(frame)), expected)).toBe(step);
    expect(Object.isFrozen(frame)).toBe(true); expect(read(frame, expected)).toBeUndefined();
    for (const patch of [{ nonce: 'f'.repeat(64) }, { revision: 2 }, { binding: 'sha256:' + 'f'.repeat(64) },
      { sourceDigest: 'sha256:' + 'f'.repeat(64) }, { step: '/private/source' }, { authority: true }, { kind: 'validated-stage' }]) {
      expect(readLocalDevQueryRequestStep({ ...frame, ...patch }, expected)).toBeUndefined();
    }
  }
  let reads = 0;
  const frame = localDevQueryRequestStep(expected, 'emission');
  const getter = Object.defineProperty({ ...frame }, 'step', { enumerable: true, get() { reads++; return 'emission'; } });
  expect(readLocalDevQueryRequestStep(getter, expected)).toBeUndefined();
  expect(readLocalDevQueryRequestStep(new Proxy(frame, { ownKeys() { reads++; throw Error('MUST_NOT_RUN'); } }), expected)).toBeUndefined();
  expect(reads).toBe(0);
});
