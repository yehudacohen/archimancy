import { expect, it } from 'vitest';
import { localDevRootRecordControl as control, readLocalDevRootRecordControl as read } from '../src/local-dev-root-record-protocol.js';
const session = () => ({ nonce:'a'.repeat(64),binding:`sha256:${'b'.repeat(64)}`,generation:1,request:1 });
it.each(['request-root-candidates','accept-root-candidates','root-candidates-joined'] as const)('round-trips bounded immutable %s data only', kind => {
  const revision = kind === 'request-root-candidates' ? 0 : 2, frame = control(session(),kind,revision);
  expect(read(JSON.parse(JSON.stringify(frame)),session(),kind,revision)).toEqual(frame); expect(Object.isFrozen(frame)).toBe(true);
  expect(Object.keys(frame).sort()).toEqual(['apiVersion','kind','nonce','binding','generation','request','fenceRevision'].sort());
});
it('refuses requests which try to choose a local revision, with no resume/close capability', () => {
  expect(() => control(session(),'request-root-candidates',1)).toThrow('CONTROL_INVALID');
  const frame = control(session(),'request-root-candidates',0);
  for (const kind of ['resume','close','signal','sql','root-candidates-joined']) expect(read({ ...frame,kind },session(),'request-root-candidates')).toBeUndefined();
});
it.each(['nonce','binding','generation','request','fenceRevision','apiVersion','kind'] as const)('refuses mismatched %s', field => {
  const frame = control(session(),'accept-root-candidates',2);
  expect(read({ ...frame,[field]:field === 'fenceRevision' ? 3 : 'foreign' },session(),'accept-root-candidates',2)).toBeUndefined();
});
it('rejects getters/proxies/inherited/extra/symbol fields before invoking hooks', () => {
  const frame = control(session(),'accept-root-candidates',2); let reads = 0;
  const getter = { ...frame }; Object.defineProperty(getter,'nonce',{ enumerable:true,get() { reads++; throw new Error('private'); } });
  const proxy = new Proxy(frame,{ get() { reads++; throw new Error('private'); }, ownKeys() { reads++; throw new Error('private'); } });
  for (const value of [getter,proxy,Object.create(frame),{ ...frame,runIds:[] },{ ...frame,[Symbol()]:true }]) expect(read(value,session(),'accept-root-candidates',2)).toBeUndefined();
  expect(reads).toBe(0);
});
it.each([-1,0.1,NaN,Infinity,Number.MAX_SAFE_INTEGER])('refuses invalid revision%s', revision => {
  const frame = control(session(),'accept-root-candidates',2);
  expect(read({ ...frame,fenceRevision:revision },session(),'accept-root-candidates')).toBeUndefined();
});
