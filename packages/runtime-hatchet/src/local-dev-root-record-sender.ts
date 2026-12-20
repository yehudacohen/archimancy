import { inspectLocalDevHatchetRootDispatch, type LocalDevHatchetRootDispatch } from './local-dev-worker-root.js';
import { prepareLocalDevHatchetRootRecordCandidates } from './local-dev-root-record-candidates.js';
import { captureLocalDevRootRecordSession, localDevRootRecordFrame, type LocalDevRootRecordSession, type LocalDevRootRecordFrame } from './local-dev-root-record-wire.js';

/** @internal Unselected, one-request sender component. No process/IPC install,
 * engine call, credential, native read, public export or DEV selection. A send
 * acknowledgement only joins the supplied transport callback; it does not
 * attest parent receipt, currentness, whole ingress or operational quiescence.
 * The existing ApplicationProcess owner must eventually own transport lifetime.
 * A stalled transport keeps close pending; no timeout can manufacture a join. */
export function prepareLocalDevHatchetRootRecordSender(candidate: LocalDevHatchetRootDispatch,
  input: LocalDevRootRecordSession, send: (frame: LocalDevRootRecordFrame) => Promise<void>) {
  const root = inspectLocalDevHatchetRootDispatch(candidate), session = captureLocalDevRootRecordSession(input);
  let phase: 'prepared' | 'sending' | 'sent' | 'refused' | 'closed' = 'prepared';
  let pending: Promise<void> | undefined, closing: Promise<void> | undefined, closed = false;
  const open = () => { if (closed) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_TRANSFER_CLOSED'); };
  return Object.freeze({
    send(): Promise<void> {
      if (closed) return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_TRANSFER_CLOSED'));
      if (phase !== 'prepared') return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_TRANSFER_ALREADY_USED'));
      // Mark accepted before yielding; concurrent/reentrant sends never queue.
      phase = 'sending';
      pending = Promise.resolve().then(async () => {
        open();
        const cursor = prepareLocalDevHatchetRootRecordCandidates(root), revision = root.fenceRevision();
        const batches = Array.from({ length: cursor.batchCount }, (_, index) => cursor.batch(index));
        const reprove = () => {
          open();
          // Empty histories have no batch to reprove: capture a fresh nominal
          // cursor too, and explicitly preserve the original fence revision.
          if (root.fenceRevision() !== revision) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_TRANSFER_STALE');
          prepareLocalDevHatchetRootRecordCandidates(root);
          for (const batch of batches) cursor.reprove(batch);
        };
        reprove();
        const frame = localDevRootRecordFrame(session, revision, batches.flatMap(batch => [...batch.runIds]));
        await send(frame);
        reprove(); phase = 'sent';
      }).catch(() => {
        if (!closed) phase = 'refused';
        // Never forward arbitrary transport errors, paths or provider messages.
        throw new Error(closed ? 'LOCAL_DEV_WORKFLOW_ROOT_TRANSFER_CLOSED' : 'LOCAL_DEV_WORKFLOW_ROOT_TRANSFER_UNCONFIRMED');
      });
      return pending;
    },
    observation: () => Object.freeze({ phase, closing: closed && phase !== 'closed' }),
    close(): Promise<void> {
      if (!closing) {
        closed = true;
        closing = (async () => { try { await pending; } catch { /* Actual accepted send has joined, even if refused. */ } phase = 'closed'; })();
      }
      return closing;
    },
  });
}
