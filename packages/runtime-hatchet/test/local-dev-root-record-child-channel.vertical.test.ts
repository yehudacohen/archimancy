// typecast-file-boundary: Maintained entry/root/sender with prototype SDK and
// injected transport only; no SDK initialization, actual worker, fd or process.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { expect, it, vi } from 'vitest';
import { prepareLocalDevHatchetRootDispatch } from '../src/local-dev-worker-root.js';
import { prepareLocalDevHatchetRootRecordEntry } from '../src/local-dev-root-record-entry.js';
import { createLocalDevHatchetRootRecordChildChannel as create } from '../src/local-dev-root-record-child-channel.js';
import { localDevRootRecordControl as control } from '../src/local-dev-root-record-protocol.js';
import type { LocalDevRootRecordFrame } from '../src/local-dev-root-record-wire.js';
const session = () => ({ nonce:'a'.repeat(64),binding:`sha256:${'b'.repeat(64)}`,generation:1,request:1 });
const id = '10000000-0000-4000-8000-000000000001';
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise,resolve }; }
function fixture() {
  const client = Object.assign(Object.create(HatchetClient.prototype),{ _config:{},runNoWait:async () => ({ runId:Promise.resolve(id) }) }) as HatchetClient;
  const root = prepareLocalDevHatchetRootDispatch(client), entry = prepareLocalDevHatchetRootRecordEntry(root);
  return { root,entry };
}
const request = () => control(session(),'request-root-candidates',0);
it('waits for peer accept, then joins actual sender reproof before a joined control', async () => {
  const f = fixture(); await f.root.gateway.start('neutral.root.v1',{});
  const send = vi.fn(async (_frame: unknown) => {}), channel = create(f.entry,session(),send); channel.receive(request());
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  const data = send.mock.calls[0]?.[0] as LocalDevRootRecordFrame; expect(data.runIds).toEqual([id]);
  expect(channel.observation()).toMatchObject({ phase:'awaiting-accept',accepted:false }); expect(f.entry.observation().phase).toBe('sending');
  channel.receive(control(session(),'accept-root-candidates',data.fenceRevision)); await channel.completed;
  expect(f.entry.observation().phase).toBe('sent'); expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]?.[0]).toEqual(control(session(),'root-candidates-joined',data.fenceRevision));
  expect(channel.observation()).toMatchObject({ phase:'complete',accepted:true,refused:false });
  await channel.close(); await f.root.closeDispatch();
});
it('keeps the waiter installed when accept arrives before the native send callback joins', async () => {
  const f = fixture(), held = deferred<void>(); let channel: ReturnType<typeof create>;
  const send = vi.fn(async (value: unknown) => {
    if (value && typeof value === 'object' && 'runIds' in value) { const frame = value as LocalDevRootRecordFrame; channel.receive(control(session(),'accept-root-candidates',frame.fenceRevision)); await held.promise; }
  });
  channel = create(f.entry,session(),send); channel.receive(request()); await vi.waitFor(() => expect(channel.observation().accepted).toBe(true));
  expect(send).toHaveBeenCalledOnce(); expect(f.entry.observation().phase).toBe('sending'); held.resolve(); await channel.completed;
  expect(send).toHaveBeenCalledTimes(2); await channel.close(); await f.root.closeDispatch();
});
it('a transport callback alone never establishes acceptance or joined completion', async () => {
  const f = fixture(), send = vi.fn(async () => {}), channel = create(f.entry,session(),send); channel.receive(request());
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce()); let completed = false; void channel.completed.then(() => { completed = true; },() => {});
  await new Promise<void>(resolve => setImmediate(resolve)); expect(completed).toBe(false); expect(send).toHaveBeenCalledOnce();
  const rejected = expect(channel.completed).rejects.toThrow('UNCONFIRMED'); await channel.close(); await rejected; await f.root.closeDispatch();
});
it.each(['wrong-revision','wrong-session','wrong-kind','extra-field','duplicate-request'] as const)('refuses %s without a joined control or automatic resume', async shape => {
  const f = fixture(), send = vi.fn(async (_frame: unknown) => {}), channel = create(f.entry,session(),send); channel.receive(request());
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce()); const frame = send.mock.calls[0]?.[0] as LocalDevRootRecordFrame;
  const accept = control(session(),'accept-root-candidates',frame.fenceRevision);
  channel.receive(shape === 'wrong-revision' ? { ...accept,fenceRevision:frame.fenceRevision+1 } : shape === 'wrong-session' ? { ...accept,request:2 }
    : shape === 'wrong-kind' ? { ...accept,kind:'resume' } : shape === 'extra-field' ? { ...accept,sql:'private' } : request());
  await expect(channel.completed).rejects.toThrow('UNCONFIRMED'); await channel.close();
  expect(send).toHaveBeenCalledOnce(); expect(channel.observation().refused).toBe(true); expect(f.root.observation().state).toBe('fenced'); await f.root.closeDispatch();
});
it('refuses duplicate accept even while the original native send is still pending', async () => {
  const f = fixture(), held = deferred<void>(), send = vi.fn(() => held.promise), channel = create(f.entry,session(),send); channel.receive(request());
  await vi.waitFor(() => expect(channel.observation().phase).toBe('awaiting-accept'));
  const revision = channel.observation().revision; if (revision === undefined) throw new Error('NEUTRAL_REVISION');
  const ack = control(session(),'accept-root-candidates',revision); channel.receive(ack); channel.receive(ack);
  await expect(channel.completed).rejects.toThrow('UNCONFIRMED'); held.resolve(); await channel.close(); expect(send).toHaveBeenCalledOnce(); await f.root.closeDispatch();
});
it('withholds joined completion if the root resumes/re-fences while acceptance is pending', async () => {
  const f = fixture(), send = vi.fn(async () => {}), channel = create(f.entry,session(),send); channel.receive(request());
  await vi.waitFor(() => expect(channel.observation().phase).toBe('awaiting-accept'));
  const revision = channel.observation().revision; if (revision === undefined) throw new Error('NEUTRAL_REVISION');
  f.root.resumeRoots(); await f.root.fenceRoots(); channel.receive(control(session(),'accept-root-candidates',revision));
  await expect(channel.completed).rejects.toThrow('UNCONFIRMED'); await channel.close(); expect(send).toHaveBeenCalledOnce(); await f.root.closeDispatch();
});
it('close joins an accepted native send and prevents later joined output', async () => {
  const f = fixture(), held = deferred<void>(), send = vi.fn(() => held.promise), channel = create(f.entry,session(),send); channel.receive(request());
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce()); const rejected = expect(channel.completed).rejects.toThrow('UNCONFIRMED');
  let joined = false; const close = channel.close(); expect(channel.close()).toBe(close); void close.then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false); held.resolve(); await rejected; await close;
  expect(joined).toBe(true); expect(send).toHaveBeenCalledOnce(); expect(f.root.observation().state).toBe('fenced'); await f.root.closeDispatch();
});
it('close joins a pending entry fence without sending late data', async () => {
  const f = fixture(), held = deferred<void>(), started = deferred<void>();
  const admitted = f.root.withGatewayAdmission(async () => { started.resolve(); await held.promise; }); await started.promise;
  const send = vi.fn(async () => {}), channel = create(f.entry,session(),send); channel.receive(request());
  await vi.waitFor(() => expect(f.root.gatewayAdmissionObservation().state).toBe('fenced'));
  const rejected = expect(channel.completed).rejects.toThrow('UNCONFIRMED'); let joined = false; const close = channel.close(); void close.then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false); held.resolve(); await admitted; await close; await rejected;
  expect(send).not.toHaveBeenCalled(); await f.root.closeDispatch();
});
it('close joins a pending joined-control write and cannot publish success afterward', async () => {
  const f = fixture(), held = deferred<void>(); let channel: ReturnType<typeof create>;
  const send = vi.fn(async (value: unknown) => { const frame = value as LocalDevRootRecordFrame;
    if (frame.kind === 'root-candidate-data') channel.receive(control(session(),'accept-root-candidates',frame.fenceRevision)); else await held.promise;
  });
  channel = create(f.entry,session(),send); channel.receive(request()); await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  const rejected = expect(channel.completed).rejects.toThrow('UNCONFIRMED'); let joined = false; const close = channel.close(); void close.then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false); held.resolve(); await close; await rejected; expect(joined).toBe(true); await f.root.closeDispatch();
});
it('refuses malformed initial data before fencing the root or invoking transport', async () => {
  const f = fixture(), send = vi.fn(async () => {}), channel = create(f.entry,session(),send); let gets = 0;
  channel.receive(new Proxy({}, { ownKeys() { gets++; throw new Error('private'); } }));
  await expect(channel.completed).rejects.toThrow('UNCONFIRMED'); await channel.close(); expect(gets).toBe(0); expect(send).not.toHaveBeenCalled(); expect(f.root.observation().state).toBe('open'); await f.root.closeDispatch();
});
it('only one channel may bind the exact nominal entry; malformed session does not consume it', async () => {
  const f = fixture(), send = vi.fn(async () => {});
  expect(() => create(f.entry,{ ...session(),request:0 },send)).toThrow('SESSION_INVALID');
  expect(() => create({ ...f.entry },session(),send)).toThrow('ENTRY_UNREGISTERED');
  const channel = create(f.entry,session(),send); expect(() => create(f.entry,session(),send)).toThrow('ALREADY_BOUND');
  await channel.close(); await f.root.closeDispatch();
});
it.each(['data','joined'] as const)('normalizes private %s transport errors and joins them', async failing => {
  const f = fixture(); let channel: ReturnType<typeof create>;
  const send = vi.fn(async (value: unknown) => { const frame = value as LocalDevRootRecordFrame;
    if (frame.kind === 'root-candidate-data' && failing === 'joined') channel.receive(control(session(),'accept-root-candidates',frame.fenceRevision));
    else throw new Error('private token /private/path');
  });
  channel = create(f.entry,session(),send); channel.receive(request()); let cause: unknown;
  try { await channel.completed; } catch (value) { cause = value; }
  expect(cause).toEqual(new Error('LOCAL_DEV_WORKFLOW_ROOT_CHILD_EXCHANGE_UNCONFIRMED')); expect(cause).not.toHaveProperty('cause'); await channel.close(); await f.root.closeDispatch();
});

it('exposes a protocol failure after point-in-time completion through a separate failure signal', async () => {
  const f = fixture(); let channel: ReturnType<typeof create>;
  channel = create(f.entry,session(),async value => { if (value.kind === 'root-candidate-data') channel.receive(control(session(),'accept-root-candidates',value.fenceRevision)); });
  channel.receive(request()); await channel.completed; channel.receive(request()); await channel.failed; await channel.close();
  expect(channel.observation().refused).toBe(true); await channel.completed; await f.root.closeDispatch();
});

it('refuses binding an entry already used outside this channel without closing that entry', async () => {
  const f = fixture(); await f.entry.request(session(),async () => {});
  expect(() => create(f.entry,session(),async () => {})).toThrow('ENTRY_UNAVAILABLE'); expect(f.entry.observation().phase).toBe('sent');
  await f.entry.close(); await f.root.closeDispatch();
});
it('captures a request and waits for inbound settlement before fencing', async () => {
  const f = fixture(), held = deferred<void>(), send = vi.fn(async () => {}), channel = create(f.entry,session(),send);
  const frame = { ...request() }; channel.receiveAfter(frame,held.promise); frame.request = 999;
  await new Promise<void>(resolve => setImmediate(resolve)); expect(f.root.observation().state).toBe('open'); expect(send).not.toHaveBeenCalled();
  held.resolve(); await vi.waitFor(() => expect(send).toHaveBeenCalledOnce()); expect(channel.observation().refused).toBe(false);
  await channel.close(); await f.root.closeDispatch();
});
it('close joins a deferred inbound boundary and prevents its late request', async () => {
  const f = fixture(), held = deferred<void>(), send = vi.fn(async () => {}), channel = create(f.entry,session(),send);
  channel.receiveAfter(request(),held.promise); let joined = false; const close = channel.close(); void close.then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false); held.resolve(); await close;
  expect(send).not.toHaveBeenCalled(); expect(f.root.observation().state).toBe('open'); await f.root.closeDispatch();
});

it('refuses direct control delivery while an inbound settlement is pending', async () => {
  const f = fixture(), held = deferred<void>(), send = vi.fn(async () => {}), channel = create(f.entry,session(),send);
  try { channel.receiveAfter(request(),held.promise); channel.receive(request());
    expect(channel.observation().refused).toBe(true);
    await expect(channel.completed).rejects.toThrow('UNCONFIRMED');
    expect(send).not.toHaveBeenCalled(); expect(f.root.observation().state).toBe('open');
  } finally { held.resolve(); await channel.close(); await f.root.closeDispatch(); }
});
