import { types } from 'node:util';
import { prepareLocalDevHatchetRootRecordReceiver, type LocalDevRootRecordReceipt } from './local-dev-root-record-receiver.js';
import { captureLocalDevRootRecordSession } from './local-dev-root-record-wire.js';
import { localDevRootRecordControl, readLocalDevRootRecordControl } from './local-dev-root-record-protocol.js';
interface Port {
  readonly signal: AbortSignal;
  onFrame(handler: (frame: string, signal: AbortSignal) => Promise<void>): void;
  send(frame: string): Promise<void>;
  inboundSettled(): Promise<void>;
}
const bound = new WeakSet<object>();
const failure = () => new Error('LOCAL_DEV_WORKFLOW_ROOT_PARENT_EXCHANGE_UNCONFIRMED');
/** @internal Source-bound correlation ONLY, not native authority. No process,
 * fd, provider, timer or public selector. Sole process owner must join close.
 * Await follow-ups OUTSIDE their own inbound handler to avoid self-deadlock. */
export function createLocalDevHatchetRootRecordParentChannel(port: Port, input: unknown,
  assertCurrent: (signal: AbortSignal) => Promise<void>) {
  if (!port || typeof port !== 'object' || types.isProxy(port)) throw failure();
  const session = captureLocalDevRootRecordSession(input);
  if (bound.has(port)) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_PARENT_CHANNEL_ALREADY_BOUND');
  bound.add(port);
  const receiver = prepareLocalDevHatchetRootRecordReceiver(port,session,assertCurrent);
  let phase: 'prepared' | 'receiving' | 'accepting' | 'awaiting-joined' | 'joining' | 'complete' | 'closing' | 'closed' = 'prepared';
  let requested = false, closed = false, refused = false, closing: Promise<void> | undefined;
  let requestWrite: Promise<void> | undefined, acceptance: Promise<void> | undefined, joined: Promise<void> | undefined;
  let receipt: LocalDevRootRecordReceipt | undefined;
  const boundaries: Promise<void>[] = [];
  let resolve!: (value: LocalDevRootRecordReceipt) => void, reject!: (cause: Error) => void, reportFailure!: () => void;
  const completed = new Promise<LocalDevRootRecordReceipt>((yes,no) => { resolve = yes; reject = no; }); void completed.catch(() => {});
  const failed = new Promise<void>(yes => { reportFailure = yes; });
  const open = () => { if (closed || refused || port.signal.aborted) throw failure(); };
  const close = (): Promise<void> => {
    if (!closing) {
      closed = true; phase = 'closing'; port.signal.removeEventListener('abort',onAbort); reject(failure());
      const receiverClose = receiver.close();
      closing = Promise.allSettled([requestWrite,acceptance,joined,receiverClose,...boundaries]).then(() => { phase = 'closed'; });
    }
    return closing;
  };
  const refuse = () => { if (closed || refused) return; refused = true; reportFailure(); void close(); };
  const onAbort = () => refuse(); port.signal.addEventListener('abort',onAbort,{ once:true });
  try {
    port.onFrame(async raw => {
      try {
        open(); if (!requested || (phase !== 'receiving' && phase !== 'awaiting-joined') || boundaries.length >= 2) throw failure();
        const boundary = port.inboundSettled(); boundaries.push(boundary); void boundary.catch(() => {});
        const value: unknown = JSON.parse(raw);
        if (phase === 'receiving') {
          phase = 'accepting';
          // Retain the follow-up BEFORE yielding. It includes both candidate
          // receipt and boundary even when close interrupts either operation.
          const received = receiver.receive(port,value);
          acceptance = Promise.all([received,boundary,requestWrite]).then(async ([data]) => {
            open(); receipt = data; phase = 'awaiting-joined';
            await port.send(JSON.stringify(localDevRootRecordControl(session,'accept-root-candidates',data.fenceRevision))); open();
          }).catch(() => { refuse(); });
          // Observe the receipt here, but NEVER await acceptance: it waits for
          // this handler's post-currentness and read-slot finalizer.
          await received;
        } else if (phase === 'awaiting-joined' && receipt
          && readLocalDevRootRecordControl(value,session,'root-candidates-joined',receipt.fenceRevision)) {
          phase = 'joining'; const exact = receipt;
          joined = Promise.all([boundary,acceptance]).then(async () => {
            open(); await receiver.reprove(exact); open(); phase = 'complete'; resolve(exact);
          }).catch(() => { refuse(); });
        } else throw failure();
      } catch { refuse(); }
    });
  } catch { refuse(); }
  if (port.signal.aborted) refuse();
  return Object.freeze({
    completed,failed,
    observation: () => Object.freeze({ phase,refused,requested }),
    request(): Promise<LocalDevRootRecordReceipt> {
      if (requested || closed || refused) return Promise.reject(failure());
      requested = true; phase = 'receiving';
      requestWrite = Promise.resolve().then(async () => { open(); await port.send(JSON.stringify(localDevRootRecordControl(session,'request-root-candidates',0))); open(); }).catch(() => { refuse(); });
      return completed;
    },
    assertHealthy: open,
    close,
  });
}
