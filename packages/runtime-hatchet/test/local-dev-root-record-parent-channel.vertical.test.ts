import { expect, it, vi } from 'vitest';
import { createLocalDevHatchetRootRecordParentChannel as create } from '../src/local-dev-root-record-parent-channel.js';
import { localDevRootRecordFrame } from '../src/local-dev-root-record-wire.js';
import { localDevRootRecordControl as control } from '../src/local-dev-root-record-protocol.js';
const session = () => ({ nonce:'a'.repeat(64),binding:`sha256:${'b'.repeat(64)}`,generation:1,request:1 });
const id = '10000000-0000-4000-8000-000000000001';
function deferred() { let resolve!: () => void, reject!: (cause: Error) => void; const promise = new Promise<void>((yes,no) => { resolve = yes; reject = no; }); void promise.catch(() => {}); return { promise,resolve,reject }; }
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function fixture(current = vi.fn(async (_signal: AbortSignal) => {})) {
  const cancellation = new AbortController(); let handler!: (raw: string,signal: AbortSignal) => Promise<void>;
  let boundary = Promise.resolve();
  const send = vi.fn(async (_raw: string) => {}), port = { signal:cancellation.signal,onFrame(fn: typeof handler) { handler = fn; },send,inboundSettled:() => boundary };
  const owner = create(port,session(),current);
  return { port,owner,send,current,cancellation,boundary(value: Promise<void>) { boundary = value; },
    push(value: unknown) { return handler(JSON.stringify(value),cancellation.signal); },raw(value: string) { return handler(value,cancellation.signal); } };
}
const data = () => localDevRootRecordFrame(session(),1,[id]);
it('waits for request write, candidate boundary, acceptance write, joined boundary and receiver reproof', async () => {
  const f = fixture(), request = deferred(), candidate = deferred(), accept = deferred(), finish = deferred();
  f.send.mockImplementationOnce(() => request.promise).mockImplementationOnce(() => accept.promise);
  const result = f.owner.request(); await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  f.boundary(candidate.promise); await f.push(data()); await turn(); expect(f.send).toHaveBeenCalledOnce();
  request.resolve(); candidate.resolve(); await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2));
  expect(JSON.parse(f.send.mock.calls[1]?.[0] ?? '')).toEqual(control(session(),'accept-root-candidates',1));
  f.boundary(finish.promise); await f.push(control(session(),'root-candidates-joined',1)); let completed = false; void result.then(() => { completed = true; });
  finish.resolve(); await turn(); expect(completed).toBe(false); accept.resolve();
  const receipt = await result; expect(receipt.runIds).toEqual([id]); expect(f.current).toHaveBeenCalledTimes(4);
  expect(f.owner.observation()).toEqual({ phase:'complete',requested:true,refused:false }); await f.owner.close();
});
it.each(['wrong-session','wrong-revision','wrong-kind','extra-field','duplicate-data'] as const)('refuses %s instead of publishing completion', async kind => {
  const f = fixture(); const result = f.owner.request(); await f.push(data()); await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2));
  const joined = control(session(),'root-candidates-joined',1);
  await f.push(kind === 'wrong-session' ? { ...joined,request:2 } : kind === 'wrong-revision' ? { ...joined,fenceRevision:2 }
    : kind === 'wrong-kind' ? { ...joined,kind:'resume' } : kind === 'extra-field' ? { ...joined,sql:'private' } : data());
  await expect(result).rejects.toThrow('UNCONFIRMED'); await f.owner.failed; await f.owner.close(); expect(f.owner.observation().refused).toBe(true);
});
it.each(['invalid-json','early-frame','malformed-data'] as const)('refuses %s with no private cause', async kind => {
  const f = fixture(); if (kind !== 'early-frame') void f.owner.request();
  if (kind === 'invalid-json') await f.raw('private /path/token'); else await f.push(kind === 'early-frame' ? data() : { ...data(),runIds:['private'] });
  await expect(f.owner.completed).rejects.toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_PARENT_EXCHANGE_UNCONFIRMED')); await f.owner.close();
});
it('refuses a second request and a second binding to the same exact port', async () => {
  const f = fixture(); expect(() => create(f.port,session(),async () => {})).toThrow('ALREADY_BOUND'); void f.owner.request();
  await expect(f.owner.request()).rejects.toThrow('UNCONFIRMED'); await f.owner.close();
});
it('captures session before mutation and does not inspect a proxied port', async () => {
  const f = fixture(); let gets = 0; const proxy = new Proxy(f.port,{ get() { gets++; throw new Error('private'); } });
  expect(() => create(proxy,session(),async () => {})).toThrow('UNCONFIRMED'); expect(gets).toBe(0); await f.owner.close();
  const captured = session(), other = { ...f.port,onFrame:vi.fn() }, owner = create(other,captured,async () => {}); captured.request = 2;
  void owner.request(); await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce()); expect(JSON.parse(f.send.mock.calls[0]?.[0] ?? '').request).toBe(1); await owner.close();
});
it('joins a candidate boundary even if receiver validation failed first', async () => {
  const f = fixture(), held = deferred(); void f.owner.request(); f.boundary(held.promise); await f.push({ ...data(),runIds:['private'] });
  await expect(f.owner.completed).rejects.toThrow('UNCONFIRMED'); let joined = false; const close = f.owner.close(); void close.then(() => { joined = true; });
  await turn(); expect(joined).toBe(false); held.resolve(); await close; expect(joined).toBe(true); expect(f.send).toHaveBeenCalledOnce();
});
it('close joins an accepted receiver check and withholds late acceptance', async () => {
  const held = deferred(), current = vi.fn((_signal: AbortSignal) => held.promise), f = fixture(current); void f.owner.request(); const receive = f.push(data());
  await vi.waitFor(() => expect(current).toHaveBeenCalledOnce()); let joined = false; const close = f.owner.close(); expect(f.owner.close()).toBe(close); void close.then(() => { joined = true; });
  await turn(); expect(joined).toBe(false); expect(current.mock.calls[0]?.[0]?.aborted).toBe(true); held.resolve(); await receive; await close;
  expect(f.send).toHaveBeenCalledOnce(); await expect(f.owner.completed).rejects.toThrow('UNCONFIRMED');
});
it('abort after point-in-time completion remains observable as failure', async () => {
  const f = fixture(); const result = f.owner.request(); await f.push(data()); await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2));
  await f.push(control(session(),'root-candidates-joined',1)); await result; f.cancellation.abort(); await f.owner.failed;
  expect(() => f.owner.assertHealthy()).toThrow('UNCONFIRMED'); await f.owner.close();
});
it.each(['request','accept'] as const)('normalizes %s write failures and joins accepted work', async kind => {
  const f = fixture(); if (kind === 'accept') f.send.mockResolvedValueOnce(); f.send.mockRejectedValueOnce(new Error('private /path/token'));
  const result = f.owner.request(); if (kind === 'accept') await f.push(data()); await expect(result).rejects.toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_PARENT_EXCHANGE_UNCONFIRMED')); await f.owner.close();
});
it('close joins final receiver reproof and prevents a late successful receipt', async () => {
  const held = deferred(); let checks = 0;
  const current = vi.fn(async (_signal: AbortSignal) => { if (++checks === 3) await held.promise; });
  const f = fixture(current); const result = f.owner.request();
  try {
    await f.push(data()); await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2));
    await f.push(control(session(),'root-candidates-joined',1)); await vi.waitFor(() => expect(checks).toBe(3));
    let joined = false; const close = f.owner.close(); void close.then(() => { joined = true; }); await turn(); expect(joined).toBe(false);
    await expect(result).rejects.toThrow('UNCONFIRMED'); held.resolve(); await close; expect(joined).toBe(true);
    expect(current).toHaveBeenCalledTimes(3);
  } finally { held.resolve(); await f.owner.close(); }
});
it.each([3,4])('withholds the joined receipt if owner-currentness reproof %s fails', async check => {
  let checks = 0; const f = fixture(vi.fn(async (_signal: AbortSignal) => { if (++checks === check) throw new Error('private generation/credential'); }));
  const result = f.owner.request(); await f.push(data()); await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2));
  await f.push(control(session(),'root-candidates-joined',1));
  await expect(result).rejects.toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_PARENT_EXCHANGE_UNCONFIRMED')); await f.owner.close();
  expect(f.owner.observation().refused).toBe(true); expect(() => f.owner.assertHealthy()).toThrow('UNCONFIRMED');
});

it('refuses malformed JSON during a request without accepting or disclosing its contents', async () => {
  const f = fixture(); const result = f.owner.request();
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  await f.raw('{"private":"/path/token"');
  expect(f.owner.observation().refused).toBe(true);
  await expect(result).rejects.toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_PARENT_EXCHANGE_UNCONFIRMED'));
  await f.owner.failed; await f.owner.close();
  expect(f.send).toHaveBeenCalledOnce(); expect(f.current).not.toHaveBeenCalled();
  expect(f.owner.observation()).toEqual({ phase:'closed',requested:true,refused:true });
});
it.each(['nonce','binding','generation','request'] as const)('refuses candidate data with a different %s before acceptance', async field => {
  const f = fixture(); const result = f.owner.request();
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  const frame = data();
  await f.push({ ...frame,[field]:field === 'nonce' ? 'c'.repeat(64) : field === 'binding' ? `sha256:${'d'.repeat(64)}` : 2 });
  expect(f.current).not.toHaveBeenCalled();
  await expect(result).rejects.toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_PARENT_EXCHANGE_UNCONFIRMED'));
  await f.owner.failed; await f.owner.close();
  expect(f.send).toHaveBeenCalledOnce(); expect(f.current).not.toHaveBeenCalled();
  expect(() => f.owner.assertHealthy()).toThrow('UNCONFIRMED');
});
it('refuses a joined frame before candidate data and never publishes completion', async () => {
  const f = fixture(); const result = f.owner.request();
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
  await f.push(control(session(),'root-candidates-joined',1));
  expect(f.owner.observation().refused).toBe(true);
  await expect(result).rejects.toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_PARENT_EXCHANGE_UNCONFIRMED'));
  await f.owner.failed; await f.owner.close();
  expect(f.send).toHaveBeenCalledOnce(); expect(f.current).not.toHaveBeenCalled();
  expect(f.owner.observation().refused).toBe(true);
});
it('refuses a duplicate joined frame while final reproof is pending and joins that reproof', async () => {
  const held = deferred(); let checks = 0;
  const current = vi.fn(async (_signal: AbortSignal) => { if (++checks === 3) await held.promise; });
  const f = fixture(current); const result = f.owner.request();
  try {
    await f.push(data()); await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2));
    await f.push(control(session(),'root-candidates-joined',1)); await vi.waitFor(() => expect(checks).toBe(3));
    await f.push(control(session(),'root-candidates-joined',1));
    expect(f.owner.observation().refused).toBe(true);
    await expect(result).rejects.toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_PARENT_EXCHANGE_UNCONFIRMED'));
    await f.owner.failed; expect(current.mock.calls[2]?.[0]?.aborted).toBe(true);
    let closed = false; const close = f.owner.close(); void close.then(() => { closed = true; });
    await turn(); expect(closed).toBe(false); held.resolve(); await close;
    expect(f.owner.observation()).toEqual({ phase:'closed',requested:true,refused:true });
    expect(() => f.owner.assertHealthy()).toThrow('UNCONFIRMED'); expect(f.send).toHaveBeenCalledTimes(2);
  } finally { held.resolve(); await f.owner.close(); }
});
