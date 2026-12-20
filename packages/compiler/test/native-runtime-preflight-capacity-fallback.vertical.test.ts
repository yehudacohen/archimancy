import { expect, it } from 'vitest';
import { prepareNativeRuntimePreflightBatches, tryPrepareNativeRuntimePreflightBatches } from '../src/pipeline/local-runtime-preflight-plan.js';
const input = () => ({ workload:'query.neutral',source:'/neutral/read.mjs',digest:`sha256:${'a'.repeat(64)}` });
it('retains the strict planner refusal while classifying only a genuine count capacity miss', () => {
  const entries = Array.from({ length:16385 }, input);
  expect(() => prepareNativeRuntimePreflightBatches(entries)).toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  expect(tryPrepareNativeRuntimePreflightBatches(entries)).toBeUndefined();
});
it('does not convert a malformed descriptor or getter actually reached within planning capacity', () => {
  let reads = 0;
  const bad = [input()]; Object.defineProperty(bad,'0',{enumerable:true,get(){ reads++; return input(); }});
  expect(() => tryPrepareNativeRuntimePreflightBatches(bad)).toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  expect(reads).toBe(0);
  expect(() => tryPrepareNativeRuntimePreflightBatches([{...input(),source:'relative'}])).toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
});
it('still validates/copies the complete nominal plan before any asynchronous work', () => {
  const entries = [input(),input()]; const steps = tryPrepareNativeRuntimePreflightBatches(entries);
  expect(steps).toHaveLength(1); const second=entries[1]; if(!second)throw Error('NEUTRAL_MEMBER_REQUIRED'); second.source='/neutral/changed.mjs'; entries.length=0;
  expect(steps?.[0]?.inputs.map(v=>v.source)).toEqual(['/neutral/read.mjs','/neutral/read.mjs']);
});

it('does not present a capacity-unexamined tail as a validated batch', () => {
  const entries = Array.from({ length:16385 }, input); let reads=0;
  Object.defineProperty(entries,'16384',{enumerable:true,get(){reads++;throw Error('unexamined');}});
  expect(tryPrepareNativeRuntimePreflightBatches(entries)).toBeUndefined();
  expect(reads).toBe(0);
  // The caller keeps its original serial validator; this result is no proof.
});

it('keeps internal chunk sizes within the unchanged transport cap', () => {
  const entries=Array.from({length:11},input);
  expect(tryPrepareNativeRuntimePreflightBatches(entries,10)?.map(step=>step.inputs.length)).toEqual([10,1]);
  for(const size of [0,-1,129,1.5,NaN]) {
    expect(()=>tryPrepareNativeRuntimePreflightBatches(entries,size)).toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  }
});
