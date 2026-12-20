import { expect, it, vi } from 'vitest';
import { prepareLocalDevHatchetRootRecordReceiver as prepare } from '../src/local-dev-root-record-receiver.js';
import { localDevRootRecordFrame } from '../src/local-dev-root-record-wire.js';
const id = '10000000-0000-4000-8000-000000000001';
const session = () => ({ nonce:'a'.repeat(64), binding:`sha256:${'b'.repeat(64)}`, generation:1, request:1 });
const frame = () => localDevRootRecordFrame(session(), 1, [id]);
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
it('accepts bounded wire data on the exact retained handle and reproves only owner currentness', async () => {
  const handle = {}, current = vi.fn(async (_signal: AbortSignal) => {}), receiver = prepare(handle, session(), current);
  const receipt = await receiver.receive(handle, JSON.parse(JSON.stringify(frame())));
  expect(receipt).toEqual({ kind:'received-root-candidate-data', generation:1, request:1, fenceRevision:1, runIds:[id] });
  expect(current).toHaveBeenCalledTimes(2); expect(await receiver.reprove(receipt)).toBe(receipt); expect(current).toHaveBeenCalledTimes(4);
  expect(Object.isFrozen(receipt)).toBe(true); expect(Object.isFrozen(receipt.runIds)).toBe(true);
  for (const key of ['authority','idle','materialized','credentials','sql','tenant','pid','channel','nonce','binding']) expect(receipt).not.toHaveProperty(key);
  await receiver.close(); await expect(receiver.reprove(receipt)).rejects.toThrow('CLOSED');
});
it('requires exact channel before inspecting wire data or invoking owner hooks', async () => {
  const handle = {}, current = vi.fn(async () => {}), receiver = prepare(handle, session(), current); let gets = 0;
  const hostile = new Proxy({}, { get() { gets++; throw new Error('private'); }, ownKeys() { gets++; throw new Error('private'); } });
  for (const channel of [{}, { ...handle }, new Proxy(handle, {})]) await expect(receiver.receive(channel, hostile)).rejects.toThrow('CHANNEL_MISMATCH');
  expect(current).not.toHaveBeenCalled(); expect(gets).toBe(0);
  await receiver.receive(handle, frame()); await receiver.close();
});
it('rejects copied/JSON/proxied/foreign receipts without invoking hooks', async () => {
  const a = {}, b = {}, current = vi.fn(async () => {}), first = prepare(a, session(), current), second = prepare(b, session(), current);
  const receipt = await first.receive(a, frame()), foreign = await second.receive(b, frame()); current.mockClear(); let gets = 0;
  const proxy = new Proxy(receipt, { get() { gets++; throw new Error('private'); } });
  for (const value of [{ ...receipt }, JSON.parse(JSON.stringify(receipt)), proxy, foreign, null]) await expect(first.reprove(value)).rejects.toThrow('UNREGISTERED');
  expect(gets).toBe(0); expect(current).not.toHaveBeenCalled(); await first.close(); await second.close();
});
it('captures session and frame before awaiting owner currentness', async () => {
  const handle = {}, input = session(), held = deferred<void>(), current = vi.fn(() => held.promise), receiver = prepare(handle, input, current);
  input.generation = 99; const data = JSON.parse(JSON.stringify(frame())), pending = receiver.receive(handle, data);
  data.runIds[0] = 'private'; data.request = 99; held.resolve();
  expect((await pending).runIds).toEqual([id]); await receiver.close();
});
it('consumes one request only and refuses concurrent or repeated frames', async () => {
  const handle = {}, held = deferred<void>(), current = vi.fn(() => held.promise), receiver = prepare(handle, session(), current);
  const pending = receiver.receive(handle, frame()); await expect(receiver.receive(handle, frame())).rejects.toThrow('ALREADY_USED');
  held.resolve(); const receipt = await pending; await expect(receiver.receive(handle, frame())).rejects.toThrow('ALREADY_USED');
  expect(await receiver.reprove(receipt)).toBe(receipt); await receiver.close();
});
it('treats a malformed request as terminal for that session without invoking currentness', async () => {
  const handle = {}, current = vi.fn(async () => {}), receiver = prepare(handle, session(), current);
  await expect(receiver.receive(handle, { ...frame(), request:2 })).rejects.toThrow('FRAME_INVALID');
  await expect(receiver.receive(handle, frame())).rejects.toThrow('ALREADY_USED'); expect(current).not.toHaveBeenCalled();
  expect(receiver.observation().phase).toBe('refused'); await receiver.close();
});
it.each([1,2])('withholds a receipt on currentness failure at check %s and drops raw causes', async check => {
  const handle = {}, raw = new Error('private provider token'), current = vi.fn(async () => {});
  if (check === 2) current.mockResolvedValueOnce(); current.mockRejectedValueOnce(raw);
  const receiver = prepare(handle, session(), current); let cause: unknown;
  try { await receiver.receive(handle, frame()); } catch (value) { cause = value; }
  expect(cause).toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_UNCONFIRMED')); expect(cause).not.toBe(raw); expect(cause).not.toHaveProperty('cause');
  expect(receiver.observation().phase).toBe('refused'); await receiver.close();
});
it('close aborts the hook and joins its actual settlement; no timeout or early success', async () => {
  const handle = {}, held = deferred<void>(), signals: AbortSignal[] = [], current = vi.fn((signal: AbortSignal) => { signals.push(signal); return held.promise; });
  const receiver = prepare(handle, session(), current), pending = receiver.receive(handle, frame());
  await vi.waitFor(() => expect(current).toHaveBeenCalledOnce()); const rejected = expect(pending).rejects.toThrow('CLOSED');
  let joined = false; const close = receiver.close(); expect(receiver.close()).toBe(close); void close.then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false); expect(signals[0]?.aborted).toBe(true);
  held.resolve(); await rejected; await close; expect(joined).toBe(true); expect(current).toHaveBeenCalledOnce();
  expect(receiver.observation()).toEqual({ phase:'closed', busy:false, closing:false });
});
it('close before the receive microtask prevents the currentness hook', async () => {
  const handle = {}, current = vi.fn(async () => {}), receiver = prepare(handle, session(), current);
  const pending = receiver.receive(handle, frame()), close = receiver.close(); await expect(pending).rejects.toThrow('CLOSED'); await close;
  expect(current).not.toHaveBeenCalled();
});
it('serializes reproof, joins it during close, and never republishes after close', async () => {
  const handle = {}, current = vi.fn(async () => {}), receiver = prepare(handle, session(), current), receipt = await receiver.receive(handle, frame());
  const held = deferred<void>(); current.mockImplementationOnce(() => held.promise);
  const pending = receiver.reprove(receipt); await vi.waitFor(() => expect(current).toHaveBeenCalledTimes(3));
  await expect(receiver.reprove(receipt)).rejects.toThrow('BUSY'); const rejected = expect(pending).rejects.toThrow('CLOSED');
  let joined = false; const close = receiver.close(); void close.then(() => { joined = true; }); await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false);
  held.resolve(); await rejected; await close; expect(joined).toBe(true);
});
it('never resurrects a receipt after failed owner currentness', async () => {
  const handle = {}, current = vi.fn(async () => {}), receiver = prepare(handle, session(), current), receipt = await receiver.receive(handle, frame());
  current.mockRejectedValueOnce(new Error('private generation changed')); await expect(receiver.reprove(receipt)).rejects.toThrow('UNCONFIRMED');
  await expect(receiver.reprove(receipt)).rejects.toThrow('UNREGISTERED'); await receiver.close();
});
it('rejects proxy registration without reading it', () => {
  let gets = 0; const proxy = new Proxy({}, { get() { gets++; throw new Error('private'); } });
  expect(() => prepare(proxy, session(), async () => {})).toThrow('CHANNEL_INVALID'); expect(gets).toBe(0);
});
it('empty candidate data remains an observation with no completion or idle field', async () => {
  const handle = {}, receiver = prepare(handle, session(), async () => {}), receipt = await receiver.receive(handle, localDevRootRecordFrame(session(), 0, []));
  expect(receipt.runIds).toEqual([]); expect(receipt).not.toHaveProperty('complete'); expect(receipt).not.toHaveProperty('idle'); await receiver.close();
});
