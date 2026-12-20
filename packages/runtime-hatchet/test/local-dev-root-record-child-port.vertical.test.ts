// typecast-file-boundary: Inert SDK prototype and injected bounded-port
// callbacks only. No actual fd, worker/client init, process, signal or provider.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { expect, it, vi } from 'vitest';
import { prepareLocalDevHatchetRootDispatch } from '../src/local-dev-worker-root.js';
import { prepareLocalDevHatchetRootRecordEntry } from '../src/local-dev-root-record-entry.js';
import { attachLocalDevHatchetRootRecordChildPort as attach } from '../src/local-dev-root-record-child-port.js';
import { localDevRootRecordControl as control } from '../src/local-dev-root-record-protocol.js';
import type { LocalDevRootRecordFrame } from '../src/local-dev-root-record-wire.js';
const session = () => ({ nonce:'a'.repeat(64),binding:`sha256:${'b'.repeat(64)}`,generation:1,request:1 });
const id = '10000000-0000-4000-8000-000000000001';
function deferred() { let resolve!: () => void, reject!: (cause: Error) => void; const promise = new Promise<void>((yes,no) => { resolve = yes; reject = no; }); void promise.catch(() => {}); return { promise,resolve,reject }; }
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function fixture(aborted = false) {
  const sdk = vi.fn(async () => ({ runId:Promise.resolve(id) }));
  const client = Object.assign(Object.create(HatchetClient.prototype),{ _config:{},runNoWait:sdk }) as HatchetClient;
  const root = prepareLocalDevHatchetRootDispatch(client), entry = prepareLocalDevHatchetRootRecordEntry(root), cancellation = new AbortController();
  if (aborted) cancellation.abort();
  let handler!: (raw: string,signal: AbortSignal) => Promise<void>, boundary = Promise.resolve();
  const send = vi.fn(async (_raw: string) => {}), port = { signal:cancellation.signal,onFrame(use: typeof handler) { handler = use; },send,inboundSettled:() => boundary };
  const child = attach(entry,session(),port);
  return { root,entry,sdk,port,child,send,cancellation,boundary(value: Promise<void>) { boundary = value; },
    push(value: unknown) { return handler(JSON.stringify(value),cancellation.signal); },raw(value: string) { return handler(value,cancellation.signal); } };
}
it('attaches the exact nominal entry and joins request/data/accept/joined through the maintained child', async () => {
  const f = fixture(); await f.root.gateway.start('neutral.root.v1',{});
  try { await f.push(control(session(),'request-root-candidates',0)); await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
    const data = JSON.parse(f.send.mock.calls[0]?.[0] ?? '') as LocalDevRootRecordFrame; expect(data.runIds).toEqual([id]);
    await f.push(control(session(),'accept-root-candidates',data.fenceRevision)); await f.child.completed;
    expect(f.send).toHaveBeenCalledTimes(2); expect(f.child.observation()).toMatchObject({ closed:false,failureClass:undefined });
    expect(f.root.observation().state).toBe('fenced'); f.child.assertHealthy();
  } finally { await f.child.close(); }
  expect(f.root.observation().state).toBe('closed'); expect(f.root.gatewayAdmissionObservation().state).toBe('closed');
});
it('port abort closes source-root ingress synchronously before any await', async () => {
  const f = fixture(); f.cancellation.abort();
  expect(f.root.gatewayAdmissionObservation().state).toBe('closing');
  await expect(f.root.gateway.start('neutral.root.v1',{})).rejects.toThrow('CLOSED'); expect(f.sdk).not.toHaveBeenCalled();
  await f.child.failed; await f.child.close(); await expect(f.child.completed).rejects.toThrow('UNCONFIRMED');
  expect(f.child.observation().failureClass).toBe('parent-channel-unavailable');
});
it('an already-aborted port refuses before registering a handler or accepting work', async () => {
  const f = fixture(true); expect(f.root.gatewayAdmissionObservation().state).toBe('closing'); await f.child.failed; await f.child.close();
  expect(f.child.observation().failureClass).toBe('parent-channel-unavailable'); expect(f.root.observation().state).toBe('closed'); expect(f.send).not.toHaveBeenCalled();
});
it('the fixed30s loop-local deadline refuses even before any request arrives', async () => {
  vi.useFakeTimers(); const f = fixture();
  try { await vi.advanceTimersByTimeAsync(29_999); f.child.assertHealthy();
    await vi.advanceTimersByTimeAsync(1); expect(f.child.observation().failureClass).toBe('deadline'); await f.child.failed; await f.child.close();
    expect(f.child.observation().failureClass).toBe('deadline'); expect(f.root.observation().state).toBe('closed');
    expect(() => f.child.assertHealthy()).toThrow('UNCONFIRMED');
  } finally { await f.child.close(); vi.useRealTimers(); }
});
it('close clears the deadline and joins accepted gateway persistence', async () => {
  const f = fixture(), held = deferred(), entered = deferred();
  const admission = f.root.withGatewayAdmission(async () => { entered.resolve(); await held.promise; }); await entered.promise;
  let joined = false; const close = f.child.close(); expect(f.child.close()).toBe(close); void close.then(() => { joined = true; });
  await turn(); expect(joined).toBe(false); expect(f.root.gatewayAdmissionObservation().state).toBe('closing');
  held.resolve(); await admission; await close; expect(joined).toBe(true); expect(f.root.observation().state).toBe('closed');
});
it.each(['json','shape'])('a bad%s frame still retains its accepted inbound boundary through close', async kind => {
  const f = fixture(), held = deferred(); f.boundary(held.promise);
  try { if (kind === 'json') await f.raw('private /path/token'); else await f.push({ ...control(session(),'request-root-candidates',0),sql:'private' });
    await f.child.failed; expect(f.root.gatewayAdmissionObservation().state).not.toBe('open');
    let joined = false; const close = f.child.close(); void close.then(() => { joined = true; }); await turn(); expect(joined).toBe(false);
    held.resolve(); await close; expect(joined).toBe(true); expect(f.send).not.toHaveBeenCalled();
  } finally { held.resolve(); await f.child.close(); }
});
it('close aborts a deferred request without a late data frame', async () => {
  const f = fixture(), held = deferred(); f.boundary(held.promise); await f.push(control(session(),'request-root-candidates',0));
  let joined = false; const close = f.child.close(); void close.then(() => { joined = true; }); await turn(); expect(joined).toBe(false);
  held.resolve(); await close; expect(f.send).not.toHaveBeenCalled(); await expect(f.child.completed).rejects.toThrow('UNCONFIRMED');
});
it('write failure remains a closed failure class and permanently closes source-root dispatch', async () => {
  const f = fixture(); f.send.mockRejectedValueOnce(new Error('private /path/token')); await f.push(control(session(),'request-root-candidates',0));
  await f.child.failed; await f.child.close(); expect(f.child.observation().failureClass).toBe('child-protocol-unconfirmed');
  await expect(f.child.completed).rejects.toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_CHILD_EXCHANGE_UNCONFIRMED')); expect(f.root.observation().state).toBe('closed');
});
it('refuses a copied entry or proxied port before consuming the genuine entry', async () => {
  const f = fixture(); expect(() => attach({ ...f.entry },session(),f.port)).toThrow('UNREGISTERED'); let gets = 0;
  expect(() => attach(f.entry,session(),new Proxy(f.port,{ get() { gets++; throw new Error('private'); } }))).toThrow('PORT_UNCONFIRMED'); expect(gets).toBe(0); await f.child.close();
});
it('an intentional close does not manufacture a deadline/failure observation', async () => {
  vi.useFakeTimers(); const f = fixture();
  try { expect(vi.getTimerCount()).toBe(1); await f.child.close(); expect(vi.getTimerCount()).toBe(0); await vi.advanceTimersByTimeAsync(30_001); expect(f.child.observation().failureClass).toBeUndefined(); }
  finally { await f.child.close(); vi.useRealTimers(); }
});

it('a completed exchange does not cancel the whole-attachment deadline', async () => {
  vi.useFakeTimers(); const f = fixture();
  try { await f.push(control(session(),'request-root-candidates',0)); await vi.advanceTimersByTimeAsync(0);
    const frame = JSON.parse(f.send.mock.calls[0]?.[0] ?? '') as LocalDevRootRecordFrame;
    await f.push(control(session(),'accept-root-candidates',frame.fenceRevision)); await f.child.completed;
    expect(f.child.observation().exchange.phase).toBe('complete');
    await vi.advanceTimersByTimeAsync(30_000); expect(f.child.observation().failureClass).toBe('deadline'); await f.child.failed; await f.child.close();
    expect(f.child.observation().failureClass).toBe('deadline'); expect(f.root.observation().state).toBe('closed');
  } finally { await f.child.close(); vi.useRealTimers(); }
});
