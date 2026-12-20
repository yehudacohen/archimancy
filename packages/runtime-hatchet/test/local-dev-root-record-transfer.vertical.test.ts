// typecast-file-boundary: Inert prototype SDK client exercises maintained root
// ledger/fence and transport callback ONLY. No client init, child, pool or IPC.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { expect, it, vi } from 'vitest';
import { prepareLocalDevHatchetRootDispatch } from '../src/local-dev-worker-root.js';
import { prepareLocalDevHatchetRootRecordReceiver } from '../src/local-dev-root-record-receiver.js';
import { prepareLocalDevHatchetRootRecordSender as prepare } from '../src/local-dev-root-record-sender.js';
import { captureLocalDevRootRecordSession, localDevRootRecordFrame, readLocalDevRootRecordFrame } from '../src/local-dev-root-record-wire.js';
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const session = () => ({ nonce: 'a'.repeat(64), binding: `sha256:${'b'.repeat(64)}`, generation: 1, request: 1 });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
function fixture() {
  let n = 0; const dispatch = vi.fn(async () => ({ runId: Promise.resolve(id(++n)) }));
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config: {}, runNoWait: dispatch }) as HatchetClient;
  const root = prepareLocalDevHatchetRootDispatch(client);
  return { root, dispatch, start: () => root.gateway.start('neutral.root.v1', {}) };
}
it('encodes 129 genuine fenced roots into one immutable bounded correlation frame', async () => {
  const f = fixture(); for (let n = 0; n < 129; n++) await f.start(); await f.root.fenceRoots();
  const send = vi.fn(async (_frame: unknown) => {}), input = session(), sender = prepare(f.root, input, send);
  input.generation = 999; await sender.send(); expect(send).toHaveBeenCalledOnce();
  const frame = send.mock.calls[0]?.[0], decoded = readLocalDevRootRecordFrame(JSON.parse(JSON.stringify(frame)), session());
  expect(decoded?.runIds).toEqual(Array.from({ length:129 }, (_, n) => id(n+1))); expect(decoded?.generation).toBe(1);
  expect(Object.isFrozen(decoded)).toBe(true); expect(Object.isFrozen(decoded?.runIds)).toBe(true);
  expect(sender.observation()).toEqual({ phase:'sent', closing:false });
  for (const key of ['authority','idle','materialized','current','credentials','sql','tenant','pid','channel']) expect(decoded).not.toHaveProperty(key);
  await expect(sender.send()).rejects.toThrow('ALREADY_USED'); expect(send).toHaveBeenCalledOnce();
  await sender.close(); await f.root.closeDispatch();
});
it('sends empty history only as empty candidate data, with no idle or SQL batch claim', async () => {
  const f = fixture(); await f.root.fenceRoots(); const send = vi.fn(async (_frame: unknown) => {});
  const sender = prepare(f.root, session(), send); await sender.send();
  expect(readLocalDevRootRecordFrame(send.mock.calls[0]?.[0], session())?.runIds).toEqual([]);
  await sender.close(); await f.root.closeDispatch();
});
it('refuses an unfenced or ambiguous ledger before calling the transport', async () => {
  const f = fixture(), send = vi.fn(async () => {}), sender = prepare(f.root, session(), send);
  await expect(sender.send()).rejects.toThrow('UNCONFIRMED'); expect(send).not.toHaveBeenCalled();
  await expect(sender.send()).rejects.toThrow('ALREADY_USED'); await sender.close();
  f.dispatch.mockRejectedValueOnce(new Error('private SDK error')); await f.start().catch(() => {}); await f.root.fenceRoots();
  const next = prepare(f.root, { ...session(), request:2 }, send);
  await expect(next.send()).rejects.toThrow('UNCONFIRMED'); expect(send).not.toHaveBeenCalled(); await next.close(); await f.root.closeDispatch();
});
it('refuses root copies/proxies before invoking any getter', async () => {
  const f = fixture(), send = vi.fn(async () => {}); let gets = 0;
  for (const value of [{ ...f.root }, new Proxy(f.root, { get() { gets++; throw new Error('private'); } })]) {
    expect(() => prepare(value, session(), send)).toThrow('ROOT_DISPATCH_UNREGISTERED');
  }
  expect(gets).toBe(0); expect(send).not.toHaveBeenCalled(); await f.root.closeDispatch();
});
it('rechecks fence continuity after the actual pending send, including an empty ledger', async () => {
  for (const count of [0,1]) {
    const f = fixture(); if (count) await f.start(); await f.root.fenceRoots();
    const held = deferred<void>(), send = vi.fn(() => held.promise), sender = prepare(f.root, session(), send);
    const sent = sender.send(); await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    f.root.resumeRoots(); await f.root.fenceRoots(); held.resolve();
    await expect(sent).rejects.toThrow('UNCONFIRMED'); expect(sender.observation().phase).toBe('refused');
    await sender.close(); await f.root.closeDispatch();
  }
});
it('close joins accepted transport work and withholds success after close, without closing the root', async () => {
  const f = fixture(); await f.root.fenceRoots(); const held = deferred<void>(), send = vi.fn(() => held.promise);
  const sender = prepare(f.root, session(), send), sent = sender.send(); await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  const rejected = expect(sent).rejects.toThrow('CLOSED'); let joined = false;
  const close = sender.close(); expect(sender.close()).toBe(close); void close.then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false); expect(sender.observation()).toEqual({ phase:'sending', closing:true });
  await expect(sender.send()).rejects.toThrow('CLOSED'); held.resolve(); await rejected; await close;
  expect(joined).toBe(true); expect(sender.observation()).toEqual({ phase:'closed', closing:false });
  expect(f.root.observation().state).toBe('fenced'); await f.root.closeDispatch();
});
it('close before the accepted microtask prevents transport invocation and is idempotent', async () => {
  const f = fixture(); await f.root.fenceRoots(); const send = vi.fn(async () => {}), sender = prepare(f.root, session(), send);
  const sent = sender.send(), close = sender.close(); await expect(sent).rejects.toThrow('CLOSED'); await close;
  expect(send).not.toHaveBeenCalled(); expect(sender.close()).toBe(close); await f.root.closeDispatch();
});
it('rejects a concurrent or reentrant send without queuing or replaying it', async () => {
  const f = fixture(); await f.root.fenceRoots(); const held = deferred<void>(), send = vi.fn(() => held.promise), sender = prepare(f.root, session(), send);
  const first = sender.send(); await expect(sender.send()).rejects.toThrow('ALREADY_USED');
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce()); held.resolve(); await first;
  expect(send).toHaveBeenCalledOnce(); await sender.close(); await f.root.closeDispatch();
});
it('normalizes a raw transport error without retaining its private cause', async () => {
  const f = fixture(); await f.root.fenceRoots(); const raw = new Error('private token /private/path');
  const sender = prepare(f.root, session(), () => { throw raw; }); let cause: unknown;
  try { await sender.send(); } catch (value) { cause = value; }
  expect(cause).toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_TRANSFER_UNCONFIRMED')); expect(cause).not.toBe(raw); expect(cause).not.toHaveProperty('cause');
  await sender.close(); await f.root.closeDispatch();
});
it.each(['nonce','binding','generation','request'] as const)('refuses a replay/mismatch of the %s field', key => {
  const frame = localDevRootRecordFrame(session(), 1, [id(1)]), other = { ...session() };
  if (key === 'nonce') other.nonce = 'c'.repeat(64); else if (key === 'binding') other.binding = `sha256:${'c'.repeat(64)}`; else other[key]++;
  expect(readLocalDevRootRecordFrame(frame, other)).toBeUndefined();
});
it.each([0,-1,0.1,NaN,Infinity,Number.MAX_SAFE_INTEGER])('refuses an invalid session sequence %s', value => {
  expect(() => captureLocalDevRootRecordSession({ ...session(), request:value })).toThrow('SESSION_INVALID');
  expect(() => captureLocalDevRootRecordSession({ ...session(), generation:value })).toThrow('SESSION_INVALID');
});
it('rejects extra/symbol fields, inherited records, getters and proxies without running hooks', () => {
  const frame = localDevRootRecordFrame(session(), 1, [id(1)]); let gets = 0;
  const getter = { ...frame }; Object.defineProperty(getter, 'nonce', { enumerable:true, get() { gets++; throw new Error('private'); } });
  const proxy = new Proxy(frame, { ownKeys() { gets++; throw new Error('private'); }, get() { gets++; throw new Error('private'); } });
  for (const value of [{ ...frame, extra:true }, { ...frame, [Symbol()]:1 }, Object.create(frame), getter, proxy]) {
    expect(readLocalDevRootRecordFrame(value, session())).toBeUndefined();
  }
  expect(gets).toBe(0);
});
it('refuses sparse/duplicate/upper-case/accessor/proxy/extra-field arrays', () => {
  const frame = localDevRootRecordFrame(session(), 1, [id(1)]); let gets = 0;
  const getter: string[] = []; Object.defineProperty(getter, '0', { enumerable:true, get() { gets++; throw new Error('private'); } });
  const extra = Object.assign([id(1)], { extra:true });
  const proxy = new Proxy([id(1)], { get() { gets++; throw new Error('private'); } });
  for (const runIds of [new Array(1), [id(1),id(1)], ['AAAAAAAA-0000-4000-8000-000000000001'], getter, extra, proxy]) {
    expect(readLocalDevRootRecordFrame({ ...frame, runIds }, session())).toBeUndefined();
  }
  expect(gets).toBe(0);
});
it('accepts4096 bounded UUIDs, refuses4097, and stays below256KiB encoded', () => {
  const ids = Array.from({ length:4096 }, (_, n) => id(n+1)), frame = localDevRootRecordFrame(session(), 1, ids);
  expect(frame.runIds).toHaveLength(4096); expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThan(256 * 1024);
  expect(readLocalDevRootRecordFrame({ ...frame, runIds:[...ids,id(4097)] }, session())).toBeUndefined();
  ids[0] = id(9999); expect(frame.runIds[0]).toBe(id(1));
});
it.each([-1,0.1,NaN,Infinity,Number.MAX_SAFE_INTEGER])('refuses invalid fence revision %s', fenceRevision => {
  const frame = localDevRootRecordFrame(session(), 0, []);
  expect(readLocalDevRootRecordFrame({ ...frame, fenceRevision }, session())).toBeUndefined();
});

it('joins a whole129-root sender/receiver exchange without creating provider authority', async () => {
  const f = fixture(); for (let n = 0; n < 129; n++) await f.start(); await f.root.fenceRoots();
  const channel = {}, current = vi.fn(async () => {}), receiver = prepareLocalDevHatchetRootRecordReceiver(channel, session(), current);
  let receipt: Awaited<ReturnType<typeof receiver.receive>> | undefined;
  const sender = prepare(f.root, session(), async frame => { receipt = await receiver.receive(channel, JSON.parse(JSON.stringify(frame))); });
  await sender.send(); expect(sender.observation().phase).toBe('sent');
  const observation = await receiver.reprove(receipt); expect(observation.runIds).toHaveLength(129); expect(observation.runIds[128]).toBe(id(129));
  expect(current).toHaveBeenCalledTimes(4); expect(observation).not.toHaveProperty('authority'); expect(observation).not.toHaveProperty('idle');
  await sender.close(); await receiver.close(); await f.root.closeDispatch();
});
it('a parent data receipt cannot conceal a child resume/refence before the send joins', async () => {
  const f = fixture(); await f.start(); await f.root.fenceRoots();
  const channel = {}, held = deferred<void>(), receiver = prepareLocalDevHatchetRootRecordReceiver(channel, session(), () => held.promise);
  let receipt: Awaited<ReturnType<typeof receiver.receive>> | undefined;
  const sender = prepare(f.root, session(), async frame => { receipt = await receiver.receive(channel, JSON.parse(JSON.stringify(frame))); });
  const pending = sender.send(); await vi.waitFor(() => expect(receiver.observation().phase).toBe('receiving'));
  f.root.resumeRoots(); await f.root.fenceRoots(); held.resolve(); await expect(pending).rejects.toThrow('UNCONFIRMED');
  // A point-in-time parent receipt is DATA even though owner-currentness passed;
  // no future policy may promote it without successful joined sender reproof.
  expect(receipt?.runIds).toEqual([id(1)]); expect(receipt).not.toHaveProperty('complete'); expect(sender.observation().phase).toBe('refused');
  await sender.close(); await receiver.close(); await f.root.closeDispatch();
});
it('joins both sides when close arrives while owner-currentness is pending', async () => {
  const f = fixture(); await f.root.fenceRoots(); const channel = {}, held = deferred<void>();
  const receiver = prepareLocalDevHatchetRootRecordReceiver(channel, session(), () => held.promise);
  const sender = prepare(f.root, session(), async frame => { await receiver.receive(channel, JSON.parse(JSON.stringify(frame))); });
  const pending = sender.send(); await vi.waitFor(() => expect(receiver.observation().phase).toBe('receiving'));
  const rejected = expect(pending).rejects.toThrow('CLOSED'); let joined = false;
  const close = Promise.all([sender.close(),receiver.close()]); void close.then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false); held.resolve(); await rejected; await close; expect(joined).toBe(true);
  expect(sender.observation().phase).toBe('closed'); expect(receiver.observation().phase).toBe('closed'); await f.root.closeDispatch();
});
