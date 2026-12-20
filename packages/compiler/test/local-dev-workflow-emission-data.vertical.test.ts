import { expect, it } from 'vitest';
import { localDevWorkflowEmissionMatchesInput as matches, snapshotLocalDevWorkflowEmissionData as snapshot } from '../src/application-workflows/local-dev-emission-data.js';
const candidate = () => ({ kind:'qualification-emission-candidate',workerId:'workflow-worker.neutral',sourcePath:'/private/tmp/neutral-generation/worker/runtime.mjs',
  digest:`sha256:${'a'.repeat(64)}`,sizeBytes:42,generatedSourceDigest:`sha256:${'b'.repeat(64)}`,membershipDigest:`sha256:${'c'.repeat(64)}` });
it('copies exact bounded data without issuing compiler, generation or executable authority', () => {
  const input = candidate(), copy = snapshot(input); input.sizeBytes = 99;
  expect(copy.sizeBytes).toBe(42); expect(Object.isFrozen(copy)).toBe(true);
  expect(snapshot(Object.assign(Object.create(null),candidate()))).toEqual(copy);
  expect(Object.keys(copy).sort()).toEqual(['digest','generatedSourceDigest','kind','membershipDigest','sizeBytes','sourcePath','workerId']);
});
it('refuses executable/structural shapes without invoking getters or proxy traps', () => {
  let reads = 0;
  const values = [undefined,null,[],new Date(),Object.create(candidate()),
    new Proxy(candidate(),{ ownKeys() { reads++; throw new Error('PRIVATE'); } }),
    Object.defineProperty(candidate(),'digest',{ enumerable:true,get() { reads++; throw new Error('PRIVATE'); } }),
    { ...candidate(),unexpected:true },{ ...candidate(),[Symbol('private')]:true }];
  for (const value of values) expect(() => snapshot(value)).toThrow('check=data');
  expect(reads).toBe(0);
});
it.each([
  { kind:'ordinary' },{ workerId:'' },{ workerId:'x'.repeat(4097) },{ workerId:'private\nvalue' },
  { sourcePath:'relative.mjs' },{ sourcePath:'/private/tmp/root/../runtime.mjs' },{ sourcePath:'/private/tmp/runtime.cjs' },
  { sourcePath:'/private/tmp/private\nvalue.mjs' },{ sourcePath:`/${'x'.repeat(32768)}.mjs` },
  { digest:'a'.repeat(64) },{ membershipDigest:`sha256:${'A'.repeat(64)}` },{ generatedSourceDigest:null },
  { sizeBytes:0 },{ sizeBytes:-1 },{ sizeBytes:0.5 },{ sizeBytes:Infinity },{ sizeBytes:NaN },{ sizeBytes:Number.MAX_SAFE_INTEGER+1 },
])('refuses invalid scalar data %#', change => { expect(() => snapshot({ ...candidate(),...change })).toThrow('check=data'); });
it('binds only the requested single worker, original directory and byte bound', () => {
  const data = snapshot(candidate()), root = '/private/tmp/neutral-generation';
  expect(matches(data,data.workerId,root,42)).toBe(true);
  expect(matches(undefined,undefined,root,42)).toBe(true);
  expect(matches(data,undefined,root,42)).toBe(false);
  expect(matches(undefined,data.workerId,root,42)).toBe(false);
  expect(matches(data,'other',root,42)).toBe(false);
  expect(matches(data,data.workerId,root,41)).toBe(false);
  for (const sourcePath of ['/private/tmp/neutral-generation-sibling/runtime.mjs','/private/tmp/runtime.mjs'])
    expect(matches(snapshot({ ...data,sourcePath }),data.workerId,root,42)).toBe(false);
});
