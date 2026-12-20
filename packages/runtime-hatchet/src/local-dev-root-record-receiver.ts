import { types } from 'node:util';
import { captureLocalDevRootRecordSession, readLocalDevRootRecordFrame, type LocalDevRootRecordSession, type LocalDevRootRecordFrame } from './local-dev-root-record-wire.js';

/** @internal Correlation receipt only; no selected native read or idle grant. */
export interface LocalDevRootRecordReceipt {
  readonly kind: 'received-root-candidate-data';
  readonly generation: number;
  readonly request: number;
  readonly fenceRevision: number;
  readonly runIds: readonly string[];
}
/** @internal UNSELECTED owner-side component. Registration is a trusted source
 * responsibility: ownedChannel must be the exact handle retained by the sole
 * ApplicationProcess lifecycle, NOT a PID/log/session/JSON-derived surrogate.
 * This component creates no channel or process, proves no OS ownership, and
 * calls no provider. Matching wire data is still merely child-supplied data.
 * Close aborts and JOINS currentness callbacks; a hung callback stays pending.
 * The actual adapter and native-read handoff require separate safety coverage. */
export function prepareLocalDevHatchetRootRecordReceiver(ownedChannel: object, input: LocalDevRootRecordSession,
  assertCurrent: (signal: AbortSignal) => Promise<void>) {
  if (!ownedChannel || typeof ownedChannel !== 'object' || types.isProxy(ownedChannel)) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_CHANNEL_INVALID');
  const session = captureLocalDevRootRecordSession(input), cancellation = new AbortController();
  const receipts = new WeakMap<object, { readonly frame: LocalDevRootRecordFrame; readonly receipt: LocalDevRootRecordReceipt }>();
  let used = false, closed = false, pending: Promise<unknown> | undefined, closing: Promise<void> | undefined;
  let phase: 'prepared' | 'receiving' | 'received' | 'refused' | 'closed' = 'prepared';
  const current = async () => {
    if (closed) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_CLOSED');
    cancellation.signal.throwIfAborted(); await assertCurrent(cancellation.signal);
    cancellation.signal.throwIfAborted(); if (closed) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_CLOSED');
  };
  function operation<T>(run: () => Promise<T>): Promise<T> {
    const joined = Promise.resolve().then(run).catch(() => {
      if (!closed) phase = 'refused';
      throw new Error(closed ? 'LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_CLOSED' : 'LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_UNCONFIRMED');
    }).finally(() => { if (pending === joined) pending = undefined; });
    pending = joined; return joined;
  }
  return Object.freeze({
    receive(channel: object, value: unknown): Promise<LocalDevRootRecordReceipt> {
      // Exact handle before inspecting attacker-controlled data. Copies and
      // proxies of even the genuine handle cannot invoke the currentness hook.
      if (channel !== ownedChannel) return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_CHANNEL_MISMATCH'));
      if (closed) return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_CLOSED'));
      if (used) return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_ALREADY_USED'));
      used = true;
      const frame = readLocalDevRootRecordFrame(value, session);
      if (!frame) { phase = 'refused'; return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_FRAME_INVALID')); }
      phase = 'receiving';
      return operation(async () => {
        await current();
        const receipt = Object.freeze({ kind: 'received-root-candidate-data' as const, generation: frame.generation,
          request: frame.request, fenceRevision: frame.fenceRevision, runIds: frame.runIds });
        await current();
        receipts.set(receipt, { frame, receipt }); phase = 'received'; return receipt;
      });
    },
    reprove(value: unknown): Promise<LocalDevRootRecordReceipt> {
      if (closed) return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_CLOSED'));
      if (pending) return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_BUSY'));
      const record = value && typeof value === 'object' ? receipts.get(value) : undefined;
      if (!record || phase !== 'received') return Promise.reject(new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIPT_UNREGISTERED'));
      return operation(async () => {
        await current();
        // Reprove this owner's currentness only, not the child's ledger.
        await current(); return record.receipt;
      });
    },
    observation: () => Object.freeze({ phase, busy: pending !== undefined, closing: closed && phase !== 'closed' }),
    close(): Promise<void> {
      if (!closing) {
        closed = true; cancellation.abort(new Error('LOCAL_DEV_WORKFLOW_ROOT_RECEIVE_CLOSED'));
        const joined = pending;
        closing = (async () => { try { await joined; } catch { /* Actual callback joined, even on refusal. */ } phase = 'closed'; })();
      }
      return closing;
    },
  });
}
