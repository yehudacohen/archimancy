import { types } from 'node:util';
import { inspectLocalDevHatchetRootRecordEntry, type LocalDevHatchetRootRecordEntry } from './local-dev-root-record-entry.js';
import { createLocalDevHatchetRootRecordChildChannel } from './local-dev-root-record-child-channel.js';
interface Port {
  readonly signal: AbortSignal;
  onFrame(handler: (frame: string, signal: AbortSignal) => Promise<void>): void;
  send(frame: string): Promise<void>;
  inboundSettled(): Promise<void>;
}
type FailureClass = 'parent-channel-unavailable' | 'deadline' | 'child-protocol-unconfirmed' | 'setup-unconfirmed';
const failure = () => new Error('LOCAL_DEV_WORKFLOW_ROOT_CHILD_PORT_UNCONFIRMED');
/** @internal UNSELECTED child port attachment, no fd/process/provider effect.
 * The source owner supplies the same bounded byte pipe. Loss/deadline closes
 * exact source-root dispatch, never engine-idle or process-termination proof.
 * Timer is event-loop-local: a blocked loop or uncooperative hook can outlive it.
 * Source must retain this lifetime and join close before actual retirement. */
export function attachLocalDevHatchetRootRecordChildPort(value: LocalDevHatchetRootRecordEntry, input: unknown, port: Port) {
  const entry = inspectLocalDevHatchetRootRecordEntry(value);
  if (!port || typeof port !== 'object' || types.isProxy(port)) throw failure();
  const channel = createLocalDevHatchetRootRecordChildChannel(entry,input,data => port.send(JSON.stringify(data)));
  let closed = false, closing: Promise<void> | undefined, failureClass: FailureClass | undefined;
  const boundaries: Promise<void>[] = [];
  let reportFailure!: () => void;
  const failed = new Promise<void>(resolve => { reportFailure = resolve; });
  const close = (): Promise<void> => {
    if (!closing) {
      closed = true; clearTimeout(timer); port.signal.removeEventListener('abort',onAbort);
      // Ingress closure happens synchronously BEFORE yielding/closing transfer.
      // Retain both real promises; a deadline never substitutes for their join.
      const dispatch = entry.retireDispatch(), transfer = channel.close();
      closing = Promise.allSettled([dispatch,transfer,...boundaries]).then(outcomes => {
        if (outcomes.some(result => result.status === 'rejected')) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_CHILD_PORT_RETIREMENT_UNCONFIRMED');
      }); void closing.catch(() => {});
    }
    return closing;
  };
  const refuse = (kind: FailureClass) => {
    if (closed || failureClass !== undefined) return;
    failureClass = kind; reportFailure(); void close();
  };
  const onAbort = () => refuse('parent-channel-unavailable');
  const timer = setTimeout(() => refuse('deadline'),30_000); timer.unref();
  port.signal.addEventListener('abort',onAbort,{ once:true });
  void channel.failed.then(() => refuse('child-protocol-unconfirmed'));
  try {
    if (port.signal.aborted) refuse('parent-channel-unavailable');
    else port.onFrame(async raw => {
      if (closed) throw failure();
      try {
        if (boundaries.length >= 2) { refuse('child-protocol-unconfirmed'); return; }
        const boundary = port.inboundSettled(); boundaries.push(boundary); void boundary.catch(() => {});
        channel.receiveAfter(JSON.parse(raw),boundary);
        if (channel.observation().refused) refuse('child-protocol-unconfirmed');
      }
      catch { refuse('setup-unconfirmed'); }
    });
  } catch { refuse('setup-unconfirmed'); }
  return Object.freeze({
    completed:channel.completed,failed,
    assertHealthy() { if (closed || failureClass !== undefined || port.signal.aborted) throw failure(); },
    observation: () => Object.freeze({ closed,failureClass,exchange:channel.observation() }),
    close,
  });
}
