// typecast-file-boundary: Inert owner snapshots test binding/currentness only.
// Physical custody and nominal credentials are exercised by the separate real
// synthetic-private-artifact fixture; the physical reader is mocked here.
import { expect, it, vi, beforeEach } from 'vitest';
import { bindSelectedLocalHatchetRootRecordOwner } from '../src/local-hatchet-root-record-selected-owner.js';
import { readLocalHatchetRootCandidateRecordsFromOwner as readCandidates, readLocalHatchetRootRecordsFromOwner } from '../src/local-hatchet-root-record-owner.js';
const probes = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../src/local-hatchet-physical-readiness.js', () => ({ readApplicationLocalHatchetOperationalRootRecords: probes.read }));
const runId = '10000000-0000-4000-8000-000000000001';
const observation = Object.freeze({ kind: 'root-record-observation', sourceConsistency: 'operational-root-records-only', entries: [] });
type Input = Parameters<typeof bindSelectedLocalHatchetRootRecordOwner>[1];
function fixture() {
  const selected = { implementation: { id: 'selected-engine' }, allocation: { databasePort: 24490 }, contribution: {}, images: {},
    networkClaimToken: '1'.repeat(64), volumeClaimToken: '2'.repeat(64), databaseContainerClaimToken: '3'.repeat(64), containerClaimToken: '4'.repeat(64) } as unknown as Input['bindings'][number]['selected'];
  let state: ReturnType<Input['snapshot']> = { generation: 1, complete: true,
    retained: Object.freeze({ daemonId: 'inert', networkId: 'a'.repeat(64), databaseContainerId: 'b'.repeat(64), containerId: 'c'.repeat(64) }),
    credential: Object.freeze({ inertNominalStandIn: true }) as unknown as NonNullable<ReturnType<Input['snapshot']>>['credential'] };
  let active = true;
  const controller = new AbortController(), current = vi.fn(async () => {}), handle = Object.freeze({});
  const owner = bindSelectedLocalHatchetRootRecordOwner(handle, { bindings: [{ bindingId: 'selected-binding', selected }],
    snapshot: id => id === 'selected-engine' ? state : undefined, isActive: () => active, assertCurrent: current, signal: controller.signal });
  return { handle, owner, selected, controller, current, get state() { return state; }, set state(value) { state = value; },
    retire: () => { active = false; }, read: () => readLocalHatchetRootRecordsFromOwner(handle, 'selected-binding', [runId]) };
}
beforeEach(() => { probes.read.mockReset().mockResolvedValue(observation); });

it('binds immutable selected coordinates, exact retained record and exact credential; no caller coordinates', async () => {
  const f = fixture(), retained = f.state?.retained, credential = f.state?.credential;
  Object.defineProperty(f.selected.allocation, 'databasePort', { value: 65500 });
  await expect(f.read()).resolves.toBe(observation);
  expect(probes.read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ allocation: { databasePort: 24490 }, retained, credential,
    assertCurrent: expect.any(Function), authorityLost: expect.any(AbortSignal) }), [runId]);
  expect(f.current).toHaveBeenCalledTimes(2); await f.owner.close();
});

it('refuses foreign/unavailable selected bindings before physical/pool effects', async () => {
  const f = fixture();
  await expect(readLocalHatchetRootRecordsFromOwner(f.handle, 'foreign-binding', [runId])).rejects.toThrow('BINDING_UNAVAILABLE');
  f.state = undefined; await expect(f.read()).rejects.toThrow('BINDING_UNAVAILABLE');
  expect(probes.read).not.toHaveBeenCalled(); await f.owner.close();
});

it.each(['incomplete', 'zero-generation', 'retired'] as const)('refuses %s before physical/pool effects', async kind => {
  const f = fixture(); if (!f.state) throw new Error('fixture missing');
  if (kind === 'retired') f.retire(); else f.state = { ...f.state, ...(kind === 'incomplete' ? { complete: false } : { generation: 0 }) };
  await expect(f.read()).rejects.toThrow(kind === 'retired' ? 'RUNTIME_RETIRED' : 'GENERATION_CHANGED');
  expect(probes.read).not.toHaveBeenCalled(); await f.owner.close();
});

it.each(['generation', 'incomplete', 'retained', 'credential'] as const)('withholds on %s change during the pre-read currentness await', async kind => {
  const f = fixture(); f.current.mockImplementationOnce(async () => {
    if (!f.state) throw new Error('fixture missing');
    f.state = { ...f.state, ...(kind === 'generation' ? { generation: 2 } : kind === 'incomplete' ? { complete: false }
      : kind === 'retained' ? { retained: { ...f.state.retained } } : { credential: { ...f.state.credential } }) };
  });
  await expect(f.read()).rejects.toThrow('GENERATION_CHANGED'); expect(probes.read).not.toHaveBeenCalled(); await f.owner.close();
});

it('withholds successful SQL when the generation changes before final owner reproof', async () => {
  const f = fixture(); probes.read.mockImplementationOnce(async () => {
    if (!f.state) throw new Error('fixture missing'); f.state = { ...f.state, generation: 2 }; return observation;
  });
  await expect(f.read()).rejects.toThrow('GENERATION_CHANGED'); expect(probes.read).toHaveBeenCalledTimes(1); await f.owner.close();
});

it('combines lease loss with owner-close cancellation and preserves exact authority failure', async () => {
  const f = fixture(), failure = new Error('owned-lease-lost');
  probes.read.mockImplementationOnce(async input => {
    f.controller.abort(failure); expect(input.authorityLost.aborted).toBe(true); await input.assertCurrent(); return observation;
  });
  await expect(f.read()).rejects.toBe(failure); await f.owner.close();
});


const candidateIds=(count:number) => Array.from({ length:count },(_,i) => `10000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
const absent=(ids:readonly string[]) => Object.freeze({ kind:'root-record-observation',sourceConsistency:'operational-root-records-only',
  entries:Object.freeze(ids.map(runId => Object.freeze({ runId,record:'unobserved' }))) });
it.each([0,1,128,129,4096])('reads %s candidates sequentially under one selected generation and withholds no partial page',async count => {
  const f=fixture(),ids=candidateIds(count),retained=f.state?.retained,credential=f.state?.credential; let active=0,maximum=0;
  probes.read.mockImplementation(async (input,batch) => {
    active++; maximum=Math.max(maximum,active);
    expect(batch.length).toBeLessThanOrEqual(128); expect(batch.length).toBeGreaterThan(0);
    expect(input.retained).toBe(retained); expect(input.credential).toBe(credential);
    await input.assertCurrent(); await Promise.resolve(); active--; return absent(batch);
  });
  try {
    const result=await readCandidates(f.handle,'selected-binding',ids);
    expect(result).toEqual(absent(ids)); expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.entries)).toBe(true);
    expect(probes.read).toHaveBeenCalledTimes(Math.ceil(count/128)); expect(maximum).toBe(count ? 1 : 0);
    expect(result).not.toHaveProperty('idle'); expect(result).not.toHaveProperty('drained');
  } finally { await f.owner.close(); }
});
it.each(['generation','incomplete','retained','credential','retired','lease'] as const)('withholds all candidate pages after %s loss following the first physical read',async kind => {
  const f=fixture(),failure=Error('PRIVATE_LEASE');
  probes.read.mockImplementationOnce(async (_input,batch) => {
    if (!f.state) throw Error('NEUTRAL_STATE');
    if (kind==='retired') f.retire(); else if (kind==='lease') f.controller.abort(failure);
    else f.state={ ...f.state,...(kind==='generation' ? { generation:2 } : kind==='incomplete' ? { complete:false }
      : kind==='retained' ? { retained:{ ...f.state.retained } } : { credential:{ ...f.state.credential } }) };
    return absent(batch);
  });
  try {
    const read=readCandidates(f.handle,'selected-binding',candidateIds(129));
    if (kind==='lease') await expect(read).rejects.toBe(failure);
    else await expect(read).rejects.toThrow(kind==='retired' ? 'RUNTIME_RETIRED' : 'GENERATION_CHANGED');
    expect(probes.read).toHaveBeenCalledTimes(1);
  } finally { await f.owner.close(); }
});
it('close aborts and joins a later candidate page, then withholds the entire aggregate',async () => {
  const f=fixture(); let entered=() => {},release=() => {},done=false;
  const reached=new Promise<void>(resolve => { entered=resolve; }),held=new Promise<void>(resolve => { release=resolve; });
  probes.read.mockImplementationOnce(async (_input,batch) => absent(batch)).mockImplementationOnce(async (input,batch) => {
    entered(); await held; expect(input.authorityLost.aborted).toBe(true); return absent(batch);
  });
  const read=readCandidates(f.handle,'selected-binding',candidateIds(129)); void read.catch(() => {});
  try {
    await reached; const close=f.owner.close().then(() => { done=true; }); await Promise.resolve(); expect(done).toBe(false);
    release(); await expect(read).rejects.toThrow('OWNER_RETIRED'); await close; expect(done).toBe(true); expect(probes.read).toHaveBeenCalledTimes(2);
  } finally { release(); await read.catch(() => {}); await f.owner.close(); }
});
it('an empty candidate list still requires complete current selected ownership, and is never an idle observation',async () => {
  const f=fixture();
  try {
    if (!f.state) throw Error('NEUTRAL_STATE'); f.state={ ...f.state,complete:false };
    await expect(readCandidates(f.handle,'selected-binding',[])).rejects.toThrow('GENERATION_CHANGED');
    expect(probes.read).not.toHaveBeenCalled();
  } finally { await f.owner.close(); }
});
