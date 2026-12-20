import { expect, it, vi } from 'vitest';
import { bindLocalHatchetRootRecordOwner, localHatchetRootRecordRetirementFailure,
  readLocalHatchetRootCandidateRecordsFromOwner as readCandidates, readLocalHatchetRootRecordsFromOwner } from '../src/local-hatchet-root-record-owner.js';
import type { LocalHatchetRootRecordObservation } from '../src/local-hatchet-root-records.js';

const runId = '10000000-0000-4000-8000-000000000001';
const observation: LocalHatchetRootRecordObservation = Object.freeze({ kind: 'root-record-observation',
  sourceConsistency: 'operational-root-records-only', entries: Object.freeze([{ runId, record: 'unobserved' as const }]) });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

it('uses only the exact owner handle and snapshots IDs before invoking the reader', async () => {
  const handle = Object.freeze({}), ids = [runId], reader = vi.fn(async request => {
    expect(request).toEqual({ bindingId: 'selected-binding', runIds: [runId] });
    expect(Object.isFrozen(request)).toBe(true); expect(Object.isFrozen(request.runIds)).toBe(true);
    return observation;
  });
  const owner = bindLocalHatchetRootRecordOwner(handle, reader);
  const pending = readLocalHatchetRootRecordsFromOwner(handle, 'selected-binding', ids);
  ids[0] = '20000000-0000-4000-8000-000000000002';
  await expect(pending).resolves.toBe(observation);
  for (const foreign of [{}, { ...handle }, new Proxy(handle, { get() { throw new Error('must not invoke'); } })]) {
    await expect(readLocalHatchetRootRecordsFromOwner(foreign, 'selected-binding', [runId])).rejects.toThrow('OWNER_UNAVAILABLE');
  }
  expect(reader).toHaveBeenCalledTimes(1); await owner.close();
});

it('refuses duplicate binding and invalid request data without invoking the reader', async () => {
  const handle = {}, reader = vi.fn(async () => observation), owner = bindLocalHatchetRootRecordOwner(handle, reader);
  expect(() => bindLocalHatchetRootRecordOwner(handle, reader)).toThrow('OWNER_ALREADY_BOUND');
  for (const ids of [[], [runId, runId.toUpperCase()], ['invalid']]) {
    await expect(readLocalHatchetRootRecordsFromOwner(handle, 'binding', ids)).rejects.toThrow('REQUEST_INVALID');
  }
  await expect(readLocalHatchetRootRecordsFromOwner(handle, 'bad\nbinding', [runId])).rejects.toThrow('REQUEST_INVALID');
  expect(reader).not.toHaveBeenCalled(); await owner.close();
});

it('admits one read without a queue, then allows another after the first joins', async () => {
  const first = deferred<LocalHatchetRootRecordObservation>(), handle = {};
  const reader = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(observation);
  const owner = bindLocalHatchetRootRecordOwner(handle, reader);
  const pending = readLocalHatchetRootRecordsFromOwner(handle, 'binding', [runId]);
  await expect(readLocalHatchetRootRecordsFromOwner(handle, 'binding', [runId])).rejects.toThrow('OWNER_BUSY');
  first.resolve(observation); await pending;
  await expect(readLocalHatchetRootRecordsFromOwner(handle, 'binding', [runId])).resolves.toBe(observation);
  expect(reader).toHaveBeenCalledTimes(2); await owner.close();
});

it('close cancels but joins an active read and withholds its late result', async () => {
  const started = deferred<AbortSignal>(), finish = deferred<LocalHatchetRootRecordObservation>(), handle = {};
  const owner = bindLocalHatchetRootRecordOwner(handle, async (_request, signal) => { started.resolve(signal); return finish.promise; });
  const read = readLocalHatchetRootRecordsFromOwner(handle, 'binding', [runId]);
  const rejected = expect(read).rejects.toThrow('OWNER_RETIRED');
  const signal = await started.promise;
  const close = owner.close(); expect(owner.close()).toBe(close); expect(signal.aborted).toBe(true);
  let joined = false; void close.then(() => { joined = true; });
  await Promise.resolve(); expect(joined).toBe(false);
  await expect(readLocalHatchetRootRecordsFromOwner(handle, 'binding', [runId])).rejects.toThrow('OWNER_RETIRED');
  finish.resolve(observation); await rejected; await close; expect(joined).toBe(true);
});

it('close before invocation prevents even the first reader effect', async () => {
  const handle = {}, reader = vi.fn(async () => observation), owner = bindLocalHatchetRootRecordOwner(handle, reader);
  const read = readLocalHatchetRootRecordsFromOwner(handle, 'binding', [runId]);
  const rejected = expect(read).rejects.toThrow('OWNER_RETIRED');
  await owner.close(); await rejected; expect(reader).not.toHaveBeenCalled();
});

it('joins ordinary read errors, but a nominal unretired pool keeps close failed', async () => {
  const raw = new Error('LOCAL_HATCHET_ROOT_RECORD_POOL_RETIREMENT_UNCONFIRMED');
  const first = {}, ordinary = bindLocalHatchetRootRecordOwner(first, async () => { throw raw; });
  await expect(readLocalHatchetRootRecordsFromOwner(first, 'binding', [runId])).rejects.toBe(raw);
  await expect(ordinary.close()).resolves.toBeUndefined();
  const failure = localHatchetRootRecordRetirementFailure({ ownedPool: true }), second = {};
  const unretired = bindLocalHatchetRootRecordOwner(second, async () => { throw failure; });
  await expect(readLocalHatchetRootRecordsFromOwner(second, 'binding', [runId])).rejects.toBe(failure);
  const closed = unretired.close(); await expect(closed).rejects.toBe(failure);
  expect(unretired.close()).toBe(closed);
});


const idsFor=(count:number) => Array.from({ length:count },(_,i) => `10000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
it.each([0,128,129,4096])('captures %s candidate IDs under the same joined owner without widening the ordinary SQL limit',async count => {
  const handle={},ids=idsFor(count),reader=vi.fn(async request => {
    expect(request).toEqual({ bindingId:'selected',runIds:idsFor(count),scope:'candidate-root-records' });
    expect(Object.isFrozen(request)).toBe(true); expect(Object.isFrozen(request.runIds)).toBe(true); return observation;
  });
  const owner=bindLocalHatchetRootRecordOwner(handle,reader);
  try {
    const read=readCandidates(handle,'selected',ids); ids.reverse(); await expect(read).resolves.toBe(observation);
    expect(reader).toHaveBeenCalledTimes(1);
    await expect(readLocalHatchetRootRecordsFromOwner(handle,'selected',idsFor(129))).rejects.toThrow('REQUEST_INVALID');
  } finally { await owner.close(); }
});
it('refuses oversized, duplicate, accessor and proxy candidate data before a read; owner origin precedes input hooks',async () => {
  const handle={},reader=vi.fn(async () => observation),owner=bindLocalHatchetRootRecordOwner(handle,reader); let traps=0;
  const accessor=[runId]; Object.defineProperty(accessor,'0',{ get() { traps++; throw Error('PRIVATE_ID'); } });
  const proxy=new Proxy([runId],{ getOwnPropertyDescriptor() { traps++; throw Error('PRIVATE_IDS'); } });
  try {
    for (const ids of [idsFor(4097),[runId,runId.toUpperCase()],accessor,proxy]) {
      await expect(readCandidates(handle,'selected',ids)).rejects.toThrow('REQUEST_INVALID');
    }
    await expect(readCandidates(new Proxy(handle,{ get() { traps++; throw Error('PRIVATE_HANDLE'); } }),'selected',proxy)).rejects.toThrow('OWNER_UNAVAILABLE');
    await expect(readCandidates(handle,'bad\nbinding',[])).rejects.toThrow('REQUEST_INVALID');
    expect(traps).toBe(0); expect(reader).not.toHaveBeenCalled();
  } finally { await owner.close(); }
});
it('candidate reads share the existing ordinary-read busy slot and close joins the same accepted operation',async () => {
  const started=deferred<AbortSignal>(),finish=deferred<LocalHatchetRootRecordObservation>(),handle={};
  const owner=bindLocalHatchetRootRecordOwner(handle,async (_request,signal) => { started.resolve(signal); return finish.promise; });
  const read=readCandidates(handle,'selected',idsFor(129)); void read.catch(() => {}); const signal=await started.promise;
  await expect(readLocalHatchetRootRecordsFromOwner(handle,'selected',[runId])).rejects.toThrow('OWNER_BUSY');
  await expect(readCandidates(handle,'selected',[])).rejects.toThrow('OWNER_BUSY');
  let joined=false; const close=owner.close().then(() => { joined=true; }); await Promise.resolve();
  expect(signal.aborted).toBe(true); expect(joined).toBe(false); finish.resolve(observation);
  await expect(read).rejects.toThrow('OWNER_RETIRED'); await close; expect(joined).toBe(true);
});
