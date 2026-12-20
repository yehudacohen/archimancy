import { types } from 'node:util';
import type { ApplicationProcessQualificationPort } from './application-process-qualification-pipe.js';
interface ContinuationData {
  readonly failed: Promise<void>;
  readonly close: () => Promise<void>;
  readonly assertHealthy: () => void;
}
export interface ApplicationProcessQualificationContinuation { readonly kind: 'private-qualification-continuation'; }
const issued = new WeakMap<object,ContinuationData>();
const failure = () => new Error('APPLICATION_PROCESS_QUALIFICATION_CONTINUATION_UNCONFIRMED');
/** @internal Source-only adapter. No public/JSON/native authority. Captures
 * exact callbacks; copied/proxied records cannot install continuation effects. */
export function prepareApplicationProcessQualificationContinuation(input: ContinuationData): ApplicationProcessQualificationContinuation {
  const { failed,close,assertHealthy } = input;
  if (!types.isPromise(failed) || typeof close !== 'function' || typeof assertHealthy !== 'function') throw failure();
  const value = Object.freeze({ kind:'private-qualification-continuation' as const });
  issued.set(value,Object.freeze({ failed,close,assertHealthy })); return value;
}
export type ApplicationProcessQualificationBinder = (port: ApplicationProcessQualificationPort) =>
  void | ApplicationProcessQualificationContinuation | Promise<void | ApplicationProcessQualificationContinuation>;
/** @internal Accepted setup + returned continuation have ONE process owner.
 * No process/fd effect, timer, registry of resources or replacement lifecycle.
 * close joins late setup and invokes/joins its returned close exactly once.
 * Setup refusal is not custody loss; continuation retirement refusal is sticky. */
export function ownApplicationProcessQualificationSetup(port: ApplicationProcessQualificationPort,
  bind: ApplicationProcessQualificationBinder, onFailure: () => void) {
  let started = false, closed = false, refused = false;
  let data: ContinuationData | undefined, setup: Promise<void> | undefined, retirement: Promise<void> | undefined, closing: Promise<void> | undefined;
  const retire = (): Promise<void> | undefined => {
    if (data && !retirement) {
      try { retirement = Promise.resolve(data.close()); } catch { retirement = Promise.reject(failure()); }
      retirement = retirement.catch(() => { throw new Error('APPLICATION_PROCESS_QUALIFICATION_CONTINUATION_RETIREMENT_UNCONFIRMED'); });
      void retirement.catch(() => {});
    }
    return retirement;
  };
  const close = (): Promise<void> => {
    if (!closing) {
      closed = true; port.signal.removeEventListener('abort',refuse); const accepted = setup, immediate = retire();
      closing = (async () => {
        // A late binder can return its continuation after close began. Both
        // its accepted setup and exact returned retirement must actually join.
        await Promise.allSettled([accepted,immediate]); await retire();
      })();
    }
    return closing;
  };
  function refuse() {
    if (closed || refused) return;
    refused = true; onFailure(); void close().catch(() => {});
  }
  const healthy = () => {
    if (closed || refused || port.signal.aborted) throw failure(); data?.assertHealthy();
  };
  port.signal.addEventListener('abort',refuse,{ once:true }); if (port.signal.aborted) refuse();
  return Object.freeze({
    start(): Promise<void> {
      if (started || closed || refused) return Promise.reject(failure()); started = true;
      setup = Promise.resolve().then(async () => {
        healthy(); const proposed = bind(port);
        // Inspect synchronous tokens before any Promise/thenable assimilation.
        const result = types.isPromise(proposed) ? await proposed : proposed;
        if (result !== undefined) {
          data = issued.get(result); if (!data) throw failure();
          void data.failed.then(refuse,refuse);
        }
        if (closed) { await retire(); throw failure(); } healthy();
      }).catch(() => { refuse(); throw failure(); }); void setup.catch(() => {}); return setup;
    },
    assertHealthy: healthy,
    observation: () => Object.freeze({ started,closed,refused,hasContinuation:data !== undefined }),
    close,
  });
}
