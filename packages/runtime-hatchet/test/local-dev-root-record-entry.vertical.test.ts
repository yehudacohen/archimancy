// typecast-file-boundary: Prototype-only SDK dispatch with maintained root,
// entry and sender. No SDK initialization, worker, process, native read or IPC.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { expect, it, vi } from 'vitest';
import { prepareLocalDevHatchetRootDispatch } from '../src/local-dev-worker-root.js';
import { prepareLocalDevHatchetRootRecordEntry as prepare } from '../src/local-dev-root-record-entry.js';
import { readLocalDevRootRecordFrame } from '../src/local-dev-root-record-wire.js';
const session = () => ({ nonce:'a'.repeat(64), binding:`sha256:${'b'.repeat(64)}`, generation:1, request:1 });
const id = '10000000-0000-4000-8000-000000000001';
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
function fixture() {
  const dispatch = vi.fn(async () => ({ runId:Promise.resolve(id) }));
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config:{}, runNoWait:dispatch }) as HatchetClient;
  const root = prepareLocalDevHatchetRootDispatch(client), entry = prepare(root);
  return { root, entry, dispatch, start:() => root.gateway.start('neutral.root.v1', {}) };
}
it('fences the genuine gateway and SDK before sending its nominal accepted roots', async () => {
  const f = fixture(); await f.start(); const send = vi.fn(async (_frame: unknown) => {});
  await f.entry.request(session(), send);
  expect(f.root.gatewayAdmissionObservation()).toMatchObject({ state:'fenced', dispatchDrained:true });
  expect(f.root.observation()).toMatchObject({ state:'fenced', dispatchDrained:true });
  expect(readLocalDevRootRecordFrame(send.mock.calls[0]?.[0], session())?.runIds).toEqual([id]);
  await expect(f.start()).rejects.toThrow('DISPATCH_FENCED'); expect(f.dispatch).toHaveBeenCalledOnce();
  expect(f.entry.observation()).toEqual({ phase:'sent', closing:false }); await f.entry.close(); await f.root.closeDispatch();
});
it('joins accepted gateway persistence before its inner SDK fence and send', async () => {
  const f = fixture(), held = deferred<void>(), reached = deferred<void>();
  const accepted = f.root.withGatewayAdmission(async gateway => { await gateway.start('neutral.root.v1', {}); reached.resolve(); await held.promise; });
  await reached.promise; const send = vi.fn(async () => {}), pending = f.entry.request(session(), send);
  await vi.waitFor(() => expect(f.root.gatewayAdmissionObservation().state).toBe('fenced'));
  expect(send).not.toHaveBeenCalled(); expect(f.entry.observation().phase).toBe('fencing');
  held.resolve(); await accepted; await pending; expect(send).toHaveBeenCalledOnce(); await f.entry.close(); await f.root.closeDispatch();
});
it('does not send until an actual late SDK run ID joins', async () => {
  const f = fixture(), held = deferred<string>(); f.dispatch.mockResolvedValueOnce({ runId:held.promise });
  const accepted = f.start(); await vi.waitFor(() => expect(f.dispatch).toHaveBeenCalledOnce());
  const send = vi.fn(async () => {}), pending = f.entry.request(session(), send);
  await vi.waitFor(() => expect(f.root.gatewayAdmissionObservation().state).toBe('fenced'));
  expect(send).not.toHaveBeenCalled(); held.resolve(id); await accepted; await pending;
  expect(send).toHaveBeenCalledOnce(); await f.entry.close(); await f.root.closeDispatch();
});
it('invalid session data neither fences nor consumes the entry', async () => {
  const f = fixture(), send = vi.fn(async () => {});
  await expect(f.entry.request({ ...session(), request:0 }, send)).rejects.toThrow('SESSION_INVALID');
  expect(f.entry.observation().phase).toBe('prepared'); expect(f.root.observation().state).toBe('open');
  expect(f.root.gatewayAdmissionObservation().state).toBe('open'); await f.entry.request(session(), send);
  expect(send).toHaveBeenCalledOnce(); await f.entry.close(); await f.root.closeDispatch();
});
it('captures the session before waiting for an accepted request', async () => {
  const f = fixture(), held = deferred<void>(), reached = deferred<void>(), input = session();
  const accepted = f.root.withGatewayAdmission(async () => { reached.resolve(); await held.promise; }); await reached.promise;
  const send = vi.fn(async (_frame: unknown) => {}), pending = f.entry.request(input, send); input.generation = 999;
  held.resolve(); await accepted; await pending;
  expect(readLocalDevRootRecordFrame(send.mock.calls[0]?.[0], session())?.generation).toBe(1); await f.entry.close(); await f.root.closeDispatch();
});
it('one accepted request never queues or retries a concurrent/second request', async () => {
  const f = fixture(), held = deferred<void>(), send = vi.fn(() => held.promise), pending = f.entry.request(session(), send);
  await expect(f.entry.request(session(), send)).rejects.toThrow('ALREADY_USED');
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce()); held.resolve(); await pending;
  await expect(f.entry.request({ ...session(), request:2 }, send)).rejects.toThrow('ALREADY_USED'); await f.entry.close(); await f.root.closeDispatch();
});
it('close joins an in-flight outer fence and prevents any late send without resuming', async () => {
  const f = fixture(), held = deferred<void>(), reached = deferred<void>();
  const accepted = f.root.withGatewayAdmission(async () => { reached.resolve(); await held.promise; }); await reached.promise;
  const send = vi.fn(async () => {}), pending = f.entry.request(session(), send);
  await vi.waitFor(() => expect(f.root.gatewayAdmissionObservation().state).toBe('fenced'));
  const refused = expect(pending).rejects.toThrow('CLOSED'); let joined = false;
  const close = f.entry.close(); expect(f.entry.close()).toBe(close); void close.then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false);
  held.resolve(); await accepted; await refused; await close;
  expect(send).not.toHaveBeenCalled(); expect(f.root.observation().state).toBe('fenced'); await f.root.closeDispatch();
});
it('close joins a pending send and cannot turn send completion into success', async () => {
  const f = fixture(), held = deferred<void>(), send = vi.fn(() => held.promise), pending = f.entry.request(session(), send);
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce()); const refused = expect(pending).rejects.toThrow('CLOSED');
  let joined = false; const close = f.entry.close(); void close.then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false);
  held.resolve(); await refused; await close; expect(joined).toBe(true); expect(f.root.observation().state).toBe('fenced'); await f.root.closeDispatch();
});
it('close before the request microtask prevents fencing and transport effects', async () => {
  const f = fixture(), send = vi.fn(async () => {}), pending = f.entry.request(session(), send), close = f.entry.close();
  await expect(pending).rejects.toThrow('CLOSED'); await close;
  expect(f.root.observation().state).toBe('open'); expect(send).not.toHaveBeenCalled(); await f.root.closeDispatch();
});
it('normalizes transport refusal, keeps the root fenced and never auto-resumes', async () => {
  const f = fixture(), raw = new Error('private token');
  await expect(f.entry.request(session(), async () => { throw raw; })).rejects.toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_ENTRY_UNCONFIRMED'));
  expect(f.entry.observation().phase).toBe('refused'); expect(f.root.observation().state).toBe('fenced');
  await expect(f.start()).rejects.toThrow('DISPATCH_FENCED'); await f.entry.close(); await f.root.closeDispatch();
});
it('refuses ambiguous history rather than dropping it or resuming', async () => {
  const f = fixture(); f.dispatch.mockRejectedValueOnce(new Error('private SDK failure')); await f.start().catch(() => {});
  const send = vi.fn(async () => {}); await expect(f.entry.request(session(), send)).rejects.toThrow('UNCONFIRMED');
  expect(send).not.toHaveBeenCalled(); expect(f.root.observation().state).toBe('fenced'); await f.entry.close(); await f.root.closeDispatch();
});
it('requires the exact root candidate without invoking foreign getters', async () => {
  const f = fixture(); let gets = 0;
  expect(() => prepare({ ...f.root })).toThrow('ROOT_DISPATCH_UNREGISTERED');
  expect(() => prepare(new Proxy(f.root, { get() { gets++; throw new Error('private'); } }))).toThrow('ROOT_DISPATCH_UNREGISTERED');
  expect(gets).toBe(0); await f.entry.close(); await f.root.closeDispatch();
});
