// typecast-file-boundary: In-memory Duplex pair + inert prototype SDK only.
// No OS fd/child, actual SDK worker/init, native pool or lifecycle executes.
import { Duplex } from 'node:stream';
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { expect, it, vi } from 'vitest';
import { ownApplicationProcessQualificationSetup, prepareApplicationProcessQualificationContinuation } from '../src/application-process-qualification-continuation.js';
import { bindApplicationProcessQualificationPipe as bind } from '../src/application-process-qualification-pipe.js';
import { prepareLocalDevHatchetRootDispatch } from '../../runtime-hatchet/src/local-dev-worker-root.js';
import { prepareLocalDevHatchetRootRecordEntry } from '../../runtime-hatchet/src/local-dev-root-record-entry.js';
import { attachLocalDevHatchetRootRecordChildPort } from '../../runtime-hatchet/src/local-dev-root-record-child-port.js';
import { createLocalDevHatchetRootRecordParentChannel } from '../../runtime-hatchet/src/local-dev-root-record-parent-channel.js';
const session = { nonce:'a'.repeat(64),binding:`sha256:${'b'.repeat(64)}`,generation:1,request:1 };
function deferred<T>() { let resolve!: (value: T) => void, reject!: (cause: Error) => void; const promise = new Promise<T>((yes,no) => { resolve = yes; reject = no; }); void promise.catch(() => {}); return { promise,resolve,reject }; }
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
class Stream extends Duplex {
  peer!: Stream;
  readonly written: string[] = [];
  override _read() {}
  override _write(bytes: Buffer,_encoding: BufferEncoding,done: (cause?: Error | null) => void) {
    this.written.push(bytes.toString()); this.peer.push(Buffer.from(bytes)); queueMicrotask(done);
  }
}
async function fixture(count = 1,parentCurrent = async () => {},childCurrent = async () => {}) {
  let n = 0; const ids = Array.from({ length:count },(_,index) => `10000000-0000-4000-8000-${String(index+1).padStart(12,'0')}`);
  const client = Object.assign(Object.create(HatchetClient.prototype),{ _config:{},runNoWait:async () => ({ runId:Promise.resolve(ids[n++]) }) }) as HatchetClient;
  const root = prepareLocalDevHatchetRootDispatch(client);
  for (let i = 0; i < count; i++) await root.gateway.start('neutral.root.v1',{});
  const left = new Stream(), right = new Stream(); left.peer = right; right.peer = left;
  const parent = bind(left,parentCurrent), child = bind(right,childCurrent);
  const entry = prepareLocalDevHatchetRootRecordEntry(root);
  const channel = attachLocalDevHatchetRootRecordChildPort(entry,session,child.port);
  let owner!: ReturnType<typeof createLocalDevHatchetRootRecordParentChannel>;
  const setup = ownApplicationProcessQualificationSetup(parent.port,port => {
    owner = createLocalDevHatchetRootRecordParentChannel(port,session,async () => {});
    return prepareApplicationProcessQualificationContinuation(owner);
  },parent.refuse);
  await setup.start();
  const fail = () => { parent.refuse(); child.refuse(); };
  void parent.failed.then(fail); void child.failed.then(fail); void channel.failed.then(fail); void owner.failed.then(fail);
  const requestSent = owner.request(), result = { promise:requestSent.then(receipt => receipt.runIds) }; void result.promise.catch(() => {});
  return { root,entry,parent,child,channel,left,right,ids,result,requestSent,
    async close() { await Promise.allSettled([channel.close(),parent.close(),child.close(),setup.close()]); await Promise.allSettled([requestSent]); await root.closeDispatch(); } };
}
it.each([1,129])('joins the bounded byte exchange for %s roots without overlapping an inbound callback', async count => {
  const f = await fixture(count);
  try { expect(await f.result.promise).toEqual(f.ids); await f.channel.completed;
    expect(f.entry.observation().phase).toBe('sent'); expect(f.root.observation().state).toBe('fenced');
    expect(f.parent.observation()).toMatchObject({ received:2,sent:2,refused:false,busy:false });
    expect(f.child.observation()).toMatchObject({ received:2,sent:2,refused:false,busy:false });
  } finally { await f.close(); }
});
it('withholds acceptance while parent post-inbound currentness is pending', async () => {
  const held = deferred<void>(); let checks = 0;
  const f = await fixture(1,async () => { if (++checks === 4) await held.promise; });
  try { await vi.waitFor(() => expect(checks).toBe(4)); await turn();
    expect(f.left.written).toHaveLength(1); expect(f.channel.observation().exchange.accepted).toBe(false); expect(f.parent.observation().busy).toBe(true);
    held.resolve(); expect(await f.result.promise).toEqual(f.ids); await f.channel.completed;
  } finally { held.resolve(); await f.close(); }
});
it('withholds root fencing until the child request inbound boundary settles', async () => {
  const held = deferred<void>(); let checks = 0;
  const f = await fixture(1,async () => {},async () => { if (++checks === 2) await held.promise; });
  try { await vi.waitFor(() => expect(checks).toBe(2)); await turn();
    expect(f.root.observation().state).toBe('open'); expect(f.right.written).toHaveLength(0);
    held.resolve(); expect(await f.result.promise).toEqual(f.ids); await f.channel.completed;
  } finally { held.resolve(); await f.close(); }
});
it('close joins the pending inbound boundary and prevents late acceptance', async () => {
  const held = deferred<void>(); let checks = 0;
  const f = await fixture(1,async () => { if (++checks === 4) await held.promise; });
  try { await vi.waitFor(() => expect(checks).toBe(4)); let joined = false;
    const close = f.close(); void close.then(() => { joined = true; }); await turn(); expect(joined).toBe(false);
    expect(f.left.written).toHaveLength(1); held.resolve(); await close; expect(joined).toBe(true);
    await expect(f.result.promise).rejects.toThrow('UNCONFIRMED'); expect(f.left.written).toHaveLength(1);
  } finally { held.resolve(); await f.close(); }
});

it('a raw child-port end closes exact source-root ingress and cannot become a successful exchange', async () => {
  const f = await fixture();
  try { f.right.emit('end');
    expect(f.root.gatewayAdmissionObservation().state).not.toBe('open');
    await expect(f.result.promise).rejects.toThrow('UNCONFIRMED');
    await f.close(); expect(f.root.observation().state).toBe('closed');
    expect(() => f.channel.assertHealthy()).toThrow('UNCONFIRMED');
  } finally { await f.close(); }
});
