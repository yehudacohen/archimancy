import { inspectLocalDevHatchetRootRecordEntry, type LocalDevHatchetRootRecordEntry } from './local-dev-root-record-entry.js';
import { captureLocalDevRootRecordSession, type LocalDevRootRecordFrame } from './local-dev-root-record-wire.js';
import { localDevRootRecordControl, readLocalDevRootRecordControl, type LocalDevRootRecordControl } from './local-dev-root-record-protocol.js';

const bound = new WeakSet<object>();
const failure = () => new Error('LOCAL_DEV_WORKFLOW_ROOT_CHILD_EXCHANGE_UNCONFIRMED');
function deferred() {
  let resolve: () => void = () => {}, reject: (cause: Error) => void = () => {};
  const promise = new Promise<void>((yes,no) => { resolve = yes; reject = no; }); void promise.catch(() => {});
  return { promise,resolve,reject };
}
/** @internal UNSELECTED state machine, no fd/process listener or native read.
 * The actual owner must retain exact channel/session/current generation and
 * enforce deadlines/parent-death retirement. send joins the real write only;
 * a separate exact accept control joins peer acceptance before sender reproof.
 * Neither control nor completed supplies idle, authority or process custody. */
export function createLocalDevHatchetRootRecordChildChannel(value: LocalDevHatchetRootRecordEntry, input: unknown,
  send: (frame: LocalDevRootRecordFrame | LocalDevRootRecordControl) => Promise<void>) {
  const entry = inspectLocalDevHatchetRootRecordEntry(value), session = captureLocalDevRootRecordSession(input);
  if (bound.has(entry)) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_CHILD_ENTRY_ALREADY_BOUND');
  if (entry.observation().phase !== 'prepared') throw new Error('LOCAL_DEV_WORKFLOW_ROOT_CHILD_ENTRY_UNAVAILABLE');
  if (typeof send !== 'function') throw failure(); bound.add(entry);
  let phase: 'prepared' | 'working' | 'awaiting-accept' | 'sending-joined' | 'complete' | 'closing' | 'closed' = 'prepared';
  let refused = false, closing: Promise<void> | undefined, closed = false, pending: Promise<void> | undefined, inbound: Promise<void> | undefined;
  let acceptance: ReturnType<typeof deferred> | undefined, accepted = false, revision: number | undefined;
  const result = deferred();
  let reportFailure: () => void = () => {};
  const failed = new Promise<void>(resolve => { reportFailure = resolve; });
  const open = () => { if (closed || refused) throw failure(); };
  const close = (): Promise<void> => {
    if (!closing) {
      closed = true; phase = 'closing'; acceptance?.reject(failure());
      result.reject(failure()); const work = pending, boundary = inbound, joinEntry = entry.close();
      closing = Promise.allSettled([work,boundary,joinEntry]).then(() => { phase = 'closed'; });
    }
    return closing;
  };
  const refuse = () => { if (refused || closed) return; refused = true; reportFailure(); void close(); };
  const channel = Object.freeze({
    completed:result.promise, failed,
    observation: () => Object.freeze({ phase,refused,accepted,revision }),
    receiveAfter(frame: unknown, boundary: Promise<void>): void {
      if (closed || refused) return;
      if (inbound) { refuse(); return; }
      // Capture closed control data before waiting, never retain mutable input.
      const captured = phase === 'prepared' ? readLocalDevRootRecordControl(frame,session,'request-root-candidates',0)
        : phase === 'awaiting-accept' && revision !== undefined ? readLocalDevRootRecordControl(frame,session,'accept-root-candidates',revision) : undefined;
      if (!captured) { refuse(); return; }
      const joined = Promise.resolve(boundary).then(() => {
        open(); if (inbound === joined) inbound = undefined; channel.receive(captured);
      }).catch(() => { refuse(); }).finally(() => { if (inbound === joined) inbound = undefined; });
      inbound = joined;
    },
    receive(frame: unknown): void {
      if (closed || refused) return;
      if (inbound) { refuse(); return; }
      if (phase === 'prepared' && readLocalDevRootRecordControl(frame,session,'request-root-candidates',0)) {
        phase = 'working';
        pending = Promise.resolve().then(async () => {
          open();
          await entry.request(session,async data => {
            open(); revision = data.fenceRevision; acceptance = deferred(); phase = 'awaiting-accept';
            // Install accept waiter BEFORE send; even a fast peer cannot race it.
            await send(data); open(); await acceptance.promise; open(); phase = 'working';
          });
          open(); if (revision === undefined || !accepted || entry.observation().phase !== 'sent') throw failure();
          phase = 'sending-joined'; await send(localDevRootRecordControl(session,'root-candidates-joined',revision));
          open(); phase = 'complete'; result.resolve();
        }).catch(() => { refuse(); });
        return;
      }
      if (phase === 'awaiting-accept' && !accepted && revision !== undefined
        && readLocalDevRootRecordControl(frame,session,'accept-root-candidates',revision)) {
        accepted = true; acceptance?.resolve(); return;
      }
      refuse();
    },
    refuse,
    close,
  });
  return channel;
}
