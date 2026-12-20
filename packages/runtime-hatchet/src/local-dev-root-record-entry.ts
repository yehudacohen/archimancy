import { inspectLocalDevHatchetRootDispatch, type LocalDevHatchetRootDispatch } from './local-dev-worker-root.js';
import { prepareLocalDevHatchetRootRecordSender } from './local-dev-root-record-sender.js';
import { captureLocalDevRootRecordSession, type LocalDevRootRecordFrame, type LocalDevRootRecordSession } from './local-dev-root-record-wire.js';

const issued = new WeakSet<object>();

/** @internal Generated qualification entry ONLY. Fences the same maintained
 * gateway/runtime before capturing its accepted-root candidates. No process
 * listener, transport choice, engine fence, native read or public export.
 * One request, no retry or automatic resume on refusal/close. The real owner
 * must retain fence continuity and join this operation before retiring it.
 * A pending gateway/SDK/send keeps close pending; timeout is never quiescence. */
export function prepareLocalDevHatchetRootRecordEntry(candidate: LocalDevHatchetRootDispatch) {
  const root = inspectLocalDevHatchetRootDispatch(candidate);
  let phase: 'prepared' | 'fencing' | 'sending' | 'sent' | 'refused' | 'closed' = 'prepared';
  let closed = false, pending: Promise<void> | undefined, closing: Promise<void> | undefined;
  let sender: ReturnType<typeof prepareLocalDevHatchetRootRecordSender> | undefined;
  const entry = Object.freeze({
    request(input: LocalDevRootRecordSession, send: (frame: LocalDevRootRecordFrame) => Promise<void>): Promise<void> {
      if (closed) return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_ENTRY_CLOSED'));
      if (phase !== 'prepared') return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_ENTRY_ALREADY_USED'));
      // Capture before accepting/yielding; malformed requests do not fence a
      // healthy worker or consume this entry. The session is correlation only.
      let session: LocalDevRootRecordSession;
      try { session = captureLocalDevRootRecordSession(input); }
      catch { return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_ENTRY_SESSION_INVALID')); }
      phase = 'fencing';
      pending = Promise.resolve().then(async () => {
        if (closed) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_ENTRY_CLOSED');
        await root.fenceRoots();
        if (closed) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_ENTRY_CLOSED');
        sender = prepareLocalDevHatchetRootRecordSender(root, session, send);
        phase = 'sending'; await sender.send();
        if (closed) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_ENTRY_CLOSED');
        phase = 'sent';
      }).catch(() => {
        if (!closed) phase = 'refused';
        throw new Error(closed ? 'LOCAL_DEV_WORKFLOW_ROOT_ENTRY_CLOSED' : 'LOCAL_DEV_WORKFLOW_ROOT_ENTRY_UNCONFIRMED');
      });
      return pending;
    },
    // Permanent local root/gateway fence for the source-owned child adapter.
    // Not a wire control, complete ingress fence, engine drain or process stop.
    retireDispatch: () => root.closeDispatch(),
    observation: () => Object.freeze({ phase, closing: closed && phase !== 'closed' }),
    close(): Promise<void> {
      if (!closing) {
        closed = true;
        // Synchronously close an already-created sender before yielding, so
        // accepted transport completion cannot publish success after close.
        const senderClose = sender?.close(), request = pending;
        closing = (async () => {
          await Promise.allSettled([request, senderClose]); phase = 'closed';
        })();
      }
      return closing;
    },
  });
  issued.add(entry); return entry;
}
export type LocalDevHatchetRootRecordEntry = ReturnType<typeof prepareLocalDevHatchetRootRecordEntry>;
/** Exact local entry correspondence, not process or native authority. */
export function inspectLocalDevHatchetRootRecordEntry(value: LocalDevHatchetRootRecordEntry) {
  if (!issued.has(value)) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_ENTRY_UNREGISTERED');
  return value;
}
