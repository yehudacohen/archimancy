// Pure supplier descriptor planning. No files, parser, process or application.
import { expect, it, vi } from 'vitest';
import { prepareNativeRuntimePreflightBatches } from '../src/pipeline/local-runtime-preflight-plan.js';
import { maximumPreflightBatchDescriptorBytes, maximumPreflightBatchInputs } from '../src/pipeline/local-runtime-preflight-batch-limits.js';
const input = (name = 'read') => ({ workload: `reactive:query.${name}`, source: `/neutral/${name}.mjs`, digest: `sha256:${'a'.repeat(64)}` });
it('chunks a whole inventory in exact order at the existing process bound', () => {
  const entries = Array.from({ length: 257 }, (_, index) => input(String(index)));
  const steps = prepareNativeRuntimePreflightBatches(entries);
  expect(steps.map(step => [step.kind,step.offset,step.inputs.length])).toEqual([['isolated',0,128],['isolated',128,128],['isolated',256,1]]);
  expect(steps.flatMap(step => step.inputs.map(value => value.source))).toEqual(entries.map(value => value.source));
  expect(steps.every(step => step.inputs.length <= maximumPreflightBatchInputs && Object.isFrozen(step) && Object.isFrozen(step.inputs))).toBe(true);
  expect(Object.isFrozen(steps)).toBe(true);
});
it('splits on UTF-8 descriptor bytes, including array framing, without truncating a member', () => {
  const allowedExternalFiles = Array.from({ length: 400 }, () => `/neutral/${'é'.repeat(1000)}`);
  const entries = [0,1,2].map(index => ({ ...input(String(index)),allowedExternalFiles }));
  const steps = prepareNativeRuntimePreflightBatches(entries);
  expect(steps.map(step => step.inputs.length)).toEqual([2,1]);
  expect(steps.every(step => Buffer.byteLength(JSON.stringify(step.inputs)) <= maximumPreflightBatchDescriptorBytes)).toBe(true);
  expect(steps.flatMap(step => step.inputs)).toHaveLength(3);
  expect(steps[0]?.inputs[0]?.allowedExternalFiles).toEqual(allowedExternalFiles);
});
it('keeps each bytes-only member as an ordered parent-side barrier', () => {
  const integrity = { ...input('asset'),validation:'bytes-only' as const,expectedBytes:8,importRoot:'/neutral' };
  expect(prepareNativeRuntimePreflightBatches([input('a'),integrity,input('b'),integrity,integrity]).map(step => [step.kind,step.offset,step.inputs.length]))
    .toEqual([['isolated',0,1],['integrity',1,1],['isolated',2,1],['integrity',3,1],['integrity',4,1]]);
});
it('copies every checked optional field before the caller can mutate it', () => {
  const allowedExternalFiles = ['/neutral/dependency.mjs'];
  const member = { ...input(),moduleFormat:'commonjs' as const,validation:'syntax-and-bytes' as const,expectedBytes:7,importRoot:'/neutral',allowedExternalFiles };
  const entries = [member], plan = prepareNativeRuntimePreflightBatches(entries);
  member.source = '/neutral/new.mjs'; allowedExternalFiles.push('/neutral/new.mjs'); entries.length = 0;
  expect(plan[0]?.inputs).toEqual([{ ...input(),moduleFormat:'commonjs',validation:'syntax-and-bytes',expectedBytes:7,importRoot:'/neutral',allowedExternalFiles:['/neutral/dependency.mjs'] }]);
  expect(Object.isFrozen(plan[0]?.inputs[0])).toBe(true);
});
it('accepts an empty inventory without inventing a batch', () => { expect(prepareNativeRuntimePreflightBatches([])).toEqual([]); });
it('rejects sparse, extra-key, accessor, proxy and invalid-member inventories without invoking them', () => {
  const getter = vi.fn(), trap = vi.fn();
  const accessor = Object.defineProperty([input()],'0',{ enumerable:true,get:getter });
  const extra = Object.assign([input()],{ extra:true });
  const revoked = Proxy.revocable([input()],{}); revoked.revoke();
  const inherited = Object.assign(Object.create({ source:'/neutral/read.mjs' }),{ workload:'read',digest:input().digest });
  for (const value of [null,{},revoked.proxy,Array(1),extra,accessor,new Proxy([input()],{ get:trap,ownKeys:trap,getPrototypeOf:trap }),
    [new Proxy(input(),{ getPrototypeOf:trap,ownKeys:trap })], [Object.defineProperty(input(),'source',{ enumerable:true,get:getter })], [inherited],
    [{ ...input(),allowedExternalFiles:new Proxy([],{ getPrototypeOf:trap }) }], [input(),{ ...input(),source:'relative.mjs' }]]) {
    expect(() => prepareNativeRuntimePreflightBatches(value)).toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  }
  expect(getter).not.toHaveBeenCalled(); expect(trap).not.toHaveBeenCalled();
});
it('bounds aggregate member count before copying any member', () => {
  const entries = Array(16385).fill(input()); const getter = vi.fn();
  Object.defineProperty(entries,'0',{ enumerable:true,get:getter });
  expect(() => prepareNativeRuntimePreflightBatches(entries)).toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  expect(getter).not.toHaveBeenCalled();
});
it('bounds total descriptors even when each member and chunk individually fit', () => {
  const allowedExternalFiles = Array.from({ length: 400 }, () => `/neutral/${'é'.repeat(1000)}`);
  expect(() => prepareNativeRuntimePreflightBatches(Array.from({ length: 43 }, () => ({ ...input(),allowedExternalFiles }))))
    .toThrow('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
});
